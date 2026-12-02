const {
  PostMergeRollbackService,
} = require('../services/PostMergeRollbackService');
const {
  NotFoundError,
  ConflictError,
} = require('../errors/HttpError');

const PROJECT_ID = 1;
const TICKET_ID = 42;
const INCIDENT_ID = '11111111-1111-4111-8111-111111111111';
const QUEUE_ID = '22222222-2222-4222-8222-222222222222';
const MERGE_SHA = 'c'.repeat(40);
const REVERT_SHA = 'd'.repeat(40);

function incidentRow(overrides = {}) {
  return {
    id: INCIDENT_ID,
    project_id: PROJECT_ID,
    ticket_id: TICKET_ID,
    merge_queue_id: QUEUE_ID,
    verification_id: 'v1',
    provider: 'github',
    merge_commit_sha: MERGE_SHA,
    status: 'open',
    reason: 'VERIFY_FAILED: post-merge verification failed',
    severity: 'high',
    checks: null,
    rollback_url: null,
    rollback_commit_sha: null,
    rollback_requested_at: null,
    rolled_back_at: null,
    rollback_error: null,
    notified_at: null,
    opened_at: '2026-12-02T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
    closed_at: null,
    ...overrides,
  };
}

function fakeDb({ incident = incidentRow(), claimDenied = false } = {}) {
  const state = {
    incident: incident ? { ...incident } : null,
    claimDenied,
    ticketState: null,
  };
  const query = jest.fn(async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT i.* FROM merge_incidents i')) {
      return { rows: state.incident ? [{ ...state.incident }] : [] };
    }
    if (text.includes("SET status = 'rollback_requested', rollback_requested_at")) {
      if (state.claimDenied) return { rows: [] };
      state.incident.status = 'rollback_requested';
      state.incident.rollback_requested_at = new Date().toISOString();
      state.incident.rollback_error = null;
      return { rows: [{ ...state.incident }] };
    }
    if (text.includes("SET status = 'rollback_requested', rollback_url")) {
      state.incident.rollback_url = params[1];
      state.incident.rollback_commit_sha = params[2];
      return { rows: [{ ...state.incident }] };
    }
    if (text.startsWith("UPDATE merge_incidents SET status = 'open'")) {
      state.incident.status = 'open';
      state.incident.rollback_error = params[1];
      return { rows: [{ ...state.incident }] };
    }
    if (text.startsWith('UPDATE tickets SET pr_state')) {
      state.ticketState = 'reverted';
      return { rows: [] };
    }
    throw new Error(`unexpected SQL: ${text.slice(0, 80)}`);
  });
  return { state, db: { pool: { query } } };
}

function fakeService({
  db = fakeDb().db,
  git = {},
  audit = {},
  notifications = {},
  phase = {},
} = {}) {
  return new PostMergeRollbackService({
    db,
    git: {
      revertReview: jest.fn().mockResolvedValue({
        reverted: true,
        url: 'https://github.com/acme/gtd/pull/9',
        number: 9,
        mergeCommitSha: MERGE_SHA,
        revertCommitSha: REVERT_SHA,
        state: 'OPEN',
      }),
      ...git,
    },
    audit: {
      recordRollback: jest.fn().mockResolvedValue({}),
      ...audit,
    },
    notifications: {
      createForMergeRollback: jest.fn().mockResolvedValue([]),
      ...notifications,
    },
    phase: {
      transition: jest.fn().mockResolvedValue({ toPhase: 'in_progress' }),
      ...phase,
    },
    log: { warn: jest.fn() },
  });
}

describe('PostMergeRollbackService (fg-36d2)', () => {
  it('opens a revert, reopens the ticket, audits and notifies', async () => {
    const { db, state } = fakeDb();
    const service = fakeService({ db });

    const result = await service.rollback(PROJECT_ID, TICKET_ID, {
      incidentId: INCIDENT_ID,
      expectedMergeCommitSha: MERGE_SHA,
      actorId: '7',
    });

    expect(result).toMatchObject({
      rollbackRequested: true,
      rollback: {
        url: 'https://github.com/acme/gtd/pull/9',
        number: 9,
      },
      ticketPhase: 'in_progress',
      auditRecorded: true,
      warning: null,
    });
    expect(result.incident).toMatchObject({
      status: 'rollback_requested',
      rollbackUrl: 'https://github.com/acme/gtd/pull/9',
      rollbackCommitSha: REVERT_SHA,
    });
    expect(service.git.revertReview).toHaveBeenCalledWith(
      PROJECT_ID, TICKET_ID, {
        provider: 'github',
        expectedMergeCommitSha: MERGE_SHA,
      });
    expect(service.phase.transition).toHaveBeenCalledWith(
      TICKET_ID, 'in_progress', 'human', '7', expect.objectContaining({
        reason: 'merge_rollback',
        incidentId: INCIDENT_ID,
      }));
    expect(service.audit.recordRollback).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: `rollback:${INCIDENT_ID}`,
        beforeSha: MERGE_SHA,
      }));
    expect(service.notifications.createForMergeRollback)
      .toHaveBeenCalledTimes(1);
    expect(state.ticketState).toBe('reverted');
  });

  it('is idempotent once the rollback URL is recorded', async () => {
    const { db } = fakeDb({
      incident: incidentRow({
        status: 'rollback_requested',
        rollback_url: 'https://github.com/acme/gtd/pull/9',
        rollback_requested_at: new Date().toISOString(),
      }),
    });
    const service = fakeService({ db });

    const result = await service.rollback(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      rollbackRequested: true,
      alreadyRequested: true,
    });
    expect(service.git.revertReview).not.toHaveBeenCalled();
  });

  it('returns in progress when another request owns a fresh claim', async () => {
    const { db } = fakeDb({ claimDenied: true });
    const service = fakeService({ db });

    const result = await service.rollback(PROJECT_ID, TICKET_ID, {
      incidentId: INCIDENT_ID,
    });

    expect(result).toMatchObject({
      rollbackRequested: true,
      inProgress: true,
    });
    expect(service.git.revertReview).not.toHaveBeenCalled();
  });

  it('restores the incident to open when the provider refuses', async () => {
    const { db, state } = fakeDb();
    const service = fakeService({
      db,
      git: {
        revertReview: jest.fn().mockRejectedValue(
          new ConflictError('GitLab could not revert the merge: conflict')),
      },
    });

    await expect(service.rollback(PROJECT_ID, TICKET_ID))
      .rejects.toBeInstanceOf(ConflictError);

    expect(state.incident.status).toBe('open');
    expect(state.incident.rollback_error).toContain('conflict');
    expect(service.phase.transition).not.toHaveBeenCalled();
    expect(service.audit.recordRollback).not.toHaveBeenCalled();
  });

  it('refuses a provider without revert support and restores the incident', async () => {
    const { db, state } = fakeDb({
      incident: incidentRow({ provider: 'forgejo' }),
    });
    const service = fakeService({ db });

    await expect(service.rollback(PROJECT_ID, TICKET_ID))
      .rejects.toMatchObject({
        code: 'CONFLICT',
        details: { reason: 'revert_unsupported' },
      });

    expect(state.incident.status).toBe('open');
    expect(service.git.revertReview).not.toHaveBeenCalled();
  });

  it('refuses a moved merge commit before claiming', async () => {
    const { db } = fakeDb();
    const service = fakeService({ db });

    await expect(service.rollback(PROJECT_ID, TICKET_ID, {
      expectedMergeCommitSha: 'e'.repeat(40),
    })).rejects.toBeInstanceOf(ConflictError);
    expect(service.git.revertReview).not.toHaveBeenCalled();
  });

  it('keeps the rollback when the ticket cannot reopen', async () => {
    const { db } = fakeDb();
    const service = fakeService({
      db,
      phase: {
        transition: jest.fn().mockRejectedValue(
          new Error('dependencies are not done')),
      },
    });

    const result = await service.rollback(PROJECT_ID, TICKET_ID);

    expect(result.rollbackRequested).toBe(true);
    expect(result.ticketPhase).toBeNull();
    expect(result.warning).toContain('could not reopen');
    expect(service.audit.recordRollback).toHaveBeenCalled();
  });

  it('reports a missing incident', async () => {
    const { db } = fakeDb({ incident: null });
    const service = fakeService({ db });

    await expect(service.rollback(PROJECT_ID, TICKET_ID))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses a closed incident without an incidentId', async () => {
    const { db } = fakeDb({ incident: incidentRow({ status: 'closed' }) });
    const service = fakeService({ db });

    await expect(service.rollback(PROJECT_ID, TICKET_ID))
      .rejects.toBeInstanceOf(ConflictError);
    expect(service.git.revertReview).not.toHaveBeenCalled();
  });

  it('refuses a closed incident', async () => {
    const { db } = fakeDb({ incident: incidentRow({ status: 'closed' }) });
    const service = fakeService({ db });

    await expect(service.rollback(PROJECT_ID, TICKET_ID))
      .rejects.toBeInstanceOf(ConflictError);
  });
});
