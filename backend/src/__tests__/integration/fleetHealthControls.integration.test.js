const { Pool } = require('pg');
const HarnessRunService = require('../../services/HarnessRunService');
const FleetHealthService = require('../../services/FleetHealthService');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('Fleet health and force-clean-restart (real PostgreSQL)', () => {
  let ownerId;
  let otherOwnerId;
  let projectId;
  let otherProjectId;
  let nodeId;
  let otherNodeId;
  let modelId;
  let runtimeId;
  let otherRuntimeId;
  let ticketId;
  let otherTicketId;

  async function insertRuntime(owner, project, node, name) {
    const credential = await pool.query(
      `INSERT INTO provider_credentials
         (owner_id, project_id, name, provider_type, api_key_encrypted)
       VALUES ($1, $2, $3, 'openai', 'x') RETURNING id`,
      [owner, project, `cred-${name}-${suffix}`]
    );
    const modelRow = await pool.query(
      `INSERT INTO provider_models (credential_id, model, source, roles, status)
       VALUES ($1, $2, 'manual', ARRAY['worker'], 'verified') RETURNING id`,
      [credential.rows[0].id, `model-${name}-${suffix}`]
    );
    const runtime = await pool.query(
      `INSERT INTO agent_runtimes
         (node_id, name, role, model_id, status, current_project_id)
       VALUES ($1, $2, 'worker', $3, 'running', $4) RETURNING id`,
      [node, `runtime-${name}-${suffix}`, modelRow.rows[0].id, project]
    );
    return {
      credentialId: credential.rows[0].id,
      modelId: modelRow.rows[0].id,
      runtimeId: runtime.rows[0].id,
    };
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be set for integration tests');
    }
    const owner = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Fleet Owner', 'x', 'project_admin') RETURNING id`,
      [`fleet_owner_${suffix}@test.com`]
    );
    ownerId = owner.rows[0].id;
    const otherOwner = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Fleet Other', 'x', 'project_admin') RETURNING id`,
      [`fleet_other_${suffix}@test.com`]
    );
    otherOwnerId = otherOwner.rows[0].id;
    const project = await pool.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Fleet Project ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;
    const otherProject = await pool.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Fleet Other Project ${suffix}`, otherOwnerId]
    );
    otherProjectId = otherProject.rows[0].id;
    const node = await pool.query(
      `INSERT INTO agent_nodes (owner_id, name, status, last_seen_at)
       VALUES ($1, $2, 'active', NOW() - INTERVAL '1 hour') RETURNING id`,
      [ownerId, `fleet-node-${suffix}`]
    );
    nodeId = node.rows[0].id;
    const otherNode = await pool.query(
      `INSERT INTO agent_nodes (owner_id, name, status, last_seen_at)
       VALUES ($1, $2, 'active', NOW() - INTERVAL '1 hour') RETURNING id`,
      [otherOwnerId, `fleet-other-node-${suffix}`]
    );
    otherNodeId = otherNode.rows[0].id;

    await pool.query(
      `INSERT INTO agent_node_grants (node_id, project_id, role)
       VALUES ($1, $2, 'worker')`,
      [nodeId, projectId]
    );

    const primary = await insertRuntime(ownerId, projectId, nodeId, 'primary');
    modelId = primary.modelId;
    runtimeId = primary.runtimeId;
    const other = await insertRuntime(
      otherOwnerId, otherProjectId, otherNodeId, 'other'
    );
    otherRuntimeId = other.runtimeId;

    const ticket = await pool.query(
      `INSERT INTO tickets (project_id, title, status, owner_id, assigned_runtime_id)
       VALUES ($1, 'Fleet ticket', 'in_progress', $2, $3) RETURNING id`,
      [projectId, ownerId, runtimeId]
    );
    ticketId = ticket.rows[0].id;
    const otherTicket = await pool.query(
      `INSERT INTO tickets (project_id, title, status, owner_id, assigned_runtime_id)
       VALUES ($1, 'Fleet other ticket', 'in_progress', $2, $3) RETURNING id`,
      [otherProjectId, otherOwnerId, otherRuntimeId]
    );
    otherTicketId = otherTicket.rows[0].id;
  });

  afterAll(async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL harness.allow_event_purge = 'on'");
      await client.query('DELETE FROM harness_events WHERE project_id = ANY($1::bigint[])', [
        [projectId, otherProjectId],
      ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    const owners = [ownerId, otherOwnerId];
    const projects = [projectId, otherProjectId];
    const tickets = [ticketId, otherTicketId];
    await pool.query('DELETE FROM harness_usage WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM usage_logs WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM harness_runs WHERE ticket_id = ANY($1::bigint[])', [tickets]);
    await pool.query('DELETE FROM harness_leases WHERE ticket_id = ANY($1::bigint[])', [tickets]);
    await pool.query('DELETE FROM harness_task_leases WHERE ticket_id = ANY($1::bigint[])', [tickets]);
    await pool.query(
      'DELETE FROM agent_runtimes WHERE node_id IN (SELECT id FROM agent_nodes WHERE owner_id = ANY($1::bigint[]))',
      [owners]
    );
    await pool.query('DELETE FROM agent_nodes WHERE owner_id = ANY($1::bigint[])', [owners]);
    await pool.query(
      'DELETE FROM provider_models WHERE credential_id IN (SELECT id FROM provider_credentials WHERE owner_id = ANY($1::bigint[]))',
      [owners]
    );
    await pool.query('DELETE FROM provider_credentials WHERE owner_id = ANY($1::bigint[])', [owners]);
    await pool.query('DELETE FROM tickets WHERE id = ANY($1::bigint[])', [tickets]);
    await pool.query('DELETE FROM projects WHERE id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [owners]);
    await pool.end();
  });

  async function resetTicket(id, runtime) {
    await pool.query(
      `UPDATE tickets
       SET status = 'in_progress', assigned_runtime_id = $2, pr_url = NULL,
           branch_name = NULL, locked_at = NULL
       WHERE id = $1`,
      [id, runtime]
    );
  }

  test('FleetHealthService derives project-scoped alerts and redacts model errors', async () => {
    await pool.query(
      `UPDATE provider_models
       SET status = 'unverified', last_verify_error = $2
       WHERE id = $1`,
      [modelId, '401 invalid key sk-abcdefghijklmnopqrstuvwxyz123456']
    );
    const starts = [];
    for (let i = 0; i < 3; i += 1) {
      const run = await pool.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, project_id, branch, status, started_at, finished_at)
         VALUES ($1, $2, $3, $4, 'failed', NOW() - INTERVAL '10 minutes', NOW() - INTERVAL '5 minutes')
         RETURNING id`,
        [ticketId, runtimeId, projectId, `fleet-failed-${suffix}-${i}`]
      );
      starts.push(run.rows[0].id);
    }
    expect(starts).toHaveLength(3);

    const scope = { projectId, userId: ownerId, allProjects: false };
    const health = await FleetHealthService.getHealth({ scope });
    expect(health.summary.status).toBe('critical');
    const ids = health.alerts.map((alert) => alert.id);
    expect(ids).toContain(`node_down:${nodeId}`);
    expect(ids).toContain(`runtime_crash_loop:${runtimeId}`);
    expect(ids).toContain(`model_verification_failure:${modelId}`);
    expect(ids).not.toContain(`runtime_crash_loop:${otherRuntimeId}`);
    expect(JSON.stringify(health)).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');

    await resetTicket(ticketId, runtimeId);
  });

  test('project health hides null-project runtimes and cross-project failed runs', async () => {
    const nullRuntime = await insertRuntime(ownerId, null, nodeId, 'null-project');
    const crossRuntime = await insertRuntime(ownerId, projectId, nodeId, 'cross-scope');
    const secret = 'sk-crossproject1234567890abcdef';
    for (let i = 0; i < 3; i += 1) {
      await pool.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, project_id, branch, status, error, started_at, finished_at)
         VALUES ($1, $2, $3, $4, 'failed', $5,
                 NOW() - INTERVAL '10 minutes', NOW() - INTERVAL '5 minutes')`,
        [
          otherTicketId,
          crossRuntime.runtimeId,
          otherProjectId,
          `fleet-cross-failed-${suffix}-${i}`,
          `cross-project secret ${secret}`,
        ]
      );
    }

    const projectHealth = await FleetHealthService.getHealth({
      scope: { projectId, userId: ownerId, allProjects: false },
    });
    expect(projectHealth.runtimes.map((runtime) => String(runtime.id)))
      .not.toContain(String(nullRuntime.runtimeId));
    const crossEntry = projectHealth.runtimes.find(
      (runtime) => String(runtime.id) === String(crossRuntime.runtimeId)
    );
    expect(crossEntry).toMatchObject({
      failedRuns: 0,
      crashLoop: false,
      lastError: null,
    });
    expect(projectHealth.alerts.map((alert) => alert.id))
      .not.toContain(`runtime_crash_loop:${crossRuntime.runtimeId}`);
    expect(JSON.stringify(projectHealth)).not.toContain(secret);

    const ownerHealth = await FleetHealthService.getHealth({
      scope: { userId: ownerId, allProjects: false },
    });
    expect(ownerHealth.runtimes.map((runtime) => String(runtime.id)))
      .toContain(String(nullRuntime.runtimeId));
  });

  test('forceCleanRestart atomically restarts a stuck run, audits it and is idempotent', async () => {
    await resetTicket(ticketId, runtimeId);
    const run = await HarnessRunService.startRun({
      ticketId,
      runtimeId,
      branch: `fleet-restart-${suffix}`,
    });
    const lease = await HarnessRunService.claimLease({ ticketId, runId: run.id, runtimeId });
    expect(lease).toBeTruthy();
    const checkpoint = await HarnessRunService.recordCheckpoint(run.id, 'cloned', {
      workspacePath: '/tmp/fleet-restart',
    });
    expect(checkpoint).toBeTruthy();

    const key = `restart-key-${suffix}`;
    const result = await HarnessRunService.forceCleanRestart(run.id, {
      reason: 'stuck worker lease',
      confirm: true,
      idempotencyKey: key,
      actor: { type: 'user', id: ownerId },
    });
    expect(result).toMatchObject({
      status: 'failed',
      previous_status: 'running',
      cleared_leases: 1,
      idempotent_replay: false,
    });
    expect(result.reconciled).toMatchObject({ marked: true, released: true });

    const storedRun = await pool.query('SELECT * FROM harness_runs WHERE id = $1', [run.id]);
    expect(storedRun.rows[0].status).toBe('failed');
    expect(storedRun.rows[0].error).toContain('stuck worker lease');
    const leases = await pool.query('SELECT * FROM harness_leases WHERE run_id = $1', [run.id]);
    expect(leases.rows).toHaveLength(0);
    const checkpoints = await HarnessRunService.getCheckpoints(run.id);
    expect(checkpoints).toHaveLength(1);
    const ticket = await pool.query('SELECT status, assigned_runtime_id FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0]).toMatchObject({ status: 'backlog', assigned_runtime_id: null });
    const events = await pool.query(
      `SELECT * FROM harness_events
       WHERE run_id = $1 AND type = 'audit.operator'
       ORDER BY created_at`,
      [run.id]
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].payload).toMatchObject({
      action: 'force_clean_restart',
      idempotencyKey: key,
      actor: { type: 'user', id: String(ownerId) },
      reason: 'stuck worker lease',
    });

    const replay = await HarnessRunService.forceCleanRestart(run.id, {
      reason: 'stuck worker lease',
      confirm: true,
      idempotencyKey: key,
      actor: { type: 'user', id: ownerId },
    });
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.audit_event_id).toBe(result.audit_event_id);
    const eventsAfterReplay = await pool.query(
      "SELECT count(*)::int AS n FROM harness_events WHERE run_id = $1 AND type = 'audit.operator'",
      [run.id]
    );
    expect(eventsAfterReplay.rows[0].n).toBe(1);
  });

  test('concurrent same-key restarts converge to one mutation and one audit event', async () => {
    await resetTicket(ticketId, runtimeId);
    const run = await HarnessRunService.startRun({
      ticketId,
      runtimeId,
      branch: `fleet-concurrent-same-${suffix}`,
    });
    await HarnessRunService.claimLease({ ticketId, runId: run.id, runtimeId });
    const key = `restart-same-${suffix}`;

    const results = await Promise.all([
      HarnessRunService.forceCleanRestart(run.id, {
        reason: 'concurrent reset', confirm: true, idempotencyKey: key,
      }),
      HarnessRunService.forceCleanRestart(run.id, {
        reason: 'concurrent reset', confirm: true, idempotencyKey: key,
      }),
    ]);
    expect(results.map((item) => item.idempotent_replay).sort()).toEqual([false, true]);
    const events = await pool.query(
      "SELECT count(*)::int AS n FROM harness_events WHERE run_id = $1 AND type = 'audit.operator'",
      [run.id]
    );
    expect(events.rows[0].n).toBe(1);
  });

  test('concurrent different-key restarts leave one winner and reject the loser', async () => {
    await resetTicket(ticketId, runtimeId);
    const run = await HarnessRunService.startRun({
      ticketId,
      runtimeId,
      branch: `fleet-concurrent-diff-${suffix}`,
    });
    await HarnessRunService.claimLease({ ticketId, runId: run.id, runtimeId });

    const results = await Promise.allSettled([
      HarnessRunService.forceCleanRestart(run.id, {
        reason: 'worker A reset', confirm: true, idempotencyKey: `restart-a-${suffix}`,
      }),
      HarnessRunService.forceCleanRestart(run.id, {
        reason: 'worker B reset', confirm: true, idempotencyKey: `restart-b-${suffix}`,
      }),
    ]);
    const fulfilled = results.filter((item) => item.status === 'fulfilled');
    const rejected = results.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.message).toMatch(/already terminal and has no active lease/);
    const events = await pool.query(
      "SELECT count(*)::int AS n FROM harness_events WHERE run_id = $1 AND type = 'audit.operator'",
      [run.id]
    );
    expect(events.rows[0].n).toBe(1);
  });

  test('publish evidence is preserved and reconciled through review gates', async () => {
    await resetTicket(ticketId, runtimeId);
    const run = await HarnessRunService.startRun({
      ticketId,
      runtimeId,
      branch: `fleet-published-${suffix}`,
    });
    await HarnessRunService.claimLease({ ticketId, runId: run.id, runtimeId });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      headSha: 'abc123def456',
      prUrl: 'https://example.test/pr/77',
    });

    const result = await HarnessRunService.forceCleanRestart(run.id, {
      reason: 'stuck after publish',
      confirm: true,
      idempotencyKey: `restart-pub-${suffix}`,
    });
    expect(result.publish_evidence_preserved).toBe(true);
    expect(result.reconciled).toMatchObject({ promoted: true, adopted: true });

    const storedRun = await pool.query('SELECT * FROM harness_runs WHERE id = $1', [run.id]);
    expect(storedRun.rows[0]).toMatchObject({
      status: 'succeeded',
      head_sha: 'abc123def456',
      pr_url: 'https://example.test/pr/77',
    });
    const ticket = await pool.query('SELECT status, pr_url FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0]).toMatchObject({
      status: 'review',
      pr_url: 'https://example.test/pr/77',
    });
  });

  test('forceCleanRestart rejects a succeeded run even when an active lease exists', async () => {
    await resetTicket(otherTicketId, otherRuntimeId);
    const run = await HarnessRunService.startRun({
      ticketId: otherTicketId,
      runtimeId: otherRuntimeId,
      branch: `fleet-succeeded-${suffix}`,
    });
    const lease = await HarnessRunService.claimLease({
      ticketId: otherTicketId, runId: run.id, runtimeId: otherRuntimeId,
    });
    expect(lease).toBeTruthy();
    await pool.query(
      "UPDATE harness_runs SET status = 'succeeded', finished_at = NOW() WHERE id = $1",
      [run.id]
    );

    await expect(HarnessRunService.forceCleanRestart(run.id, {
      reason: 'succeeded must not restart',
      confirm: true,
      idempotencyKey: `restart-succeeded-${suffix}`,
    })).rejects.toThrow(/already succeeded/);

    const storedRun = await pool.query('SELECT status FROM harness_runs WHERE id = $1', [run.id]);
    expect(storedRun.rows[0].status).toBe('succeeded');
    const leases = await pool.query('SELECT * FROM harness_leases WHERE run_id = $1', [run.id]);
    expect(leases.rows).toHaveLength(1);
    const events = await pool.query(
      `SELECT count(*)::int AS n FROM harness_events
       WHERE run_id = $1 AND type = 'audit.operator'`,
      [run.id]
    );
    expect(events.rows[0].n).toBe(0);
  });
});
