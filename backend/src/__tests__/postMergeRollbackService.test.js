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

function fakeDb({
  incident = incidentRow(),
  claimDenied = false,
  reconcileDenied = false,
} = {}) {
  const state = {
    incident: incident ? { ...incident } : null,
    claimDenied,
    reconcileDenied,
    ticketState: null,
  };
  const query = jest.fn(async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT i.* FROM merge_incidents i')) {
      return { rows: state.incident ? [{ ...state.incident }] : [] };
    }
    if (text.startsWith('SELECT * FROM merge_incidents')) {
      const eligible = state.incident
        && state.incident.status === 'rollback_requested'
        && state.incident.rollback_url;
      return { rows: eligible ? [{ ...state.incident }] : [] };
    }
    if (text.includes("SET status = 'rolled_back'")) {
      if (state.reconcileDenied
          || state.incident.status !== 'rollback_requested') {
        return { rows: [] };
      }
      state.incident.status = 'rolled_back';
      state.incident.rolled_back_at = new Date().toISOString();
      state.incident.closed_at = new Date().toISOString();
      state.incident.rollback_error = null;
      return { rows: [{ ...state.incident }] };
    }
    if (text.includes("SET status = 'open', rollback_url = NULL")) {
      state.incident.status = 'open';
      state.incident.rollback_url = null;
      state.incident.rollback_commit_sha = null;
      state.incident.rollback_requested_at = null;
      state.incident.rollback_error = params[1];
      return { rows: [{ ...state.incident }] };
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
    if (text.startsWith('UPDATE autonomy_decisions')) {
      state.autonomyLink = params;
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
  metrics = {},
  notifications = {},
  phase = {},
} = {}) {
  return new PostMergeRollbackService({
    db,
    git: {
      getReviewRequestByNumber: jest.fn().mockResolvedValue(null),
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
    metrics: {
      recordRollback: jest.fn(),
      ...metrics,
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
    expect(service.metrics.recordRollback).toHaveBeenCalledWith({
      outcome: 'requested',
      provider: 'github',
    });
    expect(service.notifications.createForMergeRollback)
      .toHaveBeenCalledTimes(1);
    expect(state.ticketState).toBe('reverted');
  });

  it('links the rollback incident to the autonomy decision', async () => {
    const { db, state } = fakeDb();
    const service = fakeService({ db });

    await service.rollback(PROJECT_ID, TICKET_ID, {
      incidentId: INCIDENT_ID,
      expectedMergeCommitSha: MERGE_SHA,
      actorId: '7',
    });

    expect(state.autonomyLink).toEqual([QUEUE_ID, INCIDENT_ID]);
    expect(service.notifications.createForMergeRollback)
      .toHaveBeenCalledWith(expect.objectContaining({ id: INCIDENT_ID }), expect.anything());
  });

  it('NFR1 still reports the rollback when the audit append fails', async () => {
    const { db } = fakeDb();
    const service = fakeService({
      db,
      audit: {
        recordRollback: jest.fn().mockRejectedValue(new Error('event store down')),
      },
    });

    const result = await service.rollback(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      rollbackRequested: true,
      auditRecorded: false,
    });
    expect(result.rollback.url).toBe('https://github.com/acme/gtd/pull/9');
    expect(result.warning).toContain('rollback audit failed');
    expect(service.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Rollback audit failed'));
  });

  it('NFR1 keeps the rollback when the metrics append fails', async () => {
    const { db } = fakeDb();
    const service = fakeService({
      db,
      metrics: {
        recordRollback: jest.fn(() => {
          throw new Error('metrics down');
        }),
      },
    });

    const result = await service.rollback(PROJECT_ID, TICKET_ID);

    expect(result.rollbackRequested).toBe(true);
    expect(service.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Rollback metric failed'));
  });

  it('reports an already-completed incident', async () => {
    const { db } = fakeDb({ incident: incidentRow({ status: 'rolled_back' }) });
    const service = fakeService({ db });

    const result = await service.rollback(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      rollbackRequested: true,
      alreadyCompleted: true,
    });
    expect(service.metrics.recordRollback).toHaveBeenCalledWith({
      outcome: 'already_completed',
      provider: 'github',
    });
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
    expect(service.metrics.recordRollback).toHaveBeenCalledWith({
      outcome: 'already_requested',
      provider: 'github',
    });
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
    expect(service.metrics.recordRollback).toHaveBeenCalledWith({
      outcome: 'in_progress',
      provider: 'github',
    });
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
    expect(service.metrics.recordRollback).toHaveBeenCalledWith({
      outcome: 'failed',
      provider: 'github',
    });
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

describe('PostMergeRollbackService reconcile (fg-67)', () => {
  const pendingIncident = (overrides = {}) => incidentRow({
    status: 'rollback_requested',
    rollback_url: 'https://github.com/acme/gtd/pull/9',
    rollback_commit_sha: REVERT_SHA,
    rollback_requested_at: '2026-12-02T00:00:00Z',
    ...overrides,
  });

  const mergedRevert = {
    number: 9,
    state: 'merged',
    merged: true,
    url: 'https://github.com/acme/gtd/pull/9',
    branch: 'revert-9-feat-ticket',
    headSha: 'e'.repeat(40),
  };

  it('completes the incident when the revert merged', async () => {
    const { db, state } = fakeDb({ incident: pendingIncident() });
    const service = fakeService({
      db,
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedRevert),
      },
    });

    const result = await service.reconcile();

    expect(result).toMatchObject({
      processed: 1,
      completed: 1,
      reopened: 0,
      errors: 0,
    });
    expect(service.git.getReviewRequestByNumber).toHaveBeenCalledWith(
      PROJECT_ID, 9, { provider: 'github' });
    expect(state.incident.status).toBe('rolled_back');
    expect(state.incident.rolled_back_at).toBeTruthy();
    expect(state.incident.closed_at).toBeTruthy();
    expect(state.incident.rollback_error).toBeNull();
    expect(service.audit.recordRollback).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: `rollback-complete:${INCIDENT_ID}`,
        afterSha: REVERT_SHA,
        reason: expect.stringContaining('merged'),
      }));
    expect(service.metrics.recordRollback).toHaveBeenCalledWith({
      outcome: 'completed',
      provider: 'github',
    });
  });

  it('reopens the incident when the revert closed without merging', async () => {
    const { db, state } = fakeDb({ incident: pendingIncident() });
    const service = fakeService({
      db,
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue({
          ...mergedRevert,
          state: 'closed',
          merged: false,
        }),
      },
    });

    const result = await service.reconcile();

    expect(result).toMatchObject({
      processed: 1,
      completed: 0,
      reopened: 1,
      errors: 0,
    });
    expect(state.incident.status).toBe('open');
    expect(state.incident.rollback_url).toBeNull();
    expect(state.incident.rollback_commit_sha).toBeNull();
    expect(state.incident.rollback_requested_at).toBeNull();
    expect(state.incident.rollback_error).toContain('closed without merging');
    expect(service.audit.recordRollback).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: expect.stringContaining(`rollback-reopen:${INCIDENT_ID}:`),
      }));
    expect(service.metrics.recordRollback).toHaveBeenCalledWith({
      outcome: 'reopened',
      provider: 'github',
    });
  });

  it('leaves an open revert untouched', async () => {
    const { db, state } = fakeDb({ incident: pendingIncident() });
    const service = fakeService({
      db,
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue({
          ...mergedRevert,
          state: 'open',
          merged: false,
        }),
      },
    });

    const result = await service.reconcile();

    expect(result).toMatchObject({
      processed: 1,
      completed: 0,
      reopened: 0,
      errors: 0,
    });
    expect(state.incident.status).toBe('rollback_requested');
    expect(state.incident.rollback_url).toBe(
      'https://github.com/acme/gtd/pull/9');
    expect(service.audit.recordRollback).not.toHaveBeenCalled();
  });

  it('keeps the incident when the provider read fails', async () => {
    const { db, state } = fakeDb({ incident: pendingIncident() });
    const service = fakeService({
      db,
      git: {
        getReviewRequestByNumber: jest.fn().mockRejectedValue(
          new Error('provider unavailable')),
      },
    });

    const result = await service.reconcile();

    expect(result).toMatchObject({ processed: 1, completed: 0, errors: 1 });
    expect(state.incident.status).toBe('rollback_requested');
    expect(state.incident.rollback_url).toBe(
      'https://github.com/acme/gtd/pull/9');
    expect(service.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('provider unavailable'));
  });

  it('skips a malformed revert URL', async () => {
    const { db } = fakeDb({
      incident: pendingIncident({
        rollback_url: 'https://example.test/merge_requests/nine',
      }),
    });
    const service = fakeService({ db });

    const result = await service.reconcile();

    expect(result).toMatchObject({ processed: 1, completed: 0, errors: 1 });
    expect(service.git.getReviewRequestByNumber).not.toHaveBeenCalled();
  });

  it('ignores an incident another sweep already completed', async () => {
    const { db } = fakeDb({
      incident: pendingIncident(),
      reconcileDenied: true,
    });
    const service = fakeService({
      db,
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedRevert),
      },
    });

    const result = await service.reconcile();

    expect(result).toMatchObject({ processed: 1, completed: 0 });
    expect(service.audit.recordRollback).not.toHaveBeenCalled();
  });

  it('ignores incidents that are not rollback_requested', async () => {
    const { db } = fakeDb({
      incident: pendingIncident({ status: 'closed' }),
    });
    const service = fakeService({ db });

    const result = await service.reconcile();

    expect(result).toMatchObject({ processed: 0, completed: 0, reopened: 0 });
    expect(service.git.getReviewRequestByNumber).not.toHaveBeenCalled();
  });
});
