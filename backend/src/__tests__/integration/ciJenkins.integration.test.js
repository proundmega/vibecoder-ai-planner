process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY
  || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const path = require('path');
const { runMigrationFile } = require('./migrationSupport');
const { encrypt } = require('../../utils/crypto');
const { CiIntegrationService } = require('../../services/CiIntegrationService');
const { CiBuildReconciler } = require('../../services/CiBuildReconciler');

const MIGRATION = path.join(__dirname, '../../migrations/088_ci_jenkins.sql');
const ROLLBACK = path.join(__dirname, '../../migrations/088_ci_jenkins_rollback.sql');
const SHA = 'a'.repeat(40);

async function fixture(db = global.db) {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'CI Test', 'project_admin') RETURNING id`,
    [`ci-${stamp}@example.test`]
  );
  const project = await db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`CI Project ${stamp}`, user.rows[0].id]
  );
  const ticket = await db.query(
    `INSERT INTO tickets (project_id, title, description, status, phase, reviewed_sha)
     VALUES ($1, 'CI ticket', 'CI ticket', 'review', 'review', $2) RETURNING id`,
    [project.rows[0].id, SHA]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
  };
}

class ClientWrapper {
  constructor(client) { this.client = client; }
  query(text, params) { return this.client.query(text, params); }
}

describe('fg-140 Jenkins CI integration (real PostgreSQL)', () => {
  test('migration 088 applies/rolls back and enforces unique replay/active rows and SET NULL audit refs', async () => {
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      const exec = new ClientWrapper(client);
      await runMigrationFile(ROLLBACK, exec);
      const dropped = await client.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])`,
        [['project_ci_configs', 'ci_builds', 'ci_audit_events', 'ci_webhook_deliveries']]
      );
      expect(dropped.rows).toEqual([]);

      await runMigrationFile(MIGRATION, exec);
      const tables = await client.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])
          ORDER BY table_name`,
        [['project_ci_configs', 'ci_builds', 'ci_audit_events', 'ci_webhook_deliveries']]
      );
      expect(tables.rows.map(row => row.table_name)).toEqual([
        'ci_audit_events', 'ci_builds', 'ci_webhook_deliveries', 'project_ci_configs',
      ]);

      const f = await fixture(client);
      await client.query(
        `INSERT INTO project_ci_configs
           (project_id, base_url, username, api_token_encrypted, allowed_jobs, default_job)
         VALUES ($1, 'https://jenkins.example', 'ci-user', $2, ARRAY['build'], 'build')`,
        [f.projectId, encrypt('token')]
      );
      const build = await client.query(
        `INSERT INTO ci_builds
           (project_id, ticket_id, job_path, check_name, head_sha, idempotency_key)
         VALUES ($1, $2, 'build', 'jenkins', $3, $4) RETURNING id`,
        [f.projectId, f.ticketId, SHA, `k-${f.ticketId}`]
      );
      await client.query('SAVEPOINT dup_build');
      await expect(client.query(
        `INSERT INTO ci_builds
           (project_id, ticket_id, job_path, check_name, head_sha, idempotency_key)
         VALUES ($1, $2, 'build', 'jenkins', $3, $4)`,
        [f.projectId, f.ticketId, SHA, `k2-${f.ticketId}`]
      )).rejects.toThrow(/duplicate key/);
      await client.query('ROLLBACK TO SAVEPOINT dup_build');

      await client.query(
        `INSERT INTO ci_webhook_deliveries
           (project_id, delivery_id, payload_sha256)
         VALUES ($1, 'delivery-1', $2)`,
        [f.projectId, 'a'.repeat(64)]
      );
      await client.query('SAVEPOINT dup_delivery');
      await expect(client.query(
        `INSERT INTO ci_webhook_deliveries
           (project_id, delivery_id, payload_sha256)
         VALUES ($1, 'delivery-1', $2)`,
        [f.projectId, 'b'.repeat(64)]
      )).rejects.toThrow(/duplicate key/);
      await client.query('ROLLBACK TO SAVEPOINT dup_delivery');

      const audit = await client.query(
        `INSERT INTO ci_audit_events
           (project_id, ticket_id, build_id, event_type, actor_type, metadata)
         VALUES ($1, $2, $3, 'ci.build_started', 'system', '{}'::jsonb)
         RETURNING id`,
        [f.projectId, f.ticketId, build.rows[0].id]
      );
      await client.query(
        `INSERT INTO ci_audit_events
           (project_id, event_type, actor_type) VALUES ($1, 'ci.config_tested', 'human')`,
        [f.projectId]
      );
      await client.query('DELETE FROM tickets WHERE id = $1', [f.ticketId]);
      const retained = await client.query(
        `SELECT ticket_id, build_id FROM ci_audit_events WHERE id = $1`,
        [audit.rows[0].id]
      );
      expect(retained.rows[0]).toEqual({ ticket_id: null, build_id: null });
      const projectAudit = await client.query(
        `SELECT ticket_id, build_id FROM ci_audit_events
          WHERE project_id = $1 AND event_type = 'ci.config_tested'`,
        [f.projectId]
      );
      expect(projectAudit.rows[0]).toEqual({ ticket_id: null, build_id: null });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  test('manager reconciler sweep decrypts stored Jenkins credentials and reconciles a queued build', async () => {
    const savedFlag = process.env.CI_INTEGRATION_ENABLED;
    process.env.CI_INTEGRATION_ENABLED = 'true';
    const f = await fixture();
    try {
      await global.db.query(
        `INSERT INTO project_ci_configs
           (project_id, base_url, username, api_token_encrypted, allowed_jobs, default_job)
         VALUES ($1, 'https://jenkins.example', 'ci-user', $2, ARRAY['build'], 'build')`,
        [f.projectId, encrypt('manager-decrypt-token')]
      );
      const build = await global.db.query(
        `INSERT INTO ci_builds
           (project_id, ticket_id, job_path, check_name, head_sha, idempotency_key,
            status, queue_id)
         VALUES ($1, $2, 'build', 'jenkins', $3, $4, 'queued', 77)
         RETURNING id`,
        [f.projectId, f.ticketId, SHA, `manager-reconcile-${f.ticketId}`]
      );
      const getQueueItem = jest.fn().mockResolvedValue({
        status: 'running',
        buildNumber: 9,
        buildUrl: 'https://jenkins.example/job/build/9/',
      });
      const service = new CiIntegrationService({
        db: global.db,
        client: { getQueueItem },
      });
      const reconciler = new CiBuildReconciler({ db: global.db, ci: service });

      const result = await reconciler.sweep({ limit: 10 });

      expect(result.scanned).toBeGreaterThanOrEqual(1);
      expect(result.failed).toBe(0);
      expect(getQueueItem).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: 'https://jenkins.example',
          username: 'ci-user',
          apiToken: 'manager-decrypt-token',
        }),
        '77'
      );
      const row = await global.db.query(
        'SELECT status, build_number FROM ci_builds WHERE id = $1',
        [build.rows[0].id]
      );
      expect(row.rows[0]).toEqual({ status: 'running', build_number: '9' });
    } finally {
      await global.db.query('DELETE FROM projects WHERE id = $1', [f.projectId]);
      await global.db.query('DELETE FROM users WHERE id = $1', [f.userId]);
      if (savedFlag === undefined) delete process.env.CI_INTEGRATION_ENABLED;
      else process.env.CI_INTEGRATION_ENABLED = savedFlag;
    }
  });

  test('concurrent same-SHA trigger is idempotent and disabled config blocks triggers', async () => {
    const savedFlag = process.env.CI_INTEGRATION_ENABLED;
    process.env.CI_INTEGRATION_ENABLED = 'true';
    const f = await fixture();
    try {
      await global.db.query(
        `INSERT INTO project_ci_configs
           (project_id, base_url, username, api_token_encrypted, allowed_jobs, default_job)
         VALUES ($1, 'https://jenkins.example', 'ci-user', $2, ARRAY['build'], 'build')`,
        [f.projectId, encrypt('token')]
      );
      const triggerBuild = jest.fn().mockResolvedValue({
        queueId: 55,
        queueUrl: 'https://jenkins.example/queue/item/55/',
      });
      const service = new CiIntegrationService({
        db: global.db,
        client: { triggerBuild },
      });
      const results = await Promise.all([
        service.triggerBuild({
          ticketId: f.ticketId,
          requestedSha: SHA,
          job: 'build',
          actorType: 'agent',
          actorId: 5,
          runtimeId: 5,
        }),
        service.triggerBuild({
          ticketId: f.ticketId,
          requestedSha: SHA,
          job: 'build',
          actorType: 'agent',
          actorId: 5,
          runtimeId: 5,
        }),
      ]);
      expect(results[0].id).toBe(results[1].id);
      expect(triggerBuild).toHaveBeenCalledTimes(1);
      expect(results[0].status).toBe('queued');

      const row = await global.db.query(
        'SELECT COUNT(*)::int AS count FROM ci_builds WHERE ticket_id = $1',
        [f.ticketId]
      );
      expect(row.rows[0].count).toBe(1);
      const audit = await global.db.query(
        `SELECT COUNT(*)::int AS count FROM ci_audit_events
          WHERE project_id = $1 AND event_type = 'ci.build_triggered'`,
        [f.projectId]
      );
      expect(audit.rows[0].count).toBe(1);

      await global.db.query(
        'UPDATE project_ci_configs SET enabled = FALSE WHERE project_id = $1',
        [f.projectId]
      );
      await expect(service.triggerBuild({
        ticketId: f.ticketId,
        requestedSha: SHA,
        job: 'build',
      })).rejects.toMatchObject({ code: 'CI_DISABLED' });
    } finally {
      await global.db.query('DELETE FROM projects WHERE id = $1', [f.projectId]);
      await global.db.query('DELETE FROM users WHERE id = $1', [f.userId]);
      if (savedFlag === undefined) delete process.env.CI_INTEGRATION_ENABLED;
      else process.env.CI_INTEGRATION_ENABLED = savedFlag;
    }
  });
});
