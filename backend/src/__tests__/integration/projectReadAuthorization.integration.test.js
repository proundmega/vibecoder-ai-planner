const TicketService = require('../../services/TicketService');
const ProjectService = require('../../services/ProjectService');
const Ticket = require('../../models/ticket');
const { ValidationError, ForbiddenError } = require('../../errors/HttpError');
const { pool: storePool } = require('../../db');

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('fg-175 project read authorization and write dependency graph (real PostgreSQL)', () => {
  let ownerId;
  let memberId;
  let projectAdminId;
  let ticketOwnerId;
  let projectId;
  let ticketA;
  let ticketB;

  async function insertUser(label, role) {
    const result = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, $2, 'x', $3) RETURNING id`,
      [`fg175-${label}-${suffix}@example.test`, `fg175 ${label}`, role]
    );
    return result.rows[0].id;
  }

  beforeAll(async () => {
    ownerId = await insertUser('owner', 'member');
    memberId = await insertUser('member', 'member');
    projectAdminId = await insertUser('admin', 'project_admin');
    ticketOwnerId = await insertUser('ticket-owner', 'member');

    const project = await global.db.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`fg175 auth project ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;

    await global.db.query(
      `INSERT INTO project_memberships (project_id, user_id, role)
       VALUES ($1, $2, 'member')`,
      [projectId, memberId]
    );

    const a = await global.db.query(
      `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
       VALUES ($1, 'Ticket A', 'owned by non-member', 'backlog', 'draft', $2)
       RETURNING id`,
      [projectId, ticketOwnerId]
    );
    ticketA = a.rows[0].id;
    const b = await global.db.query(
      `INSERT INTO tickets (project_id, title, description, status, phase, owner_id, depends_on)
       VALUES ($1, 'Ticket B', 'depends on A', 'backlog', 'draft', $2, $3::bigint[])
       RETURNING id`,
      [projectId, ownerId, [ticketA]]
    );
    ticketB = b.rows[0].id;
  });

  afterAll(async () => {
    await global.db.query('DELETE FROM tickets WHERE project_id = $1', [projectId]);
    await global.db.query('DELETE FROM project_memberships WHERE project_id = $1', [projectId]);
    await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await global.db.query(
      'DELETE FROM users WHERE id = ANY($1::bigint[])',
      [[ownerId, memberId, projectAdminId, ticketOwnerId]]
    );
    await storePool.end();
  });

  test('SQL read predicate admits owner/member/super_admin and denies non-members', async () => {
    const idsFor = async (query) => (await query).map((row) => String(row.id)).sort();
    const expected = [String(ticketA), String(ticketB)].sort();

    expect(await idsFor(Ticket.findByProject(projectId, ownerId, 'member'))).toEqual(expected);
    expect(await idsFor(Ticket.findByProject(projectId, memberId, 'member'))).toEqual(expected);
    expect(await idsFor(Ticket.findByProject(projectId, null, 'super_admin'))).toEqual(expected);
    // project_admin and ticket owner without membership are not project-list read bypasses
    // (the ticket-detail owner exception lives in TicketService.getOne).
    expect(await Ticket.findByProject(projectId, projectAdminId, 'project_admin')).toEqual([]);
    expect(await Ticket.findByProject(projectId, ticketOwnerId, 'member')).toEqual([]);

    expect(await idsFor(Ticket.findByStatus(projectId, 'backlog', null, ownerId, 'member')))
      .toEqual(expected);
    expect(await Ticket.findByStatus(projectId, 'backlog', null, projectAdminId, 'project_admin'))
      .toEqual([]);
    expect(await Ticket.findByStatus(projectId, 'backlog')).toEqual([]);
    // Scheduler path is explicit, not the general caller-scoped read.
    expect(await idsFor(Ticket.findByStatusForScheduler(projectId, 'backlog'))).toEqual(expected);
  });

  test('write-policy dependency graph preserves cycle detection for non-member write actors', async () => {
    const expected = [String(ticketA), String(ticketB)].sort();
    const idsFor = async (query) => (await query).map((row) => String(row.id)).sort();

    expect(await idsFor(
      Ticket.findByProjectForDependencyGraph(projectId, projectAdminId, 'project_admin')))
      .toEqual(expected);
    expect(await idsFor(
      Ticket.findByProjectForDependencyGraph(projectId, ticketOwnerId, 'member')))
      .toEqual(expected);
    // Unknown outsiders still get no rows from the write-policy query.
    expect(await Ticket.findByProjectForDependencyGraph(projectId, 999999999, 'member'))
      .toEqual([]);

    await expect(
      TicketService.update(String(ticketA), { dependsOn: [String(ticketB)] }, String(projectAdminId), 'project_admin')
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      TicketService.update(String(ticketA), { dependsOn: [String(ticketB)] }, String(ticketOwnerId), 'member')
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test('getMemberships authorizes direct service calls', async () => {
    await expect(ProjectService.getMemberships(String(projectId)))
      .rejects.toBeInstanceOf(ForbiddenError);
    await expect(ProjectService.getMemberships(String(projectId), String(projectAdminId), 'project_admin'))
      .rejects.toBeInstanceOf(ForbiddenError);

    const rows = await ProjectService.getMemberships(String(projectId), String(ownerId), 'member');
    expect(rows.map((row) => String(row.user_id))).toContain(String(memberId));
  });
});
