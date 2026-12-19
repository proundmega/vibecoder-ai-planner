const crypto = require('crypto');
const { pool } = require('../../db');
const AutoMergeService = require('../../services/AutoMergeService');
const MergeQueueService = require('../../services/MergeQueueService');
const MergeabilityService = require('../../services/MergeabilityService');
const MergeService = require('../../services/MergeService');
const PostMergeVerificationService = require('../../services/PostMergeVerificationService');
const GitProjectService = require('../../services/GitProjectService');
const TicketReadinessService = require('../../services/TicketReadinessService');
const RequirementTraceService = require('../../services/RequirementTraceService');
const SpecReviewService = require('../../services/SpecReviewService');
const AssessmentService = require('../../services/AssessmentService');
const { PostMergeRollbackService } = require('../../services/PostMergeRollbackService');
const { AppError } = require('../../errors/HttpError');

const HEAD = 'a'.repeat(40);
const MERGE_SHA = 'c'.repeat(40);
const REVERT_SHA = 'd'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const REVIEW_ID = '11111111-1111-4111-8111-111111111111';
const REVISION = 'rev-1';

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Auto Merge Test', 'project_admin') RETURNING id`,
    [`auto-merge-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING *`,
    [`Auto Merge ${stamp}`, user.rows[0].id]
  );
  const node = await global.db.query(
    `INSERT INTO agent_nodes (owner_id, name)
     VALUES ($1, $2) RETURNING id`,
    [user.rows[0].id, `node-${stamp}`]
  );
  const credential = await global.db.query(
    `INSERT INTO provider_credentials
       (owner_id, name, provider_type, api_key_encrypted)
     VALUES ($1, $2, 'openai', 'x') RETURNING id`,
    [user.rows[0].id, `cred-${stamp}`]
  );
  const model = await global.db.query(
    `INSERT INTO provider_models (credential_id, model, source, roles)
     VALUES ($1, $2, 'manual', ARRAY['worker', 'merger']) RETURNING id`,
    [credential.rows[0].id, `model-${stamp}`]
  );
  const runtime = await global.db.query(
    `INSERT INTO agent_runtimes
       (node_id, name, role, model_id, status, current_project_id)
     VALUES ($1, $2, 'worker', $3, 'running', $4) RETURNING id`,
    [node.rows[0].id, `worker-${stamp}`, model.rows[0].id, project.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, reviewed_sha, assigned_runtime_id)
     VALUES ($1, 'Auto merge ticket', 'desc', 'review', 'human_approval', $2, $3)
     RETURNING id`,
    [project.rows[0].id, HEAD, runtime.rows[0].id]
  );
  const ticketId = ticket.rows[0].id;
  const projectId = project.rows[0].id;

  await global.db.query(
    `INSERT INTO project_autonomy_policies (project_id, mode)
     VALUES ($1, 'auto_merge_low_risk')`,
    [projectId]
  );
  await global.db.query(
    `UPDATE autonomy_global_control
        SET rollout_stage = 'low_risk', kill_switch = FALSE
      WHERE id = TRUE`
  );
  await global.db.query(
    `INSERT INTO autonomy_canary_projects (project_id, enabled_by)
     VALUES ($1, $2)`,
    [projectId, user.rows[0].id]
  );
  for (const kind of ['shadow_smoke', 'calibration', 'security_review']) {
    await global.db.query(
      `INSERT INTO autonomy_canary_evidence
         (project_id, kind, evidence, actor_type, actor_id, recorded_by, expires_at)
       VALUES ($1, $2, $3::jsonb, 'human', $4, $5, NOW() + INTERVAL '1 day')`,
      [projectId, kind, JSON.stringify({ kind }), String(user.rows[0].id), user.rows[0].id]
    );
  }
  await global.db.query(
    `INSERT INTO ticket_spec_reviews
       (ticket_id, spec_revision, round, verdict, findings, reviewer_agent)
     VALUES ($1, $2, 0, 'approve', '[]'::jsonb, 'reviewer-2')`,
    [ticketId, REVISION]
  );
  const assessment = await global.db.query(
    `INSERT INTO ticket_assessments
       (ticket_id, spec_revision, effort, risk, confidence, band, signals,
        missing_info, rationale, estimator_agent)
     VALUES ($1, $2, 10, 5, 0.90, 'low', $3::jsonb, '{}', 'small', 'estimator-3')
     RETURNING id`,
    [ticketId, REVISION, JSON.stringify({ files: 2, lines: 10 })]
  );
  return {
    userId: user.rows[0].id,
    projectId,
    ticketId,
    nodeId: node.rows[0].id,
    credentialId: credential.rows[0].id,
    assessmentId: assessment.rows[0].id,
  };
}

async function dropFixture(fixture) {
  if (!fixture) return;
  await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM agent_nodes WHERE id = $1', [fixture.nodeId]);
  await global.db.query('DELETE FROM provider_models WHERE credential_id = $1', [fixture.credentialId]);
  await global.db.query('DELETE FROM provider_credentials WHERE id = $1', [fixture.credentialId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
  await global.db.query(
    `UPDATE autonomy_global_control SET rollout_stage = 'off', kill_switch = FALSE WHERE id = TRUE`
  );
}

describe('AutoMergeService integration (fg-139 FR1-FR4, NFR2, NFR6)', () => {
  let fixture;
  const originalKillSwitch = process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
  const spies = [];

  function spy(object, method, value) {
    const fn = jest.spyOn(object, method).mockResolvedValue(value);
    spies.push(fn);
    return fn;
  }

  beforeEach(async () => {
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
    fixture = await createFixture();
    spy(GitProjectService, 'getReviewDiff', {
      files: [
        { filename: 'backend/src/services/AutoMergeService.js', status: 'modified', changes: 8 },
        { filename: 'backend/src/__tests__/autonomyMergeActor.test.js', status: 'modified', changes: 2 },
      ],
    });
    spy(GitProjectService, 'getReviewChecks', {
      state: 'success', headSha: HEAD, checks: [],
    });
    spy(TicketReadinessService, 'getReadiness', { ready: true, issues: [] });
    spy(RequirementTraceService, 'getLatest', {
      evidenceSha: HEAD,
      counts: { verified: 1, partial: 0, missing: 0, waived: 0 },
      requirements: [{ requirement_id: 'FR1', status: 'verified' }],
      capped: false,
      parseFailed: false,
      errors: [],
    });
    spy(SpecReviewService, 'currentRevision', REVISION);
    spy(SpecReviewService, 'latestReview', {
      id: REVIEW_ID, ticket_id: fixture.ticketId, spec_revision: REVISION,
      round: 0, verdict: 'approve', findings: [],
    });
    spy(AssessmentService, 'latestAssessment', {
      id: fixture.assessmentId, ticket_id: fixture.ticketId, spec_revision: REVISION,
      effort: 10, risk: 5, confidence: '0.90', band: 'low',
      signals: { files: 2, lines: 10 }, missing_info: [], rationale: 'small',
    });
    spy(MergeabilityService, 'check', {
      ticketId: fixture.ticketId,
      reviewNumber: 7,
      provider: 'github',
      state: 'clean',
      headSha: HEAD,
      baseBranch: 'main',
      baseSha: BASE_SHA,
    });
    spy(PostMergeVerificationService, 'start', { status: 'skipped', reason: 'disabled' });
  });

  afterEach(async () => {
    for (const item of spies.splice(0)) item.mockRestore();
    await dropFixture(fixture);
    if (originalKillSwitch === undefined) delete process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
    else process.env.AUTONOMY_GLOBAL_KILL_SWITCH = originalKillSwitch;
  });

  test('auto-merges through the real queue and links decision, queue and merge', async () => {
    const mergeSpy = spy(MergeService, 'merge', {
      merged: true,
      method: 'squash',
      reviewNumber: 7,
      headSha: HEAD,
      mergeCommitSha: MERGE_SHA,
      checks: { required: true, state: 'success', names: [] },
      auditRecorded: true,
      ticketPhase: 'human_approval',
    });
    // The allow decision must be linked before MergeService is called.
    mergeSpy.mockImplementation(async () => {
      const linked = await pool.query(
        `SELECT merge_queue_id FROM autonomy_decisions
          WHERE ticket_id = $1 AND decision = 'allow'`,
        [fixture.ticketId]
      );
      expect(linked.rows[0].merge_queue_id).not.toBeNull();
      return {
        merged: true,
        method: 'squash',
        reviewNumber: 7,
        headSha: HEAD,
        mergeCommitSha: MERGE_SHA,
        checks: { required: true, state: 'success', names: [] },
        auditRecorded: true,
        ticketPhase: 'human_approval',
      };
    });

    const result = await AutoMergeService.requestMerge({
      ticketId: fixture.ticketId,
      expectedHeadSha: HEAD,
      runtime: { id: 9, role: 'merger', status: 'running' },
    });

    expect(result.merge.mergeCommitSha).toBe(MERGE_SHA);
    expect(mergeSpy).toHaveBeenCalledWith(
      fixture.projectId,
      Number(fixture.ticketId),
      expect.objectContaining({
        expectedHeadSha: HEAD,
        mergeQueueId: expect.any(String),
      })
    );

    const decisions = await pool.query(
      `SELECT * FROM autonomy_decisions
        WHERE ticket_id = $1 ORDER BY created_at`,
      [fixture.ticketId]
    );
    const allow = decisions.rows.find((row) => row.decision === 'allow');
    const merged = decisions.rows.find((row) => row.decision === 'merged');
    expect(allow).toBeTruthy();
    expect(merged).toBeTruthy();
    expect(allow.merge_queue_id).toBe(merged.merge_queue_id);
    expect(allow.merge_commit_sha).toBe(MERGE_SHA);
    expect(merged.merge_commit_sha).toBe(MERGE_SHA);
    expect(merged.reviewed_sha).toBe(HEAD);
    expect(merged.actor_type).toBe('agent');
    expect(merged.actor_id).toBe('9');

    const queue = await pool.query(
      'SELECT status, merge_commit_sha FROM merge_queue WHERE id = $1',
      [merged.merge_queue_id]
    );
    expect(queue.rows[0]).toMatchObject({
      status: 'merged',
      merge_commit_sha: MERGE_SHA,
    });
  });

  test('a kill-switch flip while queued stops before any provider read or merge call', async () => {
    const mergeSpy = spy(MergeService, 'merge', { merged: true });
    const queueEntry = await pool.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, base_branch,
          base_sha, merge_method, status)
       VALUES ($1, $2, 7, 'github', $3, 'main', $4, 'squash', 'queued')
       RETURNING id`,
      [fixture.projectId, fixture.ticketId, HEAD, BASE_SHA]
    );
    const queueId = queueEntry.rows[0].id;
    await pool.query(
      `INSERT INTO autonomy_decisions
         (ticket_id, assessment_id, mode, decision, reasons, actor_type,
          actor_id, reviewed_sha, merge_queue_id)
       VALUES ($1, $2, 'auto_merge_low_risk', 'allow', '[]'::jsonb, 'agent',
               '9', $3, $4)`,
      [fixture.ticketId, fixture.assessmentId, HEAD, queueId]
    );
    await pool.query(
      'UPDATE project_autonomy_policies SET kill_switch = TRUE WHERE project_id = $1',
      [fixture.projectId]
    );

    const result = await MergeQueueService.processNext(fixture.projectId);

    expect(result.processed).toBe(true);
    expect(result.error).toBeInstanceOf(AppError);
    expect(result.error.code).toBe('KILL_SWITCH');
    expect(MergeabilityService.check).not.toHaveBeenCalled();
    expect(mergeSpy).not.toHaveBeenCalled();
    const queue = await pool.query(
      'SELECT status, error_code FROM merge_queue WHERE id = $1',
      [queueId]
    );
    expect(queue.rows[0]).toMatchObject({ status: 'failed', error_code: 'KILL_SWITCH' });
    const merged = await pool.query(
      `SELECT 1 FROM autonomy_decisions
        WHERE ticket_id = $1 AND decision = 'merged'`,
      [fixture.ticketId]
    );
    expect(merged.rows).toHaveLength(0);
  });

  test('a rollback incident links back to the autonomy decision', async () => {
    const queueEntry = await pool.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, base_branch,
          base_sha, merge_method, status, merge_commit_sha)
       VALUES ($1, $2, 7, 'github', $3, 'main', $4, 'squash', 'merged', $5)
       RETURNING id`,
      [fixture.projectId, fixture.ticketId, HEAD, BASE_SHA, MERGE_SHA]
    );
    const queueId = queueEntry.rows[0].id;
    await pool.query(
      `INSERT INTO autonomy_decisions
         (ticket_id, assessment_id, mode, decision, reasons, actor_type,
          actor_id, reviewed_sha, merge_queue_id, merge_commit_sha)
       VALUES ($1, $2, 'auto_merge_low_risk', 'merged', '[]'::jsonb, 'agent',
               '9', $3, $4, $5)`,
      [fixture.ticketId, fixture.assessmentId, HEAD, queueId, MERGE_SHA]
    );
    const incident = await pool.query(
      `INSERT INTO merge_incidents
         (project_id, ticket_id, merge_queue_id, provider, merge_commit_sha,
          status, reason)
       VALUES ($1, $2, $3, 'github', $4, 'open', 'VERIFY_FAILED')
       RETURNING id`,
      [fixture.projectId, fixture.ticketId, queueId, MERGE_SHA]
    );
    const notifications = { createForMergeRollback: jest.fn().mockResolvedValue([]) };
    const service = new PostMergeRollbackService({
      db: { pool: global.db },
      git: {
        revertReview: jest.fn().mockResolvedValue({
          url: 'https://github.com/acme/repo/pull/9',
          number: 9,
          revertCommitSha: REVERT_SHA,
          state: 'OPEN',
        }),
      },
      audit: { recordRollback: jest.fn().mockResolvedValue({}) },
      notifications,
      phase: { transition: jest.fn().mockResolvedValue({ toPhase: 'in_progress' }) },
      metrics: { recordRollback: jest.fn() },
      log: { warn: jest.fn() },
    });

    await service.rollback(fixture.projectId, fixture.ticketId, {
      incidentId: incident.rows[0].id,
      expectedMergeCommitSha: MERGE_SHA,
      actorId: String(fixture.userId),
    });

    const decisions = await pool.query(
      `SELECT revert_incident_id FROM autonomy_decisions
        WHERE ticket_id = $1 AND decision = 'merged'`,
      [fixture.ticketId]
    );
    expect(decisions.rows[0].revert_incident_id).toBe(incident.rows[0].id);
    expect(notifications.createForMergeRollback).toHaveBeenCalledWith(
      expect.objectContaining({ id: incident.rows[0].id }),
      expect.anything()
    );
  });

  test('D3 concurrent daily-cap reservations cannot overshoot the project cap', async () => {
    const policy = { mode: 'auto_merge_low_risk', maxAutoMergesPerDay: 1 };
    const calls = [
      AutoMergeService.reserveDailyCap(policy, fixture.projectId, {
        ticketId: fixture.ticketId,
        decisionId: crypto.randomUUID(),
      }),
      AutoMergeService.reserveDailyCap(policy, fixture.projectId, {
        ticketId: fixture.ticketId,
        decisionId: crypto.randomUUID(),
      }),
    ];
    const settled = await Promise.allSettled(calls);
    const fulfilled = settled.filter((item) => item.status === 'fulfilled');
    const rejected = settled.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ code: 'AUTO_MERGE_QUOTA' });

    const rows = await pool.query(
      `SELECT id, decision_id, queue_id
         FROM autonomy_merge_quota_reservations
        WHERE project_id = $1`,
      [fixture.projectId]
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].queue_id).toBeNull();
  });

  test('D3 active queue reservations count toward the cap until terminal', async () => {
    const policy = { mode: 'auto_merge_low_risk', maxAutoMergesPerDay: 1 };
    const reservation = await AutoMergeService.reserveDailyCap(
      policy, fixture.projectId, {
        ticketId: fixture.ticketId,
        decisionId: crypto.randomUUID(),
      }
    );
    const queueEntry = await pool.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, base_branch,
          base_sha, merge_method, status)
       VALUES ($1, $2, 7, 'github', $3, 'main', $4, 'squash', 'queued')
       RETURNING id`,
      [fixture.projectId, fixture.ticketId, HEAD, BASE_SHA]
    );
    await AutoMergeService.linkDailyCapReservation(
      reservation.reservation.id, queueEntry.rows[0].id
    );
    await expect(AutoMergeService.reserveDailyCap(policy, fixture.projectId, {
      ticketId: fixture.ticketId,
      decisionId: crypto.randomUUID(),
    })).rejects.toMatchObject({ code: 'AUTO_MERGE_QUOTA' });

    await pool.query(
      `UPDATE merge_queue SET status = 'cancelled', updated_at = NOW() WHERE id = $1`,
      [queueEntry.rows[0].id]
    );
    const next = await AutoMergeService.reserveDailyCap(policy, fixture.projectId, {
      ticketId: fixture.ticketId,
      decisionId: crypto.randomUUID(),
    });
    expect(next.reservation.id).toBeTruthy();
  });

  test('D3 counts a linked reservation while the queue is merged but its decision is missing', async () => {
    const policy = { mode: 'auto_merge_low_risk', maxAutoMergesPerDay: 1 };
    const reservation = await AutoMergeService.reserveDailyCap(
      policy, fixture.projectId, {
        ticketId: fixture.ticketId,
        decisionId: crypto.randomUUID(),
      }
    );
    const queueEntry = await pool.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, base_branch,
          base_sha, merge_method, status, merge_commit_sha)
       VALUES ($1, $2, 7, 'github', $3, 'main', $4, 'squash', 'merged', $5)
       RETURNING id`,
      [fixture.projectId, fixture.ticketId, HEAD, BASE_SHA, MERGE_SHA]
    );
    await AutoMergeService.linkDailyCapReservation(
      reservation.reservation.id, queueEntry.rows[0].id
    );
    await expect(AutoMergeService.reserveDailyCap(policy, fixture.projectId, {
      ticketId: fixture.ticketId,
      decisionId: crypto.randomUUID(),
    })).rejects.toMatchObject({ code: 'AUTO_MERGE_QUOTA' });
  });

  test('D3 retryable queue failure keeps the slot counted for the next request', async () => {
    await pool.query(
      `UPDATE project_autonomy_policies
          SET max_auto_merges_per_day = 1
        WHERE project_id = $1`,
      [fixture.projectId]
    );
    const queueEntry = await pool.query(
      `INSERT INTO merge_queue
         (project_id, ticket_id, pr_number, provider, head_sha, base_branch,
          base_sha, merge_method, status)
       VALUES ($1, $2, 7, 'github', $3, 'main', $4, 'squash', 'queued')
       RETURNING id`,
      [fixture.projectId, fixture.ticketId, HEAD, BASE_SHA]
    );
    const requestSpy = jest.spyOn(MergeQueueService, 'request')
      .mockRejectedValue(new Error('provider state unknown'));
    try {
      await expect(AutoMergeService.requestMerge({
        ticketId: fixture.ticketId,
        expectedHeadSha: HEAD,
        runtime: { id: 9, role: 'merger', status: 'running' },
      })).rejects.toThrow('provider state unknown');
      await expect(AutoMergeService.requestMerge({
        ticketId: fixture.ticketId,
        expectedHeadSha: HEAD,
        runtime: { id: 9, role: 'merger', status: 'running' },
      })).rejects.toMatchObject({ code: 'AUTO_MERGE_QUOTA' });
    } finally {
      requestSpy.mockRestore();
    }
    const reservations = await pool.query(
      `SELECT queue_id FROM autonomy_merge_quota_reservations
        WHERE project_id = $1`,
      [fixture.projectId]
    );
    expect(reservations.rows).toHaveLength(1);
    expect(reservations.rows[0].queue_id).toBe(queueEntry.rows[0].id);
  });
});
