jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

jest.mock('../services/HarnessAuditService', () => ({
  recordOperator: jest.fn(),
  recordPrivacy: jest.fn(),
}));

const { pool } = require('../db');
const HarnessAuditService = require('../services/HarnessAuditService');
const HarnessRunService = require('../services/HarnessRunService');

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';
const IDEM = 'force-restart-key-0001';

function baseRun(overrides = {}) {
  return {
    id: RUN_ID,
    ticket_id: 42,
    project_id: 5,
    runtime_id: 7,
    purpose: 'build',
    status: 'running',
    head_sha: null,
    pr_url: null,
    work_task_id: null,
    ...overrides,
  };
}

function makeClient({
  run = baseRun(),
  replay = [],
  leases = [{ ticket_id: 42 }],
  taskLeases = [],
  updated = null,
  taskUpdated = null,
} = {}) {
  const client = {
    query: jest.fn(async (sql) => {
      const text = String(sql);
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
        return { rows: [] };
      }
      if (text.includes('FROM harness_runs WHERE id = $1 FOR UPDATE')) {
        return { rows: run ? [run] : [] };
      }
      if (text.includes("type = 'audit.operator'") && text.includes('harness_events')) {
        return { rows: replay };
      }
      if (text.includes('DELETE FROM harness_leases')) {
        return { rows: leases };
      }
      if (text.includes('DELETE FROM harness_task_leases')) {
        return { rows: taskLeases };
      }
      if (text.includes('WITH updated AS')) {
        return { rows: updated ? [updated] : [] };
      }
      if (text.includes('UPDATE work_tasks')) {
        return { rows: taskUpdated ? [taskUpdated] : [] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  return client;
}

function setup(options = {}) {
  const client = makeClient(options);
  pool.connect.mockResolvedValueOnce(client);
  return client;
}

describe('HarnessRunService.forceCleanRestart (fg-33 FR10 / fg-179 FR3, NFR2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    HarnessAuditService.recordOperator.mockReset();
    HarnessAuditService.recordOperator.mockResolvedValue({ event_id: EVENT_ID });
    pool.query.mockResolvedValue({ rows: [] });
    jest.spyOn(HarnessRunService, 'reconcileRun').mockResolvedValue({
      run_id: RUN_ID,
      marked: true,
      released: true,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('validates confirmation, reason and idempotency key before touching the database', async () => {
    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset', confirm: false, idempotencyKey: IDEM,
    })).rejects.toThrow('confirm must be true');
    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'x', confirm: true, idempotencyKey: IDEM,
    })).rejects.toThrow('reason must be between 3 and 500 characters');
    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset', confirm: true, idempotencyKey: 'short',
    })).rejects.toThrow('idempotencyKey must be 8-128 safe characters');
    await expect(HarnessRunService.forceCleanRestart('not-a-uuid', {
      reason: 'operator reset', confirm: true, idempotencyKey: IDEM,
    })).rejects.toThrow('runId must be a UUID');
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it('atomically fails a stuck run, clears its lease, preserves publish evidence and audits it', async () => {
    const run = baseRun({ head_sha: 'abc123', pr_url: 'https://example.test/pr/1' });
    const client = setup({
      run,
      updated: { ...run, status: 'failed', error: 'operator reset' },
    });

    const result = await HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: ' operator reset ',
      confirm: true,
      idempotencyKey: IDEM,
      actor: { type: 'user', id: 9 },
    });

    expect(result).toMatchObject({
      action: 'force_clean_restart',
      run_id: RUN_ID,
      ticket_id: 42,
      project_id: 5,
      runtime_id: 7,
      previous_status: 'running',
      status: 'failed',
      cleared_leases: 1,
      cleared_task_leases: 0,
      publish_evidence_preserved: true,
      head_sha: 'abc123',
      pr_url: 'https://example.test/pr/1',
      idempotency_key: IDEM,
      audit_event_id: EVENT_ID,
      idempotent_replay: false,
      reconciled: expect.objectContaining({ released: true }),
    });

    const sqls = client.query.mock.calls.map((call) => String(call[0]));
    expect(sqls[1]).toContain('FOR UPDATE');
    expect(sqls[2]).toContain('FROM harness_events');
    expect(sqls[3]).toContain('DELETE FROM harness_leases');
    expect(sqls[4]).toContain('DELETE FROM harness_task_leases');
    const update = sqls.find((sql) => sql.includes('WITH updated AS'));
    expect(update).toContain("status = 'failed'");
    expect(update).toContain('expired_questions');
    expect(update).not.toContain('head_sha =');
    expect(update).not.toContain('pr_url =');
    expect(sqls).toContain('COMMIT');
    expect(sqls).not.toContain('ROLLBACK');
    expect(client.release).toHaveBeenCalled();

    expect(HarnessAuditService.recordOperator).toHaveBeenCalledWith(expect.objectContaining({
      action: 'force_clean_restart',
      runId: RUN_ID,
      projectId: 5,
      ticketId: 42,
      runtimeId: 7,
      actorType: 'user',
      actorId: 9,
      reason: 'operator reset',
      dedupeKey: `force-clean-restart:${RUN_ID}:${IDEM}`,
      db: client,
      payload: expect.objectContaining({
        idempotencyKey: IDEM,
        result: expect.objectContaining({ publish_evidence_preserved: true }),
      }),
    }));
    expect(HarnessRunService.reconcileRun).toHaveBeenCalledWith(RUN_ID);
  });

  it('restarts a dead-letter run and redacts credential-like reason text', async () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const run = baseRun({ status: 'dead_letter' });
    const client = setup({
      run,
      updated: { ...run, status: 'failed' },
    });

    const result = await HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: `stuck token=${secret}`,
      confirm: true,
      idempotencyKey: IDEM,
    });

    expect(result.previous_status).toBe('dead_letter');
    expect(result.status).toBe('failed');
    expect(result.publish_evidence_preserved).toBe(false);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).toContain('[REDACTED]');
    const updateCall = client.query.mock.calls.find((call) =>
      String(call[0]).includes('WITH updated AS'));
    expect(updateCall[1][1]).not.toContain(secret);
    expect(HarnessAuditService.recordOperator.mock.calls[0][0].reason).not.toContain(secret);
  });

  it('clears a stale lease on an already-terminal failed run without changing its status', async () => {
    const run = baseRun({ status: 'failed' });
    const client = setup({ run, leases: [{ ticket_id: 42 }] });

    const result = await HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'clear stale lease',
      confirm: true,
      idempotencyKey: IDEM,
    });

    expect(result).toMatchObject({
      previous_status: 'failed',
      status: 'failed',
      cleared_leases: 1,
    });
    const sqls = client.query.mock.calls.map((call) => String(call[0]));
    expect(sqls.some((sql) => sql.includes('WITH updated AS'))).toBe(false);
    expect(sqls).toContain('COMMIT');
    expect(HarnessAuditService.recordOperator).toHaveBeenCalledTimes(1);
    expect(HarnessRunService.reconcileRun).toHaveBeenCalledWith(RUN_ID);
  });

  it('returns an idempotent replay for the same key without mutating or auditing again', async () => {
    const storedResult = {
      action: 'force_clean_restart',
      run_id: RUN_ID,
      ticket_id: 42,
      previous_status: 'running',
      status: 'failed',
      cleared_leases: 1,
      publish_evidence_preserved: false,
    };
    const replay = [{
      event_id: EVENT_ID,
      payload: { action: 'force_clean_restart', result: storedResult },
    }];
    const client = setup({ replay });

    const result = await HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset',
      confirm: true,
      idempotencyKey: IDEM,
    });

    expect(result).toEqual({
      ...storedResult,
      audit_event_id: EVENT_ID,
      idempotent_replay: true,
    });
    expect(HarnessAuditService.recordOperator).not.toHaveBeenCalled();
    expect(HarnessRunService.reconcileRun).not.toHaveBeenCalled();
    const sqls = client.query.mock.calls.map((call) => String(call[0]));
    expect(sqls.some((sql) => sql.includes('DELETE FROM harness_leases'))).toBe(false);
    expect(sqls.some((sql) => sql.includes('WITH updated AS'))).toBe(false);
    expect(sqls).toContain('COMMIT');
  });

  it('rejects a concurrent second different-key call after the run is cleaned', async () => {
    const run = baseRun({ status: 'failed' });
    const client = setup({ run, leases: [] });

    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset',
      confirm: true,
      idempotencyKey: 'another-key-0002',
    })).rejects.toThrow('already terminal and has no active lease');

    expect(HarnessAuditService.recordOperator).not.toHaveBeenCalled();
    const sqls = client.query.mock.calls.map((call) => String(call[0]));
    expect(sqls).toContain('ROLLBACK');
    expect(sqls).not.toContain('COMMIT');
  });

  it('rejects a succeeded run and a missing run with rollback', async () => {
    const succeededClient = setup({ run: baseRun({ status: 'succeeded' }), leases: [] });
    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset', confirm: true, idempotencyKey: IDEM,
    })).rejects.toThrow('already succeeded');
    expect(succeededClient.query.mock.calls.map((call) => String(call[0])))
      .toContain('ROLLBACK');

    const missingClient = setup({ run: null });
    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset', confirm: true, idempotencyKey: IDEM,
    })).rejects.toThrow('Harness run not found');
    expect(missingClient.query.mock.calls.map((call) => String(call[0])))
      .toContain('ROLLBACK');
  });

  it('rejects a succeeded run even when an active lease remains', async () => {
    const client = setup({
      run: baseRun({ status: 'succeeded' }),
      leases: [{ ticket_id: 42 }],
    });

    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset', confirm: true, idempotencyKey: IDEM,
    })).rejects.toThrow('already succeeded');

    const sqls = client.query.mock.calls.map((call) => String(call[0]));
    expect(sqls.some((sql) => sql.includes('DELETE FROM harness_leases'))).toBe(false);
    expect(sqls).toContain('ROLLBACK');
    expect(sqls).not.toContain('COMMIT');
    expect(HarnessAuditService.recordOperator).not.toHaveBeenCalled();
    expect(HarnessRunService.reconcileRun).not.toHaveBeenCalled();
  });

  it('resets a task run work task and skips ticket reconcile', async () => {
    const run = baseRun({
      purpose: 'task', work_task_id: TASK_ID, status: 'running',
    });
    const client = setup({
      run,
      leases: [],
      taskLeases: [{ work_task_id: TASK_ID, ticket_id: 42 }],
      updated: { ...run, status: 'failed' },
      taskUpdated: {
        id: TASK_ID, status: 'pending', error_code: 'OPERATOR_FORCE_CLEAN_RESTART',
      },
    });

    const result = await HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'stuck task run', confirm: true, idempotencyKey: IDEM,
    });

    expect(result).toMatchObject({
      cleared_task_leases: 1,
      work_task_id: TASK_ID,
      work_task_status: 'pending',
      work_task_error_code: 'OPERATOR_FORCE_CLEAN_RESTART',
      reconciled: null,
    });
    const taskCall = client.query.mock.calls.find((call) =>
      String(call[0]).includes('UPDATE work_tasks'));
    expect(taskCall[0]).toContain("status IN ('claiming', 'running')");
    expect(HarnessRunService.reconcileRun).not.toHaveBeenCalled();
  });

  it('rolls back and fails when the audit write fails', async () => {
    const run = baseRun();
    const client = makeClient({
      run,
      updated: { ...run, status: 'failed' },
    });
    pool.connect.mockResolvedValueOnce(client);
    HarnessAuditService.recordOperator.mockRejectedValueOnce(new Error('audit down'));

    await expect(HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset', confirm: true, idempotencyKey: IDEM,
    })).rejects.toThrow('audit down');

    expect(client.query.mock.calls.map((call) => String(call[0]))).toContain('ROLLBACK');
    expect(HarnessRunService.reconcileRun).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalled();
  });

  it('returns the committed result when post-commit reconcile fails', async () => {
    const run = baseRun();
    setup({ run, updated: { ...run, status: 'failed' } });
    HarnessRunService.reconcileRun.mockRejectedValueOnce(new Error('ticket busy'));

    const result = await HarnessRunService.forceCleanRestart(RUN_ID, {
      reason: 'operator reset', confirm: true, idempotencyKey: IDEM,
    });
    expect(result.status).toBe('failed');
    expect(result.reconciled).toBeNull();
  });
});
