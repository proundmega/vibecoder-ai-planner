jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
}));

jest.mock('../services/AutonomyPolicyService', () => ({
  getProjectPolicy: jest.fn().mockResolvedValue({ maxReviewRounds: 3 }),
}));

const { pool } = require('../db');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const SpecReviewService = require('../services/SpecReviewService');
const AssessmentService = require('../services/AssessmentService');

const TICKET_ID = 42;
const REVISION = 'a'.repeat(64);

describe('SpecReviewService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue({ maxReviewRounds: 3 });
  });

  test('hashes the canonical latest planning rows deterministically', async () => {
    const rows = [
      { file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 2 },
      { file_key: '01_ARCHITECT_REQUIREMENT.md', content: 'b', version: 1 },
    ];
    pool.query.mockResolvedValueOnce({ rows });
    const first = await SpecReviewService.currentRevision(TICKET_ID);
    pool.query.mockResolvedValueOnce({ rows });
    const second = await SpecReviewService.currentRevision(TICKET_ID);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
  });

  test('rejects a ticket without a planning spec', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(SpecReviewService.currentRevision(TICKET_ID))
      .rejects.toThrow('no planning spec');
  });

  test('rejects an approve with a blocking finding', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 1 }],
    });
    await expect(SpecReviewService.recordReview(TICKET_ID, {
      verdict: 'approve',
      findings: [{ severity: 'blocking', message: 'missing rollback' }],
    })).rejects.toThrow('blocking findings');
  });

  test('rejects a stale spec revision', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 1 }],
    });
    await expect(SpecReviewService.recordReview(TICKET_ID, {
      verdict: 'approve',
      specRevision: 'b'.repeat(64),
    })).rejects.toThrow('spec changed');
  });

  test('records a review bound to the current revision', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [{ file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 1 }],
      })
      .mockResolvedValueOnce({ rows: [{ next_round: 1 }] })
      .mockResolvedValueOnce({ rows: [{ project_id: 5 }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'review-1',
          ticket_id: TICKET_ID,
          spec_revision: REVISION,
          verdict: 'request_changes',
          round: 1,
        }],
      });

    const row = await SpecReviewService.recordReview(TICKET_ID, {
      verdict: 'request_changes',
      round: 1,
      findings: [{ severity: 'blocking', message: 'add rollback notes' }],
      reviewerAgent: 'reviewer',
      reviewerModel: 'model-b',
    });

    expect(row.verdict).toBe('request_changes');
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_spec_reviews'),
      expect.arrayContaining([TICKET_ID, expect.any(String), 1, 'request_changes'])
    );
  });

  test('rejects a review beyond the project round limit', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [{ file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 1 }],
      })
      .mockResolvedValueOnce({ rows: [{ next_round: 4 }] })
      .mockResolvedValueOnce({ rows: [{ project_id: 5 }] });
    await expect(SpecReviewService.recordReview(TICKET_ID, {
      verdict: 'request_changes',
      round: 4,
    })).rejects.toThrow('exceeds the project limit');
  });

  test('FR1 enforces the per-project maxReviewRounds override', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValueOnce({ maxReviewRounds: 1 });
    pool.query
      .mockResolvedValueOnce({
        rows: [{ file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 1 }],
      })
      .mockResolvedValueOnce({ rows: [{ next_round: 2 }] })
      .mockResolvedValueOnce({ rows: [{ project_id: 5 }] });
    await expect(SpecReviewService.recordReview(TICKET_ID, {
      verdict: 'request_changes',
      round: 2,
    })).rejects.toThrow('project limit of 1');
  });

  test('rejects a repeated round instead of trusting the caller', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [{ file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 1 }],
      })
      .mockResolvedValueOnce({ rows: [{ next_round: 1 }] });
    await expect(SpecReviewService.recordReview(TICKET_ID, {
      verdict: 'request_changes',
      round: 0,
    })).rejects.toThrow('round must be 1');
  });

  test('a concurrent duplicate round is rejected', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [{ file_key: '00_ARCHITECT_CHECKLIST.md', content: 'a', version: 1 }],
      })
      .mockResolvedValueOnce({ rows: [{ next_round: 1 }] })
      .mockResolvedValueOnce({ rows: [{ project_id: 5 }] })
      .mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: '23505' }));
    await expect(SpecReviewService.recordReview(TICKET_ID, {
      verdict: 'request_changes',
      round: 1,
    })).rejects.toThrow('already recorded');
  });

  test('assertApproved rejects a blocking review', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{
        verdict: 'approve',
        findings: [{ severity: 'blocking', message: 'still blocking' }],
      }],
    });
    await expect(SpecReviewService.assertApproved(TICKET_ID, REVISION))
      .rejects.toThrow('unresolved blocking');
  });
});

describe('AssessmentService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(SpecReviewService, 'currentRevision').mockResolvedValue(REVISION);
    jest.spyOn(SpecReviewService, 'assertApproved').mockResolvedValue({ verdict: 'approve' });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('derives the higher band from effort and risk', () => {
    expect(AssessmentService.deriveBand(10, 10)).toBe('low');
    expect(AssessmentService.deriveBand(50, 10)).toBe('medium');
    expect(AssessmentService.deriveBand(10, 90)).toBe('high');
  });

  test('records a bound assessment', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{
        id: 'assessment-1',
        effort: 10,
        risk: 10,
        confidence: 0.9,
        band: 'low',
        spec_revision: REVISION,
      }],
    });
    const row = await AssessmentService.recordAssessment(TICKET_ID, {
      effort: 10,
      risk: 10,
      confidence: 0.9,
      band: 'low',
      rationale: 'small bounded change',
    });
    expect(row.effort).toBe(10);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_assessments'),
      expect.arrayContaining([TICKET_ID, REVISION, 10, 10, 0.9, 'low'])
    );
  });

  test('rejects a band that does not match the scores', async () => {
    await expect(AssessmentService.recordAssessment(TICKET_ID, {
      effort: 10,
      risk: 10,
      confidence: 0.9,
      band: 'high',
      rationale: 'mismatch',
    })).rejects.toThrow('does not match');
  });

  test('rejects an unapproved spec', async () => {
    SpecReviewService.assertApproved.mockRejectedValueOnce(
      new Error('The current spec has no approved review'));
    await expect(AssessmentService.recordAssessment(TICKET_ID, {
      effort: 10,
      risk: 10,
      confidence: 0.9,
      rationale: 'unapproved',
    })).rejects.toThrow('approved review');
  });

  test('assertFresh rejects a missing assessment', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(AssessmentService.assertFresh(TICKET_ID, REVISION))
      .rejects.toThrow('no assessment');
  });
});
