jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

const { pool } = require('../db');
const CanaryEvidenceService = require('../services/CanaryEvidenceService');

function row(overrides = {}) {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    project_id: 5,
    kind: 'shadow_smoke',
    status: 'active',
    evidence: { decisions: 4 },
    actor_type: 'human',
    actor_id: '7',
    recorded_by: 7,
    recorded_at: new Date('2026-12-01T00:00:00Z'),
    expires_at: new Date('2027-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('CanaryEvidenceService (FR6)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
  });

  test('records project evidence with a future expiry', async () => {
    pool.query.mockResolvedValueOnce({ rows: [row()] });
    const result = await CanaryEvidenceService.record(5, {
      kind: 'shadow_smoke',
      evidence: { decisions: 4 },
      expiresAt: '2027-01-01T00:00:00Z',
    }, { actorType: 'human', actorId: 7, recordedBy: 7 });

    expect(result).toMatchObject({ projectId: 5, kind: 'shadow_smoke' });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO autonomy_canary_evidence');
    expect(params[0]).toBe(5);
    expect(params[1]).toBe('shadow_smoke');
  });

  test('rejects an unknown kind and an expired window', async () => {
    await expect(CanaryEvidenceService.record(5, {
      kind: 'vibes', evidence: {}, expiresAt: '2027-01-01T00:00:00Z',
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(CanaryEvidenceService.record(5, {
      kind: 'calibration', evidence: {}, expiresAt: '2020-01-01T00:00:00Z',
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  test('security review requires a human approver', async () => {
    await expect(CanaryEvidenceService.record(5, {
      kind: 'security_review', evidence: {}, expiresAt: '2027-01-01T00:00:00Z',
    }, { actorType: 'agent', actorId: 3 })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('human'),
    });
  });

  test('gate reports every missing kind', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        row(),
        row({ id: '22222222-2222-2222-2222-222222222222', kind: 'calibration' }),
      ],
    });
    const gate = await CanaryEvidenceService.gate(5);
    expect(gate.ok).toBe(false);
    expect(gate.missing).toEqual(['security_review']);
    expect(gate.evidence.shadow_smoke.kind).toBe('shadow_smoke');
  });

  test('requireComplete fails closed with the missing kinds', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(CanaryEvidenceService.requireComplete(5)).rejects.toMatchObject({
      code: 'CANARY_EVIDENCE_MISSING',
      details: {
        missing: ['shadow_smoke', 'calibration', 'security_review'],
      },
    });
  });

  test('current prefers a project record over a platform record', async () => {
    pool.query.mockResolvedValueOnce({ rows: [row()] });
    await CanaryEvidenceService.current(5);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('DISTINCT ON (kind)');
    expect(sql).toContain('ORDER BY kind, (project_id IS NULL) ASC');
    expect(params).toEqual([5, expect.any(Date)]);
  });
});
