const TicketService = require('../../services/TicketService');
const PhaseService = require('../../services/PhaseService');
const Ticket = require('../../models/ticket');
const { pool: storePool } = require('../../db');

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('UX-3 ticket archive lifecycle (real PostgreSQL)', () => {
  let ownerId;
  let projectId;

  async function insertTicket({ status = 'done', title = 'Archive ticket' } = {}) {
    const result = await global.db.query(
      `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
       VALUES ($1, $2, 'Archive lifecycle test', $3, $4, $5) RETURNING id`,
      [projectId, title, status, status === 'done' ? 'done' : 'draft', ownerId]
    );
    return result.rows[0].id;
  }

  beforeAll(async () => {
    const user = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Archive Owner', 'x', 'project_admin') RETURNING id`,
      [`archive-${suffix}@example.test`]
    );
    ownerId = user.rows[0].id;
    const project = await global.db.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Archive Project ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;
  });

  afterAll(async () => {
    await global.db.query('DELETE FROM tickets WHERE project_id = $1', [projectId]);
    await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [ownerId]);
    await storePool.end();
  });

  test('archives done tickets out of default lists and restores them', async () => {
    const activeId = await insertTicket({ status: 'backlog', title: 'Active' });
    const doneId = await insertTicket({ status: 'done', title: 'Done ticket' });

    const before = await TicketService.findByProject(projectId, ownerId);
    expect(before.map((row) => String(row.id))).toEqual(
      expect.arrayContaining([String(activeId), String(doneId)])
    );

    await TicketService.archive(doneId, ownerId, 'project_admin');

    const active = await TicketService.findByProject(projectId, ownerId);
    expect(active.map((row) => String(row.id))).not.toContain(String(doneId));
    expect(active.map((row) => String(row.id))).toContain(String(activeId));

    const archived = await TicketService.findArchivedByProject(projectId, ownerId);
    expect(archived.map((row) => String(row.id))).toEqual([String(doneId)]);
    expect(archived[0].archivedAt).toBeTruthy();

    const byId = await Ticket.findById(doneId);
    expect(byId.archivedAt).toBeTruthy();

    // Archived tickets are read-only: editing, status writes and phase
    // transitions must not mutate them while archived_at remains set.
    await expect(
      TicketService.update(doneId, { title: 'Archived edit' }, ownerId, 'project_admin')
    ).rejects.toThrow('Archived tickets must be restored before editing');
    await expect(
      TicketService.updateStatus(doneId, 'review', ownerId, 'project_admin')
    ).rejects.toThrow('Archived tickets must be restored before changing status');
    await expect(
      TicketService.updateStatus(doneId, 'done', ownerId, 'project_admin')
    ).rejects.toThrow('Archived tickets must be restored before changing status');
    await expect(
      PhaseService.transition(String(doneId), 'in_progress', 'human', String(ownerId))
    ).rejects.toThrow('Archived tickets must be restored before changing phase');

    const unchanged = (await global.db.query(
      'SELECT title, status, phase, archived_at FROM tickets WHERE id = $1',
      [doneId]
    )).rows[0];
    expect(unchanged.title).toBe('Done ticket');
    expect(unchanged.status).toBe('done');
    expect(unchanged.phase).toBe('done');
    expect(unchanged.archived_at).not.toBeNull();

    await TicketService.restore(doneId, ownerId, 'project_admin');
    const restored = await Ticket.findById(doneId);
    expect(restored.archivedAt).toBeNull();
    await TicketService.update(doneId, { title: 'Restored edit' }, ownerId, 'project_admin');
    expect((await Ticket.findById(doneId)).title).toBe('Restored edit');
    expect((await TicketService.findArchivedByProject(projectId, ownerId)).map((row) => String(row.id)))
      .toEqual([]);
    expect((await TicketService.findByProject(projectId, ownerId)).map((row) => String(row.id)))
      .toContain(String(doneId));
  });

  test('refuses non-done archive and done deletion, including the guarded model update', async () => {
    const backlogId = await insertTicket({ status: 'backlog', title: 'Backlog' });
    const doneId = await insertTicket({ status: 'done', title: 'Done delete guard' });

    await expect(TicketService.archive(backlogId, ownerId, 'project_admin'))
      .rejects.toThrow('Only completed tickets can be archived');
    await expect(Ticket.delete(doneId)).resolves.toBe(false);

    await expect(TicketService.delete(doneId, ownerId, 'project_admin'))
      .rejects.toThrow('Completed tickets must be archived instead of deleted.');
    const doneRow = await global.db.query(
      'SELECT deleted_at, archived_at FROM tickets WHERE id = $1',
      [doneId]
    );
    expect(doneRow.rows[0]).toEqual({ deleted_at: null, archived_at: null });

    await expect(Ticket.delete(backlogId)).resolves.toBe(true);
  });
});
