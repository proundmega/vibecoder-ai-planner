jest.mock('../db', () => ({
  pool: { query: jest.fn(), connect: jest.fn() },
  transaction: jest.fn(),
}));

const { pool, transaction } = require('../db');
const CanaryEvidenceService = require('../services/CanaryEvidenceService');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const AutonomyRolloutService = require('../services/AutonomyRolloutService');
const {
  cohortBucket,
  isProjectInCohort,
  selectCohortForProject,
  effectiveStage,
  d14Current,
  deriveTriggerReasons,
  validateCohortPayload,
} = AutonomyRolloutService;
const { ValidationError, ConflictError } = require('../errors/HttpError');

const STANDARD_THRESHOLDS = {
  sampleVetoRate: 0.05,
  rollbackCount: 1,
  verificationFailureRate: 0.10,
  budgetUtilization: 0.90,
  errorRate: 0.10,
};

function emptyMetrics() {
  return {
    incidents: 0,
    rollbacks: 0,
    sample_resolved: 0,
    sample_vetoed: 0,
    sampleResolved: 0,
    sampleVetoed: 0,
    verify_total: 0,
    verify_failed: 0,
    verifyTotal: 0,
    verifyFailed: 0,
    run_total: 0,
    run_failed: 0,
    runTotal: 0,
    runFailed: 0,
    spend_today: 0,
    daily_cap: 0,
    spendToday: 0,
    dailyCap: 0,
  };
}

function client(handlers = []) {
  return {
    query: jest.fn(async (sql) => {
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

describe('fg-156 AutonomyRolloutService pure logic', () => {
  test('FR2 percentage assignment is deterministic and bounded', () => {
    expect(cohortBucket(7, 3, 'salt')).toBe(cohortBucket(7, 3, 'salt'));
    expect(cohortBucket(7, 3, 'salt')).not.toBe(cohortBucket(7, 4, 'salt'));
    expect(cohortBucket(7, 3, 'a')).not.toBe(cohortBucket(7, 3, 'b'));
    expect(cohortBucket(7, 3, '')).toBeGreaterThanOrEqual(0);
    expect(cohortBucket(7, 3, '')).toBeLessThan(10000);
    expect(() => cohortBucket(0, 1)).toThrow(ValidationError);
    expect(() => cohortBucket(7, 0)).toThrow(ValidationError);

    const cohort = { id: 'c1', stage: 'auto_approve', percentage: 50, rollout_epoch: 4, active: true };
    for (let id = 1; id <= 30; id += 1) {
      expect(isProjectInCohort(cohort, id, [], { salt: 's' }))
        .toBe(cohortBucket(id, 4, 's') < 5000);
    }
    expect(isProjectInCohort({ ...cohort, percentage: 0 }, 7, [7])).toBe(true);
    expect(isProjectInCohort({ ...cohort, percentage: 0 }, 7, [])).toBe(false);
    expect(isProjectInCohort({ ...cohort, percentage: 100 }, 7, [])).toBe(true);
    expect(isProjectInCohort({ ...cohort, active: false, percentage: 100 }, 7, [])).toBe(false);
  });

  test('FR2 ordered cohort selection and staged effective stage', () => {
    const cohorts = [
      { id: 'later', name: 'z', stage: 'low_risk', percentage: 100, rollout_epoch: 1, position: 2, active: true },
      { id: 'first', name: 'a', stage: 'auto_approve', percentage: 100, rollout_epoch: 1, position: 1, active: true },
    ];
    const memberships = new Map([['first', [5]]]);
    const selected = selectCohortForProject(cohorts, memberships, 5);
    expect(selected.id).toBe('first');
    expect(selectCohortForProject([{ ...cohorts[0], active: false }], new Map(), 5)).toBeNull();

    expect(effectiveStage('low_risk', { stage: 'auto_approve' })).toBe('auto_approve');
    expect(effectiveStage('auto_approve', { stage: 'low_risk' })).toBe('auto_approve');
    expect(effectiveStage('low_risk', null)).toBe('low_risk');
    expect(effectiveStage('off', { stage: 'low_risk' })).toBe('off');
  });

  test('FR2 D14/evidence gate requires current shadow smoke and rejects explicit d14=false', () => {
    expect(d14Current({ ok: true, evidence: { shadow_smoke: { evidence: {} } } })).toBe(true);
    expect(d14Current({ ok: false, evidence: {} })).toBe(false);
    expect(d14Current(null)).toBe(false);
    expect(d14Current({
      ok: true,
      evidence: { shadow_smoke: { evidence: { d14: false } } },
    })).toBe(false);
  });

  test('FR2 deterministic pause triggers cover every threshold and boundary', () => {
    const evidenceOk = { ok: true, evidence: { shadow_smoke: { evidence: { d14: true } } } };
    expect(deriveTriggerReasons({
      metrics: emptyMetrics(),
      thresholds: STANDARD_THRESHOLDS,
      evidenceGate: evidenceOk,
    })).toEqual([]);

    const codes = (metrics, overrides = {}) => deriveTriggerReasons({
      metrics: { ...emptyMetrics(), ...metrics },
      thresholds: STANDARD_THRESHOLDS,
      evidenceGate: evidenceOk,
      ...overrides,
    }).map((trigger) => trigger.code);

    expect(codes({ incidents: 1 })).toContain('rollback_or_incident');
    expect(codes({ sampleResolved: 100, sampleVetoed: 5 })).not.toContain('sample_veto_rate');
    expect(codes({ sampleResolved: 100, sampleVetoed: 6 })).toContain('sample_veto_rate');
    expect(codes({ verifyTotal: 100, verifyFailed: 10 })).not.toContain('verification_failure_rate');
    expect(codes({ verifyTotal: 100, verifyFailed: 11 })).toContain('verification_failure_rate');
    expect(codes({ runTotal: 100, runFailed: 10 })).not.toContain('error_rate');
    expect(codes({ runTotal: 100, runFailed: 11 })).toContain('error_rate');
    expect(codes({ spendToday: 90, dailyCap: 100 })).not.toContain('budget_utilization');
    expect(codes({ spendToday: 91, dailyCap: 100 })).toContain('budget_utilization');
    expect(codes({}, { killSwitch: true })).toContain('kill_switch');
    expect(codes({}, { evidenceGate: { ok: false, missing: ['shadow_smoke'] } }))
      .toContain('evidence_expired');
    expect(codes({}, {
      evidenceGate: { ok: true, evidence: { shadow_smoke: { evidence: { d14: false } } } },
    })).toContain('evidence_expired');
  });

  test('FR2 cohort payload validation rejects malformed values', () => {
    expect(() => validateCohortPayload({ name: '', stage: 'low_risk' })).toThrow(ValidationError);
    expect(() => validateCohortPayload({ name: 'a', stage: 'bogus' })).toThrow(ValidationError);
    expect(() => validateCohortPayload({ name: 'a', stage: 'low_risk', percentage: 101 }))
      .toThrow(ValidationError);
    expect(() => validateCohortPayload({ name: 'a', stage: 'low_risk', rolloutEpoch: 0 }))
      .toThrow(ValidationError);
    expect(() => validateCohortPayload({ name: 'a', stage: 'low_risk', projectIds: [0] }))
      .toThrow(ValidationError);
    expect(validateCohortPayload({
      name: ' Cohort ', stage: 'AUTO_APPROVE', percentage: 50, rolloutEpoch: 2,
      position: 1, active: true, projectIds: [1, 1, 2],
    })).toEqual({
      name: 'Cohort', stage: 'auto_approve', percentage: 50, rolloutEpoch: 2,
      position: 1, active: true, projectIds: [1, 2],
    });
  });
  test('FR2 explicit project cohort omits percentage without allowlisting non-members', () => {
    const cohort = validateCohortPayload({
      name: 'pilot', stage: 'low_risk', projectIds: [5],
    });
    expect(cohort).toMatchObject({ name: 'pilot', stage: 'low_risk', percentage: 0 });
    expect(isProjectInCohort(cohort, 5, [5])).toBe(true);
    expect(isProjectInCohort(cohort, 99, [])).toBe(false);
    expect(selectCohortForProject([{
      ...cohort, id: 'pilot', rollout_epoch: 1, position: 0, active: true,
    }], new Map([['pilot', [5]]]), 99)).toBeNull();
  });

  test('FR3 resumePause rejects D14-disabled shadow evidence', async () => {
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('FROM autonomy_rollout_pauses WHERE id')) {
        return {
          rows: [{
            id: '22222222-2222-4222-8222-222222222222', scope: 'project',
            project_id: 5, trigger_code: 'manual', reason: 'operator pause',
            active: true, created_by: 1,
          }],
        };
      }
      return { rows: [] };
    });
    CanaryEvidenceService.requireComplete = jest.fn().mockResolvedValue({
      ok: true,
      missing: [],
      evidence: { shadow_smoke: { evidence: { d14: false } } },
    });
    await expect(AutonomyRolloutService.resumePause(
      '22222222-2222-4222-8222-222222222222', { actorId: 1 }
    )).rejects.toMatchObject({ code: 'CANARY_EVIDENCE_MISSING' });
  });

});

describe('fg-156 AutonomyRolloutService DB behavior', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
    jest.spyOn(CanaryEvidenceService, 'gate').mockResolvedValue({
      ok: true,
      missing: [],
      evidence: { shadow_smoke: { evidence: { d14: true } } },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockRolloutQueries({
    cohorts = [],
    memberships = [],
    pauses = [],
    metrics = emptyMetrics(),
    insertPauseRow = null,
  } = {}) {
    pool.query.mockImplementation(async (sql, params = []) => {
      if (String(sql).includes('FROM autonomy_rollout_cohorts')) return { rows: cohorts };
      if (String(sql).includes('FROM autonomy_rollout_cohort_projects')) {
        if (String(sql).includes('SELECT cohort_id, project_id')) {
          return { rows: memberships };
        }
        return { rows: memberships };
      }
      if (String(sql).includes('FROM autonomy_rollout_pauses')) return { rows: pauses };
      if (String(sql).includes('sample_vetoed') && String(sql).includes('verify_failed')) {
        return { rows: [metrics] };
      }
      if (String(sql).includes('INSERT INTO autonomy_rollout_pauses')) {
        return { rows: insertPauseRow ? [insertPauseRow] : [] };
      }
      if (String(sql).includes('SELECT * FROM autonomy_rollout_pauses')) {
        return { rows: pauses };
      }
      if (String(sql).includes('INSERT INTO autonomy_audit_events')) {
        return { rows: [{ id: 1 }] };
      }
      return { rows: [] };
    });
  }

  test('FR2 three-key gating combines global stage, cohort allowlist and current evidence', async () => {
    mockRolloutQueries();
    const base = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'low_risk', killSwitch: false, envKillSwitch: false },
      explicitAllowlisted: true,
      evidenceGate: { ok: true, evidence: { shadow_smoke: { evidence: { d14: true } } } },
      projectKillSwitch: false,
      policy: { policy_template: 'standard', sample_rate: 25 },
    });
    expect(base).toMatchObject({
      rolloutStage: 'low_risk',
      allowlisted: true,
      paused: false,
      evidenceOk: true,
      d14Ready: true,
      keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
      allowed: { auto_approve: true, auto_merge_low_risk: true },
    });

    // Cohort matching adds allowlist but the cohort stage can only lower the
    // effective stage, never exceed the global stage.
    mockRolloutQueries({
      cohorts: [{
        id: 'c1', name: 'first', stage: 'auto_approve', percentage: 100,
        rollout_epoch: 1, position: 0, active: true,
      }],
    });
    const cohortState = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'low_risk', killSwitch: false, envKillSwitch: false },
      explicitAllowlisted: false,
      evidenceGate: { ok: true, evidence: { shadow_smoke: { evidence: { d14: true } } } },
      projectKillSwitch: false,
      policy: { policy_template: 'standard', sample_rate: 25 },
    });
    expect(cohortState.allowlisted).toBe(true);
    expect(cohortState.cohort.id).toBe('c1');
    expect(cohortState.rolloutStage).toBe('auto_approve');
    expect(cohortState.keysAllowed).toEqual({
      auto_approve: true, auto_merge_low_risk: false,
    });

    // Global off caps a cohort; missing evidence and D14=false block keys and
    // mark the project paused.
    mockRolloutQueries();
    const globalOff = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'off', killSwitch: false, envKillSwitch: false },
      explicitAllowlisted: true,
      evidenceGate: { ok: true, evidence: { shadow_smoke: { evidence: { d14: true } } } },
      projectKillSwitch: false,
      policy: { policy_template: 'standard' },
    });
    expect(globalOff.keysAllowed).toEqual({
      auto_approve: false, auto_merge_low_risk: false,
    });

    const missingEvidence = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'low_risk', killSwitch: false, envKillSwitch: false },
      explicitAllowlisted: true,
      evidenceGate: { ok: false, missing: ['security_review'], evidence: {} },
      projectKillSwitch: false,
      policy: { policy_template: 'standard' },
    });
    expect(missingEvidence.evidenceOk).toBe(false);
    expect(missingEvidence.d14Ready).toBe(false);
    expect(missingEvidence.paused).toBe(true);
    expect(missingEvidence.allowed.auto_merge_low_risk).toBe(false);
    expect(missingEvidence.triggers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'evidence_expired' }),
    ]));

    const d14False = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'low_risk', killSwitch: false, envKillSwitch: false },
      explicitAllowlisted: true,
      evidenceGate: {
        ok: true,
        missing: [],
        evidence: { shadow_smoke: { evidence: { d14: false } } },
      },
      projectKillSwitch: false,
      policy: { policy_template: 'standard' },
    });
    expect(d14False.d14Ready).toBe(false);
    expect(d14False.paused).toBe(true);
    expect(d14False.allowed.auto_merge_low_risk).toBe(false);
  });

  test('FR2 active pause marker immediately forces human/shadow and is audited on trigger', async () => {
    mockRolloutQueries({
      pauses: [{
        id: 'p1', scope: 'project', project_id: 5, trigger_code: 'manual',
        reason: 'incident', active: true,
      }],
    });
    const paused = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'low_risk', killSwitch: false, envKillSwitch: false },
      explicitAllowlisted: true,
      evidenceGate: { ok: true, evidence: {} },
      projectKillSwitch: false,
      policy: { policy_template: 'standard' },
    });
    expect(paused.paused).toBe(true);
    expect(paused.allowed).toEqual({ auto_approve: false, auto_merge_low_risk: false });
    expect(paused.pauseReasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'pause', id: 'p1' }),
    ]));

    mockRolloutQueries({
      metrics: { ...emptyMetrics(), incidents: 1, sample_resolved: 10, sample_vetoed: 3 },
      insertPauseRow: {
        id: 'triggered-pause', scope: 'project', project_id: 5,
        trigger_code: 'rollback_or_incident', reason: 'incident in window', active: true,
      },
    });
    const triggered = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'low_risk', killSwitch: false, envKillSwitch: false },
      explicitAllowlisted: true,
      evidenceGate: { ok: true, evidence: {} },
      projectKillSwitch: false,
      policy: { policy_template: 'standard' },
      recordPause: true,
      actorType: 'human',
      actorId: 1,
    });
    expect(triggered.paused).toBe(true);
    expect(triggered.persistedPause.id).toBe('triggered-pause');
    expect(triggered.triggers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'rollback_or_incident' }),
      expect.objectContaining({ code: 'sample_veto_rate' }),
    ]));
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_rollout_pauses'),
      expect.any(Array)
    );
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_audit_events'),
      expect.arrayContaining([5, 'rollout.paused'])
    );
  });

  test('FR2 kill switch immediately blocks allowed actions', async () => {
    mockRolloutQueries();
    const state = await AutonomyRolloutService.evaluateProject(5, {
      globalControl: { rolloutStage: 'low_risk', killSwitch: true, envKillSwitch: false },
      explicitAllowlisted: true,
      evidenceGate: { ok: true, evidence: {} },
      projectKillSwitch: false,
      policy: { policy_template: 'standard' },
    });
    expect(state.killSwitch).toBe(true);
    expect(state.paused).toBe(true);
    expect(state.allowed).toEqual({ auto_approve: false, auto_merge_low_risk: false });
    expect(state.triggers).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'kill_switch' }),
    ]));
  });

  test('FR2 cohort CRUD is audited, bounded and validates super-admin tooling input', async () => {
    const db = client([
      ['INSERT INTO autonomy_rollout_cohorts', { rows: [{
        id: '11111111-1111-4111-8111-111111111111',
        name: 'wave-1', stage: 'auto_approve', percentage: 100,
        rollout_epoch: 1, position: 0, active: true, created_by: 1,
      }] }],
      ['DELETE FROM autonomy_rollout_cohort_projects', { rows: [] }],
      ['INSERT INTO autonomy_rollout_cohort_projects', { rows: [] }],
      ['INSERT INTO autonomy_audit_events', { rows: [{ id: 1 }] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(db));
    const cohort = await AutonomyRolloutService.upsertCohort({
      name: 'wave-1', stage: 'auto_approve', projectIds: [5, 6],
    }, { actorId: 1, reason: 'first wave' });
    expect(cohort).toMatchObject({
      name: 'wave-1', stage: 'auto_approve', projectIds: [5, 6],
    });
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_audit_events'),
      expect.arrayContaining([null, 'cohort.created'])
    );
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_rollout_cohort_projects'),
      ['11111111-1111-4111-8111-111111111111', 5, 1]
    );

    const removeDb = client([
      ['DELETE FROM autonomy_rollout_cohorts', { rows: [{ id: '11111111-1111-4111-8111-111111111111', name: 'wave-1', stage: 'auto_approve' }] }],
      ['INSERT INTO autonomy_audit_events', { rows: [{ id: 2 }] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(removeDb));
    expect(await AutonomyRolloutService.removeCohort('11111111-1111-4111-8111-111111111111', {
      actorId: 1, reason: 'done',
    })).toEqual({ id: '11111111-1111-4111-8111-111111111111', removed: true });
    expect(removeDb.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_audit_events'),
      expect.arrayContaining([null, 'cohort.removed'])
    );
  });

  test('FR2 manual pause, resume requires fresh evidence and audit', async () => {
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('INSERT INTO autonomy_rollout_pauses')) {
        return {
          rows: [{
            id: '22222222-2222-4222-8222-222222222222', scope: 'project',
            project_id: 5, trigger_code: 'manual', reason: 'operator pause',
            active: true, created_by: 1,
          }],
        };
      }
      if (String(sql).includes('FROM autonomy_rollout_pauses WHERE id')) {
        return {
          rows: [{
            id: '22222222-2222-4222-8222-222222222222', scope: 'project',
            project_id: 5, trigger_code: 'manual', reason: 'operator pause',
            active: true, created_by: 1,
          }],
        };
      }
      if (String(sql).includes('UPDATE autonomy_rollout_pauses')) {
        return {
          rows: [{
            id: '22222222-2222-4222-8222-222222222222', scope: 'project',
            project_id: 5, trigger_code: 'manual', reason: 'operator pause',
            active: false, cleared_by: 1,
          }],
        };
      }
      return { rows: [{ id: 1 }] };
    });
    const created = await AutonomyRolloutService.createManualPause({
      scope: 'project', projectId: 5, reason: 'operator pause', actorId: 1,
    });
    expect(created.created).toBe(true);
    expect(created.pause.id).toBe('22222222-2222-4222-8222-222222222222');
    await expect(AutonomyRolloutService.createManualPause({
      scope: 'project', projectId: 5, reason: '',
    })).rejects.toBeInstanceOf(ValidationError);

    CanaryEvidenceService.requireComplete = jest.fn().mockRejectedValueOnce(
      Object.assign(new ConflictError('missing'), { code: 'CANARY_EVIDENCE_MISSING' })
    );
    await expect(AutonomyRolloutService.resumePause(
      '22222222-2222-4222-8222-222222222222', { actorId: 1 }
    )).rejects.toMatchObject({ code: 'CANARY_EVIDENCE_MISSING' });

    CanaryEvidenceService.requireComplete = jest.fn().mockResolvedValue({ ok: true });
    const resumed = await AutonomyRolloutService.resumePause(
      '22222222-2222-4222-8222-222222222222', { actorId: 1, reason: 'fixed' }
    );
    expect(resumed.active).toBe(false);
    expect(CanaryEvidenceService.requireComplete).toHaveBeenCalledWith(5);
  });

  test('FR2 periodic evaluation is bounded and records pause state per project', async () => {
    mockRolloutQueries();
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('SELECT DISTINCT p.id')) return { rows: [{ id: 5 }, { id: 6 }] };
      return { rows: [] };
    });
    const spy = jest.spyOn(AutonomyRolloutService, 'evaluateProject')
      .mockResolvedValueOnce({ paused: true, triggers: [{ code: 'rollback_or_incident' }] })
      .mockResolvedValueOnce({ paused: false, triggers: [] });
    const summary = await AutonomyRolloutService.evaluateAllProjects({
      limit: 9999,
      recordPause: true,
      actorType: 'human',
      actorId: 1,
    });
    expect(summary).toEqual({
      evaluated: 2,
      paused: 1,
      errors: 0,
      projects: [
        { projectId: 5, paused: true, triggers: ['rollback_or_incident'] },
        { projectId: 6, paused: false, triggers: [] },
      ],
    });
    expect(spy).toHaveBeenCalledTimes(2);
    const select = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes('SELECT DISTINCT p.id'));
    expect(select[1][0]).toBeLessThanOrEqual(500);
  });

  test('FR2 canaryState extends fg-139 with cohort allowlist and pause markers', async () => {
    const originalEnv = process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
    try {
      pool.query.mockImplementation(async (sql) => {
        if (String(sql).includes('FROM autonomy_global_control')) {
          return { rows: [{ kill_switch: false, rollout_stage: 'low_risk' }] };
        }
        if (String(sql).includes('FROM autonomy_canary_projects')) return { rows: [] };
        if (String(sql).includes('SELECT kill_switch FROM project_autonomy_policies')) {
          return { rows: [] };
        }
        if (String(sql).includes('SELECT policy_template, sample_rate')) {
          return { rows: [{ policy_template: 'standard', sample_rate: 25 }] };
        }
        if (String(sql).includes('FROM autonomy_rollout_cohorts')) {
          return {
            rows: [{
              id: '33333333-3333-4333-8333-333333333333', name: 'wave-1',
              stage: 'low_risk', percentage: 100, rollout_epoch: 1,
              position: 0, active: true,
            }],
          };
        }
        if (String(sql).includes('FROM autonomy_rollout_cohort_projects')) return { rows: [] };
        if (String(sql).includes('FROM autonomy_rollout_pauses')) return { rows: [] };
        if (String(sql).includes('sample_vetoed')) return { rows: [emptyMetrics()] };
        return { rows: [] };
      });
      const state = await AutonomyPolicyService.canaryState(5);
      expect(state).toMatchObject({
        rolloutStage: 'low_risk',
        allowlisted: true,
        paused: false,
        keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
        allowed: { auto_approve: true, auto_merge_low_risk: true },
      });
      expect(state.cohort.id).toBe('33333333-3333-4333-8333-333333333333');
    } finally {
      if (originalEnv === undefined) delete process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
      else process.env.AUTONOMY_GLOBAL_KILL_SWITCH = originalEnv;
    }
  });

  test('fg-156 evaluateProject without overrides reads the project kill switch', async () => {
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('FROM autonomy_global_control')) {
        return { rows: [{ kill_switch: false, rollout_stage: 'low_risk' }] };
      }
      if (String(sql).includes('SELECT policy_template, sample_rate, kill_switch')) {
        return { rows: [{ policy_template: 'standard', sample_rate: 25, kill_switch: true }] };
      }
      if (String(sql).includes('FROM autonomy_canary_projects')) return { rows: [{ project_id: 5 }] };
      if (String(sql).includes('FROM autonomy_rollout_cohorts')) return { rows: [] };
      if (String(sql).includes('FROM autonomy_rollout_cohort_projects')) return { rows: [] };
      if (String(sql).includes('FROM autonomy_rollout_pauses')) return { rows: [] };
      if (String(sql).includes('sample_vetoed')) return { rows: [emptyMetrics()] };
      return { rows: [] };
    });
    const state = await AutonomyRolloutService.evaluateProject(5);
    expect(state.killSwitch).toBe(true);
    expect(state.allowed).toEqual({ auto_approve: false, auto_merge_low_risk: false });
    expect(state.pauseReasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'kill_switch' }),
    ]));
  });

  test('fg-156 cohort allowlist caps explicit canary mode when the cohort stage is off', async () => {
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('FROM autonomy_canary_projects')) {
        return { rows: [{ project_id: 5 }] };
      }
      if (String(sql).includes('FROM autonomy_rollout_cohorts')) {
        return {
          rows: [{
            id: '33333333-3333-4333-8333-333333333333', name: 'off-wave',
            stage: 'off', percentage: 100, rollout_epoch: 1,
            position: 0, active: true,
          }],
        };
      }
      if (String(sql).includes('FROM autonomy_rollout_cohort_projects')) {
        return { rows: [{ cohort_id: '33333333-3333-4333-8333-333333333333' }] };
      }
      if (String(sql).includes('FROM autonomy_global_control')) {
        return { rows: [{ kill_switch: false, rollout_stage: 'low_risk' }] };
      }
      return { rows: [] };
    });
    await expect(AutonomyPolicyService.assertCanaryMode(5, 'auto_approve'))
      .rejects.toMatchObject({ code: 'CANARY_NOT_ENABLED' });
    const state = await AutonomyRolloutService.isProjectCohortAllowlisted(5, 'low_risk');
    expect(state).toMatchObject({
      allowlisted: false,
      stage: 'off',
      cohort: expect.objectContaining({ id: '33333333-3333-4333-8333-333333333333' }),
    });
  });

  test('FR2 cohort update without projectIds preserves memberships and percentage', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const updateDb = client([
      ['SELECT * FROM autonomy_rollout_cohorts', { rows: [{
        id, name: 'pilot', stage: 'low_risk', percentage: '0.00',
        rollout_epoch: 2, position: 3, active: true,
      }] }],
      ['SELECT project_id FROM autonomy_rollout_cohort_projects', {
        rows: [{ project_id: 5 }],
      }],
      ['UPDATE autonomy_rollout_cohorts', { rows: [{
        id, name: 'pilot', stage: 'auto_approve', percentage: '0.00',
        rollout_epoch: 2, position: 3, active: true,
      }] }],
      ['DELETE FROM autonomy_rollout_cohort_projects', { rows: [] }],
      ['INSERT INTO autonomy_rollout_cohort_projects', { rows: [] }],
      ['INSERT INTO autonomy_audit_events', { rows: [{ id: 1 }] }],
    ]);
    transaction.mockImplementation(async (fn) => fn(updateDb));
    const updated = await AutonomyRolloutService.upsertCohort(
      { name: 'pilot', stage: 'auto_approve' },
      { cohortId: id, actorId: 1, reason: 'promote pilot' }
    );
    expect(updated).toMatchObject({
      id, name: 'pilot', stage: 'auto_approve', percentage: 0,
      rolloutEpoch: 2, position: 3, projectIds: [5],
    });
    const updateCall = updateDb.query.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE autonomy_rollout_cohorts'));
    expect(updateCall[1]).toEqual([id, 'pilot', 'auto_approve', 0, 2, 3, true]);
    expect(updateDb.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_rollout_cohort_projects'),
      [id, 5, 1]
    );
    expect(isProjectInCohort(updated, 99, [])).toBe(false);
  });
});
