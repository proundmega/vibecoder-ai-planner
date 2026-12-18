const { Pool } = require('pg');
const HarnessRunService = require('../../services/HarnessRunService');
const HarnessReaper = require('../../services/HarnessReaper');
const HarnessUsageService = require('../../services/HarnessUsageService');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('HarnessRunService — PostgreSQL integration', () => {
  let ownerId;
  let otherOwnerId;
  let projectId;
  let otherProjectId;
  let runtimeId;
  let otherRuntimeId;
  let ticketId;
  let otherTicketId;

  async function createRuntime(owner, project, label) {
    const credential = await pool.query(
      `INSERT INTO provider_credentials
         (owner_id, name, provider_type, api_key_encrypted)
       VALUES ($1, $2, 'openai', 'x') RETURNING id`,
      [owner, `harness-cred-${label}-${suffix}`]
    );
    const model = await pool.query(
      `INSERT INTO provider_models (credential_id, model, source, roles)
       VALUES ($1, $2, 'manual', ARRAY['worker']) RETURNING id`,
      [credential.rows[0].id, `model-${label}-${suffix}`]
    );
    const node = await pool.query(
      `INSERT INTO agent_nodes (owner_id, name) VALUES ($1, $2) RETURNING id`,
      [owner, `harness-node-${label}-${suffix}`]
    );
    const runtime = await pool.query(
      `INSERT INTO agent_runtimes
         (node_id, name, role, model_id, status, current_project_id)
       VALUES ($1, 'worker-1', 'worker', $2, 'running', $3) RETURNING id`,
      [node.rows[0].id, model.rows[0].id, project]
    );
    return runtime.rows[0].id;
  }

  beforeAll(async () => {
    const owner = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Harness Owner', 'x', 'project_admin') RETURNING id`,
      [`harness_owner_${suffix}@test.com`]
    );
    ownerId = owner.rows[0].id;

    const otherOwner = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Harness Other', 'x', 'project_admin') RETURNING id`,
      [`harness_other_${suffix}@test.com`]
    );
    otherOwnerId = otherOwner.rows[0].id;

    const project = await pool.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
      [`Harness Project ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;

    const otherProject = await pool.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
      [`Harness Other Project ${suffix}`, otherOwnerId]
    );
    otherProjectId = otherProject.rows[0].id;

    runtimeId = await createRuntime(ownerId, projectId, 'owner');
    otherRuntimeId = await createRuntime(otherOwnerId, otherProjectId, 'other');

    const ticket = await pool.query(
      `INSERT INTO tickets (project_id, title, status, owner_id, assigned_runtime_id)
       VALUES ($1, 'Harness ticket', 'in_progress', $2, $3) RETURNING id`,
      [projectId, ownerId, runtimeId]
    );
    ticketId = ticket.rows[0].id;

    const otherTicket = await pool.query(
      `INSERT INTO tickets (project_id, title, status, owner_id, assigned_runtime_id)
       VALUES ($1, 'Other harness ticket', 'in_progress', $2, $3) RETURNING id`,
      [otherProjectId, otherOwnerId, otherRuntimeId]
    );
    otherTicketId = otherTicket.rows[0].id;
  });

  afterAll(async () => {
    const owners = [ownerId, otherOwnerId];
    await pool.query('DELETE FROM ticket_fix_requests WHERE ticket_id = ANY($1)', [
      [ticketId, otherTicketId],
    ]);
    await pool.query('DELETE FROM harness_usage WHERE ticket_id = ANY($1)', [
      [ticketId, otherTicketId],
    ]);
    await pool.query('DELETE FROM usage_logs WHERE ticket_id = ANY($1)', [
      [ticketId, otherTicketId],
    ]);
    await pool.query('DELETE FROM harness_runs WHERE ticket_id = ANY($1)', [
      [ticketId, otherTicketId],
    ]);
    await pool.query(
      `DELETE FROM agent_runtimes
       WHERE node_id IN (SELECT id FROM agent_nodes WHERE owner_id = ANY($1))`,
      [owners]
    );
    await pool.query('DELETE FROM agent_nodes WHERE owner_id = ANY($1)', [owners]);
    await pool.query(
      `DELETE FROM provider_models
       WHERE credential_id IN (SELECT id FROM provider_credentials WHERE owner_id = ANY($1))`,
      [owners]
    );
    await pool.query('DELETE FROM provider_credentials WHERE owner_id = ANY($1)', [owners]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [owners]);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM ticket_fix_requests WHERE ticket_id = ANY($1)', [
      [ticketId, otherTicketId],
    ]);
    await pool.query('DELETE FROM harness_runs WHERE ticket_id = ANY($1)', [
      [ticketId, otherTicketId],
    ]);
    await pool.query(
      `UPDATE tickets
       SET status = 'in_progress', assigned_runtime_id = $2, pr_url = NULL,
           branch_name = NULL, reviewed_sha = NULL
       WHERE id = $1`,
      [ticketId, runtimeId]
    );
    await pool.query(
      `UPDATE tickets
       SET status = 'in_progress', assigned_runtime_id = $2, pr_url = NULL,
           branch_name = NULL, reviewed_sha = NULL
       WHERE id = $1`,
      [otherTicketId, otherRuntimeId]
    );
  });

  const start = (overrides = {}) => HarnessRunService.startRun({
    ticketId,
    runtimeId,
    branch: overrides.branch || `harness/test-${Math.random()}`,
    ...overrides,
  });

  async function claimFixRequest(branch, reviewedSha) {
    const result = await pool.query(
      `INSERT INTO ticket_fix_requests
         (ticket_id, source, branch, reviewed_sha, state, claimed_by, lease_expires_at)
       VALUES ($1, 'reviewer', $2, $3, 'claimed', $4, NOW() + INTERVAL '1 hour')
       RETURNING id`,
      [ticketId, branch, reviewedSha, runtimeId]
    );
    return result.rows[0].id;
  }

  test('rejects a run for a ticket assigned to another owner', async () => {
    await expect(
      HarnessRunService.startRun({ ticketId, runtimeId: otherRuntimeId, branch: 'cross/ticket' })
    ).rejects.toThrow('Ticket is not assigned to this runtime');
  });

  test('refuses a new run for a ticket that already has a PR', async () => {
    await pool.query(
      "UPDATE tickets SET pr_url = 'https://github.com/o/r/pull/9' WHERE id = $1",
      [ticketId]
    );

    await expect(
      start({ branch: 'harness/duplicate-published' })
    ).rejects.toThrow('published work');
  });

  test('refuses a new run when an earlier run recorded publish evidence', async () => {
    const run = await start({ branch: 'harness/earlier-published' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      headSha: 'abc123',
    });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    await pool.query(
      `UPDATE tickets
       SET status = 'in_progress', assigned_runtime_id = $2, pr_url = NULL
       WHERE id = $1`,
      [ticketId, runtimeId]
    );

    await expect(
      start({ branch: 'harness/duplicate-evidence' })
    ).rejects.toThrow('published work');
  });

  test('allows only one running run per ticket', async () => {
    await start({ branch: 'harness/first' });

    await expect(start({ branch: 'harness/second' }))
      .rejects.toThrow('Ticket already has an active harness run');
  });

  test('concurrent starts for the same ticket produce exactly one winner', async () => {
    const results = await Promise.allSettled([
      start({ branch: 'harness/race-a' }),
      start({ branch: 'harness/race-b' }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.message).toContain('active harness run');
  });

  test('an unexpired lease blocks a different run', async () => {
    const first = await start({ branch: 'harness/first' });
    const lease = await HarnessRunService.claimLease({
      ticketId, runId: first.id, runtimeId, ttlSeconds: 60,
    });
    expect(lease).not.toBeNull();

    await HarnessRunService.finishRun(first.id, { status: 'failed' });

    // Recreate a lease that outlives the finished run, as if another live
    // process still owned it.
    await pool.query(
      `INSERT INTO harness_leases (ticket_id, run_id, runtime_id, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 minute')`,
      [ticketId, first.id, runtimeId]
    );
    const second = await start({ branch: 'harness/second' });

    await expect(
      HarnessRunService.claimLease({ ticketId, runId: second.id, runtimeId, ttlSeconds: 60 })
    ).resolves.toBeNull();
  });

  test('expired leases are reaped and their runs failed', async () => {
    const run = await start({ branch: 'harness/expired' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 1,
    });

    await pool.query(
      "UPDATE harness_leases SET expires_at = NOW() - INTERVAL '1 second' WHERE ticket_id = $1",
      [ticketId]
    );

    const reaped = await HarnessRunService.reapExpiredLeases(50, 900);
    const row = reaped.find((item) => item.run_id === run.id);

    expect(row).toBeDefined();
    expect(row.run_failed).toBe(true);

    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.status).toBe('failed');
    expect(stored.step).not.toBe('reaped');

    const leases = await pool.query(
      'SELECT 1 FROM harness_leases WHERE run_id = $1',
      [run.id]
    );
    expect(leases.rows).toHaveLength(0);
  });

  test('orphaned running runs without a lease are reaped after a stale heartbeat', async () => {
    const run = await start({ branch: 'harness/orphan' });
    await pool.query(
      "UPDATE harness_runs SET heartbeat_at = NOW() - INTERVAL '2 hours' WHERE id = $1",
      [run.id]
    );

    const reaped = await HarnessRunService.reapExpiredLeases(50, 60);
    const row = reaped.find((item) => item.run_id === run.id);

    expect(row).toBeDefined();
    expect(row.run_failed).toBe(true);
    expect((await HarnessRunService.getRun(run.id)).status).toBe('failed');
  });

  test('finish is idempotent and releases the lease', async () => {
    const run = await start({ branch: 'harness/finish' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 60,
    });

    const finished = await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      headSha: 'abc123',
      prUrl: 'https://github.com/o/r/pull/1',
    });
    expect(finished.status).toBe('succeeded');

    const again = await HarnessRunService.finishRun(run.id, { status: 'failed' });
    expect(again.status).toBe('succeeded');

    const leases = await pool.query(
      'SELECT 1 FROM harness_leases WHERE run_id = $1',
      [run.id]
    );
    expect(leases.rows).toHaveLength(0);
  });

  test('finish backfills a blank ticket branch from the run branch on publish evidence idempotently', async () => {
    const reviewedSha = 'a'.repeat(40);
    const run = await start({ branch: 'harness/finish-branch-backfill' });
    await pool.query(
      `UPDATE tickets
       SET pr_url = 'https://github.com/o/r/pull/9', reviewed_sha = $2
       WHERE id = $1`,
      [ticketId, reviewedSha]
    );

    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      headSha: 'finish-head-111',
      prUrl: 'https://github.com/o/r/pull/10',
    });

    let ticket = await pool.query(
      `SELECT status, branch_name, pr_url, reviewed_sha
         FROM tickets WHERE id = $1`,
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'in_progress',
      branch_name: 'harness/finish-branch-backfill',
      pr_url: 'https://github.com/o/r/pull/9',
      reviewed_sha: reviewedSha,
    });

    // A repeated finish is idempotent and leaves the branch untouched.
    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    ticket = await pool.query(
      'SELECT branch_name, pr_url, reviewed_sha FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      branch_name: 'harness/finish-branch-backfill',
      pr_url: 'https://github.com/o/r/pull/9',
      reviewed_sha: reviewedSha,
    });
  });

  test('finish preserves an existing different ticket branch', async () => {
    const run = await start({ branch: 'harness/new-branch-value' });
    await pool.query(
      "UPDATE tickets SET branch_name = 'existing/branch' WHERE id = $1",
      [ticketId]
    );

    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      headSha: 'finish-head-222',
      prUrl: 'https://github.com/o/r/pull/11',
    });

    const ticket = await pool.query(
      'SELECT branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].branch_name).toBe('existing/branch');
  });

  test('finish does not backfill a done ticket or overwrite its evidence', async () => {
    const reviewedSha = 'd'.repeat(40);
    const run = await start({ branch: 'harness/done-ticket-finish' });
    await pool.query(
      `UPDATE tickets
       SET status = 'done', reviewed_sha = $2,
           pr_url = 'https://github.com/o/r/pull/done'
       WHERE id = $1`,
      [ticketId, reviewedSha]
    );

    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      headSha: 'finish-head-done',
      prUrl: 'https://github.com/o/r/pull/15',
    });

    const ticket = await pool.query(
      `SELECT status, branch_name, pr_url, reviewed_sha
         FROM tickets WHERE id = $1`,
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'done',
      branch_name: null,
      pr_url: 'https://github.com/o/r/pull/done',
      reviewed_sha: reviewedSha,
    });
  });

  test('fix-run finish backfills a blank ticket branch on publish evidence and preserves evidence/status', async () => {
    const fixSha = 'e'.repeat(40);
    const branch = 'harness/fix-finish-backfill';
    const fixRequestId = await claimFixRequest(branch, fixSha);
    const run = await start({
      branch,
      purpose: 'fix',
      fixRequestId,
      baseSha: fixSha,
    });
    await pool.query(
      `UPDATE tickets
       SET reviewed_sha = $2, pr_url = 'https://github.com/o/r/pull/20'
       WHERE id = $1`,
      [ticketId, fixSha]
    );

    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      headSha: 'fix-finish-head',
      prUrl: 'https://github.com/o/r/pull/21',
    });

    let ticket = await pool.query(
      `SELECT status, branch_name, pr_url, reviewed_sha
         FROM tickets WHERE id = $1`,
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'in_progress',
      branch_name: branch,
      pr_url: 'https://github.com/o/r/pull/20',
      reviewed_sha: fixSha,
    });

    // Repeated finish remains idempotent.
    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    ticket = await pool.query(
      'SELECT branch_name, pr_url, reviewed_sha FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      branch_name: branch,
      pr_url: 'https://github.com/o/r/pull/20',
      reviewed_sha: fixSha,
    });
  });

  test('fix-run finish preserves an existing branch and skips backfill without publish evidence', async () => {
    const fixSha = 'f'.repeat(40);
    const branch = 'harness/fix-finish-existing';
    const fixRequestId = await claimFixRequest(branch, fixSha);
    const run = await start({
      branch,
      purpose: 'fix',
      fixRequestId,
      baseSha: fixSha,
    });
    await pool.query(
      "UPDATE tickets SET branch_name = 'existing/fix-branch' WHERE id = $1",
      [ticketId]
    );

    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      headSha: 'fix-finish-existing-head',
      prUrl: 'https://github.com/o/r/pull/22',
    });
    let ticket = await pool.query(
      'SELECT status, branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'in_progress',
      branch_name: 'existing/fix-branch',
    });

    // No publish evidence: a blank branch stays blank.
    await pool.query('UPDATE tickets SET branch_name = NULL WHERE id = $1', [ticketId]);
    await pool.query('DELETE FROM ticket_fix_requests WHERE ticket_id = $1', [ticketId]);
    const noEvidenceSha = '1'.repeat(40);
    const noEvidenceBranch = 'harness/fix-finish-no-evidence';
    const secondRequest = await claimFixRequest(noEvidenceBranch, noEvidenceSha);
    const noEvidenceRun = await start({
      branch: noEvidenceBranch,
      purpose: 'fix',
      fixRequestId: secondRequest,
      baseSha: noEvidenceSha,
    });
    await HarnessRunService.finishRun(noEvidenceRun.id, { status: 'failed' });
    ticket = await pool.query(
      'SELECT status, branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'in_progress',
      branch_name: null,
    });
  });

  test('fix-run reconcile backfills blank branch with publish evidence and preserves existing branch, status and no-evidence cases', async () => {
    const fixSha = '2'.repeat(40);
    const branch = 'harness/fix-reconcile-backfill';
    const fixRequestId = await claimFixRequest(branch, fixSha);
    const run = await start({
      branch,
      purpose: 'fix',
      fixRequestId,
      baseSha: fixSha,
    });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    let ticket = await pool.query(
      'SELECT status, branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({ status: 'in_progress', branch_name: null });

    await pool.query(
      `UPDATE harness_runs
       SET head_sha = 'fix-reconcile-head',
           pr_url = 'https://github.com/o/r/pull/23'
       WHERE id = $1`,
      [run.id]
    );
    await pool.query(
      'UPDATE tickets SET reviewed_sha = $2 WHERE id = $1',
      [ticketId, fixSha]
    );

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.marked).toBe(true);
    expect(reconciled.adopted).toBe(false);
    expect(reconciled.released).toBe(false);
    ticket = await pool.query(
      'SELECT status, branch_name, pr_url, reviewed_sha FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'in_progress',
      branch_name: branch,
      pr_url: null,
      reviewed_sha: fixSha,
    });
    expect((await HarnessRunService.getRun(run.id)).status).toBe('succeeded');

    // Existing branch preservation on a second fix run.
    await pool.query('DELETE FROM ticket_fix_requests WHERE ticket_id = $1', [ticketId]);
    const existingSha = '3'.repeat(40);
    const existingBranch = 'harness/fix-reconcile-existing';
    const existingRequest = await claimFixRequest(existingBranch, existingSha);
    const existingRun = await start({
      branch: existingBranch,
      purpose: 'fix',
      fixRequestId: existingRequest,
      baseSha: existingSha,
    });
    await HarnessRunService.finishRun(existingRun.id, {
      status: 'succeeded',
      headSha: 'fix-reconcile-existing-head',
      prUrl: 'https://github.com/o/r/pull/24',
    });
    await pool.query(
      "UPDATE tickets SET branch_name = 'existing/reconcile-fix-branch' WHERE id = $1",
      [ticketId]
    );
    await HarnessRunService.reconcileRun(existingRun.id);
    ticket = await pool.query(
      'SELECT status, branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'in_progress',
      branch_name: 'existing/reconcile-fix-branch',
    });

    // No publish evidence on reconcile leaves a blank branch untouched.
    await pool.query(
      "UPDATE tickets SET branch_name = NULL, reviewed_sha = NULL WHERE id = $1",
      [ticketId]
    );
    await pool.query('DELETE FROM ticket_fix_requests WHERE ticket_id = $1', [ticketId]);
    const noEvidenceSha = '4'.repeat(40);
    const noEvidenceBranch = 'harness/fix-reconcile-no-evidence';
    const noEvidenceRequest = await claimFixRequest(noEvidenceBranch, noEvidenceSha);
    const noEvidenceRun = await start({
      branch: noEvidenceBranch,
      purpose: 'fix',
      fixRequestId: noEvidenceRequest,
      baseSha: noEvidenceSha,
    });
    await HarnessRunService.finishRun(noEvidenceRun.id, { status: 'failed' });
    const noEvidenceReconciled = await HarnessRunService.reconcileRun(noEvidenceRun.id);
    expect(noEvidenceReconciled.marked).toBe(true);
    ticket = await pool.query(
      'SELECT status, branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({ status: 'in_progress', branch_name: null });
  });

  test('finish and reconcile do not backfill a branch without publish evidence', async () => {
    const run = await start({ branch: 'harness/no-publish-branch' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    await HarnessRunService.reconcileRun(run.id);

    const ticket = await pool.query(
      'SELECT branch_name, status FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].branch_name).toBeNull();
    expect(ticket.rows[0].status).toBe('backlog');
  });

  test('reconcile backfills a blank ticket branch from stored publish evidence and preserves reviewed SHA', async () => {
    const reviewedSha = 'b'.repeat(40);
    const run = await start({ branch: 'harness/reconcile-branch-backfill' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    await pool.query(
      `UPDATE harness_runs
       SET head_sha = 'reconcile-head-333',
           pr_url = 'https://github.com/o/r/pull/12'
       WHERE id = $1`,
      [run.id]
    );
    await pool.query(
      'UPDATE tickets SET reviewed_sha = $2 WHERE id = $1',
      [ticketId, reviewedSha]
    );

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);
    expect(reconciled.promoted).toBe(true);

    const ticket = await pool.query(
      `SELECT status, branch_name, pr_url, reviewed_sha
         FROM tickets WHERE id = $1`,
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      status: 'review',
      branch_name: 'harness/reconcile-branch-backfill',
      pr_url: 'https://github.com/o/r/pull/12',
      reviewed_sha: reviewedSha,
    });

    // The one-time reconciliation gate prevents a repeat from changing it.
    await pool.query(
      "UPDATE tickets SET branch_name = 'later/manual' WHERE id = $1",
      [ticketId]
    );
    const again = await HarnessRunService.reconcileRun(run.id);
    expect(again.marked).toBe(false);
    const after = await pool.query(
      'SELECT branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(after.rows[0].branch_name).toBe('later/manual');
  });

  test('reconcile preserves an existing different branch', async () => {
    const run = await start({ branch: 'harness/reconcile-new-branch' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    await pool.query(
      "UPDATE tickets SET branch_name = 'existing/reconcile-branch' WHERE id = $1",
      [ticketId]
    );
    await pool.query(
      `UPDATE harness_runs
       SET head_sha = 'reconcile-head-444',
           pr_url = 'https://github.com/o/r/pull/13'
       WHERE id = $1`,
      [run.id]
    );

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);

    const ticket = await pool.query(
      'SELECT branch_name, status FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0]).toEqual({
      branch_name: 'existing/reconcile-branch',
      status: 'review',
    });
  });

  test('branch backfill is scoped to the run ticket and leaves foreign/missing cases untouched', async () => {
    const run = await start({ branch: 'harness/scoped-branch' });
    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      headSha: 'scoped-head-555',
      prUrl: 'https://github.com/o/r/pull/14',
    });

    const own = await pool.query(
      'SELECT branch_name FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(own.rows[0].branch_name).toBe('harness/scoped-branch');
    const foreign = await pool.query(
      'SELECT branch_name FROM tickets WHERE id = $1',
      [otherTicketId]
    );
    expect(foreign.rows[0].branch_name).toBeNull();

    await expect(
      HarnessRunService.reconcileRun('00000000-0000-4000-8000-000000000000')
    ).resolves.toBeNull();
    const stillForeign = await pool.query(
      'SELECT branch_name FROM tickets WHERE id = $1',
      [otherTicketId]
    );
    expect(stillForeign.rows[0].branch_name).toBeNull();
  });

  test('checkpoints after finish are rejected and steps never move backwards', async () => {
    const run = await start({ branch: 'harness/checkpoints' });

    await HarnessRunService.recordCheckpoint(run.id, 'cloned', { baseSha: 'abc' });
    await expect(
      HarnessRunService.recordCheckpoint(run.id, 'created')
    ).rejects.toThrow('would move the run backwards');

    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    await expect(
      HarnessRunService.recordCheckpoint(run.id, 'verifying')
    ).rejects.toThrow('Active harness run not found');
  });

  test('checkpoint context populates workspace, session and base sha', async () => {
    const run = await start({ branch: 'harness/context' });

    await HarnessRunService.recordCheckpoint(run.id, 'cloned', {
      workspacePath: '/tmp/workspace',
      baseSha: 'base123',
    });
    await HarnessRunService.recordCheckpoint(run.id, 'session_ready', {
      sessionId: 'ses_123',
    });

    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.workspace_path).toBe('/tmp/workspace');
    expect(stored.base_sha).toBe('base123');
    expect(stored.session_id).toBe('ses_123');
    expect(stored.step).toBe('session_ready');
  });

  test('a different runtime cannot claim the run lease', async () => {
    const run = await start({ branch: 'harness/wrong-agent' });

    await expect(
      HarnessRunService.claimLease({
        ticketId, runId: run.id, runtimeId: otherRuntimeId, ttlSeconds: 60,
      })
    ).resolves.toBeNull();
  });

  test('publish evidence is stored while a run is active', async () => {
    const run = await start({ branch: 'harness/publish-evidence' });

    const updated = await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      headSha: 'abc123',
    });
    expect(updated.head_sha).toBe('abc123');

    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.head_sha).toBe('abc123');
    expect(stored.pr_url).toBe('https://github.com/o/r/pull/9');

    await HarnessRunService.finishRun(run.id, { status: 'succeeded' });
    await expect(
      HarnessRunService.recordPublish(run.id, { runtimeId }, { headSha: 'later' })
    ).rejects.toThrow('Active harness run not found');
  });

  test('startup recovery sees the latest checkpoint payload', async () => {
    const run = await start({ branch: 'harness/recovery-list' });
    await HarnessRunService.recordCheckpoint(run.id, 'publishing', {
      headSha: 'abc123',
    });

    const runs = await HarnessRunService.listActiveRunsForActor({ runtimeId });
    const active = runs.find((item) => item.id === run.id);
    expect(active.last_checkpoint_step).toBe('publishing');
    expect(active.last_checkpoint_payload).toEqual({ headSha: 'abc123' });
    expect(active.ticket_status).toBe('in_progress');
    expect(active.ticket_pr_url).toBeNull();
  });

  test('a reaped run releases an in-progress ticket with no PR', async () => {
    const run = await start({ branch: 'harness/reap-release' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 1,
    });
    await pool.query(
      "UPDATE harness_leases SET expires_at = NOW() - INTERVAL '1 second' WHERE ticket_id = $1",
      [ticketId]
    );
    await HarnessRunService.reapExpiredLeases(50, 900);

    const released = await HarnessRunService.releaseTicketForRun(run.id);
    expect(released).not.toBeNull();
    expect(released.status).toBe('backlog');
    expect(released.assigned_runtime_id).toBeNull();
  });

  test('a reaped run never resets a reviewed ticket with a PR', async () => {
    const run = await start({ branch: 'harness/reap-review' });
    await pool.query(
      `UPDATE tickets
       SET status = 'review', pr_url = 'https://github.com/o/r/pull/9'
       WHERE id = $1`,
      [ticketId]
    );
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();

    const stored = await pool.query('SELECT status, pr_url FROM tickets WHERE id = $1', [ticketId]);
    expect(stored.rows[0].status).toBe('review');
    expect(stored.rows[0].pr_url).toBe('https://github.com/o/r/pull/9');
  });

  test('a reaped run with a stored PR is succeeded and adopted, never released', async () => {
    const run = await start({ branch: 'harness/reap-published' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 1,
    });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      headSha: 'abc123',
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await pool.query(
      "UPDATE harness_leases SET expires_at = NOW() - INTERVAL '1 second' WHERE ticket_id = $1",
      [ticketId]
    );

    const reaped = await HarnessRunService.reapExpiredLeases(50, 900);
    const row = reaped.find((item) => item.run_id === run.id);
    expect(row).toBeDefined();
    expect(row.run_failed).toBe(false);
    expect((await HarnessRunService.getRun(run.id)).status).toBe('succeeded');

    // The ticket still had no PR, but the run did: release must refuse.
    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);
    expect(reconciled.released).toBe(false);

    const stored = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(stored.rows[0].status).toBe('review');
    expect(stored.rows[0].pr_url).toBe('https://github.com/o/r/pull/9');
  });

  test('release refuses a failed run that recorded a PR', async () => {
    const run = await start({ branch: 'harness/failed-with-pr' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();

    const stored = await pool.query('SELECT status, pr_url FROM tickets WHERE id = $1', [ticketId]);
    expect(stored.rows[0].status).toBe('in_progress');
    expect(stored.rows[0].pr_url).toBeNull();
  });

  test('terminal-run reconciliation releases a ticket whose release was interrupted', async () => {
    const run = await start({ branch: 'harness/stranded-failed' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    // Simulate the reaper dying between failing the run and releasing it.
    const pending = await HarnessRunService.listTerminalRunsForReconcile(50);
    expect(pending).toContain(run.id);

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.released).toBe(true);
    expect(reconciled.marked).toBe(true);

    const ticket = await pool.query(
      'SELECT status, assigned_runtime_id FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('backlog');
    expect(ticket.rows[0].assigned_runtime_id).toBeNull();

    await HarnessRunService.markArtifactsFinalized(run.id);
    const after = await HarnessRunService.listTerminalRunsForReconcile(50);
    expect(after).not.toContain(run.id);
  });

  test('terminal-run reconciliation adopts a published run into review', async () => {
    const run = await start({ branch: 'harness/stranded-published' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      headSha: 'abc123',
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      prUrl: 'https://github.com/o/r/pull/9',
    });

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);
    expect(reconciled.released).toBe(false);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/9');
  });

  test('terminal-run reconciliation adopts a branch-only run into review', async () => {
    const run = await start({ branch: 'harness/branch-only' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, { headSha: 'branch123' });
    await HarnessRunService.finishRun(run.id, { status: 'succeeded', headSha: 'branch123' });

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);
    expect(reconciled.released).toBe(false);
    expect(reconciled.promoted).toBe(false);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBeNull();

    const notification = await pool.query(
      "SELECT payload FROM notifications WHERE run_id = $1 AND type = 'run_succeeded'",
      [run.id]
    );
    expect(notification.rows[0].payload.headSha).toBe('branch123');
  });

  test('adopts a failed run that only recorded a head sha and promotes it', async () => {
    const run = await start({ branch: 'harness/branch-only-failed' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, { headSha: 'branch456' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);
    expect(reconciled.promoted).toBe(true);
    expect((await HarnessRunService.getRun(run.id)).status).toBe('succeeded');

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBeNull();
  });

  test('a reaped branch-only run is succeeded and adopted without a PR', async () => {
    const run = await start({ branch: 'harness/reap-branch-only' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 1,
    });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, { headSha: 'branch789' });
    await pool.query(
      "UPDATE harness_leases SET expires_at = NOW() - INTERVAL '1 second' WHERE ticket_id = $1",
      [ticketId]
    );

    const reaped = await HarnessRunService.reapExpiredLeases(50, 900);
    const row = reaped.find((item) => item.run_id === run.id);
    expect(row).toBeDefined();
    expect(row.run_failed).toBe(false);
    expect((await HarnessRunService.getRun(run.id)).status).toBe('succeeded');

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBeNull();
  });

  test('terminal-run reconciliation never moves a done ticket back to review', async () => {
    const run = await start({ branch: 'harness/done-ticket' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await pool.query(
      `UPDATE tickets
       SET status = 'done', pr_url = 'https://github.com/o/r/pull/9'
       WHERE id = $1`,
      [ticketId]
    );

    await HarnessRunService.reconcileRun(run.id);

    const ticket = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].status).toBe('done');
  });

  test('an old failed run cannot release a ticket for a newer published run', async () => {
    const oldRun = await start({ branch: 'harness/old-failed' });
    await pool.query(
      "UPDATE harness_runs SET started_at = NOW() - INTERVAL '2 minutes' WHERE id = $1",
      [oldRun.id]
    );
    await HarnessRunService.finishRun(oldRun.id, { status: 'failed' });

    const newRun = await start({ branch: 'harness/new-published' });
    await HarnessRunService.recordPublish(newRun.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/new',
    });
    await HarnessRunService.finishRun(newRun.id, {
      status: 'succeeded',
      prUrl: 'https://github.com/o/r/pull/new',
    });

    // Ticket update was lost: it is still in_progress.
    const before = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(before.rows[0].status).toBe('in_progress');

    const oldReconciled = await HarnessRunService.reconcileRun(oldRun.id);
    expect(oldReconciled.released).toBe(false);
    expect(oldReconciled.adopted).toBe(false);
    expect(oldReconciled.marked).toBe(true);

    const afterOld = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(afterOld.rows[0].status).toBe('in_progress');
    expect(afterOld.rows[0].pr_url).toBeNull();

    const newReconciled = await HarnessRunService.reconcileRun(newRun.id);
    expect(newReconciled.adopted).toBe(true);
    expect(newReconciled.released).toBe(false);

    const afterNew = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(afterNew.rows[0].status).toBe('review');
    expect(afterNew.rows[0].pr_url).toBe('https://github.com/o/r/pull/new');
  });

  test('an old published run does not overwrite a newer ticket PR', async () => {
    const run = await start({ branch: 'harness/old-published' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/old',
    });
    await HarnessRunService.finishRun(run.id, {
      status: 'failed',
      prUrl: 'https://github.com/o/r/pull/old',
    });
    await pool.query(
      `UPDATE tickets
       SET status = 'review', pr_url = 'https://github.com/o/r/pull/new'
       WHERE id = $1`,
      [ticketId]
    );

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/new');

    // The run evidence still wins its own status: a failed run with a PR is
    // promoted to succeeded during reconciliation.
    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.status).toBe('succeeded');
  });

  test('a newer failed run does not release over an older published run', async () => {
    const oldRun = await start({ branch: 'harness/older-published' });
    await pool.query(
      "UPDATE harness_runs SET started_at = NOW() - INTERVAL '2 minutes' WHERE id = $1",
      [oldRun.id]
    );
    await HarnessRunService.finishRun(oldRun.id, { status: 'failed' });

    const newRun = await start({ branch: 'harness/newer-failed' });
    await HarnessRunService.finishRun(newRun.id, { status: 'failed' });
    await pool.query(
      `UPDATE harness_runs
       SET pr_url = 'https://github.com/o/r/pull/old'
       WHERE id = $1`,
      [oldRun.id]
    );

    const oldReconciled = await HarnessRunService.reconcileRun(oldRun.id);
    expect(oldReconciled.adopted).toBe(false);
    expect(oldReconciled.released).toBe(false);

    const newReconciled = await HarnessRunService.reconcileRun(newRun.id);
    expect(newReconciled.released).toBe(false);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('in_progress');
    expect(ticket.rows[0].pr_url).toBeNull();
  });

  test('an old published run does not adopt while a newer run is active', async () => {
    const oldRun = await start({ branch: 'harness/old-published-active' });
    await pool.query(
      "UPDATE harness_runs SET started_at = NOW() - INTERVAL '2 minutes' WHERE id = $1",
      [oldRun.id]
    );
    await HarnessRunService.finishRun(oldRun.id, { status: 'failed' });

    const active = await start({ branch: 'harness/new-active' });
    await pool.query(
      `UPDATE harness_runs
       SET pr_url = 'https://github.com/o/r/pull/old'
       WHERE id = $1`,
      [oldRun.id]
    );

    const reconciled = await HarnessRunService.reconcileRun(oldRun.id);
    expect(reconciled.adopted).toBe(false);
    expect(reconciled.released).toBe(false);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('in_progress');
    expect(ticket.rows[0].pr_url).toBeNull();

    await HarnessRunService.finishRun(active.id, { status: 'failed' });
  });

  test('reconciliation is a one-time ticket update', async () => {
    const run = await start({ branch: 'harness/reconcile-once' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/first',
    });
    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      prUrl: 'https://github.com/o/r/pull/first',
    });

    const first = await HarnessRunService.reconcileRun(run.id);
    expect(first.adopted).toBe(true);

    await pool.query(
      "UPDATE tickets SET pr_url = 'https://github.com/o/r/pull/newer' WHERE id = $1",
      [ticketId]
    );

    const second = await HarnessRunService.reconcileRun(run.id);
    expect(second.marked).toBe(false);
    expect(second.adopted).toBe(false);
    expect(second.released).toBe(false);

    const ticket = await pool.query('SELECT pr_url FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/newer');
  });

  test('adopting published work moves a backlog ticket to review', async () => {
    const run = await start({ branch: 'harness/backlog-published' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await pool.query(
      "UPDATE tickets SET status = 'backlog' WHERE id = $1",
      [ticketId]
    );

    await HarnessRunService.reconcileRun(run.id);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/9');
  });

  test('a succeeded run without a PR is left for operator handling', async () => {
    const run = await start({ branch: 'harness/succeeded-no-pr' });
    await HarnessRunService.finishRun(run.id, { status: 'succeeded' });

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(false);
    expect(reconciled.released).toBe(false);
    expect(reconciled.needs_operator).toBe(true);

    const ticket = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].status).toBe('in_progress');
  });

  test('release refuses a failed run that recorded a head sha without a PR', async () => {
    const run = await start({ branch: 'harness/head-only' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, { headSha: 'abc123' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();

    const ticket = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].status).toBe('in_progress');
  });

  test('dead-lettering a running run leaves its ticket for operator recovery', async () => {
    const run = await start({ branch: 'harness/dead-letter' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 60,
    });

    const dead = await HarnessRunService.deadLetterRun(run.id, { error: 'stuck' });
    expect(dead.status).toBe('dead_letter');
    expect(dead.error).toBe('stuck');

    const leases = await pool.query(
      'SELECT 1 FROM harness_leases WHERE run_id = $1',
      [run.id]
    );
    expect(leases.rows).toHaveLength(0);

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.released).toBe(false);
    expect(reconciled.needs_operator).toBe(true);

    const ticket = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].status).toBe('in_progress');

    // Agent callers may not release a manual hold; the operator option may.
    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();
    await expect(
      HarnessRunService.releaseTicketForRun(run.id, { allowDeadLetter: true })
    ).resolves.not.toBeNull();
    const released = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(released.rows[0].status).toBe('backlog');
  });

  test('done-checkpoint evidence is adopted instead of released after a failed finish', async () => {
    const run = await start({ branch: 'harness/checkpoint-evidence' });
    await HarnessRunService.recordCheckpoint(run.id, 'done', {
      headSha: 'abc123',
      prUrl: 'https://github.com/o/r/pull/checkpoint',
    });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.head_sha).toBe('abc123');
    expect(stored.pr_url).toBe('https://github.com/o/r/pull/checkpoint');

    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();

    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.adopted).toBe(true);
    expect(reconciled.released).toBe(false);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/checkpoint');
  });

  test('done-checkpoint evidence refuses dead-lettering a succeeded run', async () => {
    const run = await start({ branch: 'harness/checkpoint-succeeded' });
    await HarnessRunService.recordCheckpoint(run.id, 'done', {
      headSha: 'abc123',
      prUrl: 'https://github.com/o/r/pull/checkpoint',
    });
    await HarnessRunService.finishRun(run.id, { status: 'succeeded' });

    await expect(
      HarnessRunService.deadLetterRun(run.id)
    ).rejects.toThrow('Cannot dead-letter a succeeded harness run with publish evidence');
  });

  test('dead-lettering a succeeded run without evidence leaves the ticket for operator recovery', async () => {
    const run = await start({ branch: 'harness/succeeded-no-evidence' });
    await HarnessRunService.finishRun(run.id, { status: 'succeeded' });

    await HarnessRunService.deadLetterRun(run.id, { error: 'no PR produced' });
    const reconciled = await HarnessRunService.reconcileRun(run.id);
    expect(reconciled.released).toBe(false);
    expect(reconciled.needs_operator).toBe(true);

    const ticket = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].status).toBe('in_progress');

    // Agent callers may not release a manual hold; the operator option may.
    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();
    await expect(
      HarnessRunService.releaseTicketForRun(run.id, { allowDeadLetter: true })
    ).resolves.not.toBeNull();
    const released = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(released.rows[0].status).toBe('backlog');
  });

  test('operator adoption accepts a verified PR URL for a head-only run', async () => {
    const run = await start({ branch: 'harness/head-only-adopt' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, { headSha: 'abc123' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    const adopted = await HarnessRunService.adoptPublishedRun(run.id, {
      prUrl: 'https://github.com/o/r/pull/verified',
    });
    expect(adopted.adopted).toBe(true);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/verified');

    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.status).toBe('succeeded');
    expect(stored.pr_url).toBe('https://github.com/o/r/pull/verified');
  });

  test('workspace cleanup fails closed without a recorded active path', async () => {
    const run = await start({ branch: 'harness/no-workspace-yet' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 60,
    });

    await expect(
      HarnessRunService.listActiveWorkspacePathsForActor({ runtimeId })
    ).rejects.toThrow('no recorded workspace path');

    await HarnessRunService.recordCheckpoint(run.id, 'cloned', {
      workspacePath: '/tmp/now-recorded',
    });
    await expect(
      HarnessRunService.listActiveWorkspacePathsForActor({ runtimeId })
    ).resolves.toContain('/tmp/now-recorded');
  });

  test('checkpoint evidence is merged per field', async () => {
    const run = await start({ branch: 'harness/split-evidence' });

    await HarnessRunService.recordCheckpoint(run.id, 'publishing', {
      headSha: 'abc123',
    });
    await HarnessRunService.recordCheckpoint(run.id, 'done', {
      prUrl: 'https://github.com/o/r/pull/split',
    });

    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.head_sha).toBe('abc123');
    expect(stored.pr_url).toBe('https://github.com/o/r/pull/split');
  });

  test('active workspace paths include running runs and unexpired leases', async () => {
    const run = await start({ branch: 'harness/workspace-paths' });
    await HarnessRunService.recordCheckpoint(run.id, 'cloned', {
      workspacePath: '/tmp/harness-workspace',
    });

    await expect(
      HarnessRunService.listActiveWorkspacePathsForActor({ runtimeId })
    ).resolves.toContain('/tmp/harness-workspace');

    await HarnessRunService.finishRun(run.id, { status: 'failed' });
    await expect(
      HarnessRunService.listActiveWorkspacePathsForActor({ runtimeId })
    ).resolves.not.toContain('/tmp/harness-workspace');
  });

  test('operator adoption can re-adopt a run a sweep marked reconciled', async () => {
    const run = await start({ branch: 'harness/re-adopt' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, { status: 'succeeded' });
    await HarnessRunService.reconcileRun(run.id);

    await pool.query(
      "UPDATE tickets SET status = 'backlog', pr_url = NULL WHERE id = $1",
      [ticketId]
    );

    const adopted = await HarnessRunService.adoptPublishedRun(run.id);
    expect(adopted.adopted).toBe(true);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/9');
  });

  test('operator adoption moves a published failed run into review', async () => {
    const run = await start({ branch: 'harness/operator-adopt' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    const adopted = await HarnessRunService.adoptPublishedRun(run.id);
    expect(adopted.adopted).toBe(true);

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/9');
    expect((await HarnessRunService.getRun(run.id)).status).toBe('succeeded');
  });

  test('dead-letter refuses a succeeded run with publish evidence', async () => {
    const run = await start({ branch: 'harness/dead-letter-succeeded' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, { status: 'succeeded' });

    await expect(
      HarnessRunService.deadLetterRun(run.id)
    ).rejects.toThrow('Cannot dead-letter a succeeded harness run with publish evidence');
  });

  test('reaper reconciles a terminal run stranded by an earlier sweep', async () => {
    const run = await start({ branch: 'harness/reaper-stranded' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    const summary = await HarnessReaper.runOnce();

    expect(summary.released).toBeGreaterThanOrEqual(1);
    const ticket = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].status).toBe('backlog');

    const stored = await HarnessRunService.getRun(run.id);
    expect(stored.reconciled_at).not.toBeNull();
  });

  test('reaper leaves a dead-letter run for operator recovery', async () => {
    const run = await start({ branch: 'harness/reaper-dead-letter' });
    await HarnessRunService.deadLetterRun(run.id, { error: 'stuck' });

    const summary = await HarnessReaper.runOnce();

    expect(summary.needsOperator).toBeGreaterThanOrEqual(1);
    const ticket = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(ticket.rows[0].status).toBe('in_progress');
  });

  test('reaper adopts the newest run when an older failed run is also pending', async () => {
    const oldRun = await start({ branch: 'harness/reaper-old' });
    await pool.query(
      "UPDATE harness_runs SET started_at = NOW() - INTERVAL '2 minutes' WHERE id = $1",
      [oldRun.id]
    );
    await HarnessRunService.finishRun(oldRun.id, { status: 'failed' });

    const newRun = await start({ branch: 'harness/reaper-new' });
    await HarnessRunService.recordPublish(newRun.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/new',
    });
    await HarnessRunService.finishRun(newRun.id, {
      status: 'succeeded',
      prUrl: 'https://github.com/o/r/pull/new',
    });

    await HarnessReaper.runOnce();

    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/new');

    const oldStored = await HarnessRunService.getRun(oldRun.id);
    expect(oldStored.reconciled_at).not.toBeNull();
  });

  test('reaper adopts a published terminal run into review', async () => {
    const run = await start({ branch: 'harness/reaper-published' });
    await HarnessRunService.recordPublish(run.id, { runtimeId }, {
      prUrl: 'https://github.com/o/r/pull/9',
    });
    await HarnessRunService.finishRun(run.id, {
      status: 'succeeded',
      prUrl: 'https://github.com/o/r/pull/9',
    });

    const summary = await HarnessReaper.runOnce();

    expect(summary.adopted).toBeGreaterThanOrEqual(1);
    const ticket = await pool.query(
      'SELECT status, pr_url FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(ticket.rows[0].status).toBe('review');
    expect(ticket.rows[0].pr_url).toBe('https://github.com/o/r/pull/9');
  });

  test('an old failed run cannot release a ticket owned by a newer active run', async () => {
    const first = await start({ branch: 'harness/old-run' });
    await HarnessRunService.finishRun(first.id, { status: 'failed' });
    await start({ branch: 'harness/new-run' });

    await expect(
      HarnessRunService.releaseTicketForRun(first.id)
    ).resolves.toBeNull();

    const stored = await pool.query('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(stored.rows[0].status).toBe('in_progress');
  });

  test('a failed run cannot release a ticket another runtime has picked up', async () => {
    const run = await start({ branch: 'harness/reassigned' });
    await HarnessRunService.finishRun(run.id, { status: 'failed' });

    await pool.query(
      "UPDATE tickets SET status = 'in_progress', assigned_runtime_id = $2 WHERE id = $1",
      [ticketId, otherRuntimeId]
    );

    await expect(
      HarnessRunService.releaseTicketForRun(run.id)
    ).resolves.toBeNull();

    const stored = await pool.query(
      'SELECT status, assigned_runtime_id FROM tickets WHERE id = $1',
      [ticketId]
    );
    expect(stored.rows[0].status).toBe('in_progress');
    expect(String(stored.rows[0].assigned_runtime_id)).toBe(String(otherRuntimeId));
  });

  test('renewal fails after the ticket is released or the run becomes terminal', async () => {
    const run = await start({ branch: 'harness/renew' });
    await HarnessRunService.claimLease({
      ticketId, runId: run.id, runtimeId, ttlSeconds: 60,
    });

    await pool.query(
      "UPDATE tickets SET status = 'backlog', assigned_runtime_id = NULL WHERE id = $1",
      [ticketId]
    );
    await expect(
      HarnessRunService.renewLease({ ticketId, runId: run.id, runtimeId, ttlSeconds: 60 })
    ).resolves.toBeNull();

    await pool.query(
      "UPDATE tickets SET status = 'in_progress', assigned_runtime_id = $2 WHERE id = $1",
      [ticketId, runtimeId]
    );
    await pool.query("UPDATE harness_runs SET status = 'failed' WHERE id = $1", [run.id]);
    await expect(
      HarnessRunService.renewLease({ ticketId, runId: run.id, runtimeId, ttlSeconds: 60 })
    ).resolves.toBeNull();
  });

  test('flushes runtime-owned usage into usage_logs for the run', async () => {
    const run = await start({ branch: 'harness/usage-flush' });
    await pool.query(
      `INSERT INTO harness_usage
         (run_id, ticket_id, project_id, runtime_id, model,
          input_tokens, output_tokens, cost_usd)
       VALUES ($1, $2, $3, $4, 'gpt-4o', 100, 50, 0.25)`,
      [run.id, ticketId, projectId, runtimeId]
    );

    const result = await HarnessUsageService.flushRunToUsageLogs(run.id);
    expect(result.inserted).toBe(1);

    const logs = await pool.query(
      `SELECT project_id, runtime_id, provider_type, model, tokens_in,
              tokens_out, cost_usd, ticket_id, request_type, metadata
       FROM usage_logs
       WHERE request_type = 'harness' AND metadata->>'run_id' = $1`,
      [run.id]
    );
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0].provider_type).toBe('harness');
    expect(logs.rows[0].request_type).toBe('harness');
    expect(logs.rows[0].model).toBe('gpt-4o');
    expect(Number(logs.rows[0].tokens_in)).toBe(100);
    expect(Number(logs.rows[0].tokens_out)).toBe(50);
    expect(Number(logs.rows[0].cost_usd)).toBeCloseTo(0.25, 6);
    expect(logs.rows[0].metadata.run_id).toBe(run.id);
    expect(String(logs.rows[0].project_id)).toBe(String(projectId));
    expect(String(logs.rows[0].runtime_id)).toBe(String(runtimeId));
    expect(String(logs.rows[0].ticket_id)).toBe(String(ticketId));
  });
});
