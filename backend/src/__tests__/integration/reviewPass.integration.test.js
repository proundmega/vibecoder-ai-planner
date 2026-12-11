const ReviewAttemptStore = require('../../services/ReviewAttemptStore');

const SHA = 'e'.repeat(40);

async function createTicket() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Review Pass Test', 'project_admin') RETURNING id`,
    [`review-pass-${stamp}@example.test`]
  );
  const project = await global.db.query(
    'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`Review Pass ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
     VALUES ($1, 'Review pass', 'review it', 'review', 'review', $2)
     RETURNING id`,
    [project.rows[0].id, user.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
  };
}

async function cleanup({ userId, projectId, ticketId }) {
  await global.db.query('DELETE FROM ticket_review_attempts WHERE ticket_id = $1', [ticketId]);
  await global.db.query('DELETE FROM tickets WHERE id = $1', [ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [userId]);
}

function attempt(ticketId, pass, parent = null) {
  return global.db.query(
    `INSERT INTO ticket_review_attempts
       (ticket_id, reviewed_sha, status, round, verdict, review_pass,
        parent_attempt_id, trigger_reason, prompt_version)
     VALUES ($1, $2, 'completed', 0, 'comment', $3, $4, $5, 'v1')
     RETURNING *`,
    [ticketId, SHA, pass, parent, pass === 'second' ? 'high_risk' : null]
  );
}

describe('fg-47 review pass schema (real DB)', () => {
  test('migration adds the pass columns and a pass-aware completed index', async () => {
    const columns = await global.db.query(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_name = 'ticket_review_attempts'`
    );
    const names = columns.rows.map(row => row.column_name);
    expect(names).toEqual(expect.arrayContaining([
      'review_pass', 'parent_attempt_id', 'trigger_reason', 'prompt_version',
    ]));

    const index = await global.db.query(
      `SELECT indexdef
         FROM pg_indexes
        WHERE indexname = 'uq_review_attempt_completed'`
    );
    expect(index.rows[0].indexdef).toContain('review_pass');
  });

  test('a second pass must link the completed primary for the same ticket and SHA', async () => {
    const first = await createTicket();
    const other = await createTicket();
    try {
      const primary = await attempt(first.ticketId, 'primary');
      await expect(ReviewAttemptStore.start({
        ticketId: other.ticketId,
        reviewedSha: SHA,
        reviewPass: 'second',
        parentAttemptId: primary.rows[0].id,
      })).rejects.toThrow('parent attempt must be a completed primary attempt');

      await expect(ReviewAttemptStore.start({
        ticketId: first.ticketId,
        reviewedSha: 'f'.repeat(40),
        reviewPass: 'second',
        parentAttemptId: primary.rows[0].id,
      })).rejects.toThrow('parent attempt must be a completed primary attempt');

      const second = await ReviewAttemptStore.start({
        ticketId: first.ticketId,
        reviewedSha: SHA,
        reviewPass: 'second',
        parentAttemptId: primary.rows[0].id,
        triggerReason: 'high_risk',
        promptVersion: 'v1',
      });
      expect(second.review_pass).toBe('second');
      expect(second.parent_attempt_id).toBe(primary.rows[0].id);
    } finally {
      await cleanup(first);
      await cleanup(other);
    }
  });

  test('a second pass inherits the primary attempt round', async () => {
    const fixture = await createTicket();
    try {
      const primary = await global.db.query(
        `INSERT INTO ticket_review_attempts
           (ticket_id, reviewed_sha, status, round, verdict, review_pass)
         VALUES ($1, $2, 'completed', 1, 'comment', 'primary')
         RETURNING *`,
        [fixture.ticketId, SHA]
      );
      const second = await ReviewAttemptStore.start({
        ticketId: fixture.ticketId,
        reviewedSha: SHA,
        reviewPass: 'second',
        parentAttemptId: primary.rows[0].id,
      });
      expect(second.round).toBe(1);
    } finally {
      await cleanup(fixture);
    }
  });

  test('a second pass without a parent is rejected at the database boundary', async () => {
    const fixture = await createTicket();
    try {
      await expect(global.db.query(
        `INSERT INTO ticket_review_attempts
           (ticket_id, reviewed_sha, status, round, verdict, review_pass)
         VALUES ($1, $2, 'completed', 0, 'comment', 'second')`,
        [fixture.ticketId, SHA]
      )).rejects.toMatchObject({ code: '23514' });
    } finally {
      await cleanup(fixture);
    }
  });

  test('primary and second passes coexist for one SHA and the second links back', async () => {
    const fixture = await createTicket();
    try {
      const primary = await attempt(fixture.ticketId, 'primary');
      const second = await attempt(fixture.ticketId, 'second', primary.rows[0].id);

      expect(second.rows[0].review_pass).toBe('second');
      expect(second.rows[0].parent_attempt_id).toBe(primary.rows[0].id);
      expect(second.rows[0].trigger_reason).toBe('high_risk');

      await expect(attempt(fixture.ticketId, 'second', primary.rows[0].id))
        .rejects.toMatchObject({ code: '23505' });
      // The same SHA can still have only one completed primary attempt.
      await expect(attempt(fixture.ticketId, 'primary'))
        .rejects.toMatchObject({ code: '23505' });
    } finally {
      await cleanup(fixture);
    }
  });
});
