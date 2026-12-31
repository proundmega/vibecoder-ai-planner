// fg-168 FR3 FR4 NFR1 legacy repo-profile credential scrub unit tests.
const {
  scrubProfileRow,
  scrubValidationRow,
  scrubRepoProfileCredentials,
  formatScrubStats,
} = require('../migrations/100_credential_scrub');
const { redactProfile, redactResult, redactText } = require('../utils/repoProfileRedaction');

const SECRET_PASSWORD = 'hunter2-literal-password';
const SECRET_TOKEN = 'ghp_legacy0123456789abcdefABCDEF';
const SECRET_KEY = 'sk-legacy-secret-key-0123456789abcdef';
const SECRET_PK = '-----BEGIN RSA PRIVATE KEY-----\nMIIElegacysecretkeymaterial\n-----END RSA PRIVATE KEY-----';

function legacyProfile() {
  return {
    schema_version: 1,
    repo_url: 'https://github.com/acme/app',
    base_branch: 'main',
    languages: ['node', 'java'],
    setup: [
      'npm ci',
      `curl -H "Authorization: Bearer ${SECRET_TOKEN}" https://api.example.com/setup`,
    ],
    verify: [
      'npm test',
      `mysql -u root -p${SECRET_PASSWORD} -e "select 1"`,
      `redis-cli -a ${SECRET_PASSWORD} ping`,
    ],
    env: {
      NODE_ENV: 'test',
      API_KEY: SECRET_KEY,
      DB_PASSWORD: SECRET_PASSWORD,
      DATABASE_URL: `postgresql://app:${SECRET_PASSWORD}@db.internal:5432/app`,
      SAFE_FLAG: 'keep-me',
      REFERENCE: '${DB_PASSWORD}',
    },
    services: [{
      name: 'postgres',
      image: `postgres@sha256:${'a'.repeat(64)}`,
      env: { POSTGRES_USER: 'app', POSTGRES_PASSWORD: SECRET_PASSWORD },
      password_env: 'POSTGRES_PASSWORD',
      connection_url: 'postgresql://app:${password}@${host}:5432/app',
      healthcheck: {
        command: `pg_isready -U app; redis-cli -a ${SECRET_PASSWORD} ping`,
        interval_seconds: 2,
      },
    }],
    qa: {
      exercise: [`echo "${SECRET_PK}"`, 'curl http://localhost:3000/health'],
    },
    timeouts: { setup_minutes: 15, verify_minutes: 20 },
    max_round_minutes: 45,
    caches: ['npm'],
    flaky_tests: ['legacy.test.js'],
  };
}

describe('100_credential_scrub migration helpers (fg-168 FR3)', () => {
  test('scrubs literal credentials in profile rows while preserving non-secret structure', () => {
    const profile = legacyProfile();
    const update = scrubProfileRow({ id: 'p1', profile });

    expect(update).not.toBeNull();
    expect(update.profile).toEqual(redactProfile(profile));
    expect(update).not.toHaveProperty('profile_hash');

    const serialized = JSON.stringify(update.profile);
    for (const secret of [SECRET_PASSWORD, SECRET_TOKEN, SECRET_KEY, 'MIIElegacysecretkeymaterial']) {
      expect(serialized).not.toContain(secret);
    }

    expect(update.profile.schema_version).toBe(1);
    expect(update.profile.repo_url).toBe('https://github.com/acme/app');
    expect(update.profile.languages).toEqual(['node', 'java']);
    expect(update.profile.setup[0]).toBe('npm ci');
    expect(update.profile.verify[0]).toBe('npm test');
    expect(update.profile.env.NODE_ENV).toBe('test');
    expect(update.profile.env.SAFE_FLAG).toBe('keep-me');
    expect(update.profile.env.REFERENCE).toBe('${DB_PASSWORD}');
    expect(update.profile.services[0].image).toBe(`postgres@sha256:${'a'.repeat(64)}`);
    expect(update.profile.services[0].password_env).toBe('POSTGRES_PASSWORD');
    expect(update.profile.services[0].connection_url)
      .toBe('postgresql://app:${password}@${host}:5432/app');
    expect(update.profile.services[0].healthcheck.interval_seconds).toBe(2);
    expect(update.profile.qa.exercise[1]).toBe('curl http://localhost:3000/health');
    expect(update.profile.timeouts).toEqual({ setup_minutes: 15, verify_minutes: 20 });
    expect(update.profile.max_round_minutes).toBe(45);
    expect(update.profile.caches).toEqual(['npm']);
    expect(update.profile.flaky_tests).toEqual(['legacy.test.js']);
    expect(update.profile.env.API_KEY).toBe('[REDACTED]');
    expect(update.profile.env.DB_PASSWORD).toBe('[REDACTED]');
    expect(update.profile.setup[1]).toContain('[REDACTED]');
    expect(update.profile.verify[1]).toContain('[REDACTED]');
    expect(update.profile.services[0].env.POSTGRES_PASSWORD).toBe('[REDACTED]');
  });

  test('is idempotent on already-scrubbed and clean profiles', () => {
    const scrubbed = scrubProfileRow({ profile: legacyProfile() }).profile;
    expect(scrubProfileRow({ profile: scrubbed })).toBeNull();

    const clean = { schema_version: 1, verify: ['npm test'], env: { NODE_ENV: 'test' } };
    expect(scrubProfileRow({ profile: clean })).toBeNull();
  });

  test('scrubs validation profile, result and error without touching non-secret fields', () => {
    const row = {
      id: 'v1',
      profile: legacyProfile(),
      result: {
        commands: [{
          command: `curl -H "Authorization: Bearer ${SECRET_TOKEN}" https://example.com`,
          exit_code: 0,
          output: `password=${SECRET_PASSWORD}\n${SECRET_PK}`,
        }],
        password: SECRET_PASSWORD,
        duration_ms: 1234,
        ok: true,
      },
      error: `npm test failed: API_KEY=${SECRET_KEY}; see https://user:${SECRET_PASSWORD}@ci.example.com/log`,
    };
    const update = scrubValidationRow(row);

    expect(update).not.toBeNull();
    expect(update.profile).toEqual(redactProfile(row.profile));
    expect(update.result).toEqual(redactResult(row.result));
    expect(update.error).toBe(redactText(row.error));
    expect(update.result.commands[0].exit_code).toBe(0);
    expect(update.result.duration_ms).toBe(1234);
    expect(update.result.ok).toBe(true);
    expect(update.error).toContain('npm test failed');
    expect(update.error).toContain('ci.example.com');
    const serialized = JSON.stringify(update);
    for (const secret of [SECRET_PASSWORD, SECRET_TOKEN, SECRET_KEY, 'MIIElegacysecretkeymaterial']) {
      expect(serialized).not.toContain(secret);
    }
    expect(scrubValidationRow({
      profile: update.profile,
      result: update.result,
      error: update.error,
    })).toBeNull();
  });

  test('scrubs only changed validation columns and handles null/invalid shapes safely', () => {
    expect(scrubValidationRow({
      profile: { schema_version: 1 },
      result: { ok: true },
      error: 'plain failure',
    })).toBeNull();
    expect(scrubValidationRow({
      profile: { schema_version: 1 },
      result: {},
      error: `token=${SECRET_TOKEN}`,
    })).toEqual({ error: 'token=[REDACTED]' });
    expect(scrubValidationRow({ profile: null, result: null, error: null })).toBeNull();
    expect(scrubProfileRow({ profile: null })).toBeNull();
    expect(scrubProfileRow(null)).toBeNull();
  });

  test('safe on empty/clean databases and logs only counts', async () => {
    const client = {
      query: jest.fn(async (sql) => (
        String(sql).startsWith('SELECT') ? { rows: [] } : { rows: [] }
      )),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn().mockResolvedValue(client) };
    const logs = [];

    const stats = await scrubRepoProfileCredentials(pool, {
      batchSize: 10,
      log: (line) => logs.push(line),
    });

    expect(stats).toEqual({
      repo_profiles: { scanned: 0, scrubbed: 0 },
      repo_profile_validations: { scanned: 0, scrubbed: 0 },
    });
    expect(logs).toEqual([]);
    expect(formatScrubStats(stats)).toContain('repo_profiles: scanned=0 scrubbed=0');
    expect(client.query.mock.calls.filter(([sql]) => sql === 'BEGIN')).toHaveLength(2);
    expect(client.query.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(2);
    expect(client.release).toHaveBeenCalledTimes(2);
  });

  test('rolls back a failed batch and rejects invalid batch sizes', async () => {
    const client = {
      query: jest.fn(async (sql) => {
        if (sql === 'BEGIN') return { rows: [] };
        if (String(sql).startsWith('SELECT')) throw new Error('select failed');
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn().mockResolvedValue(client) };

    await expect(scrubRepoProfileCredentials(pool)).rejects.toThrow('select failed');
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(client.release).toHaveBeenCalled();
    await expect(scrubRepoProfileCredentials(pool, { batchSize: 0 }))
      .rejects.toThrow(/batchSize/);
  });
});
