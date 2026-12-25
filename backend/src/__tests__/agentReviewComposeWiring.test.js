const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

describe('fg-157 agent review harness compose wiring and docs', () => {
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
  const retiredFlags = ['REVIEW_HARNESS_MODE', 'REVIEW_LEGACY_SHADOW'];

  const render = (overrides = {}) => {
    const env = { ...process.env };
    for (const key of [
      ...retiredFlags,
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
        `docker compose is required in CI for fg-157 wiring: ${error.message}`
      );
    }
    console.warn(
      `docker compose unavailable locally; skipping fg-157 compose assertions: ${error.message}`
    );
  });

  const supervisorEnvironment = (overrides = {}) => {
    const { config, error } = render(overrides);
    if (error) return null;
    return config.services.supervisor?.environment || {};
  };

  it('FR1 compose never forwards retired reviewer mode flags even when set in env', () => {
    const environment = supervisorEnvironment({
      REVIEW_HARNESS_MODE: 'opencode',
      REVIEW_LEGACY_SHADOW: 'true',
    });
    if (!environment) return;
    for (const flag of retiredFlags) {
      expect(environment).not.toHaveProperty(flag);
    }
  });

  it('FR1/NFR2 live env templates, docs and compose omit retired flags and describe harness-only review', () => {
    for (const file of [rootEnvExample, agentEnvExample, runbook, readme, agentsDoc, composeFile]) {
      const text = fs.readFileSync(file, 'utf8');
      for (const flag of retiredFlags) {
        expect(text).not.toContain(flag);
      }
    }
    expect(fs.readFileSync(readme, 'utf8')).toMatch(/harness reviewer/i);
    expect(fs.readFileSync(agentsDoc, 'utf8')).toMatch(/harness reviewer/i);
    expect(fs.readFileSync(runbook, 'utf8')).toMatch(/harness reviewer/i);
    expect(fs.readFileSync(composeFile, 'utf8'))
      .not.toMatch(/(?:API_KEY|TOKEN|SECRET)=(?!\$\{)[A-Za-z0-9_-]{16,}/);
  });
});
