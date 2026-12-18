const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

describe('fg-142 agent review-mode compose wiring and docs', () => {
  const findRepoFile = (relative) => {
    for (const base of [path.resolve(__dirname, '../../..'), process.cwd()]) {
      const candidate = path.join(base, relative);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  };
  const composeFile = findRepoFile('agent/docker-compose.yml');
  const rootEnvExample = findRepoFile('.env.example');
  const agentEnvExample = findRepoFile('agent/.env.example');
  const runbook = findRepoFile(
    'planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md'
  );
  const readme = findRepoFile('README.md');
  const agentsDoc = findRepoFile('AGENTS.md');

  const render = (overrides = {}) => {
    const env = { ...process.env };
    for (const key of [
      'REVIEW_HARNESS_MODE',
      'REVIEW_LEGACY_SHADOW',
      'COMPOSE_PROJECT_NAME',
      'ROOT_COMPOSE_PROJECT',
      'VIBECODE_NETWORK',
      'DOCKER_HOST',
      'REPO_VOLUME',
      'BACKEND_URL',
    ]) {
      delete env[key];
    }
    Object.assign(env, {
      COMPOSE_PROJECT_NAME: 'vibecode',
      ROOT_COMPOSE_PROJECT: 'vibecode',
    }, overrides);
    const result = spawnSync(
      'docker',
      ['compose', '-f', composeFile, 'config', '--format', 'json'],
      { cwd: path.dirname(composeFile), env, encoding: 'utf8' }
    );
    if (result.error || result.status !== 0) {
      return { error: result.error || new Error(result.stderr || 'compose failed') };
    }
    return { config: JSON.parse(result.stdout) };
  };

  beforeAll(() => {
    if (!composeFile) throw new Error('Could not locate agent/docker-compose.yml');
    if (!rootEnvExample || !agentEnvExample) throw new Error('Could not locate env examples');
    if (!runbook) throw new Error('Could not locate fg-140 runbook');
    if (!readme || !agentsDoc) throw new Error('Could not locate agent docs');
    const { error } = render();
    if (!error) return;
    if (process.env.CI || process.env.VIBECODE_CI) {
      throw new Error(
        `docker compose is required in CI for fg-142 wiring: ${error.message}`
      );
    }
    console.warn(
      `docker compose unavailable locally; skipping fg-142 compose assertions: ${error.message}`
    );
  });

  const supervisorEnvironment = (overrides = {}) => {
    const { config, error } = render(overrides);
    if (error) return null;
    return config.services.supervisor?.environment || {};
  };

  it('FR1 forwards REVIEW_HARNESS_MODE and REVIEW_LEGACY_SHADOW with safe defaults', () => {
    const environment = supervisorEnvironment();
    if (!environment) return;
    expect(environment.REVIEW_HARNESS_MODE).toBe('legacy');
    expect(environment.REVIEW_LEGACY_SHADOW).toBe('false');
  });

  it('FR1 interpolates explicit review-mode overrides through Compose', () => {
    const environment = supervisorEnvironment({
      REVIEW_HARNESS_MODE: 'opencode',
      REVIEW_LEGACY_SHADOW: 'true',
    });
    if (!environment) return;
    expect(environment.REVIEW_HARNESS_MODE).toBe('opencode');
    expect(environment.REVIEW_LEGACY_SHADOW).toBe('true');
  });

  it('FR1/NFR1 documents both variables, allowed values and interpolation without secrets', () => {
    const rootEnv = fs.readFileSync(rootEnvExample, 'utf8');
    const agentEnv = fs.readFileSync(agentEnvExample, 'utf8');
    const runbookText = fs.readFileSync(runbook, 'utf8');
    const readmeText = fs.readFileSync(readme, 'utf8');
    const agentsText = fs.readFileSync(agentsDoc, 'utf8');

    for (const doc of [rootEnv, agentEnv, runbookText, readmeText, agentsText]) {
      expect(doc).toContain('REVIEW_HARNESS_MODE');
      expect(doc).toContain('REVIEW_LEGACY_SHADOW');
    }
    expect(rootEnv).toContain('REVIEW_HARNESS_MODE=legacy');
    expect(rootEnv).toContain('REVIEW_LEGACY_SHADOW=false');
    expect(rootEnv).toContain('legacy | opencode');
    expect(agentEnv).toContain('REVIEW_HARNESS_MODE=legacy');
    expect(agentEnv).toContain('REVIEW_LEGACY_SHADOW=false');
    expect(agentEnv).toContain('legacy | opencode');
    expect(runbookText).toContain('REVIEW_HARNESS_MODE=opencode');
    expect(runbookText).toContain('allowed: `legacy` or `opencode`');

    const compose = fs.readFileSync(composeFile, 'utf8');
    expect(compose).toContain('- REVIEW_HARNESS_MODE=${REVIEW_HARNESS_MODE:-legacy}');
    expect(compose).toContain('- REVIEW_LEGACY_SHADOW=${REVIEW_LEGACY_SHADOW:-false}');
    expect(compose).not.toMatch(/(?:API_KEY|TOKEN|SECRET)=(?!\$\{)[A-Za-z0-9_-]{16,}/);
  });
});
