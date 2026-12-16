const path = require('path');
const { Pool } = require('pg');
const EvalService = require('../../services/EvalService');
const { SQL_FILES } = require('../../migrations/apply');
const { runMigrationFile } = require('./migrationSupport');

const MIGRATION = path.join(__dirname, '../../migrations/087_eval_harness.sql');
const ROLLBACK = path.join(__dirname, '../../migrations/087_eval_harness_rollback.sql');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

function payload(runKey, overrides = {}) {
  return {
    runKey,
    kind: 'coding',
    configHash: `cfg-${runKey}`,
    model: 'model-a',
    provider: 'provider-a',
    promptVersion: 'prompt-v1',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:05:00.000Z',
    metadata: { suite: 'integration' },
    tasks: [
      {
        taskId: 'task-b',
        passed: true,
        guardBlocked: false,
        verifyPassed: true,
        costUsd: 1.0,
        tokens: 10,
        durationMs: 100,
        diff: { files: 2, lines: 20 },
        failureReasons: [],
        logsPath: `logs/${runKey}/task-b.log`,
      },
      {
        taskId: 'task-a',
        passed: false,
        guardBlocked: null,
        verifyPassed: false,
        costUsd: 0,
        tokens: 5,
        durationMs: 50,
        diff: { files: 1, lines: 2 },
        failureReasons: ['verification_failed'],
        logsPath: `logs/${runKey}/task-a.log`,
      },
    ],
    ...overrides,
  };
}

describe('fg-37 migration 087 on real PostgreSQL', () => {
  test('applies, rolls back and re-applies inside a transaction', async () => {
    const client = await global.db.connect();
    try {
      await client.query('BEGIN');
      await runMigrationFile(ROLLBACK, { query: (...args) => client.query(...args) });
      const dropped = await client.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])`,
        [['eval_runs', 'eval_tasks']]
      );
      expect(dropped.rows).toEqual([]);

      await runMigrationFile(MIGRATION, { query: (...args) => client.query(...args) });
      const tables = await client.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = ANY($1::text[])
          ORDER BY table_name`,
        [['eval_runs', 'eval_tasks']]
      );
      expect(tables.rows.map((row) => row.table_name)).toEqual(['eval_runs', 'eval_tasks']);

      const unique = await client.query(
        `SELECT conrelid::regclass::text AS table_name,
                pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE conrelid IN ('eval_runs'::regclass, 'eval_tasks'::regclass)
            AND contype = 'u'
          ORDER BY table_name`
      );
      expect(unique.rows.some((row) => (
        row.table_name === 'eval_runs'
          && row.definition.includes('project_id')
          && row.definition.includes('run_key')
      ))).toBe(true);
      expect(unique.rows.some((row) => (
        row.table_name === 'eval_tasks'
          && row.definition.includes('run_id')
          && row.definition.includes('task_id')
      ))).toBe(true);

      const indexes = await client.query(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname = ANY($1::text[])
          ORDER BY indexname`,
        [['idx_eval_runs_project_finished', 'idx_eval_tasks_run']]
      );
      expect(indexes.rows.map((row) => row.indexname)).toEqual([
        'idx_eval_runs_project_finished', 'idx_eval_tasks_run',
      ]);

      await runMigrationFile(ROLLBACK, { query: (...args) => client.query(...args) });
      const afterRollback = await client.query(
        "SELECT to_regclass('public.eval_runs') AS runs, to_regclass('public.eval_tasks') AS tasks"
      );
      expect(afterRollback.rows[0]).toEqual({ runs: null, tasks: null });

      await runMigrationFile(MIGRATION, { query: (...args) => client.query(...args) });
      const reapplied = await client.query(
        "SELECT to_regclass('public.eval_runs') AS name"
      );
      expect(reapplied.rows[0].name).toBe('eval_runs');
      await runMigrationFile(ROLLBACK, { query: (...args) => client.query(...args) });
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
});

describe('EvalService PostgreSQL persistence (FR9/FR10/NFR3)', () => {
  let ownerId;
  let projectId;
  let otherProjectId;

  beforeAll(async () => {
    const owner = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Eval Owner', 'x', 'project_admin') RETURNING id`,
      [`eval_owner_${suffix}@test.com`]
    );
    ownerId = owner.rows[0].id;
    const project = await pool.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Eval Project ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;
    const other = await pool.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Eval Other ${suffix}`, ownerId]
    );
    otherProjectId = other.rows[0].id;
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM eval_runs WHERE project_id = ANY($1)', [
      [projectId, otherProjectId],
    ]);
  });

  afterAll(async () => {
    await pool.query('DELETE FROM eval_runs WHERE project_id = ANY($1)', [
      [projectId, otherProjectId],
    ]);
    await pool.query('DELETE FROM projects WHERE id = ANY($1)', [
      [projectId, otherProjectId],
    ]);
    await pool.query('DELETE FROM users WHERE id = $1', [ownerId]);
    await pool.end();
  });

  test('registers 087 after 086', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names.indexOf('087_eval_harness.sql')).toBeGreaterThan(
      names.indexOf('086_autonomy_allow_decision.sql')
    );
  });

  test('fr9_persistsRunTasksReplayAndConflictsPerProject', async () => {
    const first = await EvalService.ingestRun(projectId, payload('run-a'));
    expect(first.replayed).toBe(false);
    expect(first.run.projectId).toBe(Number(projectId));
    expect(first.run.passRate).toBe(0.5);
    expect(first.tasks.map((task) => task.taskId)).toEqual(['task-a', 'task-b']);

    const replay = await EvalService.ingestRun(projectId, payload('run-a'));
    expect(replay.replayed).toBe(true);
    expect(replay.run.id).toBe(first.run.id);
    expect(replay.tasks).toHaveLength(2);

    const conflictInput = payload('run-a');
    conflictInput.tasks[0].passed = false;
    await expect(EvalService.ingestRun(projectId, conflictInput))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409 });

    const duplicateInput = payload('run-b');
    duplicateInput.tasks[1].taskId = duplicateInput.tasks[0].taskId;
    await expect(EvalService.ingestRun(projectId, duplicateInput))
      .rejects.toMatchObject({ code: 'DUPLICATE_TASK_ID', statusCode: 409 });

    const otherProject = await EvalService.ingestRun(otherProjectId, payload('run-a'));
    expect(otherProject.replayed).toBe(false);
    expect(otherProject.run.id).not.toBe(first.run.id);

    const stored = await pool.query(
      `SELECT r.id, COUNT(t.id)::int AS task_count
         FROM eval_runs r LEFT JOIN eval_tasks t ON t.run_id = r.id
        WHERE r.project_id = $1 AND r.run_key = 'run-a'
        GROUP BY r.id`,
      [projectId]
    );
    expect(stored.rows).toEqual([{ id: first.run.id, task_count: 2 }]);
  });

  test('fr9_fr10_scopesListDetailTrendsAndReportToProject', async () => {
    const older = await EvalService.ingestRun(projectId, payload('older', {
      finishedAt: '2026-12-16T10:05:00.000Z',
    }));
    const newer = await EvalService.ingestRun(projectId, payload('newer', {
      finishedAt: '2026-12-16T11:05:00.000Z',
    }));
    const other = await EvalService.ingestRun(otherProjectId, payload('other', {
      finishedAt: '2026-12-16T12:05:00.000Z',
    }));

    const runs = await EvalService.listRuns(projectId, { kind: 'coding', limit: 10 });
    expect(runs.map((run) => run.id)).toEqual([newer.run.id, older.run.id]);

    const trends = await EvalService.getTrends(projectId, { kind: 'coding', limit: 10 });
    expect(trends.map((point) => point.id)).toEqual([older.run.id, newer.run.id]);
    expect(trends.map((point) => point.finishedAt)).toEqual([
      '2026-12-16T10:05:00.000Z',
      '2026-12-16T11:05:00.000Z',
    ]);

    await expect(EvalService.getTrends(projectId, { kind: 'calibration', limit: 10 }))
      .resolves.toEqual([]);

    const detail = await EvalService.getRun(projectId, newer.run.id);
    expect(detail.run.runKey).toBe('newer');
    expect(detail.tasks.map((task) => task.taskId)).toEqual(['task-a', 'task-b']);
    expect(detail.report.summary).toMatchObject({
      runId: newer.run.id,
      totalTasks: 2,
      passedTasks: 1,
      allPassed: false,
    });
    expect(detail.report.json.schema_version).toBe(1);
    expect(detail.report.markdown).toContain('# Evaluation Report');
    expect(detail.report.markdown).toContain('newer');

    await expect(EvalService.getRun(projectId, other.run.id))
      .rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
  });

  test('nfr3_redactsSecretsInStoredRowsAndReports', async () => {
    const input = payload('secret-run', {
      metadata: { token: SECRET, note: `see ${SECRET}` },
      tasks: [{
        taskId: 'task-secret',
        passed: false,
        verifyPassed: false,
        guardBlocked: false,
        diff: { preview: `leaked ${SECRET}` },
        failureReasons: [`command printed ${SECRET}`],
        logsPath: 'logs/secret-run/task-secret.log',
      }],
    });
    const ingested = await EvalService.ingestRun(projectId, input);
    expect(JSON.stringify(ingested)).not.toContain(SECRET);

    const raw = await pool.query(
      `SELECT r.metadata::text AS metadata, t.diff::text AS diff,
              t.failure_reasons::text AS failure_reasons
         FROM eval_runs r JOIN eval_tasks t ON t.run_id = r.id
        WHERE r.id = $1`,
      [ingested.run.id]
    );
    expect(raw.rows[0].metadata).not.toContain(SECRET);
    expect(raw.rows[0].diff).not.toContain(SECRET);
    expect(raw.rows[0].failure_reasons).not.toContain(SECRET);
    expect(raw.rows[0].failure_reasons).toContain('[REDACTED]');

    const detail = await EvalService.getRun(projectId, ingested.run.id);
    expect(JSON.stringify(detail)).not.toContain(SECRET);
    expect(detail.report.markdown).not.toContain(SECRET);
  });
});
