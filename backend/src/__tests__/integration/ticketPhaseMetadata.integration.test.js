const PhaseService = require('../../services/PhaseService');
const { pool: storePool } = require('../../db');
const { NotFoundError } = require('../../errors/HttpError');

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('FLOW-4 phase transition metadata persistence (real PostgreSQL)', () => {
  let ownerId;
  let projectId;

  async function insertTicket({ phase = 'draft', title = 'Original title', description = 'Original description', priority = 'medium' } = {}) {
    const result = await global.db.query(
      `INSERT INTO tickets
         (project_id, title, description, status, phase, priority, owner_id)
       VALUES ($1, $2, $3, 'backlog', $4, $5, $6)
       RETURNING id`,
      [projectId, title, description, phase, priority, ownerId]
    );
    return result.rows[0].id;
  }

  beforeAll(async () => {
    const owner = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Phase Metadata Owner', 'x', 'project_admin') RETURNING id`,
      [`phase-meta-${suffix}@example.test`]
    );
    ownerId = owner.rows[0].id;
    const project = await global.db.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Phase Metadata Project ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;
  });

  afterEach(async () => {
    await global.db.query('DELETE FROM tickets WHERE project_id = $1', [projectId]);
  });

  afterAll(async () => {
    await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [ownerId]);
    await storePool.end();
  });

  test('draft -> planning persists title, description and priority in the same transaction', async () => {
    const id = await insertTicket({ phase: 'draft' });

    const result = await PhaseService.transition(
      String(id),
      'planning',
      'human',
      String(ownerId),
      {
        title: ' Updated draft title ',
        description: 'Updated description for planning',
        priority: 'high',
      }
    );

    expect(result).toMatchObject({ fromPhase: 'draft', toPhase: 'planning', status: 'backlog' });
    const ticket = (await global.db.query(
      'SELECT title, description, priority, phase, status FROM tickets WHERE id = $1',
      [id]
    )).rows[0];
    expect(ticket).toEqual({
      title: 'Updated draft title',
      description: 'Updated description for planning',
      priority: 'high',
      phase: 'planning',
      status: 'backlog',
    });
    const history = await global.db.query(
      `SELECT from_phase, to_phase, metadata FROM ticket_phases
        WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [id]
    );
    expect(history.rows[0]).toMatchObject({
      from_phase: 'draft',
      to_phase: 'planning',
      metadata: expect.objectContaining({ title: ' Updated draft title ', priority: 'high' }),
    });
  });

  test('planning -> plan_approved applies the template and saves plan notes atomically', async () => {
    const id = await insertTicket({ phase: 'planning' });

    const result = await PhaseService.transition(
      String(id),
      'plan_approved',
      'human',
      String(ownerId),
      { template: 'simple', content: '# Plan Notes\n\nDetails' }
    );

    expect(result).toMatchObject({ fromPhase: 'planning', toPhase: 'plan_approved' });
    const ticket = (await global.db.query(
      'SELECT template_schema, planning_status, phase, status FROM tickets WHERE id = $1',
      [id]
    )).rows[0];
    expect(ticket).toEqual({
      template_schema: 'simple',
      planning_status: 'in_progress',
      phase: 'plan_approved',
      status: 'backlog',
    });
    const files = await global.db.query(
      `SELECT file_key, content, created_by FROM ticket_planning
        WHERE ticket_id = $1 ORDER BY file_key`,
      [id]
    );
    expect(files.rows.map((row) => row.file_key).sort()).toEqual([
      '01_SIMPLE_TASKS.md',
      'planning.md',
    ]);
    expect(files.rows.find((row) => row.file_key === 'planning.md').content)
      .toBe('# Plan Notes\n\nDetails');
    expect(files.rows.every((row) => String(row.created_by) === String(ownerId))).toBe(true);
  });

  test('re-applying a template after existing files and retrying a rejected plan advances versions', async () => {
    const id = await insertTicket({ phase: 'planning' });
    await global.db.query(
      `INSERT INTO ticket_planning (ticket_id, file_key, content, version, created_by)
       VALUES ($1, '01_SIMPLE_TASKS.md', 'pre-existing tasks', 1, $2)`,
      [id, ownerId]
    );

    const first = await PhaseService.transition(
      String(id), 'plan_approved', 'human', String(ownerId),
      { template: 'simple', content: 'first notes' }
    );
    expect(first.toPhase).toBe('plan_approved');

    const rejected = await PhaseService.transition(
      String(id), 'planning', 'human', String(ownerId), { reason: 'needs edits' }
    );
    expect(rejected.toPhase).toBe('planning');

    const retried = await PhaseService.transition(
      String(id), 'plan_approved', 'human', String(ownerId),
      { template: 'simple', content: 'second notes' }
    );
    expect(retried.toPhase).toBe('plan_approved');

    const versions = await global.db.query(
      `SELECT file_key, version, content FROM ticket_planning
        WHERE ticket_id = $1 ORDER BY file_key, version`,
      [id]
    );
    const tasks = versions.rows.filter((row) => row.file_key === '01_SIMPLE_TASKS.md');
    expect(tasks.map((row) => row.version)).toEqual([1, 2, 3]);
    expect(tasks[0].content).toBe('pre-existing tasks');
    const notes = versions.rows.filter((row) => row.file_key === 'planning.md');
    expect(notes.map((row) => row.version)).toEqual([1, 2]);
    expect(notes.map((row) => row.content)).toEqual(['first notes', 'second notes']);
  });

  test('template failure rolls back the phase transition and writes no planning rows', async () => {
    const id = await insertTicket({ phase: 'planning' });

    await expect(
      PhaseService.transition(
        String(id),
        'plan_approved',
        'human',
        String(ownerId),
        { template: 'missing-custom-template', content: 'notes' }
      )
    ).rejects.toBeInstanceOf(NotFoundError);

    const ticket = (await global.db.query(
      'SELECT template_schema, phase, status FROM tickets WHERE id = $1',
      [id]
    )).rows[0];
    expect(ticket).toEqual({
      template_schema: null,
      phase: 'planning',
      status: 'backlog',
    });
    const files = await global.db.query(
      'SELECT COUNT(*)::int AS count FROM ticket_planning WHERE ticket_id = $1',
      [id]
    );
    expect(files.rows[0].count).toBe(0);
  });
});
