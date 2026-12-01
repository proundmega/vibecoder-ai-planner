const { MergeQueueService } = require('../../services/MergeQueueService');
const { pool: storePool } = require('../../db');

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Merge Queue Test', 'project_admin') RETURNING id`,
    [`merge-queue-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Merge Queue ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, branch_name, pr_url,
        reviewed_sha, owner_id)
     VALUES ($1, 'Merge queue ticket', 'Merge it', 'review', 'human_approval',
             $2, $3, $4, $5)
     RETURNING id`,
    [
      project.rows[0].id,
      `vibecode/ticket-merge-${stamp}`,
      'https://github.com/acme/gtd/pull/28',
      HEAD,
      user.rows[0].id,
    ]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
  };
}

async function cleanup(fixture) {
  await global.db.query('DELETE FROM merge_queue WHERE project_id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM tickets WHERE id = $1', [fixture.ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
}

function fakeMerge(overrides = {}) {
  return {
    resolveMethod: jest.fn(method => method || 'squash'),
    inspect: jest.fn(async (projectId, ticketId) => ({
      ticket: { id: ticketId, project_id: projectId },
      review: {
        number: 1000 + Number(ticketId),
        baseSha: BASE,
        provider: 'github',
      },
      headSha: HEAD,
    })),
    merge: jest.fn().mockResolvedValue({ mergeCommitSha: MERGED }),
    ...overrides,
  };
}

function serviceFor(merge, config = {}) {
  return new MergeQueueService({
    pool: global.db,
    merge,
    config: {
      MERGE_QUEUE_ENABLED: 'true',
      MERGE_QUEUE_MAX_ATTEMPTS: '2',
      MERGE_QUEUE_RETRY_SECONDS: '1',
      MERGE_QUEUE_STALE_SECONDS: '60',
      ...config,
    },
    log: { warn: jest.fn() },
  });
}

describe('fg-36c2 merge queue (real DB)', () => {
  let fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  });

  afterEach(async () => {
    await cleanup(fixture);
  });

  afterAll(async () => {
    await storePool.end();
  });

  test('enqueues one active entry and returns it on a repeat', async () => {
    const merge = fakeMerge();
    const service = serviceFor(merge);

    const first = await service.enqueue(fixture.projectId, fixture.ticketId, {
      actorId: String(fixture.userId),
      priority: 2,
    });
    const second = await service.enqueue(fixture.projectId, fixture.ticketId);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.entry.id).toBe(first.entry.id);
    const row = await global.db.query(
      'SELECT * FROM merge_queue WHERE ticket_id = $1',
      [fixture.ticketId]
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]).toMatchObject({
      status: 'queued',
      head_sha: HEAD,
      base_sha: BASE,
      provider: 'github',
      priority: 2,
      requested_by: String(fixture.userId),
    });
  });

  test('claims the highest-priority due entry first', async () => {
    const merge = fakeMerge();
    const service = serviceFor(merge);
    const second = await createFixture();
    try {
      await service.enqueue(fixture.projectId, fixture.ticketId, { priority: 0 });
      await service.enqueue(second.projectId, second.ticketId, { priority: 5 });

      const result = await service.processNext();

      expect(result.processed).toBe(true);
      expect(result.entry.ticket_id).toBe(String(second.ticketId));
      expect(merge.merge).toHaveBeenCalledWith(
        String(second.projectId),
        String(second.ticketId),
        expect.objectContaining({ queueEntryId: result.entry.id })
      );
    } finally {
      await cleanup(second);
    }
  });

  test('marks a successful merge and records the merge commit', async () => {
    const merge = fakeMerge();
    const service = serviceFor(merge);
    const { entry } = await service.enqueue(fixture.projectId, fixture.ticketId);
    merge.merge.mockResolvedValueOnce({ mergeCommitSha: MERGED });

    const result = await service.processNext();

    expect(result.processed).toBe(true);
    const row = await global.db.query(
      'SELECT * FROM merge_queue WHERE id = $1',
      [entry.id]
    );
    expect(row.rows[0]).toMatchObject({
      status: 'merged',
      merge_commit_sha: MERGED,
    });
    expect(row.rows[0].merged_at).not.toBeNull();
  });

  test('requeues a failed attempt and fails at the limit', async () => {
    const merge = fakeMerge();
    const service = serviceFor(merge);
    const { entry } = await service.enqueue(fixture.projectId, fixture.ticketId);
    merge.merge.mockRejectedValueOnce(new Error('checks pending'));

    await service.processNext();
    let row = await global.db.query('SELECT * FROM merge_queue WHERE id = $1', [entry.id]);
    expect(row.rows[0]).toMatchObject({
      status: 'queued',
      attempts: 1,
      error: 'checks pending',
    });

    // Retry immediately (the test retry window is one second).
    await global.db.query(
      'UPDATE merge_queue SET next_attempt_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [entry.id]
    );
    merge.merge.mockRejectedValueOnce(new Error('still pending'));
    await service.processNext();
    row = await global.db.query('SELECT * FROM merge_queue WHERE id = $1', [entry.id]);
    expect(row.rows[0]).toMatchObject({
      status: 'failed',
      attempts: 2,
      error: 'still pending',
    });
  });

  test('reclaims a stale merging claim', async () => {
    const merge = fakeMerge();
    const service = serviceFor(merge);
    const { entry } = await service.enqueue(fixture.projectId, fixture.ticketId);
    await global.db.query(
      `UPDATE merge_queue
          SET status = 'merging', started_at = NOW() - INTERVAL '10 minutes'
        WHERE id = $1`,
      [entry.id]
    );

    const reclaimed = await service.reapStale();

    expect(reclaimed).toBe(1);
    const row = await global.db.query('SELECT * FROM merge_queue WHERE id = $1', [entry.id]);
    expect(row.rows[0]).toMatchObject({
      status: 'queued',
      error: 'stale claim reclaimed',
    });
  });
});
