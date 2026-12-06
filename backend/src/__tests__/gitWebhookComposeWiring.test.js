const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/**
 * fg-63: the receiver reads its webhook settings from the process environment,
 * so the Compose API service must forward them. A missing entry silently
 * disables the rollout switch, the public webhook URL or stale-delivery
 * recovery; render the file the same way Docker does instead of grepping it.
 */
describe('git webhook compose wiring', () => {
  const findCompose = () => {
    for (const base of [path.resolve(__dirname, '../../..'), process.cwd()]) {
      const candidate = path.join(base, 'docker-compose.yml');
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  };
  const composeFile = findCompose();

  const render = (overrides = {}) => {
    const env = { ...process.env, COMPOSE_PROJECT_NAME: 'vibecode', ...overrides };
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
    const { error } = render();
    if (!error) return;
    // Jenkins sets VIBECODE_CI (Jenkinsfile), not CI; honor both.
    if (process.env.CI || process.env.VIBECODE_CI) {
      throw new Error(`docker compose is required in CI for webhook wiring: ${error.message}`);
    }
    console.warn(`docker compose unavailable locally; skipping wiring assertions: ${error.message}`);
  });

  const apiEnvironment = (overrides) => {
    const { config, error } = render(overrides);
    if (error) return null;
    return config.services.api.environment;
  };

  it('forwards every webhook variable to the API service', () => {
    const environment = apiEnvironment({
      GIT_WEBHOOKS_ENABLED: '',
      GIT_WEBHOOK_BASE_URL: '',
      GIT_WEBHOOK_RECEIVED_STALE_SECONDS: '',
      GIT_WEBHOOK_DELIVERY_RETENTION_DAYS: '',
      GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS: '',
      GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE: '',
      GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES: '',
      GIT_WEBHOOK_SECRET_GRACE_SECONDS: '',
      GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS: '',
      GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE: '',
      GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES: '',
    });
    if (!environment) return;
    expect(environment).toHaveProperty('GIT_WEBHOOKS_ENABLED');
    expect(environment).toHaveProperty('GIT_WEBHOOK_BASE_URL');
    expect(environment).toHaveProperty('GIT_WEBHOOK_RECEIVED_STALE_SECONDS');
    expect(environment).toHaveProperty('GIT_WEBHOOK_DELIVERY_RETENTION_DAYS');
    expect(environment).toHaveProperty('GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS');
    expect(environment).toHaveProperty('GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE');
    expect(environment).toHaveProperty('GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES');
    expect(environment).toHaveProperty('GIT_WEBHOOK_SECRET_GRACE_SECONDS');
    expect(environment).toHaveProperty('GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS');
    expect(environment).toHaveProperty('GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE');
    expect(environment).toHaveProperty('GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES');
  });

  it('interpolates the rollout flag, base URL and stale threshold', () => {
    const environment = apiEnvironment({
      GIT_WEBHOOKS_ENABLED: 'false',
      GIT_WEBHOOK_BASE_URL: 'https://hooks.example.test',
      GIT_WEBHOOK_RECEIVED_STALE_SECONDS: '120',
      GIT_WEBHOOK_DELIVERY_RETENTION_DAYS: '7',
      GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS: '600',
      GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE: '250',
      GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES: '3',
      GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD: '5',
      GIT_WEBHOOK_SECRET_GRACE_SECONDS: '3600',
      GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS: '120',
      GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE: '250',
      GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES: '3',
    });
    if (!environment) return;
    expect(environment.GIT_WEBHOOKS_ENABLED).toBe('false');
    expect(environment.GIT_WEBHOOK_BASE_URL).toBe('https://hooks.example.test');
    expect(environment.GIT_WEBHOOK_RECEIVED_STALE_SECONDS).toBe('120');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS).toBe('7');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS).toBe('600');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE).toBe('250');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES).toBe('3');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD).toBe('5');
    expect(environment.GIT_WEBHOOK_SECRET_GRACE_SECONDS).toBe('3600');
    expect(environment.GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS).toBe('120');
    expect(environment.GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE).toBe('250');
    expect(environment.GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES).toBe('3');
  });

  it('preserves an explicit 0 retention window', () => {
    const environment = apiEnvironment({
      GIT_WEBHOOK_DELIVERY_RETENTION_DAYS: '0',
    });
    if (!environment) return;
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS).toBe('0');
  });

  it('defaults the retention window to 90 when unset', () => {
    const environment = apiEnvironment({
      GIT_WEBHOOK_DELIVERY_RETENTION_DAYS: '',
    });
    if (!environment) return;
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS).toBe('90');
  });

  it('defaults the retention and secret-cleanup cadences when unset', () => {
    const environment = apiEnvironment({
      GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS: '',
      GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE: '',
      GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES: '',
      GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD: '',
      GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS: '',
      GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE: '',
      GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES: '',
    });
    if (!environment) return;
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS).toBe('21600');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE).toBe('1000');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES).toBe('20');
    expect(environment.GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD).toBe('3');
    expect(environment.GIT_WEBHOOK_SECRET_CLEANUP_INTERVAL_SECONDS).toBe('86400');
    expect(environment.GIT_WEBHOOK_SECRET_CLEANUP_BATCH_SIZE).toBe('1000');
    expect(environment.GIT_WEBHOOK_SECRET_CLEANUP_MAX_BATCHES).toBe('20');
  });

  it('preserves an explicit 0 grace window', () => {
    const environment = apiEnvironment({
      GIT_WEBHOOK_SECRET_GRACE_SECONDS: '0',
    });
    if (!environment) return;
    expect(environment.GIT_WEBHOOK_SECRET_GRACE_SECONDS).toBe('0');
  });

  it('defaults the grace window to 86400 when unset', () => {
    const environment = apiEnvironment({
      GIT_WEBHOOK_SECRET_GRACE_SECONDS: '',
    });
    if (!environment) return;
    expect(environment.GIT_WEBHOOK_SECRET_GRACE_SECONDS).toBe('86400');
  });
});
