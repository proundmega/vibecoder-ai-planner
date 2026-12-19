jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

jest.mock('../services/AutonomyPolicyService', () => ({
  getProjectPolicy: jest.fn(),
  canaryState: jest.fn(),
}));

jest.mock('../services/AutonomyGateService', () => ({
  decide: jest.fn(),
}));

jest.mock('../services/MergeQueueService', () => ({
  request: jest.fn(),
}));

jest.mock('../services/AutonomySamplingService', () => ({
  maybeCreateSampleForDecision: jest.fn(),
}));

const { pool } = require('../db');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const AutonomyGateService = require('../services/AutonomyGateService');
const MergeQueueService = require('../services/MergeQueueService');
const AutonomySamplingService = require('../services/AutonomySamplingService');
const AutoMergeService = require('../services/AutoMergeService');

const SHA = 'a'.repeat(40);
const MERGE_SHA = 'c'.repeat(40);
const RUNTIME = { id: 9, role: 'merger', status: 'running' };

function ticket(overrides = {}) {
  return {
    id: 42,
    project_id: 5,
    status: 'review',
    phase: 'human_approval',
    reviewed_sha: SHA,
    assigned_runtime_id: 1,
    run_runtime_id: 1,
    reviewer_agent: '2',
    estimator_agent: '3',
    ...overrides,
  };
}

function setup({
  ticketRow = ticket(),
  mergedToday = 0,
  policy = {
    mode: 'auto_merge_low_risk',
    maxAutoMergesPerDay: 5,
  },
  canary = {
    rolloutStage: 'low_risk',
    allowlisted: true,
    killSwitch: false,
    missingEvidence: [],
    keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
    allowed: { auto_approve: true, auto_merge_low_risk: true },
  },
  gate = {
    decision: 'allow',
    reasons: [],
    reviewedSha: SHA,
    decisionId: 'decision-1',
  },
  queueResult = {
    queued: false,
    entry: { id: 'queue-1', status: 'merged', mergeCommitSha: MERGE_SHA },
    merge: { merged: true, mergeCommitSha: MERGE_SHA },
  },
} = {}) {
  AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy);
  AutonomyPolicyService.canaryState.mockResolvedValue(canary);
  AutonomyGateService.decide.mockResolvedValue(gate);
  MergeQueueService.request.mockResolvedValue(queueResult);
  AutonomySamplingService.maybeCreateSampleForDecision.mockResolvedValue({ sampled: false });
  pool.query.mockImplementation((sql) => {
    if (sql.includes('FROM tickets t')) return Promise.resolve({ rows: [ticketRow] });
    if (sql.includes('merged_today')) {
      return Promise.resolve({ rows: [{ merged_today: mergedToday }] });
    }
    return Promise.resolve({ rows: [] });
  });
}

describe('AutoMergeService (FR1, FR2, FR3, FR4, NFR1, NFR2, NFR4)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setup();
  });

  test('requests a merge through the queue after all gates allow', async () => {
    const result = await AutoMergeService.requestMerge({
      ticketId: '42',
      expectedHeadSha: SHA,
      runtime: RUNTIME,
    });

    expect(result.autonomy).toMatchObject({
      decisionId: 'decision-1',
      reviewedSha: SHA,
      merged: true,
      queueEntryId: 'queue-1',
    });
    expect(MergeQueueService.request).toHaveBeenCalledWith(5, 42, {
      method: null,
      expectedHeadSha: SHA,
      priority: 0,
      provider: null,
      actorId: null,
      autonomyDecisionId: 'decision-1',
    });
    expect(AutonomyGateService.decide).toHaveBeenCalledWith(
      42,
      { finalDiff: true },
      { actorType: 'agent', actorId: 9 }
    );
    const sqls = pool.query.mock.calls.map(([sql]) => sql);
    expect(sqls.some((sql) => sql.includes('UPDATE autonomy_decisions'))).toBe(true);
    expect(sqls.some((sql) => sql.includes("'merged'"))).toBe(true);
  });

  test('returns the queued entry and links the queue id', async () => {
    setup({
      queueResult: {
        queued: true,
        entry: { id: 'queue-1', status: 'queued' },
      },
    });
    const result = await AutoMergeService.requestMerge({
      ticketId: '42',
      expectedHeadSha: SHA,
      runtime: RUNTIME,
    });
    expect(result.queued).toBe(true);
    expect(result.autonomy.merged).toBe(false);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE autonomy_decisions'),
      ['decision-1', 'queue-1', null]
    );
  });

  test('rejects a merger shared with the reviewer or estimator', async () => {
    setup({ ticketRow: ticket({ reviewer_agent: '9' }) });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({
      code: 'ACTOR_SEPARATION_FAILED',
      details: { shared: ['reviewer'] },
    });
    expect(AutonomyGateService.decide).not.toHaveBeenCalled();
    expect(MergeQueueService.request).not.toHaveBeenCalled();
  });

  test('fails closed when a recorded actor identity is missing', async () => {
    setup({ ticketRow: ticket({ estimator_agent: null }) });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({
      code: 'ACTOR_SEPARATION_FAILED',
      details: { missing: ['estimator'] },
    });
  });

  test('rejects a canary tier without the required keys', async () => {
    setup({
      canary: {
        rolloutStage: 'off',
        allowlisted: false,
        killSwitch: false,
        missingEvidence: ['shadow_smoke', 'calibration', 'security_review'],
        keysAllowed: { auto_approve: false, auto_merge_low_risk: false },
        allowed: { auto_approve: false, auto_merge_low_risk: false },
      },
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({ code: 'CANARY_NOT_ENABLED' });
  });

  test('rejects when the effective kill switch is active', async () => {
    setup({
      canary: {
        rolloutStage: 'low_risk',
        allowlisted: true,
        killSwitch: true,
        missingEvidence: [],
        keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
        allowed: { auto_approve: false, auto_merge_low_risk: false },
      },
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({ code: 'KILL_SWITCH' });
  });

  test('rejects a moved head or unapproved ticket', async () => {
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: 'b'.repeat(40), runtime: RUNTIME,
    })).rejects.toMatchObject({ code: 'HEAD_NOT_APPROVED' });

    setup({ ticketRow: ticket({ phase: 'review' }) });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({ code: 'TICKET_NOT_APPROVED' });
  });

  test('blocks when the final-diff re-score downgrades', async () => {
    setup({
      gate: {
        decision: 'downgraded',
        reasons: [{ code: 'diff_grew' }],
        reviewedSha: SHA,
        decisionId: 'decision-2',
      },
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({
      code: 'FINAL_DIFF_BLOCKED',
      details: { decision: 'downgraded' },
    });
    expect(MergeQueueService.request).not.toHaveBeenCalled();
  });

  test('blocks when the final-diff response does not echo the reviewed SHA', async () => {
    setup({
      gate: { decision: 'allow', reasons: [], reviewedSha: null, decisionId: 'decision-1' },
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({ code: 'FINAL_DIFF_BLOCKED' });
  });

  test('enforces the per-project daily auto-merge cap', async () => {
    setup({
      policy: { mode: 'auto_merge_low_risk', maxAutoMergesPerDay: 5 },
      mergedToday: 5,
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({ code: 'AUTO_MERGE_QUOTA' });
    expect(MergeQueueService.request).not.toHaveBeenCalled();
    const capCall = pool.query.mock.calls.find(([sql]) => sql.includes('merged_today'));
    expect(capCall[0]).toContain('t.project_id = $1');
    expect(capCall[1]).toEqual([5]);
  });

  test('fails closed on an invalid daily cap', async () => {
    setup({
      policy: { mode: 'auto_merge_low_risk', maxAutoMergesPerDay: 'not-a-number' },
      mergedToday: 0,
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({ code: 'AUTO_MERGE_QUOTA' });
    expect(MergeQueueService.request).not.toHaveBeenCalled();
  });

  test('uses a distinct error code for non-final-diff gate failures', async () => {
    setup({
      gate: {
        decision: 'downgraded',
        reasons: [{ code: 'readiness_blocked' }],
        reviewedSha: SHA,
        decisionId: 'decision-1',
      },
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({
      code: 'AUTO_MERGE_BLOCKED',
      details: { reasons: [expect.objectContaining({ code: 'readiness_blocked' })] },
    });
  });

  test('keeps a successful merge response when an audit link fails', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM tickets t')) return Promise.resolve({ rows: [ticket()] });
      if (sql.includes('merged_today')) return Promise.resolve({ rows: [{ merged_today: 0 }] });
      if (sql.includes('UPDATE autonomy_decisions')) {
        return Promise.reject(new Error('audit store down'));
      }
      return Promise.resolve({ rows: [] });
    });
    const result = await AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    });
    expect(result.autonomy.merged).toBe(true);
  });

  test('fg-156 rejects with ROLLOUT_PAUSED when the rollout is paused', async () => {
    setup({
      canary: {
        rolloutStage: 'low_risk',
        allowlisted: true,
        killSwitch: false,
        paused: true,
        pauseReasons: [{ source: 'pause', id: 'p1', reason: 'incident' }],
        missingEvidence: [],
        keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
        allowed: { auto_approve: true, auto_merge_low_risk: true },
      },
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({
      code: 'ROLLOUT_PAUSED',
      details: expect.objectContaining({ pauseReasons: expect.any(Array) }),
    });
    expect(MergeQueueService.request).not.toHaveBeenCalled();
  });

  test('fg-156 template-enabled auto-merge records an audit sample decision with verification', async () => {
    const verification = { status: 'pending', reason: 'check_pending' };
    setup({
      policy: {
        mode: 'auto_merge_low_risk',
        maxAutoMergesPerDay: 5,
        templateEnabled: true,
        policyTemplate: 'standard',
      },
      gate: {
        decision: 'allow',
        reasons: [],
        reviewedSha: SHA,
        decisionId: 'decision-1',
        risk: { tier: 'low', template: 'standard' },
      },
      queueResult: {
        queued: false,
        entry: { id: 'queue-1', status: 'merged', mergeCommitSha: MERGE_SHA },
        merge: { merged: true, mergeCommitSha: MERGE_SHA },
        verification,
      },
    });
    await AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    });
    expect(AutonomySamplingService.maybeCreateSampleForDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        decisionId: 'decision-1',
        projectId: 5,
        ticketId: 42,
        decision: 'merged',
        risk: { tier: 'low', template: 'standard' },
        policy: expect.objectContaining({ templateEnabled: true, policyTemplate: 'standard' }),
        evidenceInputs: expect.objectContaining({
          merge: expect.objectContaining({ mergeCommitSha: MERGE_SHA }),
          verification,
        }),
      })
    );
  });

  test('fg-156 defers sampling of a queued auto-merge until queue completion', async () => {
    setup({
      policy: {
        mode: 'auto_merge_low_risk',
        maxAutoMergesPerDay: 5,
        templateEnabled: true,
        policyTemplate: 'standard',
      },
      queueResult: {
        queued: true,
        entry: { id: 'queue-1', status: 'queued' },
      },
    });
    const result = await AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    });
    expect(result.queued).toBe(true);
    expect(AutonomySamplingService.maybeCreateSampleForDecision).not.toHaveBeenCalled();
  });

  test('fg-156 does not invoke sampling when the template is not enabled', async () => {
    await AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    });
    expect(AutonomySamplingService.maybeCreateSampleForDecision).not.toHaveBeenCalled();
  });

  test('fg-156 sampling failures do not fail an already merged ticket', async () => {
    setup({
      policy: {
        mode: 'auto_merge_low_risk',
        maxAutoMergesPerDay: 5,
        templateEnabled: true,
      },
    });
    AutonomySamplingService.maybeCreateSampleForDecision.mockRejectedValueOnce(
      new Error('sample store down')
    );
    const result = await AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    });
    expect(result.autonomy.merged).toBe(true);
  });

  test('fg-156 template-enabled daily cap can only tighten the project cap', async () => {
    setup({
      policy: {
        mode: 'auto_merge_low_risk',
        maxAutoMergesPerDay: 5,
        templateEnabled: true,
        policyTemplate: 'conservative',
      },
      mergedToday: 2,
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({
      code: 'AUTO_MERGE_QUOTA',
      details: { cap: 2, mergedToday: 2 },
    });
    expect(MergeQueueService.request).not.toHaveBeenCalled();

    setup({
      policy: {
        mode: 'auto_merge_low_risk',
        maxAutoMergesPerDay: 5,
        templateEnabled: true,
        policyTemplate: 'not_a_template',
      },
      mergedToday: 0,
    });
    await expect(AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    })).rejects.toMatchObject({
      code: 'AUTO_MERGE_QUOTA',
      details: { cap: 0 },
    });
  });

  test('fg-156 merged decision copies template/risk metadata for outcome metrics', async () => {
    setup({
      policy: { mode: 'auto_merge_low_risk', maxAutoMergesPerDay: 5 },
    });
    await AutoMergeService.requestMerge({
      ticketId: '42', expectedHeadSha: SHA, runtime: RUNTIME,
    });
    const mergedInsert = pool.query.mock.calls.find(([sql]) => (
      sql.includes("'auto_merge_low_risk'")
      && sql.includes("'merged'")
      && sql.includes('INSERT INTO autonomy_decisions')
    ));
    expect(mergedInsert).toBeTruthy();
    expect(mergedInsert[0]).toContain('policy_template, risk_tier');
  });
});
