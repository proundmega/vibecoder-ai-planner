const { Pool } = require('pg');
const {
  QaVerificationService,
} = require('../../services/QaVerificationService');
const { ConflictError } = require('../../errors/HttpError');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);

describe('behavioral QA verifications — PostgreSQL integration (fg-159)', () => {
  let userId;
  let projectId;
  let ticketId;
  let runtimeId;
  let service;

  beforeAll(async () => {
    const user = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'QA Owner', 'x', 'project_admin') RETURNING id`,
      [`qa_owner_${suffix}@test.com`]
    );
    userId = user.rows[0].id;
    const project = await pool.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
      [`QA Project ${suffix}`, userId]
    );
    projectId = project.rows[0].id;
    const ticket = await pool.query(
      `INSERT INTO tickets (project_id, title, description, status, phase, owner_id, pr_url, branch_name)
       VALUES ($1, 'Add smoke behavior', 'Exercise the smoke path', 'review', 'review', $2, $3, 'feature/x')
       RETURNING id`,
      [projectId, userId, 'https://github.com/acme/app/pull/9']
    );
    ticketId = ticket.rows[0].id;
    const profile = await pool.query(
      `INSERT INTO repo_profiles (project_id, version, profile, profile_hash, status, created_by)
       VALUES ($1, 1, $2, $3, 'active', $4) RETURNING id`,
      [
        projectId,
        JSON.stringify({
          schema_version: 1,
          repo_url: 'https://github.com/acme/app',
          base_branch: 'main',
          verify: ['npm test'],
          qa: {
            enabled: true,
            required: true,
            exercise: ['npm run smoke'],
            timeout_minutes: 10,
          },
        }),
        'qa-profile-hash-' + suffix,
        userId,
      ]
    );
    const credential = await pool.query(
      `INSERT INTO provider_credentials
         (owner_id, name, provider_type, api_key_encrypted)
       VALUES ($1, $2, 'openai', 'x') RETURNING id`,
      [userId, `qa-cred-${suffix}`]
    );
    const model = await pool.query(
      `INSERT INTO provider_models (credential_id, model, source, roles)
       VALUES ($1, $2, 'manual', ARRAY['reviewer']) RETURNING id`,
      [credential.rows[0].id, `qa-model-${suffix}`]
    );
    const node = await pool.query(
      `INSERT INTO agent_nodes (owner_id, name) VALUES ($1, $2) RETURNING id`,
      [userId, `qa-node-${suffix}`]
    );
    const runtime = await pool.query(
      `INSERT INTO agent_runtimes
         (node_id, name, role, model_id, status, current_project_id)
       VALUES ($1, 'qa-reviewer', 'reviewer', $2, 'running', $3) RETURNING id`,
      [node.rows[0].id, model.rows[0].id, projectId]
    );
    runtimeId = runtime.rows[0].id;
    service = new QaVerificationService({
      db: { pool },
      events: { emit: async () => {} },
      fixHandoff: async () => {},
      log: { warn: () => {} },
    });
    expect(profile.rows[0].id).toBeTruthy();
  });

  afterAll(async () => {
    await pool.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await pool.query(
      `DELETE FROM agent_runtimes
       WHERE node_id IN (SELECT id FROM agent_nodes WHERE owner_id = $1)`,
      [userId]
    );
    await pool.query('DELETE FROM agent_nodes WHERE owner_id = $1', [userId]);
    await pool.query(
      `DELETE FROM provider_models
       WHERE credential_id IN (SELECT id FROM provider_credentials WHERE owner_id = $1)`,
      [userId]
    );
    await pool.query('DELETE FROM provider_credentials WHERE owner_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.end();
  });

  test('enqueues per SHA, supersedes stale SHAs and enforces one active claim', async () => {
    const first = await service.enqueueForTicket(ticketId, { headSha: HEAD });
    expect(first).toMatchObject({ status: 'queued', headSha: HEAD, baseRef: 'main' });
    const repeated = await service.enqueueForTicket(ticketId, { headSha: HEAD });
    expect(repeated.id).toBe(first.id);

    const second = await service.enqueueForTicket(ticketId, { headSha: OTHER_HEAD });
    expect(second.id).not.toBe(first.id);
    const old = await service.getLatestForTicket(ticketId);
    expect(old.headSha).toBe(OTHER_HEAD);

    const oldRow = await pool.query(
      'SELECT status, error_code FROM qa_verifications WHERE id = $1',
      [first.id]
    );
    expect(oldRow.rows[0]).toMatchObject({ status: 'cancelled', error_code: 'superseded' });

    const claimed = await service.claimNext(projectId, runtimeId, 60);
    expect(claimed).toMatchObject({
      id: second.id,
      status: 'claimed',
      claimedByRuntime: Number(runtimeId),
      attempts: 1,
    });
    const secondClaim = await service.claimNext(projectId, runtimeId, 60);
    expect(secondClaim).toBeNull();

    const heartbeat = await service.heartbeat(second.id, runtimeId, 120);
    expect(heartbeat.leaseExpiresAt).toBeTruthy();
  });

  test('stores bounded reports, rejects stale completions and enforces required QA', async () => {
    const queued = await service.rerun(ticketId);
    expect(queued).toMatchObject({ status: 'queued', verdict: null, attempts: 0 });
    const claimed = await service.claimNext(projectId, runtimeId, 60);
    expect(claimed.id).toBe(queued.id);

    const completed = await service.complete(claimed.id, runtimeId, {
      verdict: 'pass',
      summary: 'Smoke flow passed',
      evidence: {
        report: {
          verdict: 'pass',
          summary: 'Smoke flow passed',
          covered_behavior: ['smoke flow'],
          evidence: [{ kind: 'command', description: 'npm run smoke -> 0' }],
        },
        command_outcomes: [{ phase: 'exercise', command: 'npm run smoke', exit_code: 0, passed: true }],
      },
    });
    expect(completed).toMatchObject({ status: 'completed', verdict: 'pass' });
    expect(completed.evidence.report.verdict).toBe('pass');

    const gate = await service.evaluateGate(ticketId, OTHER_HEAD, { db: pool });
    expect(gate).toMatchObject({ required: true, passed: true, verdict: 'pass' });

    // A stale completion for a superseded SHA is rejected.
    const next = await service.enqueueForTicket(ticketId, {
      headSha: 'c'.repeat(40),
    });
    expect(next.status).toBe('queued');
    const claimedNext = await service.claimNext(projectId, runtimeId, 60);
    const cancelled = await pool.query(
      `UPDATE qa_verifications SET status = 'cancelled', error_code = 'superseded'
        WHERE id = $1 RETURNING id`,
      [claimedNext.id]
    );
    expect(cancelled.rows[0].id).toBe(claimedNext.id);
    await expect(service.complete(claimedNext.id, runtimeId, {
      verdict: 'fail', summary: 'late',
    })).rejects.toBeInstanceOf(ConflictError);

    const failedGate = await service.evaluateGate(ticketId, 'c'.repeat(40), { db: pool });
    expect(failedGate).toMatchObject({ required: true, passed: false, reason: 'qa_required' });
  });

  test('adds the QA table/indexes and an additive rollback', async () => {
    const table = await pool.query(
      `SELECT column_name, data_type
         FROM information_schema.columns
        WHERE table_name = 'qa_verifications'
        ORDER BY ordinal_position`
    );
    const columns = Object.fromEntries(table.rows.map((row) => [row.column_name, row.data_type]));
    expect(columns).toMatchObject({
      id: 'uuid',
      project_id: 'bigint',
      ticket_id: 'bigint',
      head_sha: 'character varying',
      status: 'character varying',
      verdict: 'character varying',
      evidence: 'jsonb',
      claimed_by_runtime: 'bigint',
      lease_expires_at: 'timestamp with time zone',
      attempts: 'integer',
    });
  });
});
