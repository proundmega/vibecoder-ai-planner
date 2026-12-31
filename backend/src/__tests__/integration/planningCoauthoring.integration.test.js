const crypto = require('crypto');
const PlanningDraftService = require('../../services/PlanningDraftService').PlanningDraftService;
const TicketPlanningService = require('../../services/TicketPlanningService');

const FILE_KEY = '01_ARCHITECT_REQUIREMENT.md';
const CONTENT = `# Requirement

## Assumptions
| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Database is reachable | Apply fails | Integration test |

## Failure modes and recovery
| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Lock timeout | Concurrent write | Apply error | Retry | Retry apply |
`;

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

async function createFixture() {
  const db = global.db;
  const user = await db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Planning Coauthor', 'project_admin') RETURNING id`,
    [`planning-draft-${suffix}-${Math.random()}@example.test`]
  );
  const userId = user.rows[0].id;
  const project = await db.query(
    'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`Planning Draft ${suffix}`, userId]
  );
  const projectId = project.rows[0].id;
  const ticket = await db.query(
    `INSERT INTO tickets (project_id, title, description, status, template_schema, owner_id)
     VALUES ($1, 'Planning draft concurrency', 'Test concurrent apply', 'backlog', 'architecture', $2)
     RETURNING id`,
    [projectId, userId]
  );
  return { userId, projectId, ticketId: ticket.rows[0].id };
}

async function cleanupFixture({ userId, projectId }) {
  const db = global.db;
  await db.query('DELETE FROM tickets WHERE project_id = $1', [projectId]);
  await db.query('DELETE FROM projects WHERE id = $1', [projectId]);
  await db.query('DELETE FROM users WHERE id = $1', [userId]);
}

function makeService() {
  return new PlanningDraftService({
    db: global.db,
    modelClient: {},
    accessService: { assertProjectMember: async () => undefined },
    planningService: TicketPlanningService,
    readinessService: { refreshReadyState: async () => undefined },
    usageLogger: { log: async () => undefined },
  });
}

async function manualSave(ticketId, content, userId) {
  const client = await global.db.connect();
  try {
    await client.query('BEGIN');
    const version = await TicketPlanningService.upsertWithClient(
      client,
      ticketId,
      FILE_KEY,
      content,
      userId
    );
    await client.query('COMMIT');
    return version;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function insertDraft({ ticketId, projectId, userId, baseVersion = null, baseContent = '' }) {
  const inserted = await global.db.query(
    `INSERT INTO ticket_planning_drafts
       (ticket_id, project_id, file_key, template_name, base_version,
        base_content_hash, content, diff, status, provider, model,
        metadata, created_by)
     VALUES ($1, $2, $3, 'architecture', $4, $5, $6, '{}'::jsonb, 'draft',
             'openai', 'gpt-4o-mini', $7::jsonb, $8)
     RETURNING *`,
    [
      ticketId,
      projectId,
      FILE_KEY,
      baseVersion,
      sha256(baseContent),
      CONTENT,
      JSON.stringify({
        schemaVersion: 1,
        requiredSections: ['Assumptions', 'Failure modes and recovery'],
      }),
      userId,
    ]
  );
  return inserted.rows[0];
}

describe('fg-182 planning draft concurrency (real PostgreSQL)', () => {
  const originalEnabled = process.env.PLANNING_DRAFT_ENABLED;
  let fixture;

  beforeEach(async () => {
    process.env.PLANNING_DRAFT_ENABLED = 'true';
    fixture = await createFixture();
  });

  afterEach(async () => {
    if (originalEnabled === undefined) delete process.env.PLANNING_DRAFT_ENABLED;
    else process.env.PLANNING_DRAFT_ENABLED = originalEnabled;
    if (fixture) await cleanupFixture(fixture);
    fixture = null;
  });

  test('two concurrent draft applies cannot both succeed or lose a version', async () => {
    const service = makeService();
    const draftA = await insertDraft(fixture);
    const draftB = await insertDraft(fixture);
    const owner = { userId: Number(fixture.userId), role: 'project_admin' };

    const results = await Promise.allSettled([
      service.applyDraft(String(fixture.ticketId), draftA.id, owner, { expectedVersion: 0 }),
      service.applyDraft(String(fixture.ticketId), draftB.id, owner, { expectedVersion: 0 }),
    ]);

    const fulfilled = results.filter(result => result.status === 'fulfilled');
    const rejected = results.filter(result => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      statusCode: 409,
      code: 'PLANNING_DRAFT_STALE',
    });

    const versions = await global.db.query(
      `SELECT version, content FROM ticket_planning
        WHERE ticket_id = $1 AND file_key = $2
        ORDER BY version`,
      [fixture.ticketId, FILE_KEY]
    );
    expect(versions.rows.map(row => Number(row.version))).toEqual([1]);
    expect(versions.rows[0].content).toBe(CONTENT);

    const drafts = await global.db.query(
      `SELECT id, status, applied_file_version
         FROM ticket_planning_drafts
        WHERE ticket_id = $1
        ORDER BY created_at, id`,
      [fixture.ticketId]
    );
    expect(drafts.rows.filter(row => row.status === 'applied')).toHaveLength(1);
    expect(drafts.rows.filter(row => row.status === 'draft')).toHaveLength(1);
  });

  test('draft apply racing a manual save never reports success for a lost write', async () => {
    const service = makeService();
    const baseContent = '# Existing\n';
    await global.db.query(
      `INSERT INTO ticket_planning (ticket_id, file_key, content, version, created_by)
       VALUES ($1, $2, $3, 1, $4)`,
      [fixture.ticketId, FILE_KEY, baseContent, fixture.userId]
    );
    const draft = await insertDraft({
      ...fixture,
      baseVersion: 1,
      baseContent,
    });
    const owner = { userId: Number(fixture.userId), role: 'project_admin' };

    const results = await Promise.allSettled([
      service.applyDraft(String(fixture.ticketId), draft.id, owner, { expectedVersion: 1 }),
      manualSave(
        String(fixture.ticketId),
        '# Manual save\n',
        String(fixture.userId)
      ),
    ]);

    const fulfilled = results.filter(result => result.status === 'fulfilled');
    const versions = await global.db.query(
      `SELECT version, content FROM ticket_planning
        WHERE ticket_id = $1 AND file_key = $2
        ORDER BY version`,
      [fixture.ticketId, FILE_KEY]
    );
    const savedVersions = versions.rows.map(row => Number(row.version));
    expect(savedVersions[0]).toBe(1);
    expect(new Set(savedVersions).size).toBe(savedVersions.length);
    if (fulfilled.length === 2) {
      expect(savedVersions).toEqual([1, 2, 3]);
      expect(versions.rows.map(row => row.content)).toEqual(
        expect.arrayContaining(['# Existing\n', CONTENT, '# Manual save\n'])
      );
    } else {
      expect(results[0].status).toBe('rejected');
      expect(results[0].reason).toMatchObject({ code: 'PLANNING_DRAFT_STALE' });
      expect(savedVersions).toEqual([1, 2]);
      const draftRow = await global.db.query(
        'SELECT status FROM ticket_planning_drafts WHERE id = $1',
        [draft.id]
      );
      expect(draftRow.rows[0].status).toBe('draft');
    }
  });
});
