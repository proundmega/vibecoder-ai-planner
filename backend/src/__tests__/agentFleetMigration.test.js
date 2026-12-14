const fs = require('fs');
const path = require('path');

const migrations = path.join(__dirname, '..', 'migrations');
const applySource = fs.readFileSync(path.join(migrations, 'apply.js'), 'utf8');
const sql = fs.readFileSync(path.join(migrations, '056_agent_fleet.sql'), 'utf8');
const rollback = fs.readFileSync(
  path.join(migrations, '056_agent_fleet_rollback.sql'),
  'utf8'
);

describe('agent fleet migration (FR1, FR2, FR16, NFR5)', () => {
  it('registers additive 056 after 055 and the clean cut after 059', () => {
    const enrollment = applySource.indexOf('055_agent_enrollment.sql');
    const fleet = applySource.indexOf('056_agent_fleet.sql');
    expect(enrollment).toBeGreaterThan(-1);
    expect(fleet).toBeGreaterThan(enrollment);
    expect(applySource.indexOf('057_agent_fleet_clean_cut.sql')).toBeGreaterThan(
      applySource.indexOf('059_harness_runtime_ownership.sql'));
    const cut = fs.readFileSync(
      path.join(migrations, '057_agent_fleet_clean_cut.sql'),
      'utf8'
    );
    // 056 already created runtime_id; the cut must drop, never rename, legacy.
    expect(cut).not.toMatch(/RENAME COLUMN agent_id TO runtime_id/i);
    expect(cut).not.toMatch(/RENAME COLUMN assigned_agent_id/i);
    expect(cut).toMatch(/DROP COLUMN IF EXISTS agent_id/);
  });

  it('creates the node, grant, runtime and registry schema', () => {
    for (const table of [
      'agent_nodes',
      'agent_node_grants',
      'agent_runtimes',
      'provider_credentials',
      'provider_models',
      'agent_node_enrollment_tokens',
      'agent_node_access_tokens',
      'agent_node_refresh_tokens',
      'agent_node_refresh_replays',
      'agent_node_auth_events',
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });

  it('is additive: no destructive statements against legacy identity', () => {
    expect(sql).not.toMatch(/DROP TABLE IF EXISTS agents/i);
    expect(sql).not.toMatch(/DROP TABLE IF EXISTS providers/i);
    expect(sql).not.toMatch(/DROP TABLE IF EXISTS project_providers/i);
    expect(sql).not.toMatch(/RENAME COLUMN assigned_agent_id/i);
    expect(sql).not.toMatch(/DELETE FROM harness_runs/i);
    expect(sql).not.toMatch(/UPDATE\s+harness_events/i);
  });

  it('adds runtime columns beside the legacy ones and a grants timestamp', () => {
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS assigned_runtime_id');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS runtime_id');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS runtime_id BIGINT');
    expect(sql).toMatch(/agent_node_grants \([\s\S]*created_at TIMESTAMPTZ/);
    expect(sql).toContain('uq_agent_node_grants_active');
  });

  it('drops new tables child-first on rollback and keeps legacy tables', () => {
    const runtimes = rollback.indexOf('DROP TABLE IF EXISTS agent_runtimes');
    const grants = rollback.indexOf('DROP TABLE IF EXISTS agent_node_grants');
    const models = rollback.indexOf('DROP TABLE IF EXISTS provider_models');
    const credentials = rollback.indexOf('DROP TABLE IF EXISTS provider_credentials');
    const nodes = rollback.indexOf('DROP TABLE IF EXISTS agent_nodes');
    expect(runtimes).toBeGreaterThan(-1);
    expect(grants).toBeGreaterThan(runtimes);
    expect(models).toBeGreaterThan(grants);
    expect(credentials).toBeGreaterThan(models);
    expect(nodes).toBeGreaterThan(credentials);
    expect(rollback).not.toMatch(/DROP TABLE IF EXISTS agents/);
    expect(rollback).not.toMatch(/DROP TABLE IF EXISTS providers/);
  });
});

describe('fg-139 migration 085 (FR1, NFR4)', () => {
  const canary = fs.readFileSync(
    path.join(migrations, '085_autonomy_canary.sql'),
    'utf8'
  );
  const canaryRollback = fs.readFileSync(
    path.join(migrations, '085_autonomy_canary_rollback.sql'),
    'utf8'
  );

  it('registers additive 085 after 084', () => {
    expect(applySource.indexOf('085_autonomy_canary.sql')).toBeGreaterThan(
      applySource.indexOf('084_autonomy_policy.sql')
    );
  });

  it('widens the closed role checks to include merger', () => {
    for (const constraint of [
      'agent_node_grants_role_check',
      'agent_runtimes_role_check',
      'provider_models_roles_check',
    ]) {
      expect(canary).toContain(`DROP CONSTRAINT IF EXISTS ${constraint}`);
      expect(canary).toContain(`ADD CONSTRAINT ${constraint}`);
    }
    expect(canary).toContain("'worker', 'reviewer', 'planner', 'merger'");
    expect(canary).toContain("ARRAY['worker', 'reviewer', 'planner', 'merger']");
    expect(canary).not.toMatch(/ALTER COLUMN model_id DROP NOT NULL/i);
  });

  it('creates the canary rollout, evidence and decision links', () => {
    expect(canary).toContain('rollout_stage');
    expect(canary).toContain("CHECK (rollout_stage IN ('off', 'auto_approve', 'low_risk'))");
    expect(canary).toContain('CREATE TABLE IF NOT EXISTS autonomy_canary_projects');
    expect(canary).toContain('CREATE TABLE IF NOT EXISTS autonomy_canary_evidence');
    for (const kind of ['shadow_smoke', 'calibration', 'security_review']) {
      expect(canary).toContain(`'${kind}'`);
    }
    expect(canary).toContain('ADD COLUMN IF NOT EXISTS merge_queue_id UUID');
    expect(canary).toContain('ADD COLUMN IF NOT EXISTS merge_commit_sha TEXT');
    expect(canary).toContain('ADD COLUMN IF NOT EXISTS revert_incident_id UUID');
  });

  it('restores the closed role checks and drops canary storage on rollback', () => {
    expect(canaryRollback).toContain('DROP TABLE IF EXISTS autonomy_canary_evidence');
    expect(canaryRollback).toContain('DROP TABLE IF EXISTS autonomy_canary_projects');
    expect(canaryRollback).toContain('DROP COLUMN IF EXISTS rollout_stage');
    expect(canaryRollback).toContain('DROP COLUMN IF EXISTS merge_queue_id');
    for (const constraint of [
      'agent_node_grants_role_check',
      'agent_runtimes_role_check',
      'provider_models_roles_check',
    ]) {
      expect(canaryRollback).toContain(`DROP CONSTRAINT IF EXISTS ${constraint}`);
      expect(canaryRollback).toContain(`ADD CONSTRAINT ${constraint}`);
    }
    expect(canaryRollback).toContain("CHECK (role IN ('worker', 'reviewer', 'planner'))");
    expect(canaryRollback).toContain("CHECK (roles <@ ARRAY['worker', 'reviewer', 'planner']::TEXT[])");
  });
});
