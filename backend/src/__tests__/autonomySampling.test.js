jest.mock('../db', () => ({
  pool: { query: jest.fn(), connect: jest.fn() },
  transaction: jest.fn(),
}));

const { pool, transaction } = require('../db');
const AutonomySamplingService = require('../services/AutonomySamplingService');
const {
  selectSample,
  selectionHashFor,
  buildEvidencePacket,
  validRate,
  sampleTtlDays,
  normalizeSample,
} = AutonomySamplingService;
const {
  ValidationError,
  ForbiddenError,
  ConflictError,
  NotFoundError,
} = require('../errors/HttpError');

const PROJECT_ID = 5;
const TICKET_ID = 42;
const DECISION_ID = '11111111-1111-4111-8111-111111111111';
const SAMPLE_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = 7;

function sampleRow(overrides = {}) {
  const future = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  return {
    id: SAMPLE_ID,
    project_id: PROJECT_ID,
    ticket_id: TICKET_ID,
    decision_id: DECISION_ID,
    policy_template: 'standard',
    risk_tier: 'low',
    sample_rate_basis: 25,
    selection_hash: 'a'.repeat(64),
    status: 'pending',
    evidence: { riskTier: 'low', reasons: [], decision: 'auto_approve' },
    selected_at: new Date(),
    expires_at: future,
    reviewed_by: null,
    reviewed_at: null,
    resolution_note: null,
    rollback_incident_id: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

function client(handlers = []) {
  return {
    query: jest.fn(async (sql, params) => {
      for (const [needle, value] of handlers) {
        if (String(sql).includes(needle)) {
          return Promise.resolve(typeof value === 'function' ? value(params) : value);
        }
      }
      return Promise.resolve({ rows: [] });
    }),
    release: jest.fn(),
  };
}

describe('fg-156 AutonomySamplingService selection and packet', () => {
  test('FR3 deterministic selection is reproducible, rate-bounded and statistically bounded', () => {
    const first = selectSample({
      decisionId: DECISION_ID,
      sampleRate: 25,
      salt: 'salt',
      policyTemplate: 'standard',
      riskTier: 'low',
    });
    const second = selectSample({
      decisionId: DECISION_ID,
      sampleRate: 25,
      salt: 'salt',
      policyTemplate: 'standard',
      riskTier: 'low',
    });
    expect(first).toEqual(second);
    expect(first.selectionHash).toBe(selectionHashFor({
      decisionId: DECISION_ID,
      salt: 'salt',
      policyTemplate: 'standard',
      riskTier: 'low',
      sampleRate: 25,
    }));
    expect(first.selectionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.selected).toBe(first.bucket < 2500);

    expect(selectSample({ decisionId: DECISION_ID, sampleRate: 0 }).selected).toBe(false);
    expect(selectSample({ decisionId: DECISION_ID, sampleRate: 100 }).selected).toBe(true);
    expect(selectSample({ decisionId: DECISION_ID, sampleRate: 0, forceAll: true })).toMatchObject({
      selected: true,
      rate: 100,
      forceAll: true,
    });
    expect(selectSample({
      decisionId: DECISION_ID,
      sampleRate: 25,
      salt: 'other-salt',
      policyTemplate: 'standard',
      riskTier: 'low',
    }).selectionHash).not.toBe(first.selectionHash);

    let selected = 0;
    const total = 1000;
    for (let index = 1; index <= total; index += 1) {
      if (selectSample({
        decisionId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        sampleRate: 25,
        salt: 'bounds',
        policyTemplate: 'standard',
        riskTier: 'low',
      }).selected) selected += 1;
    }
    expect(selected).toBeGreaterThan(180);
    expect(selected).toBeLessThan(320);

    expect(() => validRate(-1)).toThrow(ValidationError);
    expect(() => validRate(101)).toThrow(ValidationError);
    expect(sampleTtlDays()).toBeGreaterThanOrEqual(1);
  });

  test('FR3/NFR2 evidence packet is curated, bounded and token/prompt-free', () => {
    const sentinel = 'ghp_SENTINELTOKEN1234567890SENTINEL';
    const packet = buildEvidencePacket({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      decisionId: DECISION_ID,
      decision: {
        mode: 'auto_approve',
        decision: 'auto_approve',
        reviewed_sha: 'a'.repeat(40),
        prompt: `raw prompt ${sentinel}`,
        reasons: [{ code: 'risk_low', message: `safe ${sentinel}` }],
      },
      risk: { tier: 'low', template: 'standard' },
      assessment: {
        effort: 8, risk: 10, confidence: 0.95, band: 'low',
        estimator_model: `model-${sentinel}`, rationale: `raw rationale ${sentinel}`,
      },
      attestation: {
        state: 'approved', approved: true, reason: `attest ${sentinel}`,
        reviewedSha: 'a'.repeat(40), attemptId: 'attempt-1', prompt: sentinel,
      },
      checks: { state: 'success', headSha: 'a'.repeat(40), logs: sentinel },
      diff: {
        changedFiles: 2,
        changedLines: 20,
        testsChanged: true,
        paths: ['safe/file.js', `file-${sentinel}.js`],
        patch: `diff ${sentinel}`,
      },
      merge: {
        queueId: 'queue-1', mergeCommitSha: 'c'.repeat(40),
        provider: 'github', reviewedSha: 'a'.repeat(40), token: sentinel,
      },
      verification: { status: 'passed', errorCode: null, logs: sentinel },
    });
    const text = JSON.stringify(packet);
    expect(text).not.toContain(sentinel);
    expect(text).not.toContain('raw prompt');
    expect(text).not.toContain('raw rationale');
    expect(text).not.toContain('patch');
    expect(packet).toMatchObject({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      decisionId: DECISION_ID,
      riskTier: 'low',
      template: 'standard',
      attestation: expect.objectContaining({ approved: true }),
      checks: expect.objectContaining({ state: 'success' }),
      diff: expect.objectContaining({ changedFiles: 2 }),
      merge: expect.objectContaining({ mergeCommitSha: 'c'.repeat(40) }),
      verification: expect.objectContaining({ status: 'passed' }),
    });
    expect(packet.diff.paths.length).toBeLessThanOrEqual(100);
    expect(packet.reasons.length).toBeLessThanOrEqual(30);
  });

  test('FR3 sampling is gated by template opt-in and decision type', async () => {
    transaction.mockClear();
    const disabled = await AutonomySamplingService.maybeCreateSampleForDecision({
      decisionId: DECISION_ID,
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      policy: { templateEnabled: false, policyTemplate: 'conservative' },
      decision: 'auto_approve',
      risk: { tier: 'low' },
    });
    expect(disabled).toMatchObject({ sampled: false, skipped: 'template_not_enabled' });
    expect(transaction).not.toHaveBeenCalled();

    const human = await AutonomySamplingService.maybeCreateSampleForDecision({
      decisionId: DECISION_ID,
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      policy: { templateEnabled: true, policyTemplate: 'conservative' },
      decision: 'human',
      risk: { tier: 'low' },
    });
    expect(human).toMatchObject({ sampled: false, skipped: 'decision_not_auto' });
  });

  test('FR3 sample persistence is deterministic/idempotent with a bounded TTL and audit', async () => {
    const db = client([
      ['INSERT INTO autonomy_sample_reviews', {
        rows: [sampleRow({
          policy_template: 'conservative', risk_tier: 'low',
          sample_rate_basis: 100,
          expires_at: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
        })],
      }],
      ['INSERT INTO autonomy_audit_events', { rows: [{ id: 1 }] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(db));
    const result = await AutonomySamplingService.maybeCreateSampleForDecision({
      decisionId: DECISION_ID,
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      policy: { templateEnabled: true, policyTemplate: 'conservative' },
      decision: 'auto_approve',
      risk: { tier: 'low', template: 'conservative' },
      evidenceInputs: { decision: { mode: 'auto_approve', decision: 'auto_approve', reasons: [] } },
    });
    expect(result).toMatchObject({
      sampled: true,
      duplicate: false,
      rate: 100,
      template: 'conservative',
    });
    expect(result.sample).toMatchObject({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      decisionId: DECISION_ID,
      riskTier: 'low',
      status: 'pending',
      sampleRateBasis: 100,
    });
    expect(result.sample.selectionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(new Date(result.sample.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_sample_reviews'),
      expect.arrayContaining([PROJECT_ID, TICKET_ID, DECISION_ID, 'conservative', 'low'])
    );
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_audit_events'),
      expect.arrayContaining([PROJECT_ID, 'sample.selected'])
    );

    // Duplicate decision id returns the existing row without a second audit.
    const duplicateDb = client([
      ['INSERT INTO autonomy_sample_reviews', { rows: [] }],
      ['SELECT * FROM autonomy_sample_reviews', {
        rows: [sampleRow({ status: 'confirmed' })],
      }],
      ['INSERT INTO autonomy_audit_events', { rows: [{ id: 2 }] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(duplicateDb));
    const duplicate = await AutonomySamplingService.maybeCreateSampleForDecision({
      decisionId: DECISION_ID,
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      policy: { templateEnabled: true, policyTemplate: 'conservative' },
      decision: 'auto_approve',
      risk: { tier: 'low' },
    });
    expect(duplicate).toMatchObject({
      sampled: true,
      duplicate: true,
      sample: expect.objectContaining({ status: 'confirmed' }),
    });

    const notSelectedDb = client([]);
    transaction.mockImplementation(async (fn) => fn(notSelectedDb));
    const skipped = await AutonomySamplingService.maybeCreateSampleForDecision({
      decisionId: DECISION_ID,
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      policy: { templateEnabled: true, policyTemplate: 'standard', sampleRate: 0 },
      decision: 'auto_approve',
      risk: { tier: 'low' },
    });
    expect(skipped).toMatchObject({ sampled: false, skipped: 'not_selected' });
    expect(notSelectedDb.query).not.toHaveBeenCalled();
  });
  test('FR3 normalizeSample preserves the correlation decision id while redacting tokens', () => {
    const sentinel = 'ghp_SENTINELTOKEN1234567890SENTINEL';
    const normalized = normalizeSample(sampleRow({
      evidence: {
        decisionId: DECISION_ID,
        note: sentinel,
        nested: { token: sentinel },
      },
    }));
    expect(normalized.evidence.decisionId).toBe(DECISION_ID);
    expect(JSON.stringify(normalized)).not.toContain(sentinel);
  });

  test('FR3 evidence packet falls back to risk explanation reasons when decision reasons are empty', () => {
    const packet = buildEvidencePacket({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      decisionId: DECISION_ID,
      decision: { mode: 'auto_merge_low_risk', decision: 'merged', reasons: [] },
      risk: {
        tier: 'low',
        template: 'standard',
        allowedAction: 'auto_merge_low_risk',
        reasons: [
          { code: 'risk_low', detail: 'Assessment risk 10 maps to low' },
          { code: 'diff_medium', detail: 'Diff 2 files/20 lines is medium-sized' },
        ],
      },
      diff: {
        changedFiles: 2, changedLines: 20, testsChanged: true,
        paths: ['backend/src/services/Foo.js'],
      },
    });
    expect(packet.reasons).toEqual([
      { code: 'risk_low', message: 'Assessment risk 10 maps to low' },
      { code: 'diff_medium', message: 'Diff 2 files/20 lines is medium-sized' },
    ]);
    expect(packet.diff).toMatchObject({
      changedFiles: 2, changedLines: 20, testsChanged: true,
      paths: ['backend/src/services/Foo.js'],
    });
  });

});

describe('fg-156 AutonomySamplingService confirm/veto workflow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    transaction.mockReset();
    pool.query.mockResolvedValue({ rows: [] });
  });

  test('FR3/NFR2 rationale bounds, authorization, scoping and idempotency', async () => {
    const actor = { userId: OWNER_ID, role: 'member' };
    for (const invalid of [
      { action: 'confirm', rationale: '' },
      { action: 'confirm', rationale: '   ' },
      { action: 'confirm', rationale: 'x'.repeat(2001) },
      { action: 'approve', rationale: 'valid' },
    ]) {
      await expect(AutonomySamplingService.respond({
        projectId: PROJECT_ID,
        sampleId: SAMPLE_ID,
        ...invalid,
      }, actor)).rejects.toBeInstanceOf(ValidationError);
    }
    expect(transaction).not.toHaveBeenCalled();

    // Non-owner is denied even when a member can read the project.
    const deniedClient = client([
      ['SELECT owner_id FROM projects', { rows: [{ owner_id: 99 }] }],
      ['SELECT * FROM autonomy_sample_reviews', { rows: [sampleRow()] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(deniedClient));
    await expect(AutonomySamplingService.respond({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'confirm',
      rationale: 'looks good',
    }, actor)).rejects.toBeInstanceOf(ForbiddenError);

    // Owner confirm updates once and audits the action.
    const confirmDb = client([
      ['SELECT owner_id FROM projects', { rows: [{ owner_id: OWNER_ID }] }],
      ['SELECT * FROM autonomy_sample_reviews', {
        rows: [sampleRow()],
      }],
      ['UPDATE autonomy_sample_reviews', {
        rows: [sampleRow({ status: 'confirmed', reviewed_by: OWNER_ID, resolution_note: 'looks good' })],
      }],
      ['INSERT INTO autonomy_audit_events', { rows: [{ id: 1 }] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(confirmDb));
    const confirmed = await AutonomySamplingService.respond({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'confirm',
      rationale: 'looks good',
    }, actor);
    expect(confirmed).toMatchObject({
      idempotent: false,
      action: 'confirm',
      sample: expect.objectContaining({ status: 'confirmed' }),
    });
    expect(confirmDb.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_audit_events'),
      expect.arrayContaining([PROJECT_ID, 'sample.confirmed'])
    );
    expect(confirmDb.query.mock.calls.some(([sql]) =>
      String(sql).includes('INSERT INTO merge_incidents'))).toBe(false);

    // Repeating the same action is idempotent; a conflicting action fails.
    const alreadyDb = client([
      ['SELECT owner_id FROM projects', { rows: [{ owner_id: OWNER_ID }] }],
      ['SELECT * FROM autonomy_sample_reviews', {
        rows: [sampleRow({ status: 'confirmed' })],
      }],
    ]);
    transaction.mockImplementation(async (fn) => fn(alreadyDb));
    const replay = await AutonomySamplingService.respond({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'confirm',
      rationale: 'looks good',
    }, actor);
    expect(replay).toMatchObject({ idempotent: true, sample: expect.objectContaining({ status: 'confirmed' }) });
    await expect(AutonomySamplingService.respond({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'veto',
      rationale: 'changed mind',
    }, actor)).rejects.toBeInstanceOf(ConflictError);

    // Expired pending sample is rejected with SAMPLE_EXPIRED.
    const expiredDb = client([
      ['SELECT owner_id FROM projects', { rows: [{ owner_id: OWNER_ID }] }],
      ['SELECT * FROM autonomy_sample_reviews', {
        rows: [sampleRow({ expires_at: new Date(Date.now() - 1000) })],
      }],
    ]);
    transaction.mockImplementation(async (fn) => fn(expiredDb));
    await expect(AutonomySamplingService.respond({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'confirm',
      rationale: 'late',
    }, actor)).rejects.toMatchObject({ code: 'SAMPLE_EXPIRED' });

    // Cross-project sample ids are not found.
    const foreignDb = client([
      ['SELECT owner_id FROM projects', { rows: [{ owner_id: OWNER_ID }] }],
      ['SELECT * FROM autonomy_sample_reviews', { rows: [] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(foreignDb));
    await expect(AutonomySamplingService.respond({
      projectId: PROJECT_ID,
      sampleId: '33333333-3333-4333-8333-333333333333',
      action: 'confirm',
      rationale: 'wrong project',
    }, actor)).rejects.toBeInstanceOf(NotFoundError);

    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(AutonomySamplingService.getSample(PROJECT_ID, SAMPLE_ID))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  test('FR3 veto creates an incident/rollback handoff and audit without rewriting decisions', async () => {
    const vetoDb = client([
      ['SELECT owner_id FROM projects', { rows: [{ owner_id: 99 }] }],
      ['SELECT * FROM autonomy_sample_reviews', { rows: [sampleRow()] }],
      ['SELECT ticket_id, merge_queue_id', {
        rows: [{
          ticket_id: TICKET_ID,
          merge_queue_id: '44444444-4444-4444-8444-444444444444',
          merge_commit_sha: 'c'.repeat(40),
          mode: 'auto_merge_low_risk',
          decision: 'merged',
        }],
      }],
      ['INSERT INTO merge_incidents', { rows: [{ id: '55555555-5555-4555-8555-555555555555' }] }],
      ['UPDATE autonomy_sample_reviews', {
        rows: [sampleRow({
          status: 'vetoed',
          reviewed_by: 1,
          resolution_note: 'regression found',
          rollback_incident_id: '55555555-5555-4555-8555-555555555555',
        })],
      }],
      ['INSERT INTO autonomy_audit_events', { rows: [{ id: 1 }] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(vetoDb));
    const result = await AutonomySamplingService.respond({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'veto',
      rationale: 'regression found',
    }, { userId: 1, role: 'super_admin' });
    expect(result).toMatchObject({
      action: 'veto',
      rollbackIncidentId: '55555555-5555-4555-8555-555555555555',
      sample: expect.objectContaining({ status: 'vetoed' }),
    });
    const incidentCall = vetoDb.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO merge_incidents'));
    expect(incidentCall[0]).toContain("'open'");
    expect(incidentCall[1][4]).toContain('regression found');
    expect(vetoDb.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_audit_events'),
      expect.arrayContaining([PROJECT_ID, 'sample.vetoed'])
    );
    expect(vetoDb.query.mock.calls.some(([sql]) =>
      String(sql).includes('UPDATE autonomy_decisions'))).toBe(false);
    expect(vetoDb.query.mock.calls.some(([sql]) =>
      String(sql).includes('UPDATE tickets'))).toBe(false);
  });

  test('FR3 pending samples expire in bounded batches with audit', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [sampleRow({ status: 'expired' })],
      })
      .mockResolvedValue({ rows: [{ id: 1 }] });
    const summary = await AutonomySamplingService.expirePendingSamples({ limit: 5000 });
    expect(summary.expired).toBe(1);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("status = 'expired'");
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(params).toEqual([200]);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_audit_events'),
      expect.arrayContaining([PROJECT_ID, 'sample.expired'])
    );
  });
});
