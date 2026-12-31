jest.mock('../db', () => ({ pool: { query: jest.fn() } }));

const { pool } = require('../db');
const QualityTrendsService = require('../services/QualityTrendsService');
const {
  computeRange,
  extractCalibrationMetrics,
  classifyJudgeError,
} = QualityTrendsService;
const { ValidationError, NotFoundError } = require('../errors/HttpError');

const SENTINEL = 'ghp_SENTINELTOKEN1234567890SENTINEL';
const FROM = '2026-11-01T00:00:00.000Z';
const TO = '2026-12-01T00:00:00.000Z';
const PROFILE = '44444444-4444-4444-8444-444444444444';

function evalRow(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    project_id: 5,
    run_key: 'run-1',
    kind: 'coding',
    model: 'model-a',
    provider: 'provider-a',
    prompt_version: 'prompt-v1',
    started_at: '2026-11-20T10:00:00.000Z',
    finished_at: '2026-11-20T10:05:00.000Z',
    pass_rate: '0.7500',
    verify_pass_rate: '0.5000',
    avg_cost_usd: '0.250000',
    avg_tokens: 100,
    avg_duration_ms: 1000,
    metadata: { _payloadHash: 'hash', extra: SENTINEL },
    created_at: '2026-11-20T10:05:01.000Z',
    ...overrides,
  };
}

function setupQueries(overrides = {}) {
  pool.query.mockImplementation(async (sql, params) => {
    const text = String(sql);
    if (text.includes('SELECT id FROM projects')) {
      return { rows: overrides.projectExists === false ? [] : [{ id: 5 }] };
    }
    if (text.includes('FROM eval_runs') && text.includes('AVG(pass_rate)')) {
      if (overrides.evalMissing) {
        const error = new Error('relation "eval_runs" does not exist');
        error.code = '42P01';
        throw error;
      }
      return {
        rows: [{
          total_runs: overrides.evalTotal ?? 3,
          coding: 2,
          adversarial: 1,
          calibration: overrides.calibrationRuns ?? 1,
          avg_pass_rate: '0.5000',
          avg_verify_pass_rate: '0.5000',
          avg_cost_usd: '0.125000',
        }],
      };
    }
    if (text.includes('FROM eval_runs') && text.includes("kind = 'calibration'")) {
      if (overrides.evalMissing) {
        const error = new Error('relation "eval_runs" does not exist');
        error.code = '42P01';
        throw error;
      }
      if (overrides.empty) return { rows: [] };
      return {
        rows: [evalRow({
          id: '22222222-2222-4222-8222-222222222222',
          run_key: 'cal-1',
          kind: 'calibration',
          metadata: {
            calibration: {
              sample_size: 10,
              labeled_samples: 8,
              unlabeled_samples: 2,
              verdict: { precision: 0.8, recall: 0.75, f1: 0.7743, accuracy: 0.875 },
              findings: { precision: 1, recall: 0.5, f1: 0.6667 },
            },
            secret: SENTINEL,
          },
        })],
      };
    }
    if (text.includes('FROM eval_runs')) {
      if (overrides.evalMissing) {
        const error = new Error('relation "eval_runs" does not exist');
        error.code = '42P01';
        throw error;
      }
      if (overrides.empty) return { rows: [] };
      const runs = overrides.evalRuns || [evalRow()];
      return { rows: params[3] ? runs.slice(0, params[3]) : runs };
    }
    if (text.includes('FROM harness_runs r')) {
      if (overrides.judgeMissing) {
        const error = new Error('relation "harness_runs" does not exist');
        error.code = '42P01';
        throw error;
      }
      if (overrides.empty) return { rows: [] };
      return {
        rows: overrides.judgeRows || [
          {
            id: 'run-a', status: 'failed', started_at: '2026-11-20T10:00:00Z',
            finished_at: '2026-11-20T10:05:00Z',
            error: 'Goal judge incomplete after 2 round(s): add tests for edge case',
          },
          {
            id: 'run-b', status: 'failed', started_at: '2026-11-21T10:00:00Z',
            finished_at: '2026-11-21T10:05:00Z',
            error: `Goal judge failed: invalid goal verdict: ${SENTINEL}`,
          },
        ],
      };
    }
    if (text.includes('FROM qa_verifications') && text.includes('GROUP BY profile_id')) {
      if (overrides.qaMissing) {
        const error = new Error('relation "qa_verifications" does not exist');
        error.code = '42P01';
        throw error;
      }
      if (overrides.empty) return { rows: [] };
      return {
        rows: overrides.qaGroups || [
          { profile_id: PROFILE, status: 'completed', verdict: 'pass', count: 2 },
          { profile_id: PROFILE, status: 'completed', verdict: 'partial', count: 1 },
          { profile_id: PROFILE, status: 'failed', verdict: 'error', count: 1 },
          { profile_id: null, status: 'queued', verdict: null, count: 2 },
        ],
      };
    }
    if (text.includes('FROM qa_verifications') && text.includes('GROUP BY 1, 2, 3')) {
      if (overrides.qaMissing) throw Object.assign(new Error('missing'), { code: '42P01' });
      if (overrides.empty) return { rows: [] };
      return {
        rows: overrides.qaTrend || [
          { day: '2026-11-20', status: 'completed', verdict: 'pass', count: 2 },
          { day: '2026-11-21', status: 'completed', verdict: 'fail', count: 1 },
        ],
      };
    }
    if (text.includes('FROM qa_verifications') && text.includes('GROUP BY ticket_id')) {
      if (overrides.qaMissing) throw Object.assign(new Error('missing'), { code: '42P01' });
      if (overrides.empty) return { rows: [] };
      return {
        rows: overrides.qaTickets || [
          { ticket_id: 42, status: 'completed', verdict: 'pass', count: 2, last_at: '2026-11-20T10:05:00Z' },
          { ticket_id: 42, status: 'completed', verdict: 'partial', count: 1, last_at: '2026-11-21T10:05:00Z' },
        ],
      };
    }
    return { rows: [] };
  });
}

describe('fg-171 QualityTrendsService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setupQueries();
  });

  test('FR1 aggregates eval, calibration, judge and QA trends from existing tables', async () => {
    const result = await QualityTrendsService.getProjectTrends(5, {
      from: FROM, to: TO, limit: 10,
    });

    expect(result.projectId).toBe(5);
    expect(result.range).toEqual({ from: FROM, to: TO, days: 30 });
    expect(result.filters).toEqual({ limit: 10, profileId: null });
    expect(result.evaluation).toMatchObject({
      instrumented: true,
      tableAvailable: true,
      totalRuns: 3,
      byKind: { coding: 2, adversarial: 1, calibration: 1 },
      averages: { passRate: 0.5, verifyPassRate: 0.5, avgCostUsd: 0.125 },
    });
    expect(result.evaluation.latest).toMatchObject({
      runKey: 'run-1', passRate: 0.75, verifyPassRate: 0.5, avgCostUsd: 0.25,
    });
    expect(result.evaluation.trend).toHaveLength(1);
    expect(result.evaluation.latest.metadata).toBeUndefined();

    expect(result.calibration).toMatchObject({
      instrumented: true,
      runCount: 1,
      latestMetrics: {
        runId: '22222222-2222-4222-8222-222222222222',
        metrics: {
          sampleSize: 10,
          labeledSamples: 8,
          unlabeledSamples: 2,
          verdict: { precision: 0.8, recall: 0.75, f1: 0.7743, accuracy: 0.875 },
          findings: { precision: 1, recall: 0.5, f1: 0.6667, accuracy: null },
        },
      },
    });
    expect(result.calibration.trend).toHaveLength(1);

    expect(result.judge).toMatchObject({
      instrumented: true,
      observed: 2,
      verdicts: { complete: null, incomplete: 1, failed: 1 },
      score: { samples: 0, average: null, min: null, max: null },
      phases: [{ phase: 'goal-judge', count: 2 }],
    });
    expect(result.judge.missingReasons).toEqual([
      { reason: 'add tests for edge case', count: 1 },
    ]);
    expect(result.judge.trend).toEqual([
      { day: '2026-11-20', observed: 1, incomplete: 1, failed: 0 },
      { day: '2026-11-21', observed: 1, incomplete: 0, failed: 1 },
    ]);

    expect(result.qa).toMatchObject({
      instrumented: true,
      total: 6,
      byStatus: { queued: 2, claimed: 0, completed: 3, failed: 1, cancelled: 0 },
      verdicts: { pass: 2, fail: 0, partial: 1, error: 1 },
      rates: { pass: 0.5, fail: 0, partial: 0.25, error: 0.25 },
    });
    expect(result.qa.byProfile[0]).toMatchObject({
      profileId: PROFILE,
      total: 4,
      verdicts: { pass: 2, fail: 0, partial: 1, error: 1 },
    });
    expect(result.qa.byTicket[0]).toMatchObject({
      ticketId: 42,
      total: 3,
      verdicts: { pass: 2, partial: 1, fail: 0, error: 0 },
    });
    expect(result.qa.trend).toEqual([
      { day: '2026-11-20', total: 2, pass: 2, partial: 0, fail: 0, error: 0 },
      { day: '2026-11-21', total: 1, pass: 0, partial: 0, fail: 1, error: 0 },
    ]);
  });

  test('FR2 missing tables and empty windows return null/empty values without throwing', async () => {
    setupQueries({
      evalMissing: true, judgeMissing: true, qaMissing: true,
    });
    const missing = await QualityTrendsService.getProjectTrends(5, { from: FROM, to: TO });
    expect(missing.evaluation).toMatchObject({
      instrumented: false, tableAvailable: false, totalRuns: 0, latest: null,
      runs: [], trend: [],
    });
    expect(missing.calibration).toMatchObject({
      instrumented: false, tableAvailable: false, runCount: 0, latest: null,
      latestMetrics: null, trend: [],
    });
    expect(missing.judge).toMatchObject({
      instrumented: false, tableAvailable: false, observed: 0,
      verdicts: { complete: null, incomplete: 0, failed: 0 },
      score: { samples: 0, average: null, min: null, max: null },
      phases: [], trend: [],
    });
    expect(missing.qa).toMatchObject({
      instrumented: false, tableAvailable: false, total: 0,
      rates: { pass: null, fail: null, partial: null, error: null },
      byProfile: [], byTicket: [], trend: [],
    });

    setupQueries({ empty: true });
    const empty = await QualityTrendsService.getProjectTrends(5, { from: FROM, to: TO });
    expect(empty.evaluation.tableAvailable).toBe(true);
    expect(empty.evaluation.latest).toBeNull();
    expect(empty.calibration.latestMetrics).toBeNull();
    expect(empty.judge.instrumented).toBe(false);
    expect(empty.qa.total).toBe(0);
    expect(empty.qa.rates).toEqual({ pass: null, fail: null, partial: null, error: null });
  });

  test('FR3 judge outcomes and missing reasons are bounded and redacted', async () => {
    const result = await QualityTrendsService.getProjectTrends(5, { from: FROM, to: TO });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(SENTINEL);
    expect(serialized).not.toContain('SENTINELTOKEN');
    expect(result.judge.failureReasons[0].reason).toContain('[REDACTED]');
    expect(result.judge.failureReasons[0].reason).not.toContain('ghp_');
    expect(classifyJudgeError(`Goal judge incomplete after 1 round(s): missing ${SENTINEL}`))
      .toMatchObject({ verdict: 'incomplete', rounds: 1 });
    expect(classifyJudgeError('Goal judge runner is unavailable'))
      .toMatchObject({ verdict: 'failed' });
    expect(classifyJudgeError('unrelated error')).toBeNull();
  });

  test('FR4 QA profile filter scopes the query and validates UUIDs', async () => {
    const result = await QualityTrendsService.getProjectTrends(5, {
      from: FROM, to: TO, profileId: PROFILE.toUpperCase(),
    });
    expect(result.filters.profileId).toBe(PROFILE);
    const qaCalls = pool.query.mock.calls.filter(([sql]) => String(sql).includes('FROM qa_verifications'));
    expect(qaCalls.length).toBeGreaterThan(0);
    for (const [, params] of qaCalls) {
      expect(params[3]).toBe(PROFILE);
    }
    expect(() => QualityTrendsService.getProjectTrends(5, { profileId: 'not-a-uuid' }))
      .rejects.toThrow(ValidationError);
  });

  test('NFR1 validation bounds dates, range, limit and project id', () => {
    expect(() => computeRange({ days: 0 })).toThrow(ValidationError);
    expect(() => computeRange({ days: 367 })).toThrow(ValidationError);
    expect(() => computeRange({ from: TO, to: FROM })).toThrow(/must not be after/);
    expect(() => computeRange({
      from: new Date('2024-01-01T00:00:00Z'),
      to: new Date('2026-01-01T00:00:00Z'),
    })).toThrow(/must not exceed/);
    expect(() => computeRange({ from: 'not-a-date' })).toThrow(ValidationError);
    return expect(QualityTrendsService.getProjectTrends(5, { limit: 101 }))
      .rejects.toThrow(ValidationError);
  });

  test('NFR2 service enforces project existence and scoped params', async () => {
    setupQueries({ projectExists: false });
    await expect(QualityTrendsService.getProjectTrends(9, { from: FROM, to: TO }))
      .rejects.toThrow(NotFoundError);

    setupQueries();
    await QualityTrendsService.getProjectTrends(5, { from: FROM, to: TO });
    const dataCalls = pool.query.mock.calls.filter(([sql]) => {
      const text = String(sql);
      return text.includes('FROM eval_runs')
        || text.includes('FROM harness_runs r')
        || text.includes('FROM qa_verifications');
    });
    expect(dataCalls.length).toBeGreaterThanOrEqual(5);
    for (const [, params] of dataCalls) {
      expect(params[0]).toBe(5);
    }
  });

  test('NFR3 calibration metadata extraction is strict and null-safe', () => {
    expect(extractCalibrationMetrics({ unrelated: true })).toBeNull();
    expect(extractCalibrationMetrics('not-json')).toBeNull();
    expect(extractCalibrationMetrics({
      verdict: { precision: 2, recall: -1 },
      findings: { f1: '0.5' },
      sample_size: -3,
    })).toEqual({
      sampleSize: null, labeledSamples: null, unlabeledSamples: null,
      verdict: null, findings: { precision: null, recall: null, f1: 0.5, accuracy: null },
    });
  });

  test('NFR3 only undefined-table errors are tolerated; unexpected DB errors fail closed', async () => {
    pool.query.mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('SELECT id FROM projects')) return { rows: [{ id: 5 }] };
      throw Object.assign(new Error('connection terminated'), { code: '57P01' });
    });
    await expect(QualityTrendsService.getProjectTrends(5, { from: FROM, to: TO }))
      .rejects.toThrow(/connection terminated/);
  });

  test('NFR4 response omits raw eval metadata and model-call side channels', async () => {
    const result = await QualityTrendsService.getProjectTrends(5, { from: FROM, to: TO });
    expect(JSON.stringify(result)).not.toContain('_payloadHash');
    expect(result.evaluation.latest).not.toHaveProperty('metadata');
    expect(result.judge).not.toHaveProperty('modelCalls');
    expect(result.judge.score).toMatchObject({ samples: 0, average: null, min: null, max: null });
  });
});
