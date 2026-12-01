const { ConflictHandoffService, ACTIONS } = require('../../services/ConflictHandoffService');
const { pool: storePool } = require('../../db');

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const BASE = 'c'.repeat(40);

/**
 * fg-36b2: the hand-off must ride the reviewer fix-request path. Unit tests
 * mock `createOrEnsure`, so this suite checks the parts that only the real
 * service can get wrong: the attempt is required and pinned, the round cap
 * escalates, the source follows the caller, and a retry is idempotent.
 */

function mergeability(headSha = HEAD) {
  return {
    check: jest.fn().mockResolvedValue({
      ticketId: 1,
      reviewNumber: 7,
      provider: 'github',
      state: 'conflict',
      headSha,
      baseSha: BASE,
    }),
  };
}

async function createFixture({
  mode = 'auto',
  branch = 'vibecode/ticket-1-conflict',
  status = 'review',
  phase = 'review',
} = {}) {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Conflict Handoff Test', 'project_admin') RETURNING id`,
    [`conflict-handoff-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id, fix_loop_mode)
     VALUES ($1, $2, $3) RETURNING id`,
    [`Conflict Handoff ${stamp}`, user.rows[0].id, mode]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, branch_name, owner_id)
     VALUES ($1, 'Conflict ticket', 'Resolve the base conflict', $2, $3, $4, $5)
     RETURNING *`,
    [project.rows[0].id, status, phase, branch, user.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
    ticket: ticket.rows[0],
  };
}

async function createAttempt(ticketId, overrides = {}) {
  const values = {
    status: 'completed',
    verdict: 'approve',
    reviewedSha: HEAD,
    round: 0,
    ...overrides,
  };
  const { rows } = await global.db.query(
    `INSERT INTO ticket_review_attempts
       (ticket_id, reviewed_sha, status, round, verdict, completed_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     RETURNING *`,
    [ticketId, values.reviewedSha, values.status, values.round, values.verdict]
  );
  return rows[0];
}

async function requestsFor(ticketId) {
  const { rows } = await global.db.query(
    `SELECT * FROM ticket_fix_requests WHERE ticket_id = $1 ORDER BY created_at`,
    [ticketId]
  );
  return rows;
}

async function cleanup(fixture) {
  await global.db.query('DELETE FROM tickets WHERE id = $1', [fixture.ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
}

describe('fg-36b2 conflict hand-off (real DB)', () => {
  const previousMaxRounds = process.env.FIX_MAX_ROUNDS;

  beforeAll(() => {
    process.env.FIX_MAX_ROUNDS = '2';
  });

  afterAll(async () => {
    if (previousMaxRounds == null) delete process.env.FIX_MAX_ROUNDS;
    else process.env.FIX_MAX_ROUNDS = previousMaxRounds;
    await storePool.end();
  });

  test('a reviewer hand-off is a reviewer request pinned to the attempt', async () => {
    const fixture = await createFixture();
    try {
      const attempt = await createAttempt(fixture.ticketId, { round: 0 });
      const service = new ConflictHandoffService({ mergeability: mergeability() });

      const result = await service.report(fixture.projectId, fixture.ticketId, {
        headSha: HEAD,
        attemptId: attempt.id,
        source: 'reviewer',
        files: ['package-lock.json', 'src/app.js'],
      });

      expect(result).toMatchObject({
        state: 'source',
        action: ACTIONS.FIXER,
        created: true,
        headSha: HEAD,
        round: 0,
      });
      const [request] = await requestsFor(fixture.ticketId);
      expect(request).toMatchObject({
        attempt_id: attempt.id,
        source: 'reviewer',
        reviewed_sha: HEAD,
        state: 'queued',
      });
      expect(request.feedback).toContain('src/app.js');

      const { rows } = await global.db.query(
        'SELECT status, phase FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(rows[0]).toMatchObject({ status: 'in_progress', phase: 'in_progress' });
    } finally {
      await cleanup(fixture);
    }
  });

  test('a second report for the same attempt is idempotent', async () => {
    const fixture = await createFixture();
    try {
      const attempt = await createAttempt(fixture.ticketId);
      const service = new ConflictHandoffService({ mergeability: mergeability() });
      const input = {
        headSha: HEAD,
        attemptId: attempt.id,
        source: 'reviewer',
        files: ['src/app.js'],
      };

      const first = await service.report(fixture.projectId, fixture.ticketId, input);
      const second = await service.report(fixture.projectId, fixture.ticketId, input);

      expect(first.created).toBe(true);
      expect(second).toMatchObject({ action: ACTIONS.FIXER, created: false });
      expect(second.request.id).toBe(first.request.id);
      expect(await requestsFor(fixture.ticketId)).toHaveLength(1);
    } finally {
      await cleanup(fixture);
    }
  });

  test('the round cap escalates instead of creating a request', async () => {
    const fixture = await createFixture();
    try {
      const attempt = await createAttempt(fixture.ticketId, { round: 2 });
      const service = new ConflictHandoffService({ mergeability: mergeability() });

      const result = await service.report(fixture.projectId, fixture.ticketId, {
        headSha: HEAD,
        attemptId: attempt.id,
        source: 'reviewer',
        files: ['src/app.js'],
      });

      expect(result).toMatchObject({
        action: ACTIONS.ESCALATE,
        reason: 'max_rounds',
        round: 2,
      });
      expect(await requestsFor(fixture.ticketId)).toHaveLength(0);
    } finally {
      await cleanup(fixture);
    }
  });

  test('a reported head that is not the attempt head is refused', async () => {
    const fixture = await createFixture();
    try {
      const attempt = await createAttempt(fixture.ticketId);
      const service = new ConflictHandoffService({
        // The provider head is unknown, so only the attempt can disagree.
        mergeability: mergeability(null),
      });

      await expect(service.report(fixture.projectId, fixture.ticketId, {
        headSha: OTHER,
        attemptId: attempt.id,
        source: 'reviewer',
        files: ['src/app.js'],
      })).rejects.toMatchObject({ statusCode: 409 });

      expect(await requestsFor(fixture.ticketId)).toHaveLength(0);
    } finally {
      await cleanup(fixture);
    }
  });

  test('a human report works in manual mode and stays human-sourced', async () => {
    const fixture = await createFixture({ mode: 'manual' });
    try {
      // The human path reads the latest completed attempt for the pin.
      const attempt = await createAttempt(fixture.ticketId);
      const service = new ConflictHandoffService({ mergeability: mergeability() });

      const result = await service.report(fixture.projectId, fixture.ticketId, {
        source: 'human',
        files: ['src/app.js'],
      });

      expect(result).toMatchObject({ action: ACTIONS.FIXER, created: true });
      const [request] = await requestsFor(fixture.ticketId);
      expect(request).toMatchObject({
        source: 'human',
        reviewed_sha: attempt.reviewed_sha,
        state: 'queued',
      });
      expect(request.attempt_id).toBeNull();
    } finally {
      await cleanup(fixture);
    }
  });
});
