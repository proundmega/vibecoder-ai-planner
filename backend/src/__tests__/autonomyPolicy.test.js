const fs = require('fs');
const path = require('path');

jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
  transaction: jest.fn(),
}));

jest.mock('../services/CanaryEvidenceService', () => ({
  record: jest.fn(),
  list: jest.fn(),
  gate: jest.fn(),
  requireComplete: jest.fn(),
}));

const { pool, transaction } = require('../db');
const { SQL_FILES } = require('../migrations/apply');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const CanaryEvidenceService = require('../services/CanaryEvidenceService');
const { ConflictError } = require('../errors/HttpError');

function client(rowsBySql = []) {
  const query = jest.fn(async (sql) => {
    for (const [matcher, rows] of rowsBySql) {
      if (sql.includes(matcher)) return { rows };
    }
    return { rows: [] };
  });
  return { query };
}

describe('fg-52 migration 084', () => {
  test('is registered after 083 and creates the autonomy tables', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('084_autonomy_policy.sql');
    expect(names.indexOf('084_autonomy_policy.sql')).toBeGreaterThan(
      names.indexOf('083_review_pass_events.sql')
    );
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/084_autonomy_policy.sql'), 'utf8');
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/084_autonomy_policy_rollback.sql'), 'utf8');
    for (const table of [
      'ticket_spec_reviews', 'ticket_assessments', 'project_autonomy_policies',
      'autonomy_global_control', 'autonomy_decisions', 'autonomy_policy_changes',
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
      expect(rollback).toContain(`DROP TABLE IF EXISTS ${table}`);
    }
    expect(sql).toContain('autonomy_policy_changes_scope_target_check');
    expect(sql).toContain('uq_ticket_spec_reviews_revision_round');
    expect(sql).toContain("project_name = 'platform'");
  });
});

describe('fg-139 migration 086', () => {
  test('allows the explicit allow decision and rollback restores the vocabulary', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('086_autonomy_allow_decision.sql');
    expect(names.indexOf('086_autonomy_allow_decision.sql')).toBeGreaterThan(
      names.indexOf('085_autonomy_canary.sql')
    );
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/086_autonomy_allow_decision.sql'), 'utf8');
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/086_autonomy_allow_decision_rollback.sql'), 'utf8');
    expect(sql).toContain("'allow'");
    expect(sql).toContain('autonomy_decisions_decision_check');
    expect(rollback).not.toContain("'allow'");
    expect(rollback).toContain('autonomy_decisions_decision_check');
  });
});

describe('AutonomyPolicyService', () => {
  afterEach(() => {
    jest.clearAllMocks();
    delete process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
  });

  test('defaults to off with the documented limits', () => {
    expect(AutonomyPolicyService.DEFAULT_POLICY).toMatchObject({
      mode: 'off',
      maxEffort: 30,
      maxRisk: 20,
      minConfidence: 0.8,
      maxFiles: 10,
      maxChangedLines: 400,
      killSwitch: false,
    });
  });

  test('accepts every tier; the canary keys gate non-shadow modes later', () => {
    for (const mode of ['off', 'shadow', 'auto_approve', 'auto_merge_low_risk']) {
      expect(() => AutonomyPolicyService.mergePolicy(
        AutonomyPolicyService.DEFAULT_POLICY, { mode })).not.toThrow();
    }
  });

  test('rejects a canary tier while the rollout stage is off', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ kill_switch: false, rollout_stage: 'off' }],
    });
    await expect(AutonomyPolicyService.updateProjectPolicy(
      5, { mode: 'auto_approve' })).rejects.toMatchObject({
      code: 'CANARY_NOT_ENABLED',
    });
  });

  test('allows a canary tier only with stage, allowlist and evidence', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM autonomy_global_control')) {
        return Promise.resolve({
          rows: [{ kill_switch: false, rollout_stage: 'low_risk' }],
        });
      }
      if (sql.includes('FROM autonomy_canary_projects')) {
        return Promise.resolve({ rows: [{ project_id: 5 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    CanaryEvidenceService.requireComplete.mockResolvedValue({ ok: true });
    const db = client([
      ['SELECT id, name FROM projects', [{ id: 5, name: 'Project' }]],
      ['SELECT * FROM project_autonomy_policies', []],
      ['INSERT INTO project_autonomy_policies', [{
        project_id: 5, mode: 'auto_merge_low_risk', max_effort: 30, max_risk: 20,
        min_confidence: 0.8, additional_deny_paths: [], additional_required_gates: [],
        max_review_rounds: 3, max_auto_merges_per_day: 5, require_tests: true,
        max_files: 10, max_changed_lines: 400, kill_switch: false,
      }]],
    ]);
    transaction.mockImplementation((fn) => fn(db));

    const result = await AutonomyPolicyService.updateProjectPolicy(
      5, { mode: 'auto_merge_low_risk' }, { actorType: 'human', actorId: 7 });
    expect(result.mode).toBe('auto_merge_low_risk');
    expect(CanaryEvidenceService.requireComplete).toHaveBeenCalledWith(5);
  });

  test('rejects a canary tier without the canary allowlist', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM autonomy_global_control')) {
        return Promise.resolve({
          rows: [{ kill_switch: false, rollout_stage: 'low_risk' }],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    await expect(AutonomyPolicyService.updateProjectPolicy(
      5, { mode: 'auto_merge_low_risk' })).rejects.toMatchObject({
      code: 'CANARY_NOT_ENABLED',
      details: { projectId: 5 },
    });
  });

  test('requires platform evidence to advance the rollout stage', async () => {
    CanaryEvidenceService.requireComplete.mockRejectedValueOnce(
      Object.assign(new ConflictError('missing'), {
        code: 'CANARY_EVIDENCE_MISSING', details: { missing: ['security_review'] },
      })
    );
    const db = client([
      ['SELECT * FROM autonomy_global_control', [{
        id: true, kill_switch: false, rollout_stage: 'off', updated_by: null,
      }]],
    ]);
    transaction.mockImplementation((fn) => fn(db));

    await expect(AutonomyPolicyService.updateGlobalControl(
      { rolloutStage: 'low_risk' }, { actorType: 'human', actorId: 1 }))
      .rejects.toMatchObject({ code: 'CANARY_EVIDENCE_MISSING' });
  });

  test('reports the canary state for a project including the kill switch', async () => {
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM autonomy_global_control')) {
        return Promise.resolve({
          rows: [{ kill_switch: false, rollout_stage: 'low_risk' }],
        });
      }
      if (sql.includes('FROM autonomy_canary_projects')) {
        return Promise.resolve({ rows: [{ project_id: 5 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    CanaryEvidenceService.gate.mockResolvedValue({
      ok: true, missing: [], evidence: {},
    });

    await expect(AutonomyPolicyService.canaryState(5)).resolves.toMatchObject({
      rolloutStage: 'low_risk',
      allowlisted: true,
      killSwitch: false,
      keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
      allowed: { auto_approve: true, auto_merge_low_risk: true },
    });
  });

  test('canary state disallows canary modes while the kill switch is active', async () => {
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM autonomy_global_control')) {
        return Promise.resolve({
          rows: [{ kill_switch: true, rollout_stage: 'low_risk' }],
        });
      }
      if (sql.includes('FROM autonomy_canary_projects')) {
        return Promise.resolve({ rows: [{ project_id: 5 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    CanaryEvidenceService.gate.mockResolvedValue({
      ok: true, missing: [], evidence: {},
    });

    await expect(AutonomyPolicyService.canaryState(5)).resolves.toMatchObject({
      killSwitch: true,
      keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
      allowed: { auto_approve: false, auto_merge_low_risk: false },
    });
  });

  test('FR1 accepts bounded project overrides and dedupes additive deny paths and gates', () => {
    const merged = AutonomyPolicyService.mergePolicy(
      AutonomyPolicyService.DEFAULT_POLICY,
      {
        maxEffort: 20,
        maxRisk: 15,
        minConfidence: 0.9,
        additionalDenyPaths: ['backend/src/auth.js', 'backend/src/auth.js'],
        additionalRequiredGates: ['Lint', 'lint', 'unit'],
        maxReviewRounds: 2,
        maxAutoMergesPerDay: 2,
        requireTests: false,
        maxFiles: 5,
        maxChangedLines: 100,
      });
    expect(merged).toMatchObject({
      maxEffort: 20,
      maxRisk: 15,
      minConfidence: 0.9,
      maxReviewRounds: 2,
      maxAutoMergesPerDay: 2,
      requireTests: false,
      maxFiles: 5,
      maxChangedLines: 100,
    });
    expect(merged.additionalDenyPaths).toEqual(['backend/src/auth.js']);
    expect(merged.additionalRequiredGates).toEqual(['Lint', 'unit']);

    for (const patch of [
      { maxEffort: 101 },
      { maxRisk: -1 },
      { minConfidence: 1.1 },
      { maxReviewRounds: 21 },
      { maxAutoMergesPerDay: 1001 },
      { maxFiles: 0 },
      { maxChangedLines: 0 },
      { additionalRequiredGates: [''] },
      { additionalRequiredGates: 'ci' },
      { requireTests: 'yes' },
    ]) {
      expect(() => AutonomyPolicyService.mergePolicy(
        AutonomyPolicyService.DEFAULT_POLICY, patch)).toThrow();
    }
  });

  test('the fixed baseline cannot be cleared by project additions', () => {
    const hits = AutonomyPolicyService.classifyPaths(
      ['backend/src/services/PermissionService.js', 'backend/src/migrations/084.sql'],
      []
    );
    expect(hits.map(hit => hit.category)).toEqual(
      expect.arrayContaining(['auth', 'migrations']));
    const project = AutonomyPolicyService.classifyPaths(
      ['frontend/src/views/ProjectDetail.vue'],
      ['frontend/src/views/*.vue']
    );
    expect(project).toEqual([
      expect.objectContaining({ category: 'project_deny', source: 'project' }),
    ]);
  });

  test('covers nested Dockerfiles and compose files in the deploy baseline', () => {
    for (const file of [
      'backend/Dockerfile',
      'frontend/Dockerfile.cypress',
      'agent/Dockerfile',
      'agent/docker-compose.yml',
      'agent/docker-compose.sandbox.yml',
      'Jenkinsfile',
      'deploy/k8s/deployment.yaml',
    ]) {
      expect(AutonomyPolicyService.classifyPaths([file], [])
        .some((hit) => hit.category === 'deploy')).toBe(true);
    }
  });

  test('the global kill switch fails closed when unset or unparseable', () => {
    delete process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
    expect(AutonomyPolicyService.envKillSwitch()).toBe(true);
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'sometimes';
    expect(AutonomyPolicyService.envKillSwitch()).toBe(true);
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
    expect(AutonomyPolicyService.envKillSwitch()).toBe(false);
  });

  test('reads defaults when a project has no policy row', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Project' }] })
      .mockResolvedValueOnce({ rows: [] });
    await expect(AutonomyPolicyService.getProjectPolicy(5)).resolves.toMatchObject({
      projectId: 5,
      mode: 'off',
    });
  });

  test('audits a project policy change with a scope snapshot', async () => {
    const db = client([
      ['SELECT id, name FROM projects', [{ id: 5, name: 'Project' }]],
      ['SELECT * FROM project_autonomy_policies', []],
      ['INSERT INTO project_autonomy_policies', [{
        project_id: 5,
        mode: 'shadow',
        max_effort: 30,
        max_risk: 20,
        min_confidence: 0.8,
        additional_deny_paths: [],
        additional_required_gates: [],
        max_review_rounds: 3,
        max_auto_merges_per_day: 5,
        require_tests: true,
        max_files: 10,
        max_changed_lines: 400,
        kill_switch: false,
      }]],
    ]);
    transaction.mockImplementation((fn) => fn(db));

    const result = await AutonomyPolicyService.updateProjectPolicy(
      5, { mode: 'shadow' }, { actorType: 'human', actorId: 7, reason: 'pilot' });

    expect(result.mode).toBe('shadow');
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_policy_changes'),
      expect.arrayContaining(['project', 5, 'Project', 'human', '7'])
    );
  });

  test('FR1 persists and audits per-project threshold, gate and quota overrides', async () => {
    const stored = {
      project_id: 5,
      mode: 'shadow',
      max_effort: 20,
      max_risk: 15,
      min_confidence: 0.9,
      additional_deny_paths: ['frontend/src/views/**'],
      additional_required_gates: ['lint'],
      max_review_rounds: 2,
      max_auto_merges_per_day: 2,
      require_tests: false,
      max_files: 5,
      max_changed_lines: 100,
      kill_switch: false,
      policy_template: 'conservative',
      template_enabled: false,
      sample_rate: null,
      updated_by: 7,
      updated_at: new Date(),
    };
    const db = client([
      ['SELECT id, name FROM projects', [{ id: 5, name: 'Project' }]],
      ['SELECT * FROM project_autonomy_policies', []],
      ['INSERT INTO project_autonomy_policies', [stored]],
    ]);
    transaction.mockImplementation((fn) => fn(db));

    const result = await AutonomyPolicyService.updateProjectPolicy(5, {
      mode: 'shadow',
      maxEffort: 20,
      maxRisk: 15,
      minConfidence: 0.9,
      additionalDenyPaths: ['frontend/src/views/**'],
      additionalRequiredGates: ['lint'],
      maxReviewRounds: 2,
      maxAutoMergesPerDay: 2,
      requireTests: false,
      maxFiles: 5,
      maxChangedLines: 100,
    }, { actorType: 'human', actorId: 7, reason: 'tighten policy' });

    expect(result).toMatchObject({
      mode: 'shadow',
      maxEffort: 20,
      maxRisk: 15,
      minConfidence: 0.9,
      additionalDenyPaths: ['frontend/src/views/**'],
      additionalRequiredGates: ['lint'],
      maxReviewRounds: 2,
      maxAutoMergesPerDay: 2,
      requireTests: false,
      maxFiles: 5,
      maxChangedLines: 100,
    });
    const insert = db.query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO project_autonomy_policies'));
    expect(insert[1]).toEqual(expect.arrayContaining([
      5, 'shadow', 20, 15, 0.9, ['frontend/src/views/**'], ['lint'],
      2, 2, false, 5, 100,
    ]));
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_policy_changes'),
      expect.arrayContaining(['project', 5, 'Project', 'human', '7'])
    );
  });

  test('audits the global control as scope=global/platform', async () => {
    const db = client([
      ['SELECT * FROM autonomy_global_control', [{
        id: true, kill_switch: false, updated_by: null, updated_at: new Date(),
      }]],
      ['UPDATE autonomy_global_control', [{
        id: true, kill_switch: true, updated_by: 1, updated_at: new Date(),
      }]],
    ]);
    transaction.mockImplementation((fn) => fn(db));

    const result = await AutonomyPolicyService.updateGlobalControl(
      { killSwitch: true }, { actorType: 'human', actorId: 1 });
    expect(result.killSwitch).toBe(true);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO autonomy_policy_changes'),
      expect.arrayContaining(['global', null, 'platform', 'human', '1'])
    );
  });

  test('combines env, global and project kill switches', async () => {
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Project' }] })
      .mockResolvedValueOnce({ rows: [{ kill_switch: true }] })
      .mockResolvedValueOnce({ rows: [{ kill_switch: false }] });
    await expect(AutonomyPolicyService.killSwitchState(5)).resolves.toMatchObject({
      active: true,
      project: true,
      global: false,
      env: false,
    });
  });
});
