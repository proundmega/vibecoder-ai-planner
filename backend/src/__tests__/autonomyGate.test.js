jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
}));

jest.mock('../services/AutonomyPolicyService', () => ({
  getProjectPolicy: jest.fn(),
  killSwitchState: jest.fn(),
  canaryState: jest.fn(),
  classifyPaths: jest.fn(() => []),
}));

jest.mock('../services/SpecReviewService', () => ({
  currentRevision: jest.fn(),
  latestReview: jest.fn(),
}));

jest.mock('../services/AssessmentService', () => ({
  latestAssessment: jest.fn(),
}));

jest.mock('../services/TicketReadinessService', () => ({
  getReadiness: jest.fn(),
}));

jest.mock('../services/RequirementTraceService', () => ({
  getLatest: jest.fn(),
}));

jest.mock('../services/GitProjectService', () => ({
  getReviewChecks: jest.fn(),
  getReviewDiff: jest.fn(),
}));

const { pool } = require('../db');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const SpecReviewService = require('../services/SpecReviewService');
const AssessmentService = require('../services/AssessmentService');
const TicketReadinessService = require('../services/TicketReadinessService');
const RequirementTraceService = require('../services/RequirementTraceService');
const GitProjectService = require('../services/GitProjectService');
const Gate = require('../services/AutonomyGateService');
const CiIntegrationService = require('../services/CiIntegrationService');
const ReviewGateService = require('../services/ReviewGateService');
const AutonomySamplingService = require('../services/AutonomySamplingService');

const TICKET_ID = 42;
const REVIEWED_SHA = 'a'.repeat(40);
const REVISION = 'b'.repeat(64);

function policy(overrides = {}) {
  return {
    mode: 'shadow',
    maxEffort: 30,
    maxRisk: 20,
    minConfidence: 0.8,
    additionalDenyPaths: [],
    additionalRequiredGates: [],
    maxReviewRounds: 3,
    requireTests: true,
    maxFiles: 10,
    maxChangedLines: 400,
    killSwitch: false,
    ...overrides,
  };
}

function assessment(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    ticket_id: TICKET_ID,
    spec_revision: REVISION,
    effort: 10,
    risk: 10,
    confidence: 0.9,
    band: 'low',
    missing_info: [],
    ...overrides,
  };
}

function ticketRow(overrides = {}) {
  return {
    id: TICKET_ID,
    project_id: 5,
    status: 'review',
    phase: 'review',
    reviewed_sha: REVIEWED_SHA,
    ...overrides,
  };
}

function mockPool({ ticket = ticketRow(), veto = [] } = {}) {
  pool.query
    .mockResolvedValueOnce({ rows: [ticket] })
    .mockResolvedValueOnce({ rows: veto })
    .mockResolvedValueOnce({ rows: [{ id: 'decision-1' }] });
}

describe('AutonomyGateService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy());
    AutonomyPolicyService.killSwitchState.mockResolvedValue({
      active: false, env: false, global: false, project: false,
    });
    AutonomyPolicyService.canaryState.mockResolvedValue({
      rolloutStage: 'low_risk',
      allowlisted: true,
      killSwitch: false,
      missingEvidence: [],
      keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
      allowed: { auto_approve: true, auto_merge_low_risk: true },
    });
    AutonomyPolicyService.classifyPaths.mockReturnValue([]);
    SpecReviewService.currentRevision.mockResolvedValue(REVISION);
    SpecReviewService.latestReview.mockResolvedValue({
      verdict: 'approve', findings: [],
    });
    AssessmentService.latestAssessment.mockResolvedValue(assessment());
    TicketReadinessService.getReadiness.mockResolvedValue({ ready: true, issues: [] });
    RequirementTraceService.getLatest.mockResolvedValue({
      evidenceSha: REVIEWED_SHA,
      counts: { verified: 2, partial: 0, missing: 0, waived: 0 },
      requirements: [{ requirement_id: 'FR1', status: 'verified' }],
    });
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: [
        {
          filename: 'backend/src/services/AutonomyGateService.js',
          status: 'modified',
          changes: 3,
        },
        {
          filename: 'backend/src/__tests__/autonomyGate.test.js',
          status: 'modified',
          changes: 2,
        },
      ],
    });
    GitProjectService.getReviewChecks.mockResolvedValue({
      state: 'success', headSha: REVIEWED_SHA, checks: [],
    });
    mockPool();
  });

  test('shadow records would_merge only with server-derived evidence', async () => {
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('would_merge');
    expect(result.reasons).toEqual([]);
    expect(GitProjectService.getReviewChecks).toHaveBeenCalledWith(5, TICKET_ID);
  });

  test('off always records a human decision', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'off' }));
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('human');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'mode_off' })]));
  });

  test('a missing diff fails closed', async () => {
    GitProjectService.getReviewDiff.mockResolvedValue({ files: [] });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'diff_empty' })]));
  });

  test('a provider baseline path downgrades even when the caller sends none', async () => {
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: [{ filename: 'backend/src/auth.js', status: 'modified', changes: 4 }],
    });
    AutonomyPolicyService.classifyPaths.mockReturnValue([
      { path: 'backend/src/auth.js', category: 'auth', source: 'baseline' },
    ]);
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'baseline_path' })]));
  });

  test('non-green checks, missing tests and a SHA mismatch fail closed', async () => {
    GitProjectService.getReviewChecks.mockResolvedValue({
      state: 'failure', headSha: 'c'.repeat(40), checks: [],
    });
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: [{ filename: 'backend/src/services/AutonomyGateService.js', status: 'modified', changes: 3 }],
    });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'ci_not_green' }),
      expect.objectContaining({ code: 'tests_missing' }),
      expect.objectContaining({ code: 'reviewed_sha_mismatch' }),
    ]));
  });

  test('deleting a test file blocks the shadow decision', async () => {
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: [
        {
          filename: 'backend/src/__tests__/autonomyGate.test.js',
          status: 'removed',
          changes: 40,
        },
        {
          filename: 'backend/src/services/AutonomyGateService.js',
          status: 'modified',
          changes: 3,
        },
      ],
    });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'tests_deleted' })]));
  });

  test('FR2 requireTests=false allows missing test changes but still blocks deleted tests', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(
      policy({ requireTests: false }));
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: [{ filename: 'backend/src/services/AutonomyGateService.js', status: 'modified', changes: 3 }],
    });
    const allowed = await Gate.decide(TICKET_ID, {});
    expect(allowed.decision).toBe('would_merge');
    expect(allowed.reasons).toEqual([]);

    pool.query.mockReset();
    mockPool();
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: [
        { filename: 'backend/src/__tests__/autonomyGate.test.js', status: 'removed', changes: 4 },
        { filename: 'backend/src/services/AutonomyGateService.js', status: 'modified', changes: 3 },
      ],
    });
    const blocked = await Gate.decide(TICKET_ID, {});
    expect(blocked.decision).toBe('downgraded');
    expect(blocked.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'tests_deleted' }),
    ]));
  });

  test('FR2 additional project gates require named successful checks', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(
      policy({ additionalRequiredGates: ['lint', 'unit'] }));
    GitProjectService.getReviewChecks.mockResolvedValue({
      state: 'success',
      headSha: REVIEWED_SHA,
      checks: [
        { name: 'lint', state: 'success' },
        { name: 'unit', state: 'success' },
      ],
    });
    const allowed = await Gate.decide(TICKET_ID, {});
    expect(allowed.decision).toBe('would_merge');
    expect(allowed.reasons).toEqual([]);

    pool.query.mockReset();
    mockPool();
    GitProjectService.getReviewChecks.mockResolvedValue({
      state: 'success',
      headSha: REVIEWED_SHA,
      checks: [
        { name: 'lint', state: 'pending' },
        { context: 'LINT', state: 'success' },
      ],
    });
    const failed = await Gate.decide(TICKET_ID, {});
    expect(failed.decision).toBe('downgraded');
    expect(failed.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'required_gate_failed', gate: 'lint' }),
      expect.objectContaining({ code: 'required_gate_missing', gate: 'unit' }),
    ]));
  });

  test('NFR1 FR2 project overrides cannot relax an enabled risk template', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({
      mode: 'auto_merge_low_risk',
      policyTemplate: 'conservative',
      templateEnabled: true,
      maxEffort: 100,
      maxRisk: 100,
      minConfidence: 0.5,
      maxFiles: 100,
      maxChangedLines: 10000,
    }));
    AssessmentService.latestAssessment.mockResolvedValue(assessment({
      effort: 15, risk: 10, confidence: 0.95, band: 'low',
    }));
    jest.spyOn(ReviewGateService, 'evaluate').mockResolvedValue({
      state: 'approved', approved: true, reviewedSha: REVIEWED_SHA,
    });

    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.risk).toMatchObject({ tier: 'high', eligible: false, allowedAction: 'off' });
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'effort_exceeded' }),
    ]));
  });

  test('NFR1 FR2 project required gates remain enforced with a template enabled', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({
      mode: 'auto_approve',
      policyTemplate: 'standard',
      templateEnabled: true,
      additionalRequiredGates: ['lint'],
    }));
    GitProjectService.getReviewChecks.mockResolvedValue({
      state: 'success',
      headSha: REVIEWED_SHA,
      checks: [{ name: 'lint', state: 'failure' }],
    });
    jest.spyOn(ReviewGateService, 'evaluate').mockResolvedValue({
      state: 'approved', approved: true, reviewedSha: REVIEWED_SHA,
    });

    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'required_gate_failed', gate: 'lint' }),
    ]));
  });

  test('FR2 project threshold overrides are enforced by the gate', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({
      maxEffort: 5,
      maxRisk: 5,
      minConfidence: 0.99,
      maxFiles: 1,
      maxChangedLines: 2,
    }));
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'low_confidence' }),
      expect.objectContaining({ code: 'effort_above_limit' }),
      expect.objectContaining({ code: 'risk_above_limit' }),
      expect.objectContaining({ code: 'too_many_files' }),
      expect.objectContaining({ code: 'too_many_lines' }),
    ]));
  });

  test('a capped traceability snapshot downgrades the decision', async () => {
    RequirementTraceService.getLatest.mockResolvedValue({
      evidenceSha: REVIEWED_SHA,
      counts: { verified: 1, partial: 0, missing: 0, waived: 0 },
      requirements: [{ requirement_id: 'FR1', status: 'verified' }],
      capped: true,
      parseFailed: false,
      errors: [],
    });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'traceability_capped' })]));
  });

  test('final-diff re-score accepts a diff within the estimate', async () => {
    AssessmentService.latestAssessment.mockResolvedValue(
      assessment({ signals: { files: 2 } }));
    const result = await Gate.decide(TICKET_ID, { finalDiff: true });
    expect(result.decision).toBe('would_merge');
    expect(result.reasons).toEqual([]);
  });

  test('final-diff re-score fails closed without a valid file signal', () => {
    for (const signals of [{}, { files: -1 }, { files: null }, { files: '3' }]) {
      expect(Gate.finalDiffReasons({ changedFiles: 9 }, { signals }))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ code: 'final_diff_unscored' }),
        ]));
    }
  });

  test('final-diff re-score compares file and line growth', () => {
    expect(Gate.finalDiffReasons(
      { changedFiles: 8 }, { signals: { files: 2 } }
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'diff_grew' }),
    ]));
    expect(Gate.finalDiffReasons(
      { changedFiles: 2, changedLines: 390 },
      { signals: { files: 2, lines: 30 } }
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'diff_lines_grew' }),
    ]));
  });

  test('a full decide fails closed when the final diff is unscored', async () => {
    pool.query.mockReset();
    mockPool();
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ maxFiles: 20 }));
    AssessmentService.latestAssessment.mockResolvedValue(
      assessment({ signals: {} }));

    const result = await Gate.decide(TICKET_ID, { finalDiff: true });
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'final_diff_unscored' })]));
  });

  test('a full decide downgrades a grown final diff', async () => {
    pool.query.mockReset();
    mockPool();
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ maxFiles: 20 }));
    AssessmentService.latestAssessment.mockResolvedValue(
      assessment({ signals: { files: 2 } }));
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: Array.from({ length: 12 }, (_, index) => ({
        filename: index === 0
          ? 'backend/src/__tests__/autonomyGate.test.js'
          : `backend/src/services/File${index}.js`,
        status: 'modified',
        changes: 3,
      })),
    });

    const result = await Gate.decide(TICKET_ID, { finalDiff: true });
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'diff_grew' })]));
  });

  test('a human veto blocks a later shadow decision', async () => {
    pool.query.mockReset();
    mockPool({ veto: [{ id: 'veto-1' }] });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'human_veto' })]));
  });

  test('a kill switch blocks before the project tier', async () => {
    AutonomyPolicyService.killSwitchState.mockResolvedValue({
      active: true, env: true, global: false, project: false,
    });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'kill_switch' })]));
  });

  test('low confidence and a missing assessment downgrade', async () => {
    AssessmentService.latestAssessment.mockResolvedValue(assessment({ confidence: 0.4 }));
    const low = await Gate.decide(TICKET_ID, {});
    expect(low.decision).toBe('downgraded');
    expect(low.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'low_confidence' })]));

    mockPool();
    AssessmentService.latestAssessment.mockResolvedValue(null);
    const missing = await Gate.decide(TICKET_ID, {});
    expect(missing.decision).toBe('downgraded');
    expect(missing.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'assessment_missing' })]));
  });

  test('traceability rejects capped and parse-failed snapshots', () => {
    expect(Gate.evaluateTraceability({
      evidenceSha: REVIEWED_SHA,
      counts: { verified: 1 },
      requirements: [{ requirement_id: 'FR1' }],
      capped: true,
    }, REVIEWED_SHA)).toMatchObject({ ok: false, reason: 'traceability_capped' });

    expect(Gate.evaluateTraceability({
      evidenceSha: REVIEWED_SHA,
      counts: { verified: 1 },
      requirements: [{ requirement_id: 'FR1' }],
      parseFailed: true,
      errors: ['REPORT_PARSE_FAILED'],
    }, REVIEWED_SHA)).toMatchObject({ ok: false, reason: 'traceability_parse_failed' });
  });

  test('traceability rejects waived evidence and a different SHA', () => {
    expect(Gate.evaluateTraceability({
      evidenceSha: REVIEWED_SHA,
      counts: { waived: 1 },
      requirements: [{ requirement_id: 'FR1' }],
    }, REVIEWED_SHA)).toMatchObject({ ok: false, reason: 'traceability_blocked' });

    expect(Gate.evaluateTraceability({
      evidenceSha: 'c'.repeat(40),
      counts: { verified: 1 },
      requirements: [{ requirement_id: 'FR1' }],
    }, REVIEWED_SHA)).toMatchObject({ ok: false, reason: 'traceability_sha_mismatch' });
  });

  test('auto_approve records an auto_approve decision when canary keys pass', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'auto_approve' }));
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('auto_approve');
    expect(result.reasons).toEqual([]);
    expect(AutonomyPolicyService.canaryState).toHaveBeenCalledWith(5);
  });

  test('auto_merge_low_risk records allow when canary keys pass', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(
      policy({ mode: 'auto_merge_low_risk' }));
    AssessmentService.latestAssessment.mockResolvedValue(
      assessment({ signals: { files: 2 } }));
    const result = await Gate.decide(TICKET_ID, { finalDiff: true });
    expect(result.decision).toBe('allow');
    expect(result.reasons).toEqual([]);
    expect(result.reviewedSha).toBe(REVIEWED_SHA);
  });

  test('canary auto_merge_low_risk accepts human_approval phase', async () => {
    pool.query.mockReset();
    mockPool({ ticket: ticketRow({ phase: 'human_approval' }) });
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(
      policy({ mode: 'auto_merge_low_risk' }));
    AssessmentService.latestAssessment.mockResolvedValue(
      assessment({ signals: { files: 2 } }));
    const result = await Gate.decide(TICKET_ID, { finalDiff: true });
    expect(result.decision).toBe('allow');
    expect(result.reasons).toEqual([]);
  });

  test('canary modes fall back to human with canary_not_enabled when keys fail', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(
      policy({ mode: 'auto_merge_low_risk' }));
    AutonomyPolicyService.canaryState.mockResolvedValue({
      rolloutStage: 'off',
      allowlisted: false,
      killSwitch: false,
      missingEvidence: ['shadow_smoke', 'calibration', 'security_review'],
      keysAllowed: { auto_approve: false, auto_merge_low_risk: false },
      allowed: { auto_approve: false, auto_merge_low_risk: false },
    });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('human');
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'canary_not_enabled' }),
    ]));
  });

  test('canary mode downgrades when a deterministic gate fails', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'auto_approve' }));
    GitProjectService.getReviewDiff.mockResolvedValue({ files: [] });
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'diff_empty' }),
    ]));
  });

  test('FR6 downgrades when a required Jenkins check is missing or failed at the reviewed SHA', async () => {
    const spy = jest.spyOn(CiIntegrationService, 'getCheckEvidence').mockResolvedValue({
      configured: true,
      enabled: true,
      checkName: 'jenkins',
      requiredCheck: true,
      required: true,
      check: { name: 'jenkins', state: 'failure', status: 'missing', missing: true },
    });
    try {
      const result = await Gate.decide(TICKET_ID, {}, { actorType: 'system' });
      expect(result.decision).toBe('downgraded');
      expect(result.reasons).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'ci_not_green' }),
      ]));
      expect(spy).toHaveBeenCalledWith(5, TICKET_ID, expect.objectContaining({
        headSha: REVIEWED_SHA,
      }));
    } finally {
      spy.mockRestore();
    }
  });

  test('FR6 accepts provider and required Jenkins checks both green', async () => {
    const spy = jest.spyOn(CiIntegrationService, 'getCheckEvidence').mockResolvedValue({
      configured: true,
      enabled: true,
      checkName: 'jenkins',
      requiredCheck: true,
      required: true,
      check: { name: 'jenkins', state: 'success', missing: false },
    });
    try {
      const result = await Gate.decide(TICKET_ID, {}, { actorType: 'system' });
      expect(result.decision).toBe('would_merge');
      expect(result.reasons).toEqual([]);
      expect(spy).toHaveBeenCalledWith(5, TICKET_ID, expect.objectContaining({
        headSha: REVIEWED_SHA,
      }));
    } finally {
      spy.mockRestore();
    }
  });

  test('FR2 NFR1 optional Jenkins checks satisfy additional required gates', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(
      policy({ additionalRequiredGates: ['jenkins'] }));
    const spy = jest.spyOn(CiIntegrationService, 'getCheckEvidence').mockResolvedValue({
      configured: true,
      enabled: true,
      checkName: 'jenkins',
      requiredCheck: false,
      required: false,
      check: { name: 'jenkins', state: 'success', missing: false },
    });
    try {
      const green = await Gate.decide(TICKET_ID, {}, { actorType: 'system' });
      expect(green.decision).toBe('would_merge');
      expect(green.reasons).toEqual([]);

      for (const state of ['failure', 'pending']) {
        pool.query.mockReset();
        mockPool();
        spy.mockResolvedValue({
          configured: true,
          enabled: true,
          checkName: 'jenkins',
          requiredCheck: false,
          required: false,
          check: { name: 'jenkins', state, missing: false },
        });
        const result = await Gate.decide(TICKET_ID, {}, { actorType: 'system' });
        expect(result.decision).toBe('downgraded');
        expect(result.reasons).toEqual(expect.arrayContaining([
          expect.objectContaining({ code: 'required_gate_failed', gate: 'jenkins' }),
        ]));
        expect(result.reasons).not.toEqual(expect.arrayContaining([
          expect.objectContaining({ code: 'ci_not_green' }),
        ]));
      }
    } finally {
      spy.mockRestore();
    }
  });

  test('reviewApprovalGate skips non-canary projects without recording a decision', async () => {
    pool.query.mockReset();
    pool.query.mockResolvedValueOnce({ rows: [ticketRow()] });
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'shadow' }));

    const result = await Gate.reviewApprovalGate(TICKET_ID, {
      actorType: 'agent', actorId: 9,
    });

    expect(result).toEqual({ applies: false });
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  test('reviewApprovalGate allows auto_approve on a green canary ticket', async () => {
    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'decision-1' }] });
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'auto_approve' }));

    const result = await Gate.reviewApprovalGate(TICKET_ID, {
      actorType: 'agent', actorId: 9,
    });

    expect(result).toMatchObject({
      applies: true,
      approved: true,
      decision: 'auto_approve',
      decisionId: 'decision-1',
      reviewedSha: REVIEWED_SHA,
    });
  });

  test('reviewApprovalGate allows auto_approve using the approved attempt SHA before the ticket cache is populated', async () => {
    pool.query.mockReset();
    const uncached = ticketRow({ reviewed_sha: null });
    pool.query
      .mockResolvedValueOnce({ rows: [uncached] })
      .mockResolvedValueOnce({ rows: [uncached] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'decision-attempt' }] });
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'auto_approve' }));

    const result = await Gate.reviewApprovalGate(TICKET_ID, {
      actorType: 'agent',
      actorId: 9,
      reviewedSha: REVIEWED_SHA,
    });

    expect(result).toMatchObject({
      applies: true,
      approved: true,
      decision: 'auto_approve',
      decisionId: 'decision-attempt',
      reviewedSha: REVIEWED_SHA,
    });
    expect(result.reasons).toEqual([]);
    const insert = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO autonomy_decisions'));
    expect(insert[1][7]).toBe(REVIEWED_SHA);
  });

  test('reviewApprovalGate allows auto_merge_low_risk when the decision is allow', async () => {
    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'decision-2' }] });
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(
      policy({ mode: 'auto_merge_low_risk' }));

    const result = await Gate.reviewApprovalGate(TICKET_ID, {
      actorType: 'agent', actorId: 9,
    });

    expect(result).toMatchObject({
      applies: true,
      approved: true,
      decision: 'allow',
      decisionId: 'decision-2',
    });
  });

  test('reviewApprovalGate leaves the ticket for human approval when keys fail', async () => {
    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'decision-3' }] });
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'auto_approve' }));
    AutonomyPolicyService.canaryState.mockResolvedValue({
      rolloutStage: 'off',
      allowlisted: false,
      killSwitch: false,
      missingEvidence: ['shadow_smoke', 'calibration', 'security_review'],
      keysAllowed: { auto_approve: false, auto_merge_low_risk: false },
      allowed: { auto_approve: false, auto_merge_low_risk: false },
    });

    const result = await Gate.reviewApprovalGate(TICKET_ID, {
      actorType: 'agent', actorId: 9,
    });

    expect(result).toMatchObject({ applies: true, approved: false, decision: 'human' });
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'canary_not_enabled' }),
    ]));
  });

  test('reviewApprovalGate blocks an auto_approve ticket when a deterministic gate fails', async () => {
    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'decision-4' }] });
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'auto_approve' }));
    GitProjectService.getReviewDiff.mockResolvedValue({ files: [] });

    const result = await Gate.reviewApprovalGate(TICKET_ID, {
      actorType: 'agent', actorId: 9,
    });

    expect(result).toMatchObject({ applies: true, approved: false, decision: 'downgraded' });
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'diff_empty' }),
    ]));
  });

  test('fg-156 permissive risk template still denies baseline paths', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({
      mode: 'auto_merge_low_risk',
      policyTemplate: 'high_throughput',
      templateEnabled: true,
      maxRisk: 100,
      maxEffort: 100,
      minConfidence: 0.5,
    }));
    AutonomyPolicyService.classifyPaths.mockReturnValue([
      { path: 'backend/src/auth.js', category: 'auth', source: 'baseline' },
    ]);
    GitProjectService.getReviewDiff.mockResolvedValue({
      files: [
        { filename: 'backend/src/auth.js', status: 'modified', changes: 3 },
        { filename: 'backend/src/__tests__/auth.test.js', status: 'modified', changes: 2 },
      ],
    });
    jest.spyOn(ReviewGateService, 'evaluate').mockResolvedValue({
      state: 'approved', approved: true, reviewedSha: REVIEWED_SHA,
    });

    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.risk).toMatchObject({ tier: 'critical', eligible: false, allowedAction: 'off' });
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'baseline_path' }),
      expect.objectContaining({ code: 'risk_tier_blocked' }),
    ]));
  });

  test('fg-156 high-risk assessment is never auto-approved by a permissive template', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({
      mode: 'auto_approve',
      policyTemplate: 'high_throughput',
      templateEnabled: true,
      maxRisk: 100,
      maxEffort: 100,
      minConfidence: 0.5,
    }));
    AssessmentService.latestAssessment.mockResolvedValue(assessment({
      effort: 15, risk: 70, confidence: 0.95, band: 'high',
    }));
    jest.spyOn(ReviewGateService, 'evaluate').mockResolvedValue({
      state: 'approved', approved: true, reviewedSha: REVIEWED_SHA,
    });

    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.risk).toMatchObject({ tier: 'high', eligible: false, allowedAction: 'off' });
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'risk_tier_blocked' }),
    ]));
  });

  test('fg-156 template auto_approve decision invokes deterministic sample selection', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({
      mode: 'auto_approve',
      policyTemplate: 'standard',
      templateEnabled: true,
      maxRisk: 100,
      maxEffort: 100,
      minConfidence: 0.5,
    }));
    jest.spyOn(ReviewGateService, 'evaluate').mockResolvedValue({
      state: 'approved', approved: true, reviewedSha: REVIEWED_SHA,
    });
    const sampleSpy = jest.spyOn(AutonomySamplingService, 'maybeCreateSampleForDecision')
      .mockResolvedValue({ sampled: true });

    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('auto_approve');
    const insertCall = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO autonomy_decisions'));
    expect(insertCall[0]).toContain('evidence_snapshot');
    const snapshot = JSON.parse(insertCall[1][10]);
    expect(snapshot).toMatchObject({
      riskTier: 'low',
      template: 'standard',
      reasons: expect.arrayContaining([
        expect.objectContaining({ code: 'risk_low' }),
      ]),
      attestation: expect.objectContaining({ approved: true }),
      checks: expect.objectContaining({ state: 'success' }),
      diff: expect.objectContaining({ changedFiles: 2, testsChanged: true }),
    });
    expect(sampleSpy).toHaveBeenCalledWith(expect.objectContaining({
      decisionId: 'decision-1',
      projectId: 5,
      ticketId: TICKET_ID,
      decision: 'auto_approve',
      policy: expect.objectContaining({ templateEnabled: true, policyTemplate: 'standard' }),
      risk: expect.objectContaining({ tier: 'low' }),
    }));
  });

  test('fg-156 template action cap blocks auto-merge beyond the template action', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({
      mode: 'auto_merge_low_risk',
      policyTemplate: 'standard',
      templateEnabled: true,
      maxRisk: 100,
      maxEffort: 100,
      minConfidence: 0.5,
    }));
    jest.spyOn(ReviewGateService, 'evaluate').mockResolvedValue({
      state: 'approved', approved: true, reviewedSha: REVIEWED_SHA,
    });

    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.risk).toMatchObject({
      tier: 'low', eligible: true, allowedAction: 'auto_approve', template: 'standard',
    });
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'template_action_capped' }),
    ]));
    expect(result.evidenceSummary).toMatchObject({
      checks: { state: 'success', requiredChecksOk: true },
      diff: { changedFiles: 2, testsChanged: true },
    });
  });
});
