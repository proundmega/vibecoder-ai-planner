const { MergeQueueService } = require('../../services/MergeQueueService');
const { MergeService } = require('../../services/MergeService');
const { ConflictError, MergeQueueBusyError } = require('../../errors/HttpError');

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/**
 * fg-36c: the queue's invariants live in Postgres (partial unique indexes, the
 * advisory-lock claim, the terminal status), so this suite uses the real
 * schema with only the provider-facing dependencies faked.
 */

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Merge Queue Test', 'project_admin') RETURNING id`,
    [`merge-queue-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING *`,
    [`Merge Queue ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets (project_id, title, description, status, phase)
     VALUES ($1, 'Merge ticket', 'Merge it', 'review', 'review') RETURNING id`,
    [project.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
  };
}

function review(overrides = {}) {
  return {
    ticketId: null,
    reviewNumber: 7,
    provider: 'github',
    state: 'clean',
    headSha: HEAD,
    baseBranch: 'main',
    baseSha: OTHER,
    ...overrides,
  };
}

function serviceWith({
  reviews = [review(), review()],
  merged = {
    merged: true,
    mergeCommitSha: OTHER,
    checks: { required: true, state: 'success', names: [] },
  },
  git = {},
} = {}) {
  const mergeability = {
    check: jest.fn(),
  };
  for (const value of reviews) {
    mergeability.check.mockResolvedValueOnce(value);
  }
  const merge = {
    merge: jest.fn().mockResolvedValue(merged),
  };
  const verification = {
    start: jest.fn().mockResolvedValue({ status: 'skipped', reason: 'disabled' }),
  };
  return {
    service: new MergeQueueService({
      mergeability,
      merge,
      git: {
        getReviewRequestByNumber: jest.fn(),
        ...git,
      },
      verification,
    }),
    mergeability,
    merge,
    verification,
  };
}

async function approve(ticketId, headSha, actorId, fromPhase = 'review') {
  await global.db.query(
    `UPDATE tickets SET phase = 'human_approval', reviewed_sha = $2
      WHERE id = $1`,
    [ticketId, headSha]
  );
  await global.db.query(
    `INSERT INTO ticket_phases
       (ticket_id, from_phase, to_phase, actor_type, actor_id)
     VALUES ($1, $2, 'human_approval', 'human', $3)`,
    [ticketId, fromPhase, String(actorId)]
  );
}

async function phaseRows(ticketId) {
  const { rows } = await global.db.query(
    `SELECT to_phase, actor_id FROM ticket_phases
      WHERE ticket_id = $1 ORDER BY created_at, id`,
    [ticketId]
  );
  return rows;
}

async function entryRows(ticketId) {
  const { rows } = await global.db.query(
    'SELECT * FROM merge_queue WHERE ticket_id = $1 ORDER BY enqueued_at',
    [ticketId]
  );
  return rows;
}

describe('MergeQueueService integration (fg-36c)', () => {
  let fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  });

  afterEach(async () => {
    await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
  });

  it('creates the merge policy defaults on a project', async () => {
    const { rows } = await global.db.query(
      'SELECT merge_method, merge_require_checks, merge_checks_required FROM projects WHERE id = $1',
      [fixture.projectId]
    );

    expect(rows[0]).toMatchObject({
      merge_method: 'squash',
      merge_require_checks: true,
      merge_checks_required: [],
    });
  });

  it('enqueues, merges and records the result', async () => {
    const { service, merge } = serviceWith();

    const result = await service.request(fixture.projectId, fixture.ticketId, {
      expectedHeadSha: HEAD,
    });

    expect(result.queued).toBe(false);
    expect(result.entry).toMatchObject({
      status: 'merged',
      headSha: HEAD,
      mergeCommitSha: OTHER,
      mergeMethod: 'squash',
    });
    expect(merge.merge).toHaveBeenCalledWith(
      fixture.projectId, Number(fixture.ticketId), {
        method: 'squash',
        expectedHeadSha: HEAD,
        provider: 'github',
        actorId: null,
        requireChecks: true,
        requiredChecks: [],
        mergeQueueId: result.entry.id,
      });

    const [row] = await entryRows(fixture.ticketId);
    expect(row.status).toBe('merged');
    expect(row.merge_commit_sha).toBe(OTHER);
    expect(row.checks).toMatchObject({ required: true, state: 'success' });
    expect(row.merged_at).not.toBeNull();
  });

  it('FR1 records the merge-queue id on the merge audit event', async () => {
    const prUrl = 'https://github.com/acme/merge-queue/pull/7';
    await global.db.query(
      `UPDATE projects
          SET merge_require_checks = FALSE, review_gate_mode = 'off'
        WHERE id = $1`,
      [fixture.projectId]
    );
    await approve(fixture.ticketId, HEAD, fixture.userId);
    await global.db.query(
      'UPDATE tickets SET pr_url = $2 WHERE id = $1',
      [fixture.ticketId, prUrl]
    );

    const queuedReview = review({ state: 'clean' });
    const mergeReview = {
      ...review({ state: 'open', mergeable: true, mergeableState: 'clean' }),
      number: 7,
      url: prUrl,
    };
    const git = {
      getReviewRequest: jest.fn().mockResolvedValue(mergeReview),
      getReviewChecks: jest.fn(),
      mergeReview: jest.fn().mockResolvedValue({ merged: true, sha: OTHER }),
    };
    const merge = new MergeService({
      git,
      phase: { transition: jest.fn().mockResolvedValue({ toPhase: 'done' }) },
      config: { MERGE_REQUIRE_CHECKS: 'false', MERGE_METHOD: 'squash' },
    });
    const service = new MergeQueueService({
      mergeability: { check: jest.fn().mockResolvedValue(queuedReview) },
      merge,
      git,
      verification: { start: jest.fn().mockResolvedValue({ status: 'skipped' }) },
    });

    const queued = await service.enqueue(fixture.projectId, fixture.ticketId, {
      expectedHeadSha: HEAD,
      actorId: fixture.userId,
    });
    const result = await service.processNext(fixture.projectId);

    expect(result).toMatchObject({ processed: true, merged: true });
    const events = await global.db.query(
      `SELECT type, project_id, ticket_id, payload FROM harness_events
        WHERE type = 'audit.merge' AND project_id = $1
          AND payload->>'mergeQueueId' = $2
          AND payload->>'prNumber' = '7'`,
      [fixture.projectId, queued.entry.id]
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      type: 'audit.merge',
      project_id: fixture.projectId,
      ticket_id: String(fixture.ticketId),
      payload: expect.objectContaining({
        mergeQueueId: queued.entry.id,
        prNumber: 7,
        headSha: HEAD,
        mergeCommitSha: OTHER,
        actor: { type: 'human', id: String(fixture.userId) },
      }),
    });
  });

  it('fails the entry when the head moves between enqueue and merge', async () => {
    const { service, merge } = serviceWith({
      reviews: [review(), review({ headSha: OTHER })],
    });

    await expect(service.request(fixture.projectId, fixture.ticketId))
      .rejects.toMatchObject({ code: 'MERGE_HEAD_MOVED' });

    expect(merge.merge).not.toHaveBeenCalled();
    const [row] = await entryRows(fixture.ticketId);
    expect(row.status).toBe('failed');
    expect(row.error_code).toBe('MERGE_HEAD_MOVED');
  });

  it('persists the evidence when the merge gate blocks on checks', async () => {
    await global.db.query(
      `UPDATE projects SET merge_checks_required = '["build"]'::jsonb WHERE id = $1`,
      [fixture.projectId]
    );
    const { service, merge } = serviceWith();
    const blocked = new ConflictError('Required checks are not green (failure)');
    blocked.details = {
      reason: 'check_failed',
      state: 'failure',
      checks: [{ name: 'build', state: 'failure' }],
      missing: [],
    };
    merge.merge.mockRejectedValue(blocked);

    await expect(service.request(fixture.projectId, fixture.ticketId))
      .rejects.toBe(blocked);

    const [row] = await entryRows(fixture.ticketId);
    expect(row.status).toBe('failed');
    expect(row.error_code).toBe('CONFLICT');
    expect(row.retryable).toBe(false);
    expect(row.checks).toMatchObject({
      state: 'failure',
      checks: [{ name: 'build', state: 'failure' }],
    });
  });

  it('rejects a second active row for the same ticket', async () => {
    await global.db.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, merge_method)
       VALUES ($1, $2, 7, 'github', $3, 'squash')`,
      [fixture.projectId, fixture.ticketId, HEAD]
    );

    await expect(global.db.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, merge_method)
       VALUES ($1, $2, 7, 'github', $3, 'squash')`,
      [fixture.projectId, fixture.ticketId, OTHER]
    )).rejects.toMatchObject({ code: '23505' });
  });

  it('FR1 supersedes a still-queued entry when a newer head is approved', async () => {
    const { service, merge } = serviceWith({
      reviews: [
        review({ headSha: HEAD }),
        review({ headSha: OTHER }),
        review({ headSha: OTHER }),
      ],
    });
    const first = await service.enqueue(fixture.projectId, fixture.ticketId, {
      actorId: fixture.userId,
    });
    await approve(fixture.ticketId, HEAD, fixture.userId);
    await approve(fixture.ticketId, OTHER, fixture.userId, 'human_approval');
    const second = await service.enqueue(fixture.projectId, fixture.ticketId, {
      actorId: fixture.userId,
    });

    expect(first).toMatchObject({ created: true, superseded: null });
    expect(second.created).toBe(true);
    expect(second.entry).toMatchObject({ status: 'queued', headSha: OTHER });
    expect(second.superseded).toMatchObject({
      headSha: HEAD,
      status: 'cancelled',
      errorCode: 'QUEUE_SUPERSEDED',
      actorId: String(fixture.userId),
    });

    const rows = await entryRows(fixture.ticketId);
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row.head_sha === HEAD)).toMatchObject({
      status: 'cancelled',
      error_code: 'QUEUE_SUPERSEDED',
    });
    expect(rows.find(row => row.head_sha === OTHER)).toMatchObject({
      status: 'queued',
    });
    expect(await phaseRows(fixture.ticketId)).toHaveLength(2);

    const events = await global.db.query(
      `SELECT type, project_id, run_id, payload FROM harness_events
        WHERE type = 'merge_queue.superseded'
          AND project_id = $1
          AND payload->>'newMergeQueueId' = $2`,
      [fixture.projectId, second.entry.id]
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      type: 'merge_queue.superseded',
      project_id: fixture.projectId,
      run_id: null,
      payload: expect.objectContaining({
        oldMergeQueueId: second.superseded.id,
        newMergeQueueId: second.entry.id,
        oldHeadSha: HEAD,
        newHeadSha: OTHER,
        actorId: String(fixture.userId),
      }),
    });

    // The replacement still runs the normal gate, pinned to the new head.
    const processed = await service.processNext(fixture.projectId);
    expect(processed).toMatchObject({ processed: true, merged: true });
    expect(merge.merge).toHaveBeenCalledWith(
      fixture.projectId,
      Number(fixture.ticketId),
      expect.objectContaining({ expectedHeadSha: OTHER, method: 'squash' })
    );
  });

  it('FR1 leaves the queued entry when the request is not in human_approval', async () => {
    const { service } = serviceWith({
      reviews: [review({ headSha: HEAD }), review({ headSha: OTHER })],
    });
    await service.enqueue(fixture.projectId, fixture.ticketId);

    // The concrete regression: a direct POST /review/merge for an unapproved
    // new head used to cancel the valid queued entry before the gate ran.
    await expect(service.request(fixture.projectId, fixture.ticketId))
      .rejects.toBeInstanceOf(ConflictError);

    const rows = await entryRows(fixture.ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ head_sha: HEAD, status: 'queued' });
  });

  it('FR1 leaves the queued entry when the new head is not approved', async () => {
    const { service } = serviceWith({
      reviews: [review({ headSha: HEAD }), review({ headSha: OTHER })],
    });
    await service.enqueue(fixture.projectId, fixture.ticketId);
    await approve(fixture.ticketId, HEAD, fixture.userId);

    await expect(service.enqueue(fixture.projectId, fixture.ticketId))
      .rejects.toBeInstanceOf(ConflictError);

    const rows = await entryRows(fixture.ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ head_sha: HEAD, status: 'queued' });
  });

  it('NFR1 rolls back the cancel when the new row cannot be inserted', async () => {
    const { service } = serviceWith({
      reviews: [review({ headSha: HEAD }), review({ headSha: OTHER })],
    });
    await service.enqueue(fixture.projectId, fixture.ticketId);
    await approve(fixture.ticketId, OTHER, fixture.userId);

    await expect(service.enqueue(fixture.projectId, fixture.ticketId, {
      actorId: 987654321,
    })).rejects.toMatchObject({ code: '23503' });

    const rows = await entryRows(fixture.ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ head_sha: HEAD, status: 'queued' });
  });

  it('FR1 retries a retryable failure until the cap', async () => {
    const { service, mergeability } = serviceWith({
      reviews: [
        review({ headSha: HEAD, state: 'unknown' }),
        review({ headSha: HEAD, state: 'unknown' }),
        review({ headSha: HEAD, state: 'unknown' }),
        review({ headSha: HEAD, state: 'unknown' }),
      ],
    });
    await service.enqueue(fixture.projectId, fixture.ticketId);

    const first = await service.processNext(fixture.projectId);
    expect(first).toMatchObject({
      retryScheduled: true,
      retryDelaySeconds: 60,
    });
    let rows = await entryRows(fixture.ticketId);
    expect(rows[0]).toMatchObject({
      status: 'queued',
      attempts: 1,
      error_code: 'MERGE_BLOCKED',
      retryable: true,
    });
    expect(rows[0].next_attempt_at).toBeTruthy();
    const future = await global.db.query(
      `SELECT next_attempt_at > NOW() AS future
         FROM merge_queue WHERE ticket_id = $1`,
      [fixture.ticketId]
    );
    expect(future.rows[0].future).toBe(true);

    await expect(service.claimNext(fixture.projectId)).resolves.toMatchObject({
      row: null,
      reason: 'empty',
    });
    await expect(service.dueProjects()).resolves.toEqual([]);

    const makeDue = () => global.db.query(
      `UPDATE merge_queue SET next_attempt_at = NOW() - INTERVAL '1 second'
        WHERE ticket_id = $1`,
      [fixture.ticketId]
    );

    await makeDue();
    await expect(service.dueProjects())
      .resolves.toEqual([Number(fixture.projectId)]);
    const second = await service.processNext(fixture.projectId);
    expect(second.retryScheduled).toBe(true);
    rows = await entryRows(fixture.ticketId);
    expect(rows[0]).toMatchObject({ status: 'queued', attempts: 2 });

    await makeDue();
    const third = await service.processNext(fixture.projectId);
    expect(third.retryScheduled).toBeUndefined();
    expect(third.entry.status).toBe('failed');
    rows = await entryRows(fixture.ticketId);
    expect(rows[0]).toMatchObject({
      status: 'failed',
      attempts: 3,
      retryable: true,
    });
    // Every attempt re-runs the normal mergeability gate.
    expect(mergeability.check).toHaveBeenCalledTimes(4);
  });

  it('FR2 never supersedes a merge already in progress', async () => {
    const { service } = serviceWith({
      reviews: [review({ headSha: HEAD }), review({ headSha: OTHER })],
    });
    await service.enqueue(fixture.projectId, fixture.ticketId);
    await service.claimNext(fixture.projectId);

    await expect(service.enqueue(fixture.projectId, fixture.ticketId))
      .rejects.toBeInstanceOf(MergeQueueBusyError);

    const rows = await entryRows(fixture.ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ head_sha: HEAD, status: 'merging' });
  });

  it('allows only one merging row per project and reclaims it after the lease', async () => {
    const second = await global.db.query(
      `INSERT INTO tickets (project_id, title, description, status, phase)
       VALUES ($1, 'Second', 'Second', 'review', 'review') RETURNING id`,
      [fixture.projectId]
    );
    await global.db.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, merge_method, status)
       VALUES ($1, $2, 7, 'github', $3, 'squash', 'merging')`,
      [fixture.projectId, fixture.ticketId, HEAD]
    );

    await expect(global.db.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, merge_method, status)
       VALUES ($1, $2, 8, 'github', $3, 'squash', 'merging')`,
      [fixture.projectId, second.rows[0].id, OTHER]
    )).rejects.toMatchObject({ code: '23505' });

    // Age the active row past the lease: reconciliation confirms it was not
    // merged, fails it, and the next claim takes the queued row.
    await global.db.query(
      `UPDATE merge_queue SET updated_at = NOW() - INTERVAL '1 hour'
        WHERE ticket_id = $1 AND status = 'merging'`,
      [fixture.ticketId]
    );
    await global.db.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, merge_method)
       VALUES ($1, $2, 8, 'github', $3, 'squash')`,
      [fixture.projectId, second.rows[0].id, OTHER]
    );

    const { service } = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue({
          reviewNumber: 7,
          provider: 'github',
          state: 'open',
          merged: false,
          headSha: HEAD,
          baseBranch: 'main',
          baseSha: OTHER,
        }),
      },
    });

    await expect(service.reconcileStale({ projectId: fixture.projectId }))
      .resolves.toMatchObject({ processed: 1, merged: 0, failed: 1 });
    const staleRow = await global.db.query(
      'SELECT status, error_code FROM merge_queue WHERE ticket_id = $1',
      [fixture.ticketId]
    );
    expect(staleRow.rows[0]).toMatchObject({
      status: 'failed',
      error_code: 'MERGE_TIMEOUT',
    });

    const claim = await service.claimNext(fixture.projectId);
    expect(claim.reason).toBeNull();
    expect(claim.stale).toEqual([]);
    expect(claim.row.ticket_id).toBe(second.rows[0].id);
  });

  it('records a merged attempt the crashed process did not record', async () => {
    await global.db.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, merge_method,
          status, updated_at)
       VALUES ($1, $2, 7, 'github', $3, 'squash', 'merging',
               NOW() - INTERVAL '1 hour')`,
      [fixture.projectId, fixture.ticketId, HEAD]
    );
    const { service, merge, verification } = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue({
          reviewNumber: 7,
          provider: 'github',
          state: 'merged',
          merged: true,
          headSha: HEAD,
          mergeCommitSha: OTHER,
          baseBranch: 'main',
          baseSha: OTHER,
        }),
      },
    });

    const result = await service.reconcileStale({ projectId: fixture.projectId });

    expect(result).toMatchObject({ processed: 1, merged: 1, errors: 0 });
    expect(result.entries[0].warning).toBeNull();
    expect(merge.merge).toHaveBeenCalledWith(
      Number(fixture.projectId),
      Number(fixture.ticketId),
      expect.objectContaining({
        expectedHeadSha: HEAD,
        mergeQueueId: result.entries[0].entry.id,
        internalReconcile: true,
      })
    );
    expect(verification.start).toHaveBeenCalledWith(
      expect.objectContaining({
        mergeQueueId: result.entries[0].entry.id,
        mergeCommitSha: OTHER,
      }));
    const rows = await entryRows(fixture.ticketId);
    expect(rows[0]).toMatchObject({
      status: 'merged',
      merge_commit_sha: OTHER,
    });
    expect(rows[0].merged_at).not.toBeNull();

    const events = await global.db.query(
      `SELECT type, project_id, run_id, payload FROM harness_events
        WHERE type = 'merge_queue.reconciled'
          AND project_id = $1
          AND payload->>'mergeQueueId' = $2`,
      [fixture.projectId, result.entries[0].entry.id]
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      type: 'merge_queue.reconciled',
      project_id: fixture.projectId,
      run_id: null,
      payload: expect.objectContaining({
        outcome: 'merged',
        mergeQueueId: result.entries[0].entry.id,
      }),
    });
  });

  it('does not reconcile the same expired row twice concurrently', async () => {
    await global.db.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, merge_method,
          status, updated_at)
       VALUES ($1, $2, 7, 'github', $3, 'squash', 'merging',
               NOW() - INTERVAL '1 hour')`,
      [fixture.projectId, fixture.ticketId, HEAD]
    );
    const { service, verification } = serviceWith({
      git: {
        getReviewRequestByNumber: jest.fn().mockResolvedValue({
          reviewNumber: 7,
          provider: 'github',
          state: 'merged',
          merged: true,
          headSha: HEAD,
          mergeCommitSha: OTHER,
          baseBranch: 'main',
          baseSha: OTHER,
        }),
      },
    });

    const results = await Promise.all([
      service.reconcileStale({ projectId: fixture.projectId }),
      service.reconcileStale({ projectId: fixture.projectId }),
    ]);

    expect(results[0].merged + results[1].merged).toBe(1);
    expect(verification.start).toHaveBeenCalledTimes(1);
    const rows = await entryRows(fixture.ticketId);
    expect(rows[0].status).toBe('merged');
  });

  it('drains a queued project on one worker tick', async () => {
    const { service, merge } = serviceWith();
    await service.enqueue(fixture.projectId, fixture.ticketId);

    const result = await service.processDue();

    expect(result).toMatchObject({
      projects: 1,
      processed: 1,
      merged: 1,
      failed: 0,
      errors: 0,
    });
    expect(merge.merge).toHaveBeenCalledTimes(1);
    const rows = await entryRows(fixture.ticketId);
    expect(rows[0].status).toBe('merged');
  });

  it('reports no due projects for an empty queue', async () => {
    const { service } = serviceWith();

    await expect(service.processDue()).resolves.toMatchObject({
      projects: 0,
      processed: 0,
      merged: 0,
    });
  });
});
