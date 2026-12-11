jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
}));

jest.mock('../services/AutonomyPolicyService', () => ({
  getProjectPolicy: jest.fn(),
  killSwitchState: jest.fn(),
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

const { pool } = require('../db');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const SpecReviewService = require('../services/SpecReviewService');
const AssessmentService = require('../services/AssessmentService');
const TicketReadinessService = require('../services/TicketReadinessService');
const RequirementTraceService = require('../services/RequirementTraceService');
const Gate = require('../services/AutonomyGateService');

const TICKET_ID = 42;
const REVISION = 'a'.repeat(64);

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

describe('AutonomyGateService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy());
    AutonomyPolicyService.killSwitchState.mockResolvedValue({
      active: false, env: false, global: false, project: false,
    });
    AutonomyPolicyService.classifyPaths.mockReturnValue([]);
    SpecReviewService.currentRevision.mockResolvedValue(REVISION);
    SpecReviewService.latestReview.mockResolvedValue({
      verdict: 'approve', findings: [],
    });
    AssessmentService.latestAssessment.mockResolvedValue(assessment());
    TicketReadinessService.getReadiness.mockResolvedValue({ ready: true, issues: [] });
    RequirementTraceService.getLatest.mockResolvedValue({
      evidenceSha: 'a'.repeat(40),
      counts: { verified: 2, partial: 0, missing: 0, waived: 0 },
      requirements: [{ requirement_id: 'FR1', status: 'verified' }],
    });
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: TICKET_ID, project_id: 5 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'decision-1' }] });
  });

  test('shadow records would_merge when every gate passes', async () => {
    const result = await Gate.decide(TICKET_ID, {
      paths: ['backend/src/services/AutonomyGateService.js'],
      changedFiles: 2,
      changedLines: 40,
      ciGreen: true,
      testsChanged: true,
    });
    expect(result.decision).toBe('would_merge');
    expect(result.reasons).toEqual([]);
  });

  test('off always records a human decision', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue(policy({ mode: 'off' }));
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('human');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'mode_off' })]));
  });

  test('a baseline path downgrades a shadow decision', async () => {
    AutonomyPolicyService.classifyPaths.mockReturnValue([
      { path: 'backend/src/auth.js', category: 'auth', source: 'baseline' },
    ]);
    const result = await Gate.decide(TICKET_ID, { paths: ['backend/src/auth.js'] });
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'baseline_path' })]));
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

  test('low confidence downgrades a shadow decision', async () => {
    AssessmentService.latestAssessment.mockResolvedValue(assessment({ confidence: 0.4 }));
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'low_confidence' })]));
  });

  test('a missing assessment downgrades a shadow decision', async () => {
    AssessmentService.latestAssessment.mockResolvedValue(null);
    const result = await Gate.decide(TICKET_ID, {});
    expect(result.decision).toBe('downgraded');
    expect(result.reasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'assessment_missing' })]));
  });

  test('missing or partial traceability blocks autonomy', () => {
    expect(Gate.evaluateTraceability({ counts: {}, requirements: [] }))
      .toMatchObject({ ok: false, reason: 'traceability_missing' });
    expect(Gate.evaluateTraceability({
      evidenceSha: 'a'.repeat(40),
      counts: { missing: 1, partial: 0 },
      requirements: [{ requirement_id: 'FR1' }],
    })).toMatchObject({ ok: false, reason: 'traceability_blocked' });
  });
});
