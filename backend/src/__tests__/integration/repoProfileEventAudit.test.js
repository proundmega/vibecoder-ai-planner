const RepoProfileService = require('../../services/RepoProfileService');
const RepoProfileEventService = require('../../services/RepoProfileEventService');

const pool = global.db;
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

async function purgeProfileEvents(projectId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL repo_profile.allow_event_purge = 'on'");
    await client.query('DELETE FROM repo_profile_events WHERE project_id = $1', [projectId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

describe('Repo profile audit events (real DB, fg-169)', () => {
  let ownerId;
  let projectId;
  let user;

  const profile = (overrides = {}) => ({
    schema_version: 1,
    repo_url: `https://github.com/acme/events-${suffix}`,
    base_branch: 'main',
    languages: ['node'],
    setup: [],
    verify: ['npm test'],
    caches: [],
    env: {},
    timeouts: { setup_minutes: 5, verify_minutes: 5 },
    max_round_minutes: 10,
    services: [],
    flaky_tests: [],
    ...overrides,
  });

  beforeAll(async () => {
    const owner = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Event Owner', 'x', 'project_admin') RETURNING id`,
      [`repo_profile_event_owner_${suffix}@test.com`]
    );
    ownerId = owner.rows[0].id;
    user = { userId: ownerId, role: 'project_admin' };
    const project = await pool.query(
      'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
      [`Repo Profile Events ${suffix}`, ownerId]
    );
    projectId = project.rows[0].id;
    await pool.query(
      `INSERT INTO project_repos
         (project_id, provider, repo_url, access_token_encrypted, default_branch, is_active)
       VALUES ($1, 'github', $2, NULL, 'main', TRUE)`,
      [projectId, `https://github.com/acme/events-${suffix}.git`]
    );
  });

  afterAll(async () => {
    await purgeProfileEvents(projectId);
    await pool.query('DELETE FROM repo_profile_validations WHERE project_id = $1', [projectId]);
    await pool.query('DELETE FROM repo_profiles WHERE project_id = $1', [projectId]);
    await pool.query('DELETE FROM project_repos WHERE project_id = $1', [projectId]);
    await pool.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await pool.query('DELETE FROM users WHERE id = $1', [ownerId]);
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM repo_profile_validations WHERE project_id = $1', [projectId]);
    await pool.query('DELETE FROM repo_profiles WHERE project_id = $1', [projectId]);
    await purgeProfileEvents(projectId);
  });

  test('FR1/NFR1: successful lifecycle mutations commit events transactionally', async () => {
    const draft = await RepoProfileService.create(projectId, profile(), user);
    const updated = await RepoProfileService.update(
      projectId,
      draft.id,
      profile({ verify: ['npm run lint'] }),
      user
    );
    expect(updated.version).toBe(draft.version);
    await pool.query(
      `INSERT INTO repo_profile_validations
         (project_id, profile_id, profile_version, profile, profile_hash, status, requested_by)
       VALUES ($1, $2, $3, $4::jsonb, $5, 'succeeded', $6)`,
      [
        projectId,
        draft.id,
        draft.version,
        JSON.stringify(updated.profile),
        updated.profile_hash,
        ownerId,
      ]
    );
    const activated = await RepoProfileService.activate(projectId, draft.id, user);
    expect(activated.status).toBe('active');

    const events = await pool.query(
      `SELECT action, version, actor_id, from_status, to_status, metadata
         FROM repo_profile_events WHERE project_id = $1 ORDER BY id`,
      [projectId]
    );
    expect(events.rows.map((row) => row.action)).toEqual(['created', 'updated', 'activated']);
    expect(events.rows.every((row) => row.actor_id === ownerId)).toBe(true);
    expect(events.rows[1].metadata.changed_fields).toContain('verify');
  });

  test('FR1/FR5: a profile mutation fails closed and rolls back when the event write fails', async () => {
    await pool.query(
      `ALTER TABLE repo_profile_events
       ADD CONSTRAINT fg169_block_created CHECK (action <> 'created') NOT VALID`
    );
    try {
      await expect(RepoProfileService.create(projectId, profile(), user))
        .rejects.toThrow(/fg169_block_created/);
    } finally {
      await pool.query(
        'ALTER TABLE repo_profile_events DROP CONSTRAINT IF EXISTS fg169_block_created'
      );
    }
    const profiles = await pool.query(
      'SELECT count(*)::int AS count FROM repo_profiles WHERE project_id = $1',
      [projectId]
    );
    expect(profiles.rows[0].count).toBe(0);
    const events = await pool.query(
      'SELECT count(*)::int AS count FROM repo_profile_events WHERE project_id = $1',
      [projectId]
    );
    expect(events.rows[0].count).toBe(0);

    const draft = await RepoProfileService.create(projectId, profile(), user);
    await pool.query(
      `ALTER TABLE repo_profile_events
       ADD CONSTRAINT fg169_block_updated CHECK (action <> 'updated') NOT VALID`
    );
    try {
      await expect(RepoProfileService.update(
        projectId,
        draft.id,
        profile({ verify: ['npm run lint'] }),
        user
      )).rejects.toThrow(/fg169_block_updated/);
    } finally {
      await pool.query(
        'ALTER TABLE repo_profile_events DROP CONSTRAINT IF EXISTS fg169_block_updated'
      );
    }
    const stored = await pool.query(
      'SELECT profile FROM repo_profiles WHERE id = $1',
      [draft.id]
    );
    expect(stored.rows[0].profile.verify).toEqual(['npm test']);
    const after = await pool.query(
      "SELECT action FROM repo_profile_events WHERE project_id = $1 ORDER BY id",
      [projectId]
    );
    expect(after.rows.map((row) => row.action)).toEqual(['created']);
  });

  test('NFR1: update validates and bounds metadata before writing', async () => {
    await global.withTransaction(async (client) => {
      await RepoProfileEventService.record(client, {
        projectId,
        version: 1,
        actorId: ownerId,
        action: 'updated',
        fromStatus: 'draft',
        toStatus: 'draft',
        metadata: {
          changed_fields: ['verify'],
          token: 'ghp_123456789012345678901234567890123456',
          long: 'x'.repeat(1000),
        },
      });
      const inserted = await client.query(
        `SELECT metadata FROM repo_profile_events
          WHERE project_id = $1 ORDER BY id DESC LIMIT 1`,
        [projectId]
      );
      expect(inserted.rows[0].metadata).toEqual({
        changed_fields: ['verify'],
        long: 'x'.repeat(500),
        token: '[REDACTED]',
      });
    });
  });

  test('FR2: direct UPDATE and DELETE are rejected by the append-only trigger', async () => {
    const draft = await RepoProfileService.create(projectId, profile(), user);
    const event = await pool.query(
      'SELECT id FROM repo_profile_events WHERE project_id = $1 ORDER BY id DESC LIMIT 1',
      [projectId]
    );
    await expect(pool.query(
      "UPDATE repo_profile_events SET action = 'retired' WHERE id = $1",
      [event.rows[0].id]
    )).rejects.toThrow(/append-only/);
    await expect(pool.query(
      'DELETE FROM repo_profile_events WHERE project_id = $1',
      [projectId]
    )).rejects.toThrow(/retention/);
    const persisted = await pool.query(
      'SELECT count(*)::int AS count FROM repo_profile_events WHERE project_id = $1',
      [projectId]
    );
    expect(persisted.rows[0].count).toBe(1);

    const updated = await RepoProfileService.update(
      projectId,
      draft.id,
      profile({ verify: ['npm run lint'] }),
      user
    );
    expect(updated.version).toBe(draft.version);
  });

  test('FR3/NFR2: retention deletes only old events in bounded batches and keeps recent rows', async () => {
    const oldTimes = [
      '2000-01-01T00:00:00Z',
      '2000-01-02T00:00:00Z',
      '2000-01-03T00:00:00Z',
    ];
    const ids = [];
    for (const createdAt of oldTimes) {
      const result = await pool.query(
        `INSERT INTO repo_profile_events (project_id, action, metadata, created_at)
         VALUES ($1, 'created', '{}'::jsonb, $2) RETURNING id`,
        [projectId, createdAt]
      );
      ids.push(result.rows[0].id);
    }
    const recent = await pool.query(
      `INSERT INTO repo_profile_events (project_id, action, metadata, created_at)
       VALUES ($1, 'updated', '{}'::jsonb, '2026-12-29T00:00:00Z') RETURNING id`,
      [projectId]
    );
    const recentId = recent.rows[0].id;

    const now = new Date('2026-12-30T00:00:00.000Z');
    const first = await RepoProfileEventService.purgeExpired({
      now,
      retentionDays: 365,
      batchSize: 2,
      maxBatches: 1,
    });
    expect(first).toMatchObject({ disabled: false, batches: 1, capped: true });
    expect(first.deleted).toBeGreaterThanOrEqual(2);

    const afterFirst = await pool.query(
      'SELECT id FROM repo_profile_events WHERE project_id = $1 ORDER BY id',
      [projectId]
    );
    expect(afterFirst.rows.map((row) => String(row.id))).toEqual([
      String(ids[2]),
      String(recentId),
    ]);

    const second = await RepoProfileEventService.purgeExpired({
      now,
      retentionDays: 365,
      batchSize: 2,
      maxBatches: 5,
    });
    expect(second.deleted).toBeGreaterThanOrEqual(1);
    const afterSecond = await pool.query(
      'SELECT id FROM repo_profile_events WHERE project_id = $1 ORDER BY id',
      [projectId]
    );
    expect(afterSecond.rows.map((row) => String(row.id))).toEqual([String(recentId)]);
  });
});
