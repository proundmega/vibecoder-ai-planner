const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Pool } = require('pg');
const {
  ArtifactRetentionService,
} = require('../../services/ArtifactRetentionService');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const NOW = new Date('2026-12-30T12:00:00.000Z');
const OLD = '2020-01-01T00:00:00.000Z';
const RECENT = '2026-12-29T00:00:00.000Z';
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('artifact retention cleanup (real DB, fg-167)', () => {
  let ownerId;
  let nodeId;
  let runtimeId;
  let uploadDir;
  const projects = {};
  const users = [];

  async function createProject(label, { enabled, days = 30 } = {}) {
    const project = await pool.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Artifact Retention ${label} ${suffix}`, ownerId]
    );
    const projectId = project.rows[0].id;
    projects[label] = projectId;
    if (enabled !== undefined) {
      await pool.query(
        `INSERT INTO harness_privacy_policies
           (project_id, artifact_retention_days, artifact_retention_enabled)
         VALUES ($1, $2, $3)`,
        [projectId, days, enabled]
      );
    }
    return projectId;
  }

  async function createTicket(projectId, title = 'artifact ticket') {
    const result = await pool.query(
      `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
       VALUES ($1, $2, 'artifact retention fixture', 'done', 'done', $3)
       RETURNING id`,
      [projectId, title, ownerId]
    );
    return result.rows[0].id;
  }

  async function addAttachment(projectId, ticketId, label, createdAt, storedPath) {
    const result = await pool.query(
      `INSERT INTO ticket_attachments
         (ticket_id, filename, content_type, size_bytes, stored_path, uploaded_by, created_at)
       VALUES ($1, $2, 'text/plain', 4, $3, $4, $5)
       RETURNING id`,
      [ticketId, `${label}.txt`, storedPath, ownerId, createdAt]
    );
    return result.rows[0].id;
  }

  function writeAttachmentFile(ticketId, label) {
    const dir = path.join(uploadDir, String(ticketId));
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, `${label}.txt`);
    fs.writeFileSync(filePath, 'data');
    return filePath;
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be set for integration tests');
    }
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fg167-uploads-'));
    const owner = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Artifact Owner', 'x', 'project_admin') RETURNING id`,
      [`artifact_owner_${suffix}@test.com`]
    );
    ownerId = owner.rows[0].id;
    users.push(ownerId);

    const node = await pool.query(
      `INSERT INTO agent_nodes (owner_id, name, status)
       VALUES ($1, $2, 'active') RETURNING id`,
      [ownerId, `artifact-node-${suffix}`]
    );
    nodeId = node.rows[0].id;
    const credential = await pool.query(
      `INSERT INTO provider_credentials
         (owner_id, name, provider_type, api_key_encrypted)
       VALUES ($1, $2, 'opencode', 'x') RETURNING id`,
      [ownerId, `artifact-credential-${suffix}`]
    );
    const model = await pool.query(
      `INSERT INTO provider_models (credential_id, model, source, roles, status)
       VALUES ($1, 'artifact-model', 'manual', ARRAY['worker'], 'verified') RETURNING id`,
      [credential.rows[0].id]
    );
    const runtime = await pool.query(
      `INSERT INTO agent_runtimes
         (node_id, name, role, model_id, status, current_project_id)
       VALUES ($1, $2, 'worker', $3, 'running', NULL) RETURNING id`,
      [nodeId, `artifact-runtime-${suffix}`, model.rows[0].id]
    );
    runtimeId = runtime.rows[0].id;
  });

  afterAll(async () => {
    if (Object.keys(projects).length > 0) {
      const ids = Object.values(projects);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL harness.allow_event_purge = 'on'");
        await client.query('DELETE FROM harness_events WHERE project_id = ANY($1::bigint[])', [ids]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      await pool.query('DELETE FROM projects WHERE id = ANY($1::bigint[])', [ids]);
    }
    if (nodeId) {
      await pool.query('DELETE FROM agent_runtimes WHERE node_id = $1', [nodeId]);
      await pool.query('DELETE FROM agent_nodes WHERE id = $1', [nodeId]);
    }
    if (ownerId) {
      await pool.query(
        'DELETE FROM provider_models WHERE credential_id IN (SELECT id FROM provider_credentials WHERE owner_id = $1)',
        [ownerId]
      );
      await pool.query('DELETE FROM provider_credentials WHERE owner_id = $1', [ownerId]);
    }
    for (const id of users) {
      await pool.query('DELETE FROM users WHERE id = $1', [id]);
    }
    if (uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
    await pool.end();
  });

  test('FR1/FR2/FR3/NFR1 cleans only expired artifacts for opted-in projects and preserves audit records', async () => {
    const activeProject = await createProject('active', { enabled: true, days: 30 });
    const disabledProject = await createProject('disabled', { enabled: false, days: 30 });
    const noPolicyProject = await createProject('nopolicy');
    const service = new ArtifactRetentionService({ db: pool, uploadDir });

    // Attachments: old + recent in active; old in disabled/no-policy; traversal attempt.
    const activeTicket = await createTicket(activeProject);
    const disabledTicket = await createTicket(disabledProject);
    const noPolicyTicket = await createTicket(noPolicyProject);
    const oldFile = writeAttachmentFile(activeTicket, 'old-active');
    const recentFile = writeAttachmentFile(activeTicket, 'recent-active');
    const disabledFile = writeAttachmentFile(disabledTicket, 'old-disabled');
    const noPolicyFile = writeAttachmentFile(noPolicyTicket, 'old-nopolicy');
    const oldAttachmentId = await addAttachment(activeProject, activeTicket, 'old-active', OLD, oldFile);
    const recentAttachmentId = await addAttachment(activeProject, activeTicket, 'recent-active', RECENT, recentFile);
    const disabledAttachmentId = await addAttachment(disabledProject, disabledTicket, 'old-disabled', OLD, disabledFile);
    const noPolicyAttachmentId = await addAttachment(noPolicyProject, noPolicyTicket, 'old-nopolicy', OLD, noPolicyFile);
    const traversalOutside = path.join(uploadDir, 'outside-artifact.txt');
    fs.writeFileSync(traversalOutside, 'keep');
    const traversalId = await addAttachment(activeProject, activeTicket, 'traversal', OLD, '../../outside-artifact.txt');

    // QA: old terminal scrubbed; recent terminal and old queued/claimed preserved.
    const qaRows = [];
    for (const [status, createdAt, verdict] of [
      ['completed', OLD, 'fail'],
      ['failed', OLD, 'error'],
      ['cancelled', OLD, null],
      ['completed', RECENT, 'pass'],
      ['queued', OLD, null],
      ['claimed', OLD, null],
    ]) {
      const row = await pool.query(
        `INSERT INTO qa_verifications
           (project_id, ticket_id, head_sha, status, verdict, summary, evidence,
            created_at, updated_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, 'qa report', '{"report":"evidence"}'::jsonb,
                 $6, $6, $7)
         RETURNING id`,
        [
          activeProject,
          activeTicket,
          crypto.randomBytes(20).toString('hex'),
          status,
          verdict,
          createdAt,
          ['completed', 'failed', 'cancelled'].includes(status) ? createdAt : null,
        ]
      );
      qaRows.push({ id: row.rows[0].id, status, createdAt, verdict });
    }
    const otherQa = await pool.query(
      `INSERT INTO qa_verifications
         (project_id, ticket_id, head_sha, status, verdict, summary, evidence,
          created_at, updated_at, completed_at)
       VALUES ($1, $2, $3, 'completed', 'pass', 'other project', '{"keep":true}'::jsonb,
               $4, $4, $4)
       RETURNING id`,
      [disabledProject, disabledTicket, crypto.randomBytes(20).toString('hex'), OLD]
    );

    // Repo profile validation outputs: old terminal scrubbed; active/recent/other preserved.
    const profile = await pool.query(
      `INSERT INTO repo_profiles (project_id, version, profile, status, created_by)
       VALUES ($1, 1, '{}'::jsonb, 'active', $2) RETURNING id`,
      [activeProject, ownerId]
    );
    const profileId = profile.rows[0].id;
    const validationIds = {};
    let nextProfileVersion = 2;
    for (const [key, status, createdAt] of [
      ['oldSucceeded', 'succeeded', OLD],
      ['oldFailed', 'failed', OLD],
      ['recent', 'succeeded', RECENT],
      ['queued', 'queued', OLD],
      ['running', 'running', OLD],
    ]) {
      // The pending unique index allows only one queued/running validation per
      // profile, so active fixtures use their own draft profile.
      let rowProfileId = profileId;
      let rowProfileVersion = 1;
      if (['queued', 'running'].includes(status)) {
        const draft = await pool.query(
          `INSERT INTO repo_profiles (project_id, version, profile, status, created_by)
           VALUES ($1, $2, '{}'::jsonb, 'inactive', $3) RETURNING id`,
          [activeProject, nextProfileVersion, ownerId]
        );
        nextProfileVersion += 1;
        rowProfileId = draft.rows[0].id;
        rowProfileVersion = nextProfileVersion - 1;
      }
      const row = await pool.query(
        `INSERT INTO repo_profile_validations
           (project_id, profile_id, profile_version, profile, status, result, error,
            created_at, finished_at)
         VALUES ($1, $2, $3, '{}'::jsonb, $4, '{"output":"secretish"}'::jsonb, 'boom',
                 $5, $6)
         RETURNING id`,
        [
          activeProject,
          rowProfileId,
          rowProfileVersion,
          status,
          createdAt,
          ['succeeded', 'failed'].includes(status) ? createdAt : null,
        ]
      );
      validationIds[key] = row.rows[0].id;
    }
    const otherProfile = await pool.query(
      `INSERT INTO repo_profiles (project_id, version, profile, status, created_by)
       VALUES ($1, 1, '{}'::jsonb, 'active', $2) RETURNING id`,
      [disabledProject, ownerId]
    );
    const otherValidation = await pool.query(
      `INSERT INTO repo_profile_validations
         (project_id, profile_id, profile_version, profile, status, result,
          created_at, finished_at)
       VALUES ($1, $2, 1, '{}'::jsonb, 'succeeded', '{"keep":true}'::jsonb, $3, $3)
       RETURNING id`,
      [disabledProject, otherProfile.rows[0].id, OLD]
    );

    // Eval runs/reports: old finished deleted with cascade; recent/unfinished/other preserved.
    const evalOld = await pool.query(
      `INSERT INTO eval_runs (project_id, run_key, config_hash, started_at, finished_at, metadata)
       VALUES ($1, 'old-eval', 'cfg', $2, $2, '{"old":true}'::jsonb) RETURNING id`,
      [activeProject, OLD]
    );
    await pool.query(
      `INSERT INTO eval_tasks (run_id, task_id, passed, diff, failure_reasons, logs_path)
       VALUES ($1, 'task-a', false, '{"diff":1}'::jsonb, '["failed"]'::jsonb, '/tmp/log')`,
      [evalOld.rows[0].id]
    );
    const evalRecent = await pool.query(
      `INSERT INTO eval_runs (project_id, run_key, config_hash, started_at, finished_at)
       VALUES ($1, 'recent-eval', 'cfg', $2, $2) RETURNING id`,
      [activeProject, RECENT]
    );
    const evalUnfinished = await pool.query(
      `INSERT INTO eval_runs (project_id, run_key, config_hash, started_at)
       VALUES ($1, 'unfinished-eval', 'cfg', $2) RETURNING id`,
      [activeProject, OLD]
    );
    const evalOther = await pool.query(
      `INSERT INTO eval_runs (project_id, run_key, config_hash, started_at, finished_at)
       VALUES ($1, 'old-eval', 'cfg', $2, $2) RETURNING id`,
      [disabledProject, OLD]
    );

    // Harness checkpoints: terminal old deleted; terminal recent and running old preserved.
    const terminalRun = await pool.query(
      `INSERT INTO harness_runs
         (ticket_id, runtime_id, project_id, branch, status, finished_at)
       VALUES ($1, $2, $3, $4, 'succeeded', $5) RETURNING id`,
      [activeTicket, runtimeId, activeProject, `artifact/${suffix}`, OLD]
    );
    const runningRun = await pool.query(
      `INSERT INTO harness_runs
         (ticket_id, runtime_id, project_id, branch, status)
       VALUES ($1, $2, $3, $4, 'running') RETURNING id`,
      [activeTicket, runtimeId, activeProject, `artifact-running/${suffix}`]
    );
    const cpOld = await pool.query(
      `INSERT INTO harness_checkpoints (run_id, step, payload, created_at)
       VALUES ($1, 'cloning', '{}'::jsonb, $2) RETURNING id`,
      [terminalRun.rows[0].id, OLD]
    );
    const cpRecent = await pool.query(
      `INSERT INTO harness_checkpoints (run_id, step, payload, created_at)
       VALUES ($1, 'cloning', '{}'::jsonb, $2) RETURNING id`,
      [terminalRun.rows[0].id, RECENT]
    );
    const cpRunning = await pool.query(
      `INSERT INTO harness_checkpoints (run_id, step, payload, created_at)
       VALUES ($1, 'cloning', '{}'::jsonb, $2) RETURNING id`,
      [runningRun.rows[0].id, OLD]
    );

    // Existing audit record must survive cleanup.
    await pool.query(
      `INSERT INTO harness_events (event_id, trace_id, project_id, type, payload, created_at)
       VALUES ($1, $2, $3, 'audit.privacy', '{"action":"existing"}'::jsonb, $4)`,
      [crypto.randomUUID(), crypto.randomUUID(), activeProject, OLD]
    );

    const result = await service.runOnce({ now: NOW, batchSize: 100, maxBatches: 10 });

    expect(result.projectsProcessed).toBe(1);
    expect(result.projects[0].projectId).toBe(Number(activeProject));
    expect(result.deleted).toMatchObject({
      ticketAttachments: 1,
      qaEvidence: 3,
      repoProfileValidationResults: 2,
      evalReports: 1,
      harnessCheckpoints: 1,
    });
    // Traversal row is preserved as a failure, never deletes the outside file.
    expect(result.failures.ticketAttachments).toBe(1);
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(fs.existsSync(recentFile)).toBe(true);
    expect(fs.existsSync(disabledFile)).toBe(true);
    expect(fs.existsSync(noPolicyFile)).toBe(true);
    expect(fs.existsSync(traversalOutside)).toBe(true);

    const attachments = await pool.query(
      'SELECT id FROM ticket_attachments WHERE id = ANY($1::bigint[]) ORDER BY id',
      [[
        oldAttachmentId,
        recentAttachmentId,
        disabledAttachmentId,
        noPolicyAttachmentId,
        traversalId,
      ]]
    );
    expect(attachments.rows.map((row) => Number(row.id)).sort()).toEqual(
      [recentAttachmentId, disabledAttachmentId, noPolicyAttachmentId, traversalId]
        .map(Number)
        .sort()
    );

    const qaAfter = await pool.query(
      `SELECT id, status, summary, evidence, verdict
         FROM qa_verifications
        WHERE id = ANY($1::uuid[])
        ORDER BY created_at`,
      [qaRows.map((row) => row.id)]
    );
    const byId = new Map(qaAfter.rows.map((row) => [row.id, row]));
    for (const fixture of qaRows) {
      const row = byId.get(fixture.id);
      const terminalOld = fixture.createdAt === OLD
        && ['completed', 'failed', 'cancelled'].includes(fixture.status);
      if (terminalOld) {
        expect(row.summary).toBeNull();
        expect(row.evidence).toEqual({});
        expect(row.verdict).toBe(fixture.verdict);
      } else {
        expect(row.summary).toBe('qa report');
        expect(row.evidence).toHaveProperty('report');
      }
    }
    const otherQaAfter = await pool.query(
      'SELECT summary, evidence FROM qa_verifications WHERE id = $1',
      [otherQa.rows[0].id]
    );
    expect(otherQaAfter.rows[0]).toMatchObject({
      summary: 'other project',
      evidence: { keep: true },
    });

    const validationsAfter = await pool.query(
      'SELECT id, result, error, status FROM repo_profile_validations WHERE id = ANY($1::uuid[])',
      [Object.values(validationIds)]
    );
    const validationsById = new Map(validationsAfter.rows.map((row) => [row.id, row]));
    for (const [key, id] of Object.entries(validationIds)) {
      const row = validationsById.get(id);
      if (key === 'oldSucceeded' || key === 'oldFailed') {
        expect(row.result).toEqual({});
        expect(row.error).toBeNull();
      } else {
        expect(row.result).toEqual({ output: 'secretish' });
        expect(row.error).toBe('boom');
      }
    }
    const otherValidationAfter = await pool.query(
      'SELECT result FROM repo_profile_validations WHERE id = $1',
      [otherValidation.rows[0].id]
    );
    expect(otherValidationAfter.rows[0].result).toEqual({ keep: true });

    const evalRuns = await pool.query(
      'SELECT id FROM eval_runs WHERE id = ANY($1::uuid[])',
      [[evalOld.rows[0].id, evalRecent.rows[0].id, evalUnfinished.rows[0].id, evalOther.rows[0].id]]
    );
    expect(evalRuns.rows.map((row) => row.id).sort()).toEqual(
      [evalRecent.rows[0].id, evalUnfinished.rows[0].id, evalOther.rows[0].id].sort()
    );
    const evalTasks = await pool.query(
      'SELECT id FROM eval_tasks WHERE run_id = $1',
      [evalOld.rows[0].id]
    );
    expect(evalTasks.rows).toHaveLength(0);

    const checkpoints = await pool.query(
      'SELECT id FROM harness_checkpoints WHERE id = ANY($1::uuid[])',
      [[cpOld.rows[0].id, cpRecent.rows[0].id, cpRunning.rows[0].id]]
    );
    expect(checkpoints.rows.map((row) => row.id).sort()).toEqual(
      [cpRecent.rows[0].id, cpRunning.rows[0].id].sort()
    );

    const auditEvents = await pool.query(
      `SELECT payload FROM harness_events
        WHERE project_id = $1 AND type = 'audit.privacy'
        ORDER BY created_at ASC`,
      [activeProject]
    );
    expect(auditEvents.rows.some((row) => row.payload.action === 'existing')).toBe(true);
    const cleanupAudit = auditEvents.rows.find(
      (row) => row.payload.action === 'artifact_retention_cleanup'
    );
    expect(cleanupAudit).toBeTruthy();
    expect(cleanupAudit.payload.deleted).toMatchObject({
      ticketAttachments: 1,
      qaEvidence: 3,
      repoProfileValidationResults: 2,
      evalReports: 1,
      harnessCheckpoints: 1,
    });
    expect(cleanupAudit.payload.failures.ticketAttachments).toBe(1);
    expect(JSON.stringify(cleanupAudit.payload)).not.toContain('old-active');
    expect(JSON.stringify(cleanupAudit.payload)).not.toContain(uploadDir);
  });

  test('FR2 caps batches per project and leaves remaining expired items for the next pass', async () => {
    const capProject = await createProject('cap', { enabled: true, days: 30 });
    const ticketId = await createTicket(capProject);
    const ids = [];
    for (const label of ['cap-1', 'cap-2', 'cap-3']) {
      const file = writeAttachmentFile(ticketId, label);
      ids.push(await addAttachment(capProject, ticketId, label, OLD, file));
    }
    const service = new ArtifactRetentionService({ db: pool, uploadDir });

    const first = await service.runOnce({
      now: NOW,
      projectId: capProject,
      batchSize: 1,
      maxBatches: 2,
    });
    expect(first.deleted.ticketAttachments).toBe(2);
    expect(first.capped).toBe(true);
    const remainingAfterFirst = await pool.query(
      'SELECT id FROM ticket_attachments WHERE id = ANY($1::bigint[])',
      [ids]
    );
    expect(remainingAfterFirst.rows).toHaveLength(1);

    const second = await service.runOnce({
      now: NOW,
      projectId: capProject,
      batchSize: 1,
      maxBatches: 2,
    });
    expect(second.deleted.ticketAttachments).toBe(1);
    const remainingAfterSecond = await pool.query(
      'SELECT id FROM ticket_attachments WHERE id = ANY($1::bigint[])',
      [ids]
    );
    expect(remainingAfterSecond.rows).toHaveLength(0);
  });

  test('FR3 paginates past an older failing attachment with batchSize 1', async () => {
    const pageProject = await createProject('page', { enabled: true, days: 30 });
    const ticketId = await createTicket(pageProject);
    const poisonFile = writeAttachmentFile(ticketId, 'poison');
    const validFile = writeAttachmentFile(ticketId, 'valid');
    const outsideTarget = path.join(uploadDir, 'outside-target.txt');
    fs.writeFileSync(outsideTarget, 'keep');
    fs.rmSync(poisonFile);
    fs.symlinkSync(outsideTarget, poisonFile);
    const poisonId = await addAttachment(
      pageProject,
      ticketId,
      'poison',
      '2019-01-01T00:00:00.000Z',
      poisonFile
    );
    const validId = await addAttachment(
      pageProject,
      ticketId,
      'valid',
      '2020-01-01T00:00:00.000Z',
      validFile
    );
    const service = new ArtifactRetentionService({ db: pool, uploadDir });

    const result = await service.runOnce({
      now: NOW,
      projectId: pageProject,
      batchSize: 1,
      maxBatches: 2,
    });

    expect(result.failures.ticketAttachments).toBe(1);
    expect(result.deleted.ticketAttachments).toBe(1);
    expect(fs.existsSync(validFile)).toBe(false);
    expect(fs.existsSync(outsideTarget)).toBe(true);
    expect(fs.lstatSync(poisonFile).isSymbolicLink()).toBe(true);
    const remaining = await pool.query(
      'SELECT id FROM ticket_attachments WHERE id = ANY($1::bigint[])',
      [[poisonId, validId]]
    );
    expect(remaining.rows.map((row) => Number(row.id))).toEqual([Number(poisonId)]);
  });
});
