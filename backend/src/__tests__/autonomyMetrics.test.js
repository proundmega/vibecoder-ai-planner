jest.mock('../db', () => ({ pool: { query: jest.fn() } }));

const { pool } = require('../db');
const AutonomyMetricsService = require('../services/AutonomyMetricsService');
const {
  computeMetrics,
  dateRange,
  validateFilters,
} = AutonomyMetricsService;
const { ValidationError, NotFoundError } = require('../errors/HttpError');

const FROM = new Date('2026-11-01T00:00:00.000Z');
const TO = new Date('2026-12-01T00:00:00.000Z');

function decisionRows() {
  return [
    { mode: 'auto_approve', decision: 'auto_approve', policy_template: 'standard', risk_tier: 'low', model: 'claude', count: 4 },
    { mode: 'auto_merge_low_risk', decision: 'allow', policy_template: 'high_throughput', risk_tier: 'low', model: 'claude', count: 2 },
    { mode: 'auto_merge_low_risk', decision: 'merged', policy_template: 'high_throughput', risk_tier: 'low', model: 'gpt', count: 2 },
    { mode: 'shadow', decision: 'would_merge', policy_template: 'standard', risk_tier: 'low', model: 'claude', count: 1 },
    { mode: 'shadow', decision: 'downgraded', policy_template: 'standard', risk_tier: 'medium', model: 'claude', count: 1 },
    { mode: 'auto_approve', decision: 'human', policy_template: 'standard', risk_tier: 'high', model: 'claude', count: 1 },
    { mode: 'shadow', decision: 'vetoed', policy_template: 'standard', risk_tier: 'medium', model: 'claude', count: 1 },
  ];
}

function sampleRows() {
  return [
    { status: 'pending', risk_tier: 'low', policy_template: 'standard', count: 1 },
    { status: 'confirmed', risk_tier: 'low', policy_template: 'standard', count: 6 },
    { status: 'vetoed', risk_tier: 'medium', policy_template: 'standard', count: 2 },
    { status: 'expired', risk_tier: 'low', policy_template: 'standard', count: 1 },
  ];
}

function mergeRow() {
  return {
    merged: 8,
    verification_total: 10,
    verification_failed: 2,
    incidents: 3,
    rollbacks: 1,
    queue_failed: 2,
    post_merge_ci_failures: 2,
  };
}

function costRow() {
  return {
    usage_cost_usd: 16,
    avg_time_to_approval_seconds: 123.4567,
  };
}

describe('fg-156 AutonomyMetricsService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
  });

  test('FR4 aggregates every outcome/rate from seeded fixtures exactly', () => {
    const metrics = computeMetrics({
      projectId: 5,
      from: FROM,
      to: TO,
      decisionRows: decisionRows(),
      sampleRows: sampleRows(),
      mergeRow: mergeRow(),
      costRow: costRow(),
    });

    expect(metrics.decisions).toMatchObject({
      total: 12,
      autoApproved: 4,
      allowed: 2,
      autoMerged: 2,
      wouldMerge: 1,
      downgraded: 1,
      human: 1,
      vetoed: 1,
      byMode: {
        auto_approve: 5,
        auto_merge_low_risk: 4,
        shadow: 3,
      },
      byDecision: {
        auto_approve: 4,
        allow: 2,
        merged: 2,
        would_merge: 1,
        downgraded: 1,
        human: 1,
        vetoed: 1,
      },
      byTier: { low: 9, medium: 2, high: 1 },
      byTemplate: { standard: 8, high_throughput: 4 },
      byModel: { claude: 10, gpt: 2 },
    });
    expect(metrics.coverage).toEqual({
      lowRiskTotal: 9,
      lowRiskAuto: 8,
      autoCoverageOfLowRisk: 0.8889,
    });
    expect(metrics.rates).toEqual({
      autoApproveRate: 0.3333,
      autoAllowRate: 0.1667,
      autoExecutedRate: 0.6667,
      mergedRate: 0.1667,
      downgradedRate: 0.0833,
      humanOverrideRate: 0.1667,
      sampleConfirmRate: 0.75,
      sampleVetoRate: 0.25,
      verificationFailureRate: 0.2,
      rollbackRate: 0.125,
      postMergeCiFailureRate: 0.25,
      queueFailureRate: 0.2,
    });
    expect(metrics.samples).toMatchObject({
      total: 10,
      pending: 1,
      confirmed: 6,
      vetoed: 2,
      expired: 1,
      resolved: 8,
      confirmRate: 0.75,
      vetoRate: 0.25,
    });
    expect(metrics.merge).toEqual({
      merged: 8,
      verificationTotal: 10,
      verificationFailed: 2,
      verificationFailureRate: 0.2,
      incidents: 3,
      rollbacks: 1,
      queueFailed: 2,
      postMergeCiFailures: 2,
      usageCostUsd: 16,
      costPerMergedTicketUsd: 2,
      avgTimeToApprovalSeconds: 123.457,
    });
    expect(metrics.calibration).toEqual({
      sampleVetoRate: 0.25,
      verificationFailureRate: 0.2,
      rollbackRate: 0.125,
      postMergeCiFailureRate: 0.25,
      queueFailureRate: 0.2,
      autoCoverageOfLowRisk: 0.8889,
    });
  });

  test('FR4 empty fixtures return deterministic zeros and null cost', () => {
    const metrics = computeMetrics({ projectId: 5, from: FROM, to: TO });
    expect(metrics.decisions.total).toBe(0);
    expect(metrics.coverage.autoCoverageOfLowRisk).toBe(0);
    expect(metrics.samples.total).toBe(0);
    expect(metrics.merge).toMatchObject({
      merged: 0,
      usageCostUsd: 0,
      costPerMergedTicketUsd: null,
      avgTimeToApprovalSeconds: null,
    });
    expect(metrics.rates.sampleVetoRate).toBe(0);
    const noApprovals = computeMetrics({
      projectId: 5, from: FROM, to: TO,
      costRow: { usage_cost_usd: 0, avg_time_to_approval_seconds: null },
    });
    expect(noApprovals.merge.avgTimeToApprovalSeconds).toBeNull();
  });

  test('NFR2 date range/filter validation is bounded', () => {
    expect(() => dateRange({ from: 'not-a-date', to: TO })).toThrow(ValidationError);
    expect(() => dateRange({ from: TO, to: FROM })).toThrow(/must not be after/);
    expect(() => dateRange({
      from: new Date('2024-01-01T00:00:00Z'),
      to: new Date('2026-01-01T00:00:00Z'),
    })).toThrow(/must not exceed/);
    const range = dateRange({ now: new Date('2026-12-01T00:00:00Z') });
    expect(range.to.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect((range.to - range.from) / (24 * 60 * 60 * 1000)).toBe(30);

    expect(validateFilters({ tier: 'low', template: 'high-throughput', model: 'm' })).toEqual({
      tier: 'low', template: 'high_throughput', model: 'm',
    });
    expect(() => validateFilters({ tier: 'legendary' })).toThrow(ValidationError);
    expect(() => validateFilters({ template: 'yolo' })).toThrow(ValidationError);
    expect(() => validateFilters({ model: 'x'.repeat(121) })).toThrow(ValidationError);
  });

  test('FR4 project metrics are scoped, filtered, bounded and token-free', async () => {
    pool.query.mockImplementation(async (sql, params) => {
      if (String(sql).includes('SELECT id FROM projects')) return { rows: [{ id: 5 }] };
      if (String(sql).includes('FROM autonomy_decisions ad')) {
        return {
          rows: [{
            mode: 'auto_approve',
            decision: 'auto_approve',
            policy_template: 'standard',
            risk_tier: 'low',
            model: 'model-ghp_SENTINELTOKEN1234567890SENTINEL',
            count: 1,
            prompt: 'ghp_SENTINELTOKEN1234567890SENTINEL',
          }],
        };
      }
      if (String(sql).includes('FROM autonomy_sample_reviews')) {
        return { rows: [{ status: 'confirmed', risk_tier: 'low', policy_template: 'standard', count: 1 }] };
      }
      if (String(sql).includes('FROM merge_verifications v')) {
        return { rows: [mergeRow()] };
      }
      if (String(sql).includes('FROM approval_requests a')) {
        return { rows: [costRow()] };
      }
      return { rows: [] };
    });

    const metrics = await AutonomyMetricsService.getProjectMetrics(5, {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
      tier: 'low',
      template: 'standard',
      model: 'model-ghp_SENTINELTOKEN1234567890SENTINEL',
    });
    expect(metrics.filters).toMatchObject({
      projectId: 5,
      tier: 'low',
      template: 'standard',
    });
    expect(metrics.filters.model).not.toContain('SENTINELTOKEN');
    expect(metrics.range).toEqual({
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
    });
    expect(metrics.decisions.total).toBe(1);
    expect(JSON.stringify(metrics)).not.toContain('SENTINELTOKEN');
    expect(JSON.stringify(metrics)).not.toContain('prompt');

    const decisionCall = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('FROM autonomy_decisions ad'));
    expect(decisionCall[0]).toContain('LIMIT 500');
    expect(decisionCall[0]).toContain('GROUP BY 1, 2, 3, 4, 5');
    expect(decisionCall[1]).toEqual([
      5,
      '2026-11-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
      'low',
      'standard',
      'model-ghp_SENTINELTOKEN1234567890SENTINEL',
    ]);
    const sampleCall = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('FROM autonomy_sample_reviews'));
    expect(sampleCall[0]).toContain('LIMIT 500');
    expect(sampleCall[1]).toEqual([
      5,
      '2026-11-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
      'low',
      'standard',
    ]);
    const mergeCall = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('FROM merge_verifications v'));
    expect(mergeCall[0]).toContain('merge_incidents');
    expect(mergeCall[0]).toContain('ci_builds');
    expect(mergeCall[0]).toContain('m.merged_at');
    const costCall = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('FROM approval_requests a'));
    expect(costCall[0]).toContain('harness_usage');
    expect(costCall[0]).toContain('AVG(EXTRACT(EPOCH');
  });

  test('FR4/NFR2 missing project returns 404 and route filters are project-scoped', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(AutonomyMetricsService.getProjectMetrics(99))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('SELECT id FROM projects'),
      [99]
    );
  });
});
