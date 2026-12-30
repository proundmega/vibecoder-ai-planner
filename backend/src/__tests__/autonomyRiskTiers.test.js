jest.mock('../db', () => ({ pool: { query: jest.fn() } }));

const AutonomyRiskService = require('../services/AutonomyRiskService');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');

const BASE_TEMPLATE = {
  maxTier: 'medium',
  maxEffort: 35,
  maxRisk: 55,
  minConfidence: 0.75,
  allowedAction: 'auto_merge_low_risk',
  dailyCap: 15,
  sampleRate: 10,
  maxFiles: 20,
  maxChangedLines: 800,
  pauseThresholds: {
    sampleVetoRate: 0.10,
    rollbackCount: 2,
    verificationFailureRate: 0.15,
    budgetUtilization: 1,
    errorRate: 0.15,
  },
};

function lowRiskContext(overrides = {}) {
  return {
    mode: 'auto_merge_low_risk',
    templateEnabled: true,
    template: 'high_throughput',
    policy: {
      mode: 'auto_merge_low_risk',
      additionalDenyPaths: [],
      policyTemplate: 'high_throughput',
      templateEnabled: true,
    },
    assessment: {
      effort: 8,
      risk: 10,
      confidence: 0.95,
      band: 'low',
      missingInfo: [],
    },
    diff: {
      paths: ['backend/src/services/Foo.js', 'backend/src/__tests__/foo.test.js'],
      changedFiles: 2,
      changedLines: 40,
      testsChanged: true,
      testsDeleted: false,
      newDependencies: 0,
    },
    checks: { state: 'success', passed: true, requiredChecksOk: true },
    attestation: { approved: true, state: 'approved', reviewedSha: 'a'.repeat(40) },
    traceability: { ok: true, evidenceSha: 'a'.repeat(40), counts: {} },
    reviewedSha: 'a'.repeat(40),
    ...overrides,
  };
}

describe('fg-156 AutonomyRiskService', () => {
  test('FR1 template registry maps tiers, actions, caps and sample rates', () => {
    const conservative = AutonomyRiskService.getTemplate('conservative');
    const standard = AutonomyRiskService.getTemplate('standard');
    const high = AutonomyRiskService.getTemplate('high-throughput');
    expect(conservative).toMatchObject({
      maxTier: 'low',
      allowedAction: 'shadow',
      dailyCap: 2,
      sampleRate: 100,
    });
    expect(standard).toMatchObject({
      maxTier: 'low',
      allowedAction: 'auto_approve',
      dailyCap: 5,
      sampleRate: 25,
    });
    expect(high).toMatchObject({
      maxTier: 'medium',
      allowedAction: 'auto_merge_low_risk',
      dailyCap: 15,
      sampleRate: 10,
    });
    expect(() => AutonomyRiskService.getTemplate('yolo')).toThrow(/policyTemplate/);
  });

  test('FR1/NFR1 template overrides can only tighten and cannot bypass baseline', () => {
    expect(AutonomyRiskService.resolveTemplate('standard', {
      sampleRate: 100,
      maxChangedLines: 100,
    })).toMatchObject({ sampleRate: 100, maxChangedLines: 100 });
    expect(() => AutonomyRiskService.resolveTemplate('standard', {
      maxTier: 'critical',
    })).toThrow(/cannot relax maxTier/);
    expect(() => AutonomyRiskService.resolveTemplate('conservative', {
      allowedAction: 'auto_merge_low_risk',
    })).toThrow(/cannot relax allowedAction/);
    expect(() => AutonomyRiskService.resolveTemplate('standard', {
      maxRisk: 99,
    })).toThrow(/cannot relax maxRisk/);
    expect(() => AutonomyRiskService.resolveTemplate('standard', {
      baselinePaths: [],
    })).toThrow(/fixed baseline/);
    expect(() => AutonomyRiskService.resolveTemplate('standard', {
      allowBaseline: true,
    })).toThrow(/fixed baseline/);
    expect(() => AutonomyRiskService.resolveTemplate('standard', {
      unknown: true,
    })).toThrow(/unsupported template override/);
  });

  test('FR1 low/medium/high/critical boundaries produce explainable tiers and reasons', () => {
    const low = AutonomyRiskService.classify(lowRiskContext());
    expect(low).toMatchObject({
      tier: 'low',
      eligible: true,
      allowedAction: 'auto_merge_low_risk',
      sampleRate: 10,
      template: 'high_throughput',
    });
    expect(low.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'risk_low' }),
    ]));

    const medium = AutonomyRiskService.classify(lowRiskContext({
      assessment: {
        effort: 20, risk: 30, confidence: 0.90, band: 'medium', missingInfo: [],
      },
    }));
    expect(medium.tier).toBe('medium');
    expect(medium.eligible).toBe(true);
    expect(medium.allowedAction).toBe('auto_merge_low_risk');
    expect(medium.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'risk_medium' }),
    ]));

    const high = AutonomyRiskService.classify(lowRiskContext({
      assessment: {
        effort: 20, risk: 60, confidence: 0.90, band: 'high', missingInfo: [],
      },
    }));
    expect(high).toMatchObject({ tier: 'high', eligible: false, allowedAction: 'off' });
    expect(high.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'risk_high' }),
    ]));

    const critical = AutonomyRiskService.classify(lowRiskContext({
      assessment: {
        effort: 20, risk: 85, confidence: 0.90, band: 'high', missingInfo: [],
      },
    }));
    expect(critical).toMatchObject({ tier: 'critical', eligible: false, allowedAction: 'off' });
    expect(critical.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'risk_critical' }),
    ]));
  });

  test('FR1/NFR1 baseline and permissive template still fail closed to human', () => {
    const result = AutonomyRiskService.classify(lowRiskContext({
      policy: {
        mode: 'auto_merge_low_risk',
        additionalDenyPaths: [],
        policyTemplate: 'high_throughput',
        templateEnabled: true,
      },
      diff: {
        paths: ['backend/src/middleware/auth.js', 'backend/src/__tests__/auth.test.js'],
        changedFiles: 2,
        changedLines: 20,
        testsChanged: true,
        testsDeleted: false,
      },
    }));
    expect(result.tier).toBe('critical');
    expect(result.eligible).toBe(false);
    expect(result.allowedAction).toBe('off');
  });

  test('FR1 baseline path cannot be relaxed by template or project additions', () => {
    const result = AutonomyRiskService.classify(lowRiskContext({
      diff: {
        paths: ['backend/src/middleware/auth.js', 'backend/src/__tests__/auth.test.js'],
        changedFiles: 2,
        changedLines: 20,
        testsChanged: true,
        testsDeleted: false,
      },
    }));
    expect(result.tier).toBe('critical');
    expect(result.eligible).toBe(false);
    expect(result.allowedAction).toBe('off');
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'baseline_path' }),
    ]));
  });

  test('FR1/NFR1 missing, malformed, conflicting and risky evidence fails closed', () => {
    const contexts = [
      lowRiskContext({ assessment: null }),
      lowRiskContext({ diff: null }),
      lowRiskContext({ checks: null }),
      lowRiskContext({ checks: { state: 'failure', passed: false } }),
      lowRiskContext({ attestation: null }),
      lowRiskContext({ attestation: { approved: false, state: 'blocked' } }),
      lowRiskContext({ traceability: { ok: false } }),
      lowRiskContext({ assessment: { effort: 10, risk: 10, confidence: 0.9, band: 'low', missingInfo: ['x'] } }),
      lowRiskContext({ assessment: { effort: 10, risk: 60, confidence: 0.9, band: 'low', missingInfo: [] } }),
      lowRiskContext({ assessment: { effort: 50, risk: 10, confidence: 0.9, band: 'low', missingInfo: [] } }),
      lowRiskContext({ assessment: { effort: 10, risk: 10, confidence: 0.5, band: 'low', missingInfo: [] } }),
      lowRiskContext({ assessment: { effort: 'x', risk: 10, confidence: 0.9, band: 'low', missingInfo: [] } }),
      lowRiskContext({ diff: { ...lowRiskContext().diff, testsChanged: false } }),
      lowRiskContext({ diff: { ...lowRiskContext().diff, testsDeleted: true } }),
      lowRiskContext({ diff: { ...lowRiskContext().diff, changedFiles: 500, changedLines: 9000 } }),
      lowRiskContext({ diff: { ...lowRiskContext().diff, newDependencies: 1 } }),
    ];
    for (const context of contexts) {
      const result = AutonomyRiskService.classify(context);
      expect(result.eligible).toBe(false);
      expect(result.allowedAction).toBe('off');
      expect(['high', 'critical']).toContain(result.tier);
    }
    expect(AutonomyRiskService.classify(contexts[0]).reasons)
      .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'assessment_missing' })]));
    expect(AutonomyRiskService.classify(contexts[5]).reasons)
      .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'attestation_required' })]));
    expect(AutonomyRiskService.classify(contexts[8]).reasons)
      .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'conflicting_evidence' })]));
    expect(AutonomyRiskService.classify(contexts[15]).reasons)
      .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'new_dependencies' })]));
  });

  test('FR1 default-off and project mode caps keep effective action off/shadow', () => {
    const defaultPolicy = AutonomyPolicyService.DEFAULT_POLICY;
    expect(defaultPolicy).toMatchObject({
      mode: 'off',
      policyTemplate: 'conservative',
      templateEnabled: false,
      sampleRate: null,
    });
    const off = AutonomyRiskService.classify(lowRiskContext({
      policy: { ...defaultPolicy },
      templateEnabled: false,
      mode: 'off',
    }));
    expect(off.allowedAction).toBe('off');

    const shadow = AutonomyRiskService.classify(lowRiskContext({
      mode: 'shadow',
      policy: { ...defaultPolicy, mode: 'shadow' },
    }));
    expect(shadow.allowedAction).toBe('shadow');

    const capped = AutonomyRiskService.classify(lowRiskContext({
      mode: 'auto_approve',
      policy: { mode: 'auto_approve', policyTemplate: 'high_throughput', templateEnabled: true },
    }));
    expect(capped.allowedAction).toBe('auto_approve');

    expect(() => AutonomyPolicyService.mergePolicy(defaultPolicy, {
      policyTemplate: 'nope',
    })).toThrow(/policyTemplate/);
    expect(() => AutonomyPolicyService.mergePolicy(defaultPolicy, {
      sampleRate: 101,
    })).toThrow(/sampleRate/);
    expect(AutonomyPolicyService.mergePolicy(defaultPolicy, {
      policyTemplate: 'standard', templateEnabled: true, sampleRate: 50,
    })).toMatchObject({
      policyTemplate: 'standard', templateEnabled: true, sampleRate: 50,
    });
  });

  test('FR2 NFR1 requireTests=false allows missing tests but not deleted tests', () => {
    const allowed = AutonomyRiskService.classify(lowRiskContext({
      policy: {
        mode: 'auto_merge_low_risk',
        additionalDenyPaths: [],
        policyTemplate: 'high_throughput',
        templateEnabled: true,
        requireTests: false,
      },
      diff: {
        paths: ['backend/src/services/Foo.js'],
        changedFiles: 1,
        changedLines: 20,
        testsChanged: false,
        testsDeleted: false,
        newDependencies: 0,
      },
    }));
    expect(allowed).toMatchObject({
      tier: 'low', eligible: true, allowedAction: 'auto_merge_low_risk',
    });

    const snakeAllowed = AutonomyRiskService.classify(lowRiskContext({
      policy: {
        mode: 'auto_merge_low_risk',
        additionalDenyPaths: [],
        policyTemplate: 'high_throughput',
        templateEnabled: true,
        require_tests: false,
      },
      diff: {
        paths: ['backend/src/services/Foo.js'],
        changedFiles: 1,
        changedLines: 20,
        testsChanged: false,
        testsDeleted: false,
        newDependencies: 0,
      },
    }));
    expect(snakeAllowed).toMatchObject({
      tier: 'low', eligible: true, allowedAction: 'auto_merge_low_risk',
    });

    const deleted = AutonomyRiskService.classify(lowRiskContext({
      policy: {
        mode: 'auto_merge_low_risk',
        additionalDenyPaths: [],
        policyTemplate: 'high_throughput',
        templateEnabled: true,
        requireTests: false,
      },
      diff: {
        paths: ['backend/src/services/Foo.js', 'backend/src/__tests__/foo.test.js'],
        changedFiles: 2,
        changedLines: 20,
        testsChanged: false,
        testsDeleted: true,
        newDependencies: 0,
      },
    }));
    expect(deleted.eligible).toBe(false);
    expect(deleted.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'tests_deleted' }),
    ]));
  });

  test('FR1/NFR1 template maxRisk is enforced even when policy maxRisk is higher', () => {
    const result = AutonomyRiskService.classify(lowRiskContext({
      policy: {
        mode: 'auto_merge_low_risk',
        additionalDenyPaths: [],
        policyTemplate: 'high_throughput',
        templateEnabled: true,
        maxRisk: 100,
      },
      assessment: {
        effort: 10, risk: 58, confidence: 0.95, band: 'medium', missingInfo: [],
      },
    }));
    expect(result).toMatchObject({ tier: 'high', eligible: false, allowedAction: 'off' });
    expect(result.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'risk_exceeded' }),
    ]));
  });

  test('FR1 template pause thresholds cannot be relaxed, including from zero', () => {
    expect(() => AutonomyRiskService.resolveTemplate('conservative', {
      pauseThresholds: { sampleVetoRate: 100 },
    })).toThrow(/cannot relax/);
  });
});
