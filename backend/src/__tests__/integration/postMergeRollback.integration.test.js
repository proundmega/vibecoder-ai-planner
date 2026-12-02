const {
  PostMergeRollbackService,
} = require('../../services/PostMergeRollbackService');
const PhaseService = require('../../services/PhaseService');

const HEAD = 'a'.repeat(40);
const MERGE_SHA = 'c'.repeat(40);

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Merge Rollback Test', 'project_admin') RETURNING id`,
    [`merge-rollback-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING *`,
    [`Merge Rollback ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, pr_url, reviewed_sha)
     VALUES ($1, 'Rollback ticket', 'Revert it', 'done', 'done',
             'https://github.com/acme/gtd/pull/7', $2)
     RETURNING id`,
    [project.rows[0].id, HEAD]
  );
  const queue = await global.db.query(
    `INSERT INTO merge_queue
       (project_id, ticket_id, pr_number, provider, head_sha, base_branch,
        merge_method, status, merge_commit_sha, merged_at)
     VALUES ($1, $2, 7, 'github', $3, 'main', 'squash', 'merged', $4, NOW())
     RETURNING *`,
    [project.rows[0].id, ticket.rows[0].id, HEAD, MERGE_SHA]
  );
  const verification = await global.db.query(
    `INSERT INTO merge_verifications
       (merge_queue_id, project_id, ticket_id, provider, merge_commit_sha,
        base_branch, status, required_checks, checks, deadline_at, verified_at)
     VALUES ($1, $2, $3, 'github', $4, 'main', 'failed', '[]'::jsonb,
             '{"state":"failure"}'::jsonb, NOW(), NOW())
     RETURNING *`,
    [queue.rows[0].id, project.rows[0].id, ticket.rows[0].id, MERGE_SHA]
  );
  const incident = await global.db.query(
    `INSERT INTO merge_incidents
       (project_id, ticket_id, merge_queue_id, verification_id, provider,
        merge_commit_sha, status, reason, severity, checks)
     VALUES ($1, $2, $3, $4, 'github', $5, 'open',
             'VERIFY_FAILED: post-merge verification failed', 'high',
             '{"state":"failure"}'::jsonb)
     RETURNING *`,
    [
      project.rows[0].id,
      ticket.rows[0].id,
      queue.rows[0].id,
      verification.rows[0].id,
      MERGE_SHA,
    ]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
    queueId: queue.rows[0].id,
    incidentId: incident.rows[0].id,
  };
}

function serviceWith({ git, phase } = {}) {
  const notifications = {
    createForMergeRollback: jest.fn().mockResolvedValue([]),
  };
  const audit = { recordRollback: jest.fn().mockResolvedValue({}) };
  return {
    service: new PostMergeRollbackService({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue(null),
        revertReview: jest.fn().mockResolvedValue({
          reverted: true,
          url: 'https://github.com/acme/gtd/pull/9',
          number: 9,
          mergeCommitSha: MERGE_SHA,
          revertCommitSha: 'd'.repeat(40),
          state: 'OPEN',
          branch: 'vibecode/revert-7-ccccccc',
        }),
        ...git,
      },
      audit,
      notifications,
      phase: phase || {
        transition: jest.fn().mockResolvedValue({ toPhase: 'in_progress' }),
      },
      log: { warn: jest.fn() },
    }),
    audit,
    notifications,
  };
}

describe('PostMergeRollbackService integration (fg-36d2)', () => {
  let fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  });

  async function markRollbackRequested({
    url = 'https://github.com/acme/gtd/pull/9',
  } = {}) {
    await global.db.query(
      `UPDATE merge_incidents
          SET status = 'rollback_requested',
              rollback_url = $2,
              rollback_commit_sha = $3,
              rollback_requested_at = NOW() - INTERVAL '10 minutes'
        WHERE id = $1`,
      [fixture.incidentId, url, 'd'.repeat(40)]
    );
  }

  function mergedRevert(overrides = {}) {
    return {
      number: 9,
      state: 'merged',
      merged: true,
      url: 'https://github.com/acme/gtd/pull/9',
      branch: 'revert-7-feat-ticket',
      headSha: 'e'.repeat(40),
      ...overrides,
    };
  }

  afterEach(async () => {
    await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
  });

  it('records the revert, reopens the ticket and notifies once', async () => {
    const { service, audit, notifications } = serviceWith();

    const result = await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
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
    expect(notifications.createForMergeRollback).toHaveBeenCalledTimes(1);
    expect(audit.recordRollback).toHaveBeenCalledWith(
      expect.objectContaining({
        beforeSha: MERGE_SHA,
        dedupeKey: `rollback:${fixture.incidentId}`,
      }));

    const incident = await global.db.query(
      'SELECT * FROM merge_incidents WHERE id = $1', [fixture.incidentId]);
    expect(incident.rows[0].status).toBe('rollback_requested');
    expect(incident.rows[0].rollback_url)
      .toBe('https://github.com/acme/gtd/pull/9');
    expect(incident.rows[0].rollback_commit_sha).toBe('d'.repeat(40));
    expect(incident.rows[0].rollback_requested_at).not.toBeNull();
    expect(incident.rows[0].rollback_error).toBeNull();

    const ticket = await global.db.query(
      'SELECT pr_state FROM tickets WHERE id = $1', [fixture.ticketId]);
    expect(ticket.rows[0].pr_state).toBe('reverted');
  });

  it('is idempotent once the rollback URL exists', async () => {
    const { service } = serviceWith();
    await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    });

    const replay = await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    });

    expect(replay).toMatchObject({
      rollbackRequested: true,
      alreadyRequested: true,
    });
    expect(service.git.revertReview).toHaveBeenCalledTimes(1);
  });

  it('refuses a closed incident without an incidentId', async () => {
    await global.db.query(
      `UPDATE merge_incidents
          SET status = 'closed', closed_at = NOW()
        WHERE id = $1`,
      [fixture.incidentId]
    );
    const { service } = serviceWith();

    await expect(service.rollback(fixture.projectId, fixture.ticketId))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(service.git.revertReview).not.toHaveBeenCalled();
  });

  it('restores the incident to open when the provider fails', async () => {
    const { service } = serviceWith({
      git: {
        revertReview: jest.fn().mockRejectedValue(
          Object.assign(new Error('revert conflict'), { statusCode: 409 })),
      },
    });

    await expect(service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    })).rejects.toThrow('revert conflict');

    const incident = await global.db.query(
      'SELECT * FROM merge_incidents WHERE id = $1', [fixture.incidentId]);
    expect(incident.rows[0].status).toBe('open');
    expect(incident.rows[0].rollback_error).toContain('revert conflict');
  });

  it('retries a stale rollback claim', async () => {
    await global.db.query(
      `UPDATE merge_incidents
          SET status = 'rollback_requested',
              rollback_requested_at = NOW() - INTERVAL '1 hour'
        WHERE id = $1`,
      [fixture.incidentId]
    );
    const { service } = serviceWith();

    const result = await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    });

    expect(result.rollback).toMatchObject({ number: 9 });
    expect(service.git.revertReview).toHaveBeenCalledTimes(1);
  });

  it('reopens the ticket through the real phase service', async () => {
    const service = new PostMergeRollbackService({
      git: {
        revertReview: jest.fn().mockResolvedValue({
          reverted: true,
          url: 'https://github.com/acme/gtd/pull/9',
          number: 9,
          mergeCommitSha: MERGE_SHA,
          revertCommitSha: 'd'.repeat(40),
          state: 'OPEN',
        }),
      },
      audit: { recordRollback: jest.fn().mockResolvedValue({}) },
      notifications: {
        createForMergeRollback: jest.fn().mockResolvedValue([]),
      },
      phase: PhaseService,
      log: { warn: jest.fn() },
    });

    const result = await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
      expectedMergeCommitSha: MERGE_SHA,
      actorId: fixture.userId,
    });

    expect(result).toMatchObject({
      rollbackRequested: true,
      ticketPhase: 'in_progress',
      warning: null,
    });
    const ticket = await global.db.query(
      'SELECT phase, status, pr_state FROM tickets WHERE id = $1',
      [fixture.ticketId]
    );
    expect(ticket.rows[0]).toMatchObject({
      phase: 'in_progress',
      status: 'in_progress',
      pr_state: 'reverted',
    });
  });

  it('does not open two reverts for concurrent requests', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { service } = serviceWith({
      git: {
        revertReview: jest.fn(async () => {
          await gate;
          return {
            reverted: true,
            url: 'https://github.com/acme/gtd/pull/9',
            number: 9,
            mergeCommitSha: MERGE_SHA,
          };
        }),
      },
    });

    const first = service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    });
    // Let the first request claim the incident and reach the provider gate.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const second = await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    });
    expect(second).toMatchObject({
      rollbackRequested: true,
      inProgress: true,
    });
    release();
    await first;

    expect(service.git.revertReview).toHaveBeenCalledTimes(1);
  });

  it('does not open two reverts when a stale claim is retried concurrently', async () => {
    await global.db.query(
      `UPDATE merge_incidents
          SET status = 'rollback_requested',
              rollback_requested_at = NOW() - INTERVAL '1 hour'
        WHERE id = $1`,
      [fixture.incidentId]
    );
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { service } = serviceWith({
      git: {
        revertReview: jest.fn(async () => {
          await gate;
          return {
            reverted: true,
            url: 'https://github.com/acme/gtd/pull/9',
            number: 9,
            mergeCommitSha: MERGE_SHA,
          };
        }),
      },
    });

    const first = service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    });
    // The first request refreshes the lease before it reaches the provider.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const second = await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: fixture.incidentId,
    });
    expect(second).toMatchObject({
      rollbackRequested: true,
      inProgress: true,
    });

    release();
    await first;
    expect(service.git.revertReview).toHaveBeenCalledTimes(1);
  });

  it('completes a rollback_requested incident when the revert merged', async () => {
    await markRollbackRequested();
    const { service, audit } = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedRevert()),
      },
    });

    const result = await service.reconcile();

    expect(result).toMatchObject({
      processed: 1,
      completed: 1,
      reopened: 0,
      errors: 0,
    });
    const incident = await global.db.query(
      'SELECT * FROM merge_incidents WHERE id = $1', [fixture.incidentId]);
    expect(incident.rows[0].status).toBe('rolled_back');
    expect(incident.rows[0].rolled_back_at).not.toBeNull();
    expect(incident.rows[0].closed_at).not.toBeNull();
    expect(incident.rows[0].rollback_error).toBeNull();
    expect(audit.recordRollback).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: `rollback-complete:${fixture.incidentId}`,
      }));
  });

  it('reopens a closed revert so a new rollback can be requested', async () => {
    await markRollbackRequested();
    const { service } = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue(
          mergedRevert({ state: 'closed', merged: false })),
      },
    });

    const result = await service.reconcile();

    expect(result).toMatchObject({ processed: 1, reopened: 1, errors: 0 });
    const incident = await global.db.query(
      'SELECT * FROM merge_incidents WHERE id = $1', [fixture.incidentId]);
    expect(incident.rows[0].status).toBe('open');
    expect(incident.rows[0].rollback_url).toBeNull();
    expect(incident.rows[0].rollback_commit_sha).toBeNull();
    expect(incident.rows[0].rollback_requested_at).toBeNull();
    expect(incident.rows[0].rollback_error).toContain('closed without merging');
  });

  it('leaves an open revert and a provider error for the next sweep', async () => {
    await markRollbackRequested();
    const open = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue(
          mergedRevert({ state: 'open', merged: false })),
      },
    });
    const unchanged = await open.service.reconcile();
    expect(unchanged).toMatchObject({ processed: 1, completed: 0, errors: 0 });

    const failing = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockRejectedValue(
          new Error('provider unavailable')),
      },
    });
    const failed = await failing.service.reconcile();
    expect(failed).toMatchObject({ processed: 1, completed: 0, errors: 1 });

    const incident = await global.db.query(
      'SELECT * FROM merge_incidents WHERE id = $1', [fixture.incidentId]);
    expect(incident.rows[0].status).toBe('rollback_requested');
    expect(incident.rows[0].rollback_url)
      .toBe('https://github.com/acme/gtd/pull/9');
  });

  it('does not complete the incident twice across concurrent sweeps', async () => {
    await markRollbackRequested();
    const { service, audit } = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedRevert()),
      },
    });

    const results = await Promise.all([
      service.reconcile(),
      service.reconcile(),
    ]);

    expect(results[0].completed + results[1].completed).toBe(1);
    expect(audit.recordRollback).toHaveBeenCalledTimes(1);
    const incident = await global.db.query(
      'SELECT * FROM merge_incidents WHERE id = $1', [fixture.incidentId]);
    expect(incident.rows[0].status).toBe('rolled_back');
  });
});
