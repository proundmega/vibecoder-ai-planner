const Ticket = require('../../models/ticket');
const TicketService = require('../../services/TicketService');
const HarnessRunService = require('../../services/HarnessRunService');
const { pool: storePool } = require('../../db');

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('FLOW-1 ticket phase/status synchronization (real PostgreSQL)', () => {
  let ownerId;
  let projectId;
  let runtimeId;

  async function insertTicket(overrides = {}) {
    const values = {
      status: 'backlog',
      phase: 'draft',
      assignedRuntimeId: null,
      lockedAt: null,
      grandfathered: false,
      ...overrides,
    };
    const result = await global.db.query(
      `INSERT INTO tickets
         (project_id, title, description, status, phase, owner_id,
          assigned_runtime_id, locked_at, readiness_grandfathered_at)
       VALUES ($1, 'Phase sync ticket', 'Committed phase assertion', $2, $3, $4,
               $5, $6, CASE WHEN $7 THEN NOW() ELSE NULL END)
       RETURNING id`,
      [
        projectId,
        values.status,
        values.phase,
        ownerId,
        values.assignedRuntimeId,
        values.lockedAt,
        values.grandfathered,
      ]
    );
    return result.rows[0].id;
  }

  async function ticketState(id) {
    const result = await global.db.query(
      'SELECT status, phase, assigned_runtime_id, deleted_at FROM tickets WHERE id = $1',
      [id]
    );
    return result.rows[0];
  }

  beforeAll(async () => {
    const owner = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Phase Sync Owner', 'x', 'project_admin') RETURNING id`,
      [`phase-sync-${suffix}@example.test`]
    );
    ownerId = owner.rows[0].id;
    const project = await global.db.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Phase Sync ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;
    const credential = await global.db.query(
      `INSERT INTO provider_credentials
         (owner_id, name, provider_type, api_key_encrypted)
       VALUES ($1, $2, 'openai', 'x') RETURNING id`,
      [ownerId, `phase-sync-cred-${suffix}`]
    );
    const model = await global.db.query(
      `INSERT INTO provider_models (credential_id, model, source, roles)
       VALUES ($1, $2, 'manual', ARRAY['worker']) RETURNING id`,
      [credential.rows[0].id, `phase-sync-model-${suffix}`]
    );
    const node = await global.db.query(
      'INSERT INTO agent_nodes (owner_id, name) VALUES ($1, $2) RETURNING id',
      [ownerId, `phase-sync-node-${suffix}`]
    );
    const runtime = await global.db.query(
      `INSERT INTO agent_runtimes
         (node_id, name, role, model_id, status, current_project_id)
       VALUES ($1, 'worker-1', 'worker', $2, 'running', $3) RETURNING id`,
      [node.rows[0].id, model.rows[0].id, projectId]
    );
    runtimeId = runtime.rows[0].id;
  });

  afterEach(async () => {
    const ids = (await global.db.query(
      'SELECT id FROM tickets WHERE project_id = $1', [projectId]
    )).rows.map(row => row.id);
    if (ids.length === 0) return;
    for (const table of [
      'ticket_fix_requests',
      'harness_usage',
      'usage_logs',
      'harness_leases',
      'harness_runs',
    ]) {
      await global.db.query(`DELETE FROM ${table} WHERE ticket_id = ANY($1)`, [ids]);
    }
    await global.db.query('DELETE FROM tickets WHERE id = ANY($1)', [ids]);
  });

  afterAll(async () => {
    const runtimes = await global.db.query(
      `SELECT r.id, r.node_id, r.model_id, c.id AS credential_id
         FROM agent_runtimes r
         JOIN agent_nodes n ON n.id = r.node_id
         JOIN provider_models m ON m.id = r.model_id
         JOIN provider_credentials c ON c.id = m.credential_id
        WHERE n.owner_id = $1`,
      [ownerId]
    );
    for (const row of runtimes.rows) {
      await global.db.query('DELETE FROM agent_runtimes WHERE id = $1', [row.id]);
      await global.db.query('DELETE FROM agent_nodes WHERE id = $1', [row.node_id]);
      await global.db.query('DELETE FROM provider_models WHERE id = $1', [row.model_id]);
      await global.db.query('DELETE FROM provider_credentials WHERE id = $1', [row.credential_id]);
    }
    await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [ownerId]);
    await storePool.end();
  });

  test('Ticket model persists status and phase together, including drift repair', async () => {
    const id = await insertTicket({ status: 'backlog', phase: 'draft' });

    const started = await Ticket.update(id, { status: 'in_progress' });
    expect(started).toMatchObject({ status: 'in_progress', phase: 'in_progress' });
    expect(await ticketState(id)).toMatchObject({
      status: 'in_progress',
      phase: 'in_progress',
    });

    const review = await Ticket.update(id, { status: 'review' });
    expect(review).toMatchObject({ status: 'review', phase: 'review' });
    expect(await ticketState(id)).toMatchObject({ status: 'review', phase: 'review' });

    await Ticket.update(id, { status: 'backlog' });
    expect(await ticketState(id)).toMatchObject({ status: 'backlog', phase: 'draft' });

    await global.db.query(
      "UPDATE tickets SET status = 'review', phase = 'draft' WHERE id = $1", [id]
    );
    await Ticket.update(id, { status: 'review' });
    expect(await ticketState(id)).toMatchObject({ status: 'review', phase: 'review' });

    await Ticket.updateStatus(id, 'done', ownerId);
    expect(await ticketState(id)).toMatchObject({ status: 'done', phase: 'done' });
  });

  test('Ticket.delete commits phase=done with the soft delete', async () => {
    const id = await insertTicket({ status: 'backlog', phase: 'draft' });

    await Ticket.delete(id);

    const state = await ticketState(id);
    expect(state).toMatchObject({ status: 'done', phase: 'done' });
    expect(state.deleted_at).not.toBeNull();
  });

  test('pickup and release commit matching phase values', async () => {
    const id = await insertTicket({
      status: 'backlog',
      phase: 'planning',
      grandfathered: true,
    });

    await TicketService.pickUpTicket(String(id), {
      runtimeId: String(runtimeId),
      operatorId: String(ownerId),
      role: 'project_admin',
    });
    expect(await ticketState(id)).toMatchObject({
      status: 'in_progress',
      phase: 'in_progress',
      assigned_runtime_id: runtimeId,
    });

    await TicketService.releaseTicket(String(id), {
      runtimeId: String(runtimeId),
    });
    expect(await ticketState(id)).toMatchObject({
      status: 'backlog',
      phase: 'draft',
      assigned_runtime_id: null,
    });
  });

  test('harness release commits phase=draft for an in-progress ticket', async () => {
    const id = await insertTicket({
      status: 'in_progress',
      phase: 'in_progress',
      assignedRuntimeId: runtimeId,
      lockedAt: new Date(),
    });
    const run = await HarnessRunService.startRun({
      ticketId: id,
      runtimeId,
      branch: 'harness/phase-sync-release',
    });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    const released = await HarnessRunService.releaseTicketForRun(run.id);

    expect(released).not.toBeNull();
    expect(await ticketState(id)).toMatchObject({
      status: 'backlog',
      phase: 'draft',
      assigned_runtime_id: null,
    });
  });

  test('harness adoption preserves a detailed human_approval phase for legacy status drift', async () => {
    const id = await insertTicket({
      status: 'in_progress',
      phase: 'human_approval',
      assignedRuntimeId: runtimeId,
      lockedAt: new Date(),
    });
    const run = await HarnessRunService.startRun({
      ticketId: id,
      runtimeId,
      branch: 'harness/phase-sync-adopt',
    });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      headSha: 'abc123',
      prUrl: 'https://example.test/pull/9',
    });
    await HarnessRunService.finishRun(run.id, { status: 'succeeded' });

    const reconciled = await HarnessRunService.reconcileRun(run.id);

    expect(reconciled.adopted).toBe(true);
    expect(await ticketState(id)).toMatchObject({
      status: 'review',
      phase: 'human_approval',
    });
  });
});
