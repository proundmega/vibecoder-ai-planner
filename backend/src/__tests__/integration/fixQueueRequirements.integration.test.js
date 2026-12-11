const { FixQueueService } = require('../../services/FixQueueService');

const SHA = 'd'.repeat(40);

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Fix Queue Trace Test', 'project_admin') RETURNING id`,
    [`fix-queue-trace-${stamp}@example.test`]
  );
  const project = await global.db.query(
    'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`Fix Queue Trace ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
     VALUES ($1, 'Fix queue requirement ids', 'fix it', 'in_progress', 'in_progress', $2)
     RETURNING id`,
    [project.rows[0].id, user.rows[0].id]
  );
  const request = await global.db.query(
    `INSERT INTO ticket_fix_requests (ticket_id, source, branch, reviewed_sha, state)
     VALUES ($1, 'human', 'fix/requirements', $2, 'queued') RETURNING id`,
    [ticket.rows[0].id, SHA]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
    requestId: request.rows[0].id,
  };
}

async function seedTrace(ticketId, requirementId, status, waiver = {}) {
  await global.db.query(
    `INSERT INTO ticket_requirement_trace
       (ticket_id, requirement_id, status, evidence_sha, waiver_reason, waiver_expires_at, waiver_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      ticketId,
      requirementId,
      status,
      SHA,
      waiver.reason ?? null,
      waiver.expiresAt ?? null,
      waiver.by ?? null,
    ]
  );
}

async function cleanup({ userId, projectId, ticketId }) {
  await global.db.query('DELETE FROM ticket_fix_requests WHERE ticket_id = $1', [ticketId]);
  await global.db.query('DELETE FROM ticket_requirement_trace_events WHERE ticket_id = $1', [ticketId]);
  await global.db.query('DELETE FROM ticket_requirement_trace WHERE ticket_id = $1', [ticketId]);
  await global.db.query('DELETE FROM tickets WHERE id = $1', [ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [userId]);
}

describe('fg-51 fix queue requirement ids (real DB)', () => {
  test('sends missing/partial requirements but not actively waived ones', async () => {
    const fixture = await createFixture();
    try {
      await seedTrace(fixture.ticketId, 'FR1', 'missing');
      await seedTrace(fixture.ticketId, 'FR2', 'partial', {
        reason: 'accepted for now',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
      await seedTrace(fixture.ticketId, 'FR3', 'missing', {
        reason: 'expired waiver',
        expiresAt: new Date(Date.now() - 86_400_000).toISOString(),
      });
      await seedTrace(fixture.ticketId, 'FR4', 'missing', {
        reason: 'no expiry',
      });
      await seedTrace(fixture.ticketId, 'FR5', 'verified');

      const rows = await new FixQueueService().listQueue(fixture.projectId);
      const row = rows.find(item => String(item.ticket_id) === String(fixture.ticketId));

      expect(row).toBeTruthy();
      // FR2/FR4 are actively waived; FR5 is verified.
      expect(row.requirement_ids).toEqual(['FR1', 'FR3']);
    } finally {
      await cleanup(fixture);
    }
  });
});
