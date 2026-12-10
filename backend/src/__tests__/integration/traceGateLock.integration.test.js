const RequirementTraceService = require('../../services/RequirementTraceService');

const SHA = 'c'.repeat(40);

async function createTicket() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Trace Gate Test', 'project_admin') RETURNING id`,
    [`trace-gate-${stamp}@example.test`]
  );
  const project = await global.db.query(
    'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`Trace Gate ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
     VALUES ($1, 'Trace gate lock', 'review the change', 'review', 'review', $2)
     RETURNING id`,
    [project.rows[0].id, user.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
  };
}

async function seedBlockedSnapshot(ticketId) {
  await global.db.query(
    `INSERT INTO ticket_requirement_trace_events
       (ticket_id, action, evidence_sha, actor_type)
     VALUES ($1, 'computed', $2, 'system')`,
    [ticketId, SHA]
  );
  await global.db.query(
    `INSERT INTO ticket_requirement_trace
       (ticket_id, requirement_id, status, evidence_sha)
     VALUES ($1, 'FR1', 'missing', $2)`,
    [ticketId, SHA]
  );
}

async function cleanup({ userId, projectId, ticketId }) {
  // 081 dropped the events FK, so delete the audit/snapshot rows explicitly.
  await global.db.query('DELETE FROM ticket_requirement_trace_events WHERE ticket_id = $1', [ticketId]);
  await global.db.query('DELETE FROM ticket_requirement_trace WHERE ticket_id = $1', [ticketId]);
  await global.db.query('DELETE FROM tickets WHERE id = $1', [ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [userId]);
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function gateEventCount(ticketId) {
  const result = await global.db.query(
    `SELECT COUNT(*)::int AS count
       FROM ticket_requirement_trace_events
      WHERE ticket_id = $1 AND action = 'gate_blocked'`,
    [ticketId]
  );
  return result.rows[0].count;
}

describe('fg-51 trace gate audit locking (real DB)', () => {
  const originalMode = process.env.TRACEABILITY_GATE_MODE;

  afterEach(() => {
    if (originalMode === undefined) delete process.env.TRACEABILITY_GATE_MODE;
    else process.env.TRACEABILITY_GATE_MODE = originalMode;
  });

  test('migration 081 removes the events ticket FK and keeps the audit columns', async () => {
    const fk = await global.db.query(
      `SELECT conname
         FROM pg_constraint
        WHERE conrelid = 'ticket_requirement_trace_events'::regclass
          AND contype = 'f'
          AND conname = 'ticket_requirement_trace_events_ticket_id_fkey'`
    );
    expect(fk.rowCount).toBe(0);

    const columns = await global.db.query(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_name = 'ticket_requirement_trace_events'`
    );
    expect(columns.rows.map(row => row.column_name)).toEqual(
      expect.arrayContaining(['ticket_id', 'action', 'run_id'])
    );
  });

  test('warn records gate_blocked and returns while the caller holds the ticket lock', async () => {
    process.env.TRACEABILITY_GATE_MODE = 'warn';
    const fixture = await createTicket();
    await seedBlockedSnapshot(fixture.ticketId);
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT * FROM tickets WHERE id = $1 FOR UPDATE', [fixture.ticketId]);

      const started = Date.now();
      const result = await withTimeout(
        RequirementTraceService.assertGate(fixture.ticketId, { sha: SHA, db: client }),
        2000,
        'warn gate with the ticket row locked'
      );

      expect(result).toMatchObject({ mode: 'warn', allowed: true, blocked: true });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(await gateEventCount(fixture.ticketId)).toBe(1);
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await cleanup(fixture);
    }
  });

  test('enforce returns 409 and keeps the event while the caller holds the ticket lock', async () => {
    process.env.TRACEABILITY_GATE_MODE = 'enforce';
    const fixture = await createTicket();
    await seedBlockedSnapshot(fixture.ticketId);
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT * FROM tickets WHERE id = $1 FOR UPDATE', [fixture.ticketId]);

      await expect(withTimeout(
        RequirementTraceService.assertGate(fixture.ticketId, { sha: SHA, db: client }),
        2000,
        'enforce gate with the ticket row locked'
      )).rejects.toMatchObject({ code: 'TRACEABILITY_GATE_BLOCKED' });

      expect(await gateEventCount(fixture.ticketId)).toBe(1);
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await cleanup(fixture);
    }
  });
});
