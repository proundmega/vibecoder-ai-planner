jest.mock('../db', () => ({
  pool: { query: jest.fn() },
  transaction: jest.fn(),
}));

const { pool, transaction } = require('../db');
const { FixQueueService } = require('../services/FixQueueService');

const TICKET_ID = 42;
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
const RUNTIME_ID = 3;

function requestRow(overrides = {}) {
  return {
    id: REQUEST_ID,
    ticket_id: TICKET_ID,
    project_id: 7,
    state: 'queued',
    claimed_by: null,
    lease_expires_at: null,
    next_attempt_at: null,
    due: true,
    lease_live: false,
    ...overrides,
  };
}

function fakeClient({ selected = [], updated = null, audits = [] } = {}) {
  const client = {
    query: jest.fn(async (sql, params) => {
      if (sql.includes('FROM ticket_fix_requests fr')
          && (sql.includes('JOIN tickets') || sql.includes('lease_live'))) {
        return { rows: selected };
      }
      if (sql.includes('UPDATE ticket_fix_requests')) {
        return { rows: updated ? [updated] : [] };
      }
      if (sql.includes('UPDATE tickets')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO harness_events')) {
        audits.push(params);
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }),
  };
  return { client, audits };
}

describe('FixQueueService (fg-32b1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('lists due queued requests for a project', async () => {
    pool.query.mockResolvedValue({ rows: [requestRow()] });
    const service = new FixQueueService();

    const rows = await service.listQueue(7, { limit: 5 });

    expect(rows).toHaveLength(1);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining("fr.state = 'queued'"),
      [7, 5]
    );
  });

  it('includes the missing/partial requirement IDs for the reviewed SHA', async () => {
    pool.query.mockResolvedValue({ rows: [requestRow({ requirement_ids: ['FR1', 'NFR2'] })] });
    const service = new FixQueueService();

    const rows = await service.listQueue(7);

    expect(rows[0].requirement_ids).toEqual(['FR1', 'NFR2']);
    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain('FROM ticket_requirement_trace rt');
    expect(sql).toContain('rt.evidence_sha = fr.reviewed_sha');
    expect(sql).toContain("rt.status IN ('missing', 'partial')");
    expect(sql).toContain('COALESCE(rt.waiver_reason');
    expect(sql).toContain('rt.waiver_expires_at');
  });

  it('renders the previous review attempt verification and reviewed diff', async () => {
    pool.query.mockResolvedValue({ rows: [requestRow({
      attempt_verification: {
        commands: [
          { command: 'npm ci', phase: 'install', exitCode: 0, passed: true },
          { command: 'npm test', phase: 'verify', exitCode: 1, passed: false, output: 'boom' },
        ],
      },
      previous_fix_verification: [],
      previous_diff_summary: {
        changedFiles: 2,
        additions: 5,
        deletions: 1,
        files: ['src/a.js', 'src/b.js'],
      },
    })] });
    const service = new FixQueueService();

    const rows = await service.listQueue(7);

    expect(rows[0].previous_verification).toEqual([
      'verify: npm test (exit 1): boom',
    ]);
    expect(rows[0].previous_diff_summary)
      .toBe('2 files changed, +5/-1: src/a.js, src/b.js');
    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain('ticket_review_attempts a');
    expect(sql).toContain('r.head_sha = fr.reviewed_sha');
    expect(sql).toContain("e.type = 'verification.result'");
    expect(sql).toContain("e.type = 'diff.collected'");
    expect(sql).toContain("r.purpose = 'fix'");
  });

  it('falls back to the previous fix run when the attempt has no verification', async () => {
    pool.query.mockResolvedValue({ rows: [requestRow({
      attempt_verification: null,
      previous_fix_verification: [
        { command: 'npm test', phase: 'verify', exitCode: 1, passed: false, output: 'boom' },
      ],
      previous_diff_summary: null,
    })] });
    const service = new FixQueueService();

    const rows = await service.listQueue(7);

    expect(rows[0].previous_verification).toEqual(['verify: npm test (exit 1): boom']);
    expect(rows[0].previous_diff_summary).toBeNull();
  });

  it('keeps a separate installs failure before the verification commands', async () => {
    pool.query.mockResolvedValue({ rows: [requestRow({
      attempt_verification: {
        installs: [
          { command: 'npm ci', exitCode: 1, passed: false, output: 'install boom' },
        ],
        commands: [
          { command: 'npm test', exitCode: 0, passed: true, output: 'ok' },
        ],
      },
      previous_fix_verification: [],
      previous_diff_summary: null,
    })] });
    const service = new FixQueueService();

    const rows = await service.listQueue(7);

    expect(rows[0].previous_verification).toEqual([
      'install: npm ci (exit 1): install boom',
    ]);
  });

  it('filters failures before capping the verification list', async () => {
    const passing = Array.from({ length: 12 }, (_, index) => ({
      command: `cmd ${index}`,
      exitCode: 0,
      passed: true,
      output: 'ok',
    }));
    pool.query.mockResolvedValue({ rows: [requestRow({
      attempt_verification: {
        commands: [...passing, {
          command: 'npm test',
          phase: 'verify',
          exitCode: 1,
          passed: false,
          output: 'boom',
        }],
      },
      previous_fix_verification: [],
      previous_diff_summary: null,
    })] });
    const service = new FixQueueService();

    const rows = await service.listQueue(7);

    expect(rows[0].previous_verification).toEqual([
      'verify: npm test (exit 1): boom',
    ]);
  });

  it('returns empty previous evidence when there is no previous attempt or run', async () => {
    pool.query.mockResolvedValue({ rows: [requestRow({
      attempt_verification: null,
      previous_fix_verification: [],
      previous_diff_summary: null,
    })] });
    const service = new FixQueueService();

    const rows = await service.listQueue(7);

    expect(rows[0].previous_verification).toEqual([]);
    expect(rows[0].previous_diff_summary).toBeNull();
  });

  it('validates the project and queue limit', async () => {
    const service = new FixQueueService();

    await expect(service.listQueue(0)).rejects.toThrow('projectId must be a positive integer');
    await expect(service.listQueue(7, { limit: 0 })).rejects.toThrow('limit must be between');
  });

  it('claims a due queued request and marks the ticket fixing', async () => {
    const claimed = requestRow({ state: 'claimed', claimed_by: RUNTIME_ID });
    const { client } = fakeClient({
      selected: [requestRow()],
      updated: claimed,
    });
    const service = new FixQueueService();

    const result = await service.claimWithClient(client, TICKET_ID, RUNTIME_ID, 120);

    expect(result).toEqual({ request: claimed, claimed: true, reclaimed: false });
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("review_state = 'fixing'"),
      [TICKET_ID]
    );
  });

  it('returns the existing claim for the same live owner', async () => {
    const row = requestRow({
      state: 'claimed',
      claimed_by: RUNTIME_ID,
      lease_live: true,
    });
    const { client } = fakeClient({ selected: [row] });
    const service = new FixQueueService();

    const result = await service.claimWithClient(client, TICKET_ID, RUNTIME_ID, 120);

    expect(result).toEqual({ request: row, claimed: false, reclaimed: false });
    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining('UPDATE ticket_fix_requests'),
      expect.anything()
    );
  });

  it('rejects a live lease owned by another runtime', async () => {
    const { client } = fakeClient({
      selected: [requestRow({
        state: 'claimed',
        claimed_by: 9,
        lease_live: true,
      })],
    });
    const service = new FixQueueService();

    await expect(service.claimWithClient(client, TICKET_ID, RUNTIME_ID, 120))
      .rejects.toThrow('claimed by another agent');
  });

  it('reclaims an expired lease and records an audit event', async () => {
    const expired = requestRow({
      state: 'claimed',
      claimed_by: 9,
      lease_live: false,
    });
    const reclaimed = requestRow({ state: 'claimed', claimed_by: RUNTIME_ID });
    const { client, audits } = fakeClient({ selected: [expired], updated: reclaimed });
    const service = new FixQueueService();

    const result = await service.claimWithClient(client, TICKET_ID, RUNTIME_ID, 120);

    expect(result).toEqual({ request: reclaimed, claimed: true, reclaimed: true });
    expect(audits).toHaveLength(1);
    expect(audits[0][2]).toBe(RUNTIME_ID);
    expect(JSON.parse(audits[0][3])).toEqual(expect.objectContaining({ previousOwner: 9 }));
  });

  it('rejects a queued request that is not due', async () => {
    const { client } = fakeClient({
      selected: [requestRow({ due: false })],
    });
    const service = new FixQueueService();

    await expect(service.claimWithClient(client, TICKET_ID, RUNTIME_ID, 120))
      .rejects.toThrow('not due yet');
  });

  it('rejects a claim when there is no active request', async () => {
    const { client } = fakeClient({ selected: [] });
    const service = new FixQueueService();

    await expect(service.claimWithClient(client, TICKET_ID, RUNTIME_ID, 120))
      .rejects.toThrow('No active fix request');
  });

  it('renews a live lease owned by the caller', async () => {
    const renewed = requestRow({
      state: 'claimed',
      claimed_by: RUNTIME_ID,
      lease_live: true,
    });
    const { client } = fakeClient({
      selected: [requestRow({ state: 'claimed', claimed_by: RUNTIME_ID, lease_live: true })],
      updated: renewed,
    });
    const service = new FixQueueService();

    const result = await service.renewWithClient(client, TICKET_ID, RUNTIME_ID, 120);

    expect(result).toEqual(renewed);
  });

  it('rejects renew for another owner, an expired lease or no claim', async () => {
    const service = new FixQueueService();

    const other = fakeClient({
      selected: [requestRow({ state: 'claimed', claimed_by: 9, lease_live: true })],
    });
    await expect(service.renewWithClient(other.client, TICKET_ID, RUNTIME_ID, 120))
      .rejects.toThrow('not owned by this agent');

    const expired = fakeClient({
      selected: [requestRow({ state: 'claimed', claimed_by: RUNTIME_ID, lease_live: false })],
    });
    await expect(service.renewWithClient(expired.client, TICKET_ID, RUNTIME_ID, 120))
      .rejects.toThrow('expired');

    const missing = fakeClient({ selected: [] });
    await expect(service.renewWithClient(missing.client, TICKET_ID, RUNTIME_ID, 120))
      .rejects.toThrow('No claimed fix request');
  });

  it('runs claim inside the transaction helper', async () => {
    const claimed = requestRow({ state: 'claimed', claimed_by: RUNTIME_ID });
    const { client } = fakeClient({ selected: [requestRow()], updated: claimed });
    transaction.mockImplementation(async (fn) => fn(client));
    const service = new FixQueueService();

    const result = await service.claim(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      leaseSeconds: 120,
    });

    expect(result.claimed).toBe(true);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

describe('FixQueueService.fail (fg-32d2b)', () => {
  const originalMax = process.env.FIX_MAX_ATTEMPTS;

  afterEach(() => {
    if (originalMax === undefined) delete process.env.FIX_MAX_ATTEMPTS;
    else process.env.FIX_MAX_ATTEMPTS = originalMax;
  });

  function failClient({ request = requestRow({
    state: 'fixing',
    claimed_by: RUNTIME_ID,
    attempts: 0,
    lease_live: true,
  }), ticket = { id: TICKET_ID, phase: 'in_progress', status: 'in_progress' },
    runs = [] } = {}) {
    const calls = [];
    const client = {
      query: jest.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes('FROM ticket_fix_requests')) {
          return { rows: request ? [request] : [] };
        }
        if (sql.includes('FROM harness_runs')) {
          return { rows: runs };
        }
        if (sql.includes('FROM tickets')) {
          return { rows: ticket ? [ticket] : [] };
        }
        if (sql.includes('FROM ticket_review_attempts')) {
          return { rows: [] };
        }
        if (sql.includes('FROM ticket_requirement_trace')) {
          return { rows: [] };
        }
        if (sql.includes('UPDATE ticket_fix_requests')) {
          return { rows: [{ ...request, ...(params && params.length ? {} : {}) }] };
        }
        if (sql.includes('UPDATE tickets') || sql.includes('INSERT INTO ticket_phases')) {
          return { rows: [] };
        }
        throw new Error(`unexpected SQL: ${sql}`);
      }),
    };
    return { client, calls };
  }

  function useClient(client) {
    transaction.mockImplementation(async (fn) => fn(client));
  }

  it('requeues with backoff below the attempt limit', async () => {
    const { client, calls } = failClient();
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'verification failed',
    });

    expect(result).toMatchObject({
      attempts: 1,
      requeued: true,
      escalated: false,
      backoffSeconds: 60,
    });
    const update = calls.find(call =>
      call.sql.includes('UPDATE ticket_fix_requests') && call.sql.includes("state = 'queued'"));
    expect(update.params.slice(0, 4)).toEqual([REQUEST_ID, 1, 60, 'verification failed']);
    const ticketUpdate = calls.find(call =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("changes_requested"));
    expect(ticketUpdate.params).toEqual([TICKET_ID]);
    expect(calls.some(call => call.sql.includes('INSERT INTO ticket_phases'))).toBe(false);
  });

  it('treats a stale attempt as already recorded without spending another attempt', async () => {
    const { client, calls } = failClient({ request: requestRow({
      state: 'claimed',
      claimed_by: RUNTIME_ID,
      attempts: 1,
      lease_live: true,
    }) });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'lost response',
      attempt: 1,
    });

    expect(result).toMatchObject({
      attempts: 1,
      requeued: false,
      escalated: false,
      alreadyRecorded: true,
      reason: 'stale_attempt',
    });
    expect(calls.some(call => call.sql.includes('UPDATE ticket_fix_requests'))).toBe(false);
  });

  it('keeps a queued lost-response retry idempotent', async () => {
    const { client, calls } = failClient({ request: requestRow({
      state: 'queued',
      claimed_by: null,
      attempts: 1,
      lease_live: false,
    }) });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'lost response',
      attempt: 1,
    });

    expect(result).toMatchObject({
      attempts: 1,
      requeued: false,
      escalated: false,
      alreadyRecorded: true,
      reason: 'stale_attempt',
    });
    expect(calls.some(call => call.sql.includes('UPDATE ticket_fix_requests'))).toBe(false);
  });

  it("rejects another runtime's claim before treating the attempt as stale", async () => {
    const { client } = failClient({ request: requestRow({
      state: 'claimed',
      claimed_by: 99,
      attempts: 1,
      lease_live: true,
    }) });
    useClient(client);
    const service = new FixQueueService();

    await expect(service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'lost response',
      attempt: 1,
    })).rejects.toThrow('not owned by this runtime');
  });

  it('rejects an attempt ahead of the recorded count', async () => {
    const { client } = failClient({ request: requestRow({
      state: 'claimed',
      claimed_by: RUNTIME_ID,
      attempts: 1,
      lease_live: true,
    }) });
    useClient(client);
    const service = new FixQueueService();

    await expect(service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'future attempt',
      attempt: 3,
    })).rejects.toThrow('attempt is ahead of the recorded attempts');
  });

  it('records the attempt that matches the current claim', async () => {
    const { client } = failClient({ request: requestRow({
      state: 'claimed',
      claimed_by: RUNTIME_ID,
      attempts: 1,
      lease_live: true,
    }) });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'verification failed',
      attempt: 2,
    });

    expect(result).toMatchObject({
      attempts: 2,
      requeued: true,
      escalated: false,
      backoffSeconds: 120,
    });
  });

  it('validates the optional attempt', async () => {
    transaction.mockClear();
    const service = new FixQueueService();

    await expect(service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      attempt: 0,
    })).rejects.toThrow('attempt must be a positive integer');
    await expect(service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      attempt: 1.5,
    })).rejects.toThrow('attempt must be a positive integer');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('doubles the backoff and caps it at an hour', async () => {
    const service = new FixQueueService();

    const second = failClient({ request: requestRow({
      state: 'fixing', claimed_by: RUNTIME_ID, attempts: 1, lease_live: true,
    }) });
    useClient(second.client);
    const secondResult = await service.fail(TICKET_ID, { runtimeId: RUNTIME_ID });
    expect(secondResult.backoffSeconds).toBe(120);

    const nearCap = failClient({ request: requestRow({
      state: 'fixing', claimed_by: RUNTIME_ID, attempts: 8, lease_live: true,
    }) });
    useClient(nearCap.client);
    process.env.FIX_MAX_ATTEMPTS = '10';
    const capped = await service.fail(TICKET_ID, { runtimeId: RUNTIME_ID });
    expect(capped.backoffSeconds).toBe(3600);
  });

  it('escalates in_progress -> review -> human_approval at the limit', async () => {
    const { client, calls } = failClient({
      request: requestRow({
        state: 'fixing', claimed_by: RUNTIME_ID, attempts: 2, lease_live: true,
      }),
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'third failure',
    });

    expect(result).toMatchObject({ attempts: 3, requeued: false, escalated: true });
    expect(calls.some(call =>
      call.sql.includes('UPDATE ticket_fix_requests') && call.sql.includes("state = 'failed'")))
      .toBe(true);
    expect(calls.some(call =>
      call.sql.includes('UPDATE ticket_fix_requests') && call.sql.includes("state = 'escalated'")))
      .toBe(true);
    const history = calls.filter(call => call.sql.includes('INSERT INTO ticket_phases'));
    expect(history.map(call => [call.params[1], call.params[2]])).toEqual([
      ['in_progress', 'review'],
      ['review', 'human_approval'],
    ]);
    expect(JSON.parse(history[0].params[5])).toMatchObject({
      reason: 'fix_attempts_exhausted',
      attempts: 3,
    });
    expect(calls.some(call =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'")))
      .toBe(true);
  });

  it('escalates a moved remote immediately instead of spending attempts', async () => {
    const { client, calls } = failClient({
      request: requestRow({
        state: 'fixing', claimed_by: RUNTIME_ID, attempts: 0, lease_live: true,
      }),
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'fix run failed: remote_head_moved: feat/x is at abc',
    });

    expect(result).toMatchObject({
      attempts: 1,
      requeued: false,
      escalated: true,
      noProgress: 'remote_head_moved',
    });
    expect(calls.some(call =>
      call.sql.includes('UPDATE ticket_fix_requests') && call.sql.includes("state = 'queued'")))
      .toBe(false);
    const history = calls.filter(call => call.sql.includes('INSERT INTO ticket_phases'));
    expect(JSON.parse(history[0].params[5])).toMatchObject({
      reason: 'no_progress',
      kind: 'remote_head_moved',
      attempts: 1,
    });
  });

  it('escalates an empty diff as no new commit', async () => {
    const { client } = failClient({
      request: requestRow({
        state: 'fixing', claimed_by: RUNTIME_ID, attempts: 0, lease_live: true,
      }),
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'fix run failed: Nothing to publish: the workspace has no changes',
    });

    expect(result).toMatchObject({
      attempts: 1,
      requeued: false,
      escalated: true,
      noProgress: 'no_new_commit',
    });
  });

  it('escalates the same verification failure twice', async () => {
    const reason = 'fix run failed: verification failed: command npm test '
      + 'exited 1 digest=0123456789abcdef';
    const { client, calls } = failClient({
      request: requestRow({
        state: 'fixing',
        claimed_by: RUNTIME_ID,
        attempts: 1,
        lease_live: true,
        last_error: reason,
      }),
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: reason,
    });

    expect(result).toMatchObject({
      attempts: 2,
      requeued: false,
      escalated: true,
      noProgress: 'verification_unchanged',
    });
    const history = calls.filter(call => call.sql.includes('INSERT INTO ticket_phases'));
    expect(JSON.parse(history[0].params[5])).toMatchObject({
      reason: 'no_progress',
      kind: 'verification_unchanged',
      attempts: 2,
    });
  });

  it('falls back to the previous failed run fingerprint when the fail call was lost', async () => {
    const reason = 'fix run failed: verification failed: command npm test '
      + 'exited 1 digest=0123456789abcdef';
    const claimedAt = '2026-11-30T10:00:00Z';
    const { client, calls } = failClient({
      request: requestRow({
        state: 'claimed',
        claimed_by: RUNTIME_ID,
        attempts: 0,
        lease_live: true,
        last_error: null,
        updated_at: claimedAt,
      }),
      runs: [{ attempt: 1, error: reason }],
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: reason,
    });

    expect(result).toMatchObject({
      attempts: 1,
      requeued: false,
      escalated: true,
      noProgress: 'verification_unchanged',
    });
    const runQuery = calls.find(call => call.sql.includes('FROM harness_runs'));
    expect(runQuery.params).toEqual([TICKET_ID, REQUEST_ID, claimedAt]);
  });

  it('prefers a newer recorded error over an older failed run', async () => {
    process.env.FIX_MAX_ATTEMPTS = '5';
    const previous = 'fix run failed: verification failed: command npm test '
      + 'exited 1 digest=aaaaaaaaaaaaaaaa';
    const current = 'fix run failed: verification failed: command npm test '
      + 'exited 1 digest=bbbbbbbbbbbbbbbb';
    const { client } = failClient({
      request: requestRow({
        state: 'fixing',
        claimed_by: RUNTIME_ID,
        attempts: 2,
        lease_live: true,
        last_error: current,
        updated_at: '2026-11-30T10:00:00Z',
      }),
      // Attempt 1's run is older than attempt 2's recorded failure.
      runs: [{ attempt: 1, error: previous }],
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: current,
    });

    expect(result).toMatchObject({
      attempts: 3,
      requeued: false,
      escalated: true,
      noProgress: 'verification_unchanged',
    });
  });

  it('requeues when the verification failure changed', async () => {
    const { client } = failClient({
      request: requestRow({
        state: 'fixing',
        claimed_by: RUNTIME_ID,
        attempts: 1,
        lease_live: true,
        last_error: 'fix run failed: verification failed: command npm test '
          + 'exited 1 digest=aaaaaaaaaaaaaaaa',
      }),
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      requestId: REQUEST_ID,
      error: 'fix run failed: verification failed: command npm test '
        + 'exited 1 digest=bbbbbbbbbbbbbbbb',
    });

    expect(result).toMatchObject({
      attempts: 2,
      requeued: true,
      escalated: false,
      backoffSeconds: 120,
    });
  });

  it('terminates without a phase change when the ticket is already human_approval', async () => {
    const { client, calls } = failClient({
      request: requestRow({
        state: 'fixing', claimed_by: RUNTIME_ID, attempts: 2, lease_live: true,
      }),
      ticket: { id: TICKET_ID, phase: 'human_approval', status: 'review' },
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, { runtimeId: RUNTIME_ID });

    expect(result).toMatchObject({
      failed: true, requeued: false, escalated: false,
      reason: 'ticket_not_in_progress',
    });
    expect(calls.some(call => call.sql.includes('INSERT INTO ticket_phases'))).toBe(false);
    expect(calls.some(call => call.sql.includes('UPDATE tickets'))).toBe(false);
  });

  it('refuses another runtime and an expired claim', async () => {
    const other = failClient({
      request: requestRow({
        state: 'fixing', claimed_by: 99, attempts: 0, lease_live: true,
      }),
    });
    useClient(other.client);
    const service = new FixQueueService();
    await expect(service.fail(TICKET_ID, { runtimeId: RUNTIME_ID }))
      .rejects.toThrow('not owned by this runtime');

    const expired = failClient({
      request: requestRow({
        state: 'fixing', claimed_by: RUNTIME_ID, attempts: 0, lease_live: false,
      }),
    });
    useClient(expired.client);
    await expect(service.fail(TICKET_ID, { runtimeId: RUNTIME_ID }))
      .rejects.toThrow('Fix lease has expired');
    expect(expired.calls.some(call => call.sql.includes('UPDATE ticket_fix_requests')))
      .toBe(false);
  });

  it('terminates the request when the ticket left execution', async () => {
    const { client, calls } = failClient({
      request: requestRow({
        state: 'fixing', claimed_by: RUNTIME_ID, attempts: 1, lease_live: true,
      }),
      ticket: { id: TICKET_ID, phase: 'review', status: 'review' },
    });
    useClient(client);
    const service = new FixQueueService();

    const result = await service.fail(TICKET_ID, { runtimeId: RUNTIME_ID });

    expect(result).toMatchObject({
      attempts: 2,
      requeued: false,
      escalated: false,
      failed: true,
      reason: 'ticket_not_in_progress',
    });
    const update = calls.find(call => call.sql.includes('UPDATE ticket_fix_requests'));
    expect(update.sql).toContain("state = 'failed'");
    expect(calls.some(call =>
      call.sql.includes('UPDATE tickets') || call.sql.includes('INSERT INTO ticket_phases')))
      .toBe(false);
  });

  it('reports a missing request and validates the env/body', async () => {
    const missing = failClient({ request: null });
    useClient(missing.client);
    const service = new FixQueueService();
    await expect(service.fail(TICKET_ID, { runtimeId: RUNTIME_ID }))
      .rejects.toThrow('No fix request to fail');

    process.env.FIX_MAX_ATTEMPTS = '0';
    await expect(service.fail(TICKET_ID, { runtimeId: RUNTIME_ID }))
      .rejects.toThrow('FIX_MAX_ATTEMPTS');

    delete process.env.FIX_MAX_ATTEMPTS;
    await expect(service.fail(TICKET_ID, { runtimeId: RUNTIME_ID, requestId: 'req-1' }))
      .rejects.toThrow('requestId must be a UUID');
    await expect(service.fail(TICKET_ID, { runtimeId: RUNTIME_ID, error: 'x'.repeat(8193) }))
      .rejects.toThrow('error exceeds');
  });
});
