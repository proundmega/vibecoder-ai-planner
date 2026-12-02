const {
  PostMergeVerificationService,
} = require('../../services/PostMergeVerificationService');

const HEAD = 'a'.repeat(40);
const MERGE_SHA = 'c'.repeat(40);

/**
 * fg-36d1: verification/incident invariants live in Postgres (one verification
 * per queue row, one incident per verification, the terminal row never
 * reopens). The provider, audit and notification boundaries are faked.
 */

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Post Merge Verify Test', 'project_admin') RETURNING id`,
    [`post-merge-verify-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING *`,
    [`Post Merge Verify ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets (project_id, title, description, status, phase)
     VALUES ($1, 'Verify ticket', 'Verify it', 'done', 'done') RETURNING id`,
    [project.rows[0].id]
  );
  const queue = await global.db.query(
    `INSERT INTO merge_queue
       (project_id, ticket_id, pr_number, provider, head_sha, base_branch,
        merge_method, status, merge_commit_sha, merged_at)
     VALUES ($1, $2, 7, 'github', $3, 'main', 'squash', 'merged', $4, NOW())
     RETURNING *`,
    [project.rows[0].id, ticket.rows[0].id, HEAD, MERGE_SHA]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
    queueId: queue.rows[0].id,
  };
}

function serviceWith(checks, { audit, notifications } = {}) {
  return new PostMergeVerificationService({
    git: {
      getCommitChecks: jest.fn().mockResolvedValue({
        state: checks.length ? 'success' : 'none',
        checks,
        total: checks.length,
      }),
    },
    audit: audit || { recordMerge: jest.fn().mockResolvedValue({}) },
    notifications: notifications || {
      createForMergeVerification: jest.fn().mockResolvedValue([]),
    },
    log: { warn: jest.fn() },
  });
}

describe('PostMergeVerificationService integration (fg-36d1)', () => {
  let fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  });

  afterEach(async () => {
    await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
  });

  it('defaults the verification policy off', async () => {
    const { rows } = await global.db.query(
      `SELECT post_merge_verify, post_merge_verify_timeout_seconds,
              post_merge_verify_required_checks
         FROM projects WHERE id = $1`,
      [fixture.projectId]
    );
    expect(rows[0]).toMatchObject({
      post_merge_verify: false,
      post_merge_verify_timeout_seconds: 900,
      post_merge_verify_required_checks: [],
    });
  });

  it('skips a disabled project without writing a row', async () => {
    const service = serviceWith([{ name: 'build', state: 'success' }]);

    const result = await service.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    });

    expect(result).toEqual({ status: 'skipped', reason: 'disabled' });
    const { rows } = await global.db.query(
      'SELECT * FROM merge_verifications WHERE merge_queue_id = $1',
      [fixture.queueId]
    );
    expect(rows).toHaveLength(0);
  });

  it('persists a green verification and its audit evidence', async () => {
    await global.db.query(
      `UPDATE projects SET post_merge_verify = TRUE,
              post_merge_verify_required_checks = '["build"]'::jsonb
        WHERE id = $1`,
      [fixture.projectId]
    );
    const audit = { recordMerge: jest.fn().mockResolvedValue({}) };
    const service = serviceWith(
      [{ name: 'build', state: 'success' }], { audit });

    const result = await service.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    });

    expect(result).toMatchObject({
      status: 'passed',
      mergeCommitSha: MERGE_SHA,
      attempts: 1,
    });
    expect(result.checks).toMatchObject({ state: 'success' });
    expect(audit.recordMerge).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: `verify:${fixture.queueId}:passed`,
      }));

    const { rows } = await global.db.query(
      'SELECT * FROM merge_incidents WHERE verification_id = $1', [result.id]);
    expect(rows).toHaveLength(0);
  });

  it('opens one incident for a failure and keeps it on replay', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    const notifications = {
      createForMergeVerification: jest.fn().mockResolvedValue([]),
    };
    const service = serviceWith(
      [{ name: 'build', state: 'failure' }], { notifications });

    const first = await service.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    });
    const replay = await service.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    });

    expect(first.status).toBe('failed');
    expect(first.incident).toMatchObject({ status: 'open', severity: 'high' });
    expect(replay.id).toBe(first.id);
    expect(replay.incident.id).toBe(first.incident.id);
    expect(notifications.createForMergeVerification).toHaveBeenCalledTimes(1);

    const { rows } = await global.db.query(
      'SELECT * FROM merge_incidents WHERE verification_id = $1', [first.id]);
    expect(rows).toHaveLength(1);
  });

  it('lets a pending verification pass on the next sweep', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    const pending = serviceWith([{ name: 'build', state: 'pending' }]);
    const first = await pending.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    });
    expect(first.status).toBe('pending');

    await global.db.query(
      'UPDATE merge_verifications SET next_check_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [first.id]
    );
    const green = serviceWith([{ name: 'build', state: 'success' }]);
    const sweep = await green.sweep({ projectId: fixture.projectId });

    expect(sweep.processed).toBe(1);
    const { rows } = await global.db.query(
      'SELECT status FROM merge_verifications WHERE id = $1', [first.id]);
    expect(rows[0].status).toBe('passed');
  });

  it('notifies once when two forced runs race', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    const inserted = await global.db.query(
      `INSERT INTO merge_verifications
         (merge_queue_id, project_id, ticket_id, provider, merge_commit_sha,
          base_branch, status, required_checks, deadline_at)
       VALUES ($1, $2, $3, 'github', $4, 'main', 'pending', '[]'::jsonb,
               NOW() + INTERVAL '15 minutes')
       RETURNING *`,
      [fixture.queueId, fixture.projectId, fixture.ticketId, MERGE_SHA]
    );
    const verificationId = inserted.rows[0].id;

    const notifications = {
      createForMergeVerification: jest.fn().mockResolvedValue([]),
    };
    const audit = { recordMerge: jest.fn().mockResolvedValue({}) };
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const safety = setTimeout(release, 2000);
    const service = new PostMergeVerificationService({
      git: {
        getCommitChecks: jest.fn(async () => {
          calls += 1;
          if (calls === 2) release();
          await gate;
          return {
            state: 'failure',
            checks: [{ name: 'build', state: 'failure' }],
            total: 1,
          };
        }),
      },
      audit,
      notifications,
      log: { warn: jest.fn() },
    });

    const [first, second] = await Promise.all([
      service.runOne(verificationId, { force: true }),
      service.runOne(verificationId, { force: true }),
    ]);
    clearTimeout(safety);

    expect(calls).toBe(2);
    expect(first.status).toBe('failed');
    expect(second.status).toBe('failed');
    expect(notifications.createForMergeVerification).toHaveBeenCalledTimes(1);
    expect(audit.recordMerge).toHaveBeenCalledTimes(1);

    const { rows } = await global.db.query(
      'SELECT * FROM merge_incidents WHERE verification_id = $1',
      [verificationId]
    );
    expect(rows).toHaveLength(1);
    const stored = await global.db.query(
      'SELECT attempts FROM merge_verifications WHERE id = $1',
      [verificationId]
    );
    expect(stored.rows[0].attempts).toBe(2);
  });

  it('leaves a row pending when the incident write fails, then retries', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    let failed = false;
    const db = {
      pool: {
        query: (sql, params) => {
          if (!failed && String(sql).trim().startsWith('WITH updated AS')) {
            failed = true;
            return Promise.reject(new Error('incident insert failed'));
          }
          return global.db.query(sql, params);
        },
      },
    };
    const notifications = {
      createForMergeVerification: jest.fn().mockResolvedValue([]),
    };
    const failing = new PostMergeVerificationService({
      db,
      git: {
        getCommitChecks: jest.fn().mockResolvedValue({
          state: 'failure',
          checks: [{ name: 'build', state: 'failure' }],
          total: 1,
        }),
      },
      audit: { recordMerge: jest.fn().mockResolvedValue({}) },
      notifications,
      log: { warn: jest.fn() },
    });

    await expect(failing.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    })).rejects.toThrow('incident insert failed');

    const afterFailure = await global.db.query(
      'SELECT * FROM merge_verifications WHERE merge_queue_id = $1',
      [fixture.queueId]
    );
    expect(afterFailure.rows).toHaveLength(1);
    expect(afterFailure.rows[0].status).toBe('pending');
    const incidents = await global.db.query(
      'SELECT * FROM merge_incidents WHERE verification_id = $1',
      [afterFailure.rows[0].id]
    );
    expect(incidents.rows).toHaveLength(0);

    const good = serviceWith([{ name: 'build', state: 'failure' }], {
      notifications,
    });
    const retried = await good.runOne(afterFailure.rows[0].id, { force: true });

    expect(retried.status).toBe('failed');
    expect(retried.incident).toMatchObject({ status: 'open' });
    expect(notifications.createForMergeVerification).toHaveBeenCalledTimes(1);
  });

  it('reconciles a merged row that has no verification row', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    const service = serviceWith([{ name: 'build', state: 'success' }]);

    const sweep = await service.sweep({ projectId: fixture.projectId });

    expect(sweep.reconciled).toBe(1);
    const { rows } = await global.db.query(
      'SELECT status FROM merge_verifications WHERE merge_queue_id = $1',
      [fixture.queueId]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('passed');
  });

  it('does not reconcile a soft-deleted project', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    await global.db.query(
      'UPDATE projects SET deleted_at = NOW() WHERE id = $1',
      [fixture.projectId]
    );
    const service = serviceWith([{ name: 'build', state: 'success' }]);

    const sweep = await service.sweep({ projectId: fixture.projectId });

    expect(sweep.reconciled).toBe(0);
    expect(sweep.errors).toBe(0);
    const { rows } = await global.db.query(
      'SELECT * FROM merge_verifications WHERE merge_queue_id = $1',
      [fixture.queueId]
    );
    expect(rows).toHaveLength(0);
  });

  it('recovers an incident whose notification was lost', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    const first = serviceWith([{ name: 'build', state: 'failure' }]);
    const verification = await first.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    });
    expect(verification.incident.notifiedAt).toBeTruthy();

    await global.db.query(
      'UPDATE merge_incidents SET notified_at = NULL WHERE id = $1',
      [verification.incident.id]
    );
    const notifications = {
      createForMergeVerification: jest.fn().mockResolvedValue([]),
    };
    const recovered = new PostMergeVerificationService({
      git: {
        getCommitChecks: jest.fn().mockResolvedValue({
          state: 'failure',
          checks: [{ name: 'build', state: 'failure' }],
          total: 1,
        }),
      },
      audit: { recordMerge: jest.fn().mockResolvedValue({}) },
      notifications,
      log: { warn: jest.fn() },
    });

    const result = await recovered.reconcileIncidents({
      projectId: fixture.projectId,
    });

    expect(result).toEqual({ notified: 1, errors: 0 });
    expect(notifications.createForMergeVerification).toHaveBeenCalledTimes(1);
    const { rows } = await global.db.query(
      'SELECT notified_at FROM merge_incidents WHERE id = $1',
      [verification.incident.id]
    );
    expect(rows[0].notified_at).not.toBeNull();
  });

  it('returns the latest verification for the ticket', async () => {
    await global.db.query(
      'UPDATE projects SET post_merge_verify = TRUE WHERE id = $1',
      [fixture.projectId]
    );
    const service = serviceWith([{ name: 'build', state: 'success' }]);
    const started = await service.start({
      projectId: fixture.projectId,
      ticketId: fixture.ticketId,
      mergeQueueId: fixture.queueId,
      mergeCommitSha: MERGE_SHA,
    });

    await expect(service.latestForTicket(fixture.projectId, fixture.ticketId))
      .resolves.toMatchObject({ id: started.id, status: 'passed' });
  });
});
