// fg-168 FR3 FR4 NFR1 real-PostgreSQL credential scrub coverage.
const {
  scrubRepoProfileCredentials,
} = require('../../migrations/100_credential_scrub');
const { redactProfile } = require('../../utils/repoProfileRedaction');

const SECRET_PASSWORD = 'hunter2-integration-secret';
const SECRET_TOKEN = 'ghp_integration0123456789abcdefABCDEF';
const SECRET_KEY = 'sk-integration-secret-0123456789abcdef';
const SECRET_PK = '-----BEGIN PRIVATE KEY-----\nMIIEintegrationsecretmaterial\n-----END PRIVATE KEY-----';

function legacyProfile(suffix) {
  return {
    schema_version: 1,
    repo_url: `https://github.com/acme/scrub-${suffix}`,
    base_branch: 'main',
    languages: ['node'],
    setup: [`curl -H "Authorization: Bearer ${SECRET_TOKEN}" https://ci.example.com`],
    verify: ['npm test', `mysql -p${SECRET_PASSWORD} -e "select 1"`],
    env: {
      NODE_ENV: 'test',
      API_KEY: SECRET_KEY,
      DB_PASSWORD: SECRET_PASSWORD,
      SAFE_VALUE: 'unchanged',
    },
    services: [{
      name: 'postgres',
      image: `postgres@sha256:${'a'.repeat(64)}`,
      env: { POSTGRES_PASSWORD: SECRET_PASSWORD },
      healthcheck: { command: 'pg_isready', interval_seconds: 2 },
    }],
    qa: { exercise: [`echo ${SECRET_PK}`] },
    timeouts: { setup_minutes: 15, verify_minutes: 20 },
    max_round_minutes: 45,
    caches: [],
    flaky_tests: [],
  };
}

describe('fg-168 credential scrub — PostgreSQL integration', () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  let userId;
  let projectId;
  const profileIds = [];
  const validationIds = [];

  beforeAll(async () => {
    const user = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Scrub Owner', 'x', 'project_admin') RETURNING id`,
      [`scrub_owner_${suffix}@test.com`]
    );
    userId = user.rows[0].id;
    const project = await global.db.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
      [`Scrub Project ${suffix}`, userId]
    );
    projectId = project.rows[0].id;
  });

  afterAll(async () => {
    await global.db.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [userId]);
  });

  test('scrubs legacy profile/validation snapshots in batches, preserves metadata and is idempotent', async () => {
    for (let i = 0; i < 2; i += 1) {
      const profileId = `00000000-0000-4000-8000-${String(1000 + i).padStart(12, '1')}`;
      const validationId = `00000000-0000-4000-8000-${String(2000 + i).padStart(12, '2')}`;
      profileIds.push(profileId);
      validationIds.push(validationId);
      const rawProfile = legacyProfile(`${suffix}_${i}`);
      await global.db.query(
        `INSERT INTO repo_profiles
           (id, project_id, version, profile, profile_hash, status, created_by, activated_at)
         VALUES ($1, $2, $3, $4::jsonb, 'legacy-profile-hash', $5, $6, $7)`,
        [
          profileId,
          projectId,
          i + 1,
          JSON.stringify(rawProfile),
          i === 0 ? 'active' : 'draft',
          userId,
          i === 0 ? new Date('2026-01-01T00:00:00Z') : null,
        ]
      );
      await global.db.query(
        `INSERT INTO repo_profile_validations
           (id, project_id, profile_id, profile_version, profile, profile_hash,
            status, requested_by, result, error)
         VALUES ($1, $2, $3, $4, $5::jsonb, 'legacy-profile-hash', 'succeeded', $6, $7::jsonb, $8)`,
        [
          validationId,
          projectId,
          profileId,
          i + 1,
          JSON.stringify(rawProfile),
          userId,
          JSON.stringify({
            commands: [{ command: 'npm test', exit_code: 0, output: `token=${SECRET_TOKEN}` }],
            ok: true,
            duration_ms: 42,
          }),
          `validation failed: API_KEY=${SECRET_KEY}`,
        ]
      );
    }

    const logs = [];
    const stats = await scrubRepoProfileCredentials(global.db, {
      batchSize: 1,
      log: (line) => logs.push(line),
    });
    expect(stats.repo_profiles.scanned).toBeGreaterThanOrEqual(2);
    expect(stats.repo_profiles.scrubbed).toBeGreaterThanOrEqual(2);
    expect(stats.repo_profile_validations.scanned).toBeGreaterThanOrEqual(2);
    expect(stats.repo_profile_validations.scrubbed).toBeGreaterThanOrEqual(2);
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      for (const secret of [SECRET_PASSWORD, SECRET_TOKEN, SECRET_KEY, 'MIIEintegrationsecretmaterial']) {
        expect(line).not.toContain(secret);
      }
    }

    const profiles = await global.db.query(
      `SELECT id, profile, profile_hash, status, activated_at, version
       FROM repo_profiles WHERE project_id = $1 ORDER BY version`,
      [projectId]
    );
    expect(profiles.rows).toHaveLength(2);
    for (const row of profiles.rows) {
      const serialized = JSON.stringify(row.profile);
      for (const secret of [SECRET_PASSWORD, SECRET_TOKEN, SECRET_KEY, 'MIIEintegrationsecretmaterial']) {
        expect(serialized).not.toContain(secret);
      }
      expect(row.profile_hash).toBe('legacy-profile-hash');
      expect(row.profile.schema_version).toBe(1);
      expect(row.profile.env.NODE_ENV).toBe('test');
      expect(row.profile.env.SAFE_VALUE).toBe('unchanged');
      expect(row.profile.services[0].image).toBe(`postgres@sha256:${'a'.repeat(64)}`);
      expect(row.profile.services[0].healthcheck.interval_seconds).toBe(2);
      expect(row.profile.timeouts).toEqual({ setup_minutes: 15, verify_minutes: 20 });
      expect(row.profile.env.API_KEY).toBe('[REDACTED]');
    }
    expect(profiles.rows[0].status).toBe('active');
    expect(profiles.rows[1].status).toBe('draft');
    expect(new Date(profiles.rows[0].activated_at).toISOString()).toBe('2026-01-01T00:00:00.000Z');

    const validations = await global.db.query(
      `SELECT id, profile, result, error, profile_hash, status, profile_version
       FROM repo_profile_validations WHERE project_id = $1 ORDER BY profile_version`,
      [projectId]
    );
    expect(validations.rows).toHaveLength(2);
    for (const row of validations.rows) {
      const serialized = JSON.stringify(row);
      for (const secret of [SECRET_PASSWORD, SECRET_TOKEN, SECRET_KEY, 'MIIEintegrationsecretmaterial']) {
        expect(serialized).not.toContain(secret);
      }
      expect(row.profile).toEqual(redactProfile(legacyProfile(
        `${suffix}_${row.profile_version - 1}`)));
      expect(row.result.commands[0].exit_code).toBe(0);
      expect(row.result.ok).toBe(true);
      expect(row.result.duration_ms).toBe(42);
      expect(row.error).toContain('validation failed');
      expect(row.error).not.toContain(SECRET_KEY);
      expect(row.profile_hash).toBe('legacy-profile-hash');
      expect(row.status).toBe('succeeded');
    }

    // A second run must be a no-op (idempotent).
    const before = await global.db.query(
      'SELECT id, profile, updated_at FROM repo_profiles WHERE project_id = $1 ORDER BY id',
      [projectId]
    );
    const secondLogs = [];
    const second = await scrubRepoProfileCredentials(global.db, {
      batchSize: 1,
      log: (line) => secondLogs.push(line),
    });
    expect(second.repo_profiles.scrubbed).toBe(0);
    expect(second.repo_profile_validations.scrubbed).toBe(0);
    expect(secondLogs).toEqual([]);
    const after = await global.db.query(
      'SELECT id, profile, updated_at FROM repo_profiles WHERE project_id = $1 ORDER BY id',
      [projectId]
    );
    expect(after.rows).toEqual(before.rows);
  });

  test('leaves clean rows untouched and returns zero counts on an empty project', async () => {
    const emptyProject = await global.db.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
      [`Scrub Empty ${suffix}`, userId]
    );
    try {
      const cleanProfile = {
        schema_version: 1,
        repo_url: 'https://github.com/acme/clean',
        verify: ['npm test'],
        env: { NODE_ENV: 'test' },
      };
      await global.db.query(
        `INSERT INTO repo_profiles (project_id, version, profile, status)
         VALUES ($1, 1, $2::jsonb, 'draft')`,
        [emptyProject.rows[0].id, JSON.stringify(cleanProfile)]
      );
      const stats = await scrubRepoProfileCredentials(global.db, { batchSize: 10 });
      expect(stats.repo_profiles.scrubbed).toBe(0);
      expect(stats.repo_profile_validations.scrubbed).toBe(0);
      const row = await global.db.query(
        'SELECT profile FROM repo_profiles WHERE project_id = $1',
        [emptyProject.rows[0].id]
      );
      expect(row.rows[0].profile).toEqual(cleanProfile);
    } finally {
      await global.db.query('DELETE FROM projects WHERE id = $1', [emptyProject.rows[0].id]);
    }
  });
});
