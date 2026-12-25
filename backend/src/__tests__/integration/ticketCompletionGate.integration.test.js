const TicketService = require('../../services/TicketService');
const ApprovalService = require('../../services/ApprovalService');
const PhaseService = require('../../services/PhaseService');
const { pool: storePool } = require('../../db');
const { CompletionApprovalRequiredError } = require('../../errors/HttpError');

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('FLOW-2 completion approval gate (real PostgreSQL)', () => {
  let ownerId;
  let projectId;

  async function insertReviewTicket() {
    const result = await global.db.query(
      `INSERT INTO tickets
         (project_id, title, description, status, phase, owner_id)
       VALUES ($1, 'Completion gate ticket', 'Review before done', 'review', 'human_approval', $2)
       RETURNING id`,
      [projectId, ownerId]
    );
    return result.rows[0].id;
  }

  async function state(id) {
    return (await global.db.query(
      'SELECT status, phase FROM tickets WHERE id = $1', [id]
    )).rows[0];
  }

  beforeAll(async () => {
    const owner = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Completion Owner', 'x', 'project_admin') RETURNING id`,
      [`completion-${suffix}@example.test`]
    );
    ownerId = owner.rows[0].id;
    const project = await global.db.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Completion Project ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;
  });

  afterEach(async () => {
    await global.db.query('DELETE FROM approval_requests WHERE ticket_id IN (SELECT id FROM tickets WHERE project_id = $1)', [projectId]);
    await global.db.query('DELETE FROM tickets WHERE project_id = $1', [projectId]);
  });

  afterAll(async () => {
    await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [ownerId]);
    await storePool.end();
  });

  test('rejects review -> done without plan, approval or override and leaves the row unchanged', async () => {
    const id = await insertReviewTicket();

    await expect(
      TicketService.updateStatus(String(id), 'done', String(ownerId), 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

    expect(await state(id)).toMatchObject({ status: 'review', phase: 'human_approval' });
  });

  test('failing content edit plus completion rolls back instead of bypassing the gate', async () => {
    const id = await insertReviewTicket();
    await global.db.query(
      `UPDATE tickets
          SET title = 'Completion gate ticket',
              description = 'Review before done',
              plan_approved_at = NOW(),
              planning_status = 'completed'
        WHERE id = $1`,
      [id]
    );

    await expect(
      TicketService.update(String(id), { title: 'x', status: 'done' }, String(ownerId), 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

    const row = (await global.db.query(
      `SELECT title, status, phase, plan_approved_at, planning_status
         FROM tickets WHERE id = $1`,
      [id]
    )).rows[0];
    expect(row).toMatchObject({
      title: 'Completion gate ticket',
      status: 'review',
      phase: 'human_approval',
      planning_status: 'completed',
    });
    expect(row.plan_approved_at).toBeTruthy();
  });

  test('approving a stale request on a non-review ticket rolls back and cannot authorize done', async () => {
    const id = await insertReviewTicket();
    const approval = await global.db.query(
      `INSERT INTO approval_requests (ticket_id, requested_by, status)
       VALUES ($1, $2, 'pending') RETURNING id`,
      [id, ownerId]
    );
    const approvalId = approval.rows[0].id;

    await TicketService.updateStatus(String(id), 'backlog', String(ownerId), 'project_admin');
    await expect(ApprovalService.approve(String(approvalId), String(ownerId)))
      .rejects.toThrow('Can only approve tickets in review status');

    const pending = await global.db.query(
      'SELECT status FROM approval_requests WHERE id = $1', [approvalId]
    );
    expect(pending.rows[0].status).toBe('pending');

    await TicketService.updateStatus(String(id), 'in_progress', String(ownerId), 'project_admin');
    await TicketService.updateStatus(String(id), 'review', String(ownerId), 'project_admin');
    await expect(
      TicketService.updateStatus(String(id), 'done', String(ownerId), 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);
    expect(await state(id)).toMatchObject({ status: 'review', phase: 'review' });
  });

  test('rejects an approved request that predates the current review cycle', async () => {
    const id = await insertReviewTicket();
    await global.db.query(
      `INSERT INTO approval_requests
         (ticket_id, requested_by, approved_by, status, approved_at)
       VALUES ($1, $2, $2, 'approved', NOW() - INTERVAL '1 hour')`,
      [id, ownerId]
    );
    await global.db.query(
      'UPDATE tickets SET updated_at = NOW() WHERE id = $1',
      [id]
    );

    await expect(
      TicketService.updateStatus(String(id), 'done', String(ownerId), 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

    expect(await state(id)).toMatchObject({ status: 'review', phase: 'human_approval' });
  });

  test('phase transition human_approval -> done is gated and succeeds with an approved plan', async () => {
    const id = await insertReviewTicket();

    await expect(
      PhaseService.transition(String(id), 'done', 'human', String(ownerId))
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);
    expect(await state(id)).toMatchObject({
      status: 'review',
      phase: 'human_approval',
    });

    await global.db.query(
      "UPDATE tickets SET plan_approved_at = NOW(), planning_status = 'completed' WHERE id = $1",
      [id]
    );
    const transition = await PhaseService.transition(String(id), 'done', 'human', String(ownerId));

    expect(transition).toMatchObject({
      fromPhase: 'human_approval',
      toPhase: 'done',
      status: 'done',
    });
    expect(await state(id)).toMatchObject({ status: 'done', phase: 'done' });
    const history = await global.db.query(
      `SELECT from_phase, to_phase FROM ticket_phases
        WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [id]
    );
    expect(history.rows[0]).toEqual({ from_phase: 'human_approval', to_phase: 'done' });
  });

  test('legacy deployed ticket already in done returns to done phase without completion facts', async () => {
    const ticket = await global.db.query(
      `INSERT INTO tickets
         (project_id, title, description, status, phase, owner_id)
       VALUES ($1, 'Legacy deployed ticket', 'Already done', 'done', 'deployed', $2)
       RETURNING id`,
      [projectId, ownerId]
    );
    const id = ticket.rows[0].id;

    const transition = await PhaseService.transition(String(id), 'done', 'human', String(ownerId));

    expect(transition).toMatchObject({
      fromPhase: 'deployed',
      toPhase: 'done',
      status: 'done',
    });
    expect(await state(id)).toMatchObject({ status: 'done', phase: 'done' });
  });

  test('allows review -> done with a committed approved plan', async () => {
    const id = await insertReviewTicket();
    await global.db.query(
      'UPDATE tickets SET plan_approved_at = NOW(), planning_status = $2 WHERE id = $1',
      [id, 'completed']
    );

    await TicketService.updateStatus(String(id), 'done', String(ownerId), 'project_admin');

    expect(await state(id)).toMatchObject({ status: 'done', phase: 'done' });
  });

  test('allows review -> done with an approved approval request', async () => {
    const id = await insertReviewTicket();
    await global.db.query(
      `INSERT INTO approval_requests
         (ticket_id, requested_by, approved_by, status, approved_at)
       VALUES ($1, $2, $2, 'approved', NOW())`,
      [id, ownerId]
    );

    await TicketService.updateStatus(String(id), 'done', String(ownerId), 'project_admin');

    expect(await state(id)).toMatchObject({ status: 'done', phase: 'done' });
  });

  test('allows review -> done with an active readiness override', async () => {
    const id = await insertReviewTicket();
    await global.db.query(
      `UPDATE tickets
          SET readiness_override_at = NOW(),
              readiness_override_by = $2,
              readiness_override_reason = 'audited completion override',
              readiness_override_expires_at = NOW() + INTERVAL '1 day'
        WHERE id = $1`,
      [id, ownerId]
    );

    await TicketService.updateStatus(String(id), 'done', String(ownerId), 'project_admin');

    expect(await state(id)).toMatchObject({ status: 'done', phase: 'done' });
  });

  test('rejects an expired readiness override', async () => {
    const id = await insertReviewTicket();
    await global.db.query(
      `UPDATE tickets
          SET readiness_override_at = NOW(),
              readiness_override_by = $2,
              readiness_override_reason = 'expired completion override',
              readiness_override_expires_at = NOW() - INTERVAL '1 hour'
        WHERE id = $1`,
      [id, ownerId]
    );

    await expect(
      TicketService.updateStatus(String(id), 'done', String(ownerId), 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

    expect(await state(id)).toMatchObject({ status: 'review', phase: 'human_approval' });
  });
});
