const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CI_DEFAULTS = Object.freeze({
  CI_INTEGRATION_ENABLED: 'false',
  CI_ALLOW_PRIVATE_HOSTS: '0',
  CI_REQUEST_TIMEOUT_MS: '15000',
  CI_MAX_RESPONSE_BYTES: '1048576',
  CI_MAX_LOG_BYTES: '1048576',
  CI_BUILD_TIMEOUT_SECONDS: '3600',
  CI_QUEUE_TIMEOUT_SECONDS: '300',
  CI_RECONCILE_INTERVAL_SECONDS: '30',
  CI_TRIGGER_RATE_LIMIT_PER_MINUTE: '20',
});

const ENCRYPTION_KEY_SENTINEL = 'b'.repeat(64);

describe('fg-141 Jenkins CI compose wiring', () => {
  const findRepoFile = (relative) => {
    for (const base of [path.resolve(__dirname, '../../..'), process.cwd()]) {
      const candidate = path.join(base, relative);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  };
  const composeFile = findRepoFile('docker-compose.yml');
  const envExample = findRepoFile('.env.example');
  const runbook = findRepoFile(
    'planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md'
  );

  const render = (overrides = {}) => {
    const env = { ...process.env };
    for (const key of [
      ...Object.keys(CI_DEFAULTS),
      'ENCRYPTION_KEY',
      'POSTGRES_PASSWORD',
      'COMPOSE_PROJECT_NAME',
    ]) {
      delete env[key];
    }
    Object.assign(env, {
      COMPOSE_PROJECT_NAME: 'vibecode',
      ENCRYPTION_KEY: ENCRYPTION_KEY_SENTINEL,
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
    if (!composeFile) throw new Error('Could not locate docker-compose.yml');
    if (!envExample) throw new Error('Could not locate .env.example');
    if (!runbook) throw new Error('Could not locate fg-140 runbook');
    const { error } = render();
    if (!error) return;
    if (process.env.CI || process.env.VIBECODE_CI) {
      throw new Error(
        `docker compose is required in CI for Jenkins CI wiring: ${error.message}`
      );
    }
    console.warn(
      `docker compose unavailable locally; skipping CI wiring assertions: ${error.message}`
    );
  });

  const serviceEnvironment = (service, overrides = {}) => {
    const { config, error } = render(overrides);
    if (error) return null;
    return config.services[service]?.environment || {};
  };

  it('FR1 forwards every CI variable to api and manager with safe disabled defaults', () => {
    for (const service of ['api', 'manager']) {
      const environment = serviceEnvironment(service);
      if (!environment) return;
      for (const [key, value] of Object.entries(CI_DEFAULTS)) {
        expect(environment).toHaveProperty(key);
        expect(environment[key]).toBe(value);
      }
      expect(environment.CI_INTEGRATION_ENABLED).toBe('false');
      expect(environment.CI_ALLOW_PRIVATE_HOSTS).toBe('0');
    }
  });

  it('FR1 interpolates explicit CI overrides for both services', () => {
    const overrides = {
      CI_INTEGRATION_ENABLED: 'true',
      CI_ALLOW_PRIVATE_HOSTS: '1',
      CI_REQUEST_TIMEOUT_MS: '30000',
      CI_MAX_RESPONSE_BYTES: '2097152',
      CI_MAX_LOG_BYTES: '4096',
      CI_BUILD_TIMEOUT_SECONDS: '120',
      CI_QUEUE_TIMEOUT_SECONDS: '60',
      CI_RECONCILE_INTERVAL_SECONDS: '45',
      CI_TRIGGER_RATE_LIMIT_PER_MINUTE: '5',
    };
    for (const service of ['api', 'manager']) {
      const environment = serviceEnvironment(service, overrides);
      if (!environment) return;
      for (const [key, value] of Object.entries(overrides)) {
        expect(environment[key]).toBe(value);
      }
    }
  });

  it('FR2 forwards ENCRYPTION_KEY interpolation to api and manager for reconcile decryption', () => {
    for (const service of ['api', 'manager']) {
      const environment = serviceEnvironment(service, {
        ENCRYPTION_KEY: ENCRYPTION_KEY_SENTINEL,
      });
      if (!environment) return;
      expect(environment.ENCRYPTION_KEY).toBe(ENCRYPTION_KEY_SENTINEL);
    }
  });

  it('FR3 documents every CI variable, default, private-host opt-in and reconcile interval', () => {
    const example = fs.readFileSync(envExample, 'utf8');
    const runbookText = fs.readFileSync(runbook, 'utf8');
    for (const [key, value] of Object.entries(CI_DEFAULTS)) {
      expect(example).toMatch(new RegExp(`^${key}=${value}$`, 'm'));
      expect(runbookText).toContain(`\`${key}\``);
    }
    expect(runbookText).toContain('CI_ALLOW_PRIVATE_HOSTS');
    expect(runbookText).toContain('trusted LAN/private Jenkins');
    expect(runbookText).toContain('CI_RECONCILE_INTERVAL_SECONDS');
    expect(runbookText).toContain('ENCRYPTION_KEY=${ENCRYPTION_KEY}');
    expect(example).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20,}/);
  });

  it('NFR1 uses interpolation in Compose without literal credentials', () => {
    const text = fs.readFileSync(composeFile, 'utf8');
    expect(text).toContain('- ENCRYPTION_KEY=${ENCRYPTION_KEY}');
    expect(text).not.toMatch(/ENCRYPTION_KEY=[0-9a-f]{32,}/i);
    for (const key of Object.keys(CI_DEFAULTS)) {
      const pattern = new RegExp(`- ${key}=\\$\\{${key}:-[^}\\s]+`, 'g');
      expect((text.match(pattern) || []).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('NFR2 keeps CI disabled by default for both services', () => {
    for (const service of ['api', 'manager']) {
      const environment = serviceEnvironment(service);
      if (!environment) return;
      expect(environment.CI_INTEGRATION_ENABLED).toBe('false');
    }
  });
});
