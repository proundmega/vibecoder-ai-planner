const UserApiTokenService = require('../../services/UserApiTokenService');
const { pool: storePool } = require('../../db');

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('AUTH-2 personal API tokens (real PostgreSQL)', () => {
  let userId;

  beforeAll(async () => {
    const user = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role, is_active)
       VALUES ($1, 'Token Owner', 'x', 'member', TRUE) RETURNING id`,
      [`pat-${suffix}@example.test`]
    );
    userId = user.rows[0].id;
  });

  afterAll(async () => {
    await global.db.query('DELETE FROM user_api_tokens WHERE user_id = $1', [userId]);
    await global.db.query('DELETE FROM users WHERE id = $1', [userId]);
    await storePool.end();
  });

  test('stores only the hash/prefix and authenticates live scoped tokens', async () => {
    const created = await UserApiTokenService.create(userId, {
      name: 'CI read only',
      scopes: ['read'],
      expiresInDays: 2,
    });

    expect(created.token).toMatch(/^pat_/);
    const row = (await global.db.query(
      `SELECT user_id, token_prefix, token_hash, scopes, expires_at, revoked_at
         FROM user_api_tokens WHERE id = $1`,
      [created.apiToken.id]
    )).rows[0];
    expect(String(row.user_id)).toBe(String(userId));
    expect(row.token_prefix).toBe(created.token.slice(0, 12));
    expect(row.token_hash).toBe(UserApiTokenService.hash(created.token));
    expect(row.token_hash).not.toContain(created.token);
    expect(row.scopes).toEqual(['read']);
    expect(row.revoked_at).toBeNull();
    expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now() + 86400000);

    const listed = await UserApiTokenService.list(userId);
    expect(listed).toEqual([
      expect.objectContaining({
        id: created.apiToken.id,
        name: 'CI read only',
        prefix: created.token.slice(0, 12),
        scopes: ['read'],
        active: true,
      }),
    ]);
    expect(JSON.stringify(listed)).not.toContain(created.token);
    expect(JSON.stringify(listed)).not.toContain(row.token_hash);

    const readAuth = await UserApiTokenService.authenticate(created.token, { method: 'GET' });
    expect(readAuth.status).toBe('ok');
    expect(String(readAuth.user.userId)).toBe(String(userId));
    expect(readAuth.user).toMatchObject({ role: 'member', authType: 'pat', scopes: ['read'] });

    const writeDenied = await UserApiTokenService.authenticate(created.token, { method: 'POST' });
    expect(writeDenied).toEqual({ status: 'scope_denied', requiredScope: 'write', scopes: ['read'] });

    const used = await global.db.query(
      'SELECT last_used_at FROM user_api_tokens WHERE id = $1',
      [created.apiToken.id]
    );
    expect(used.rows[0].last_used_at).not.toBeNull();
  });

  test('supports write tokens, expiry and revocation', async () => {
    const created = await UserApiTokenService.create(userId, {
      name: 'CI automation',
      scopes: ['read', 'write'],
      expiresInDays: 1,
    });

    const writeAuth = await UserApiTokenService.authenticate(created.token, { method: 'POST' });
    expect(writeAuth.status).toBe('ok');

    await global.db.query(
      `UPDATE user_api_tokens SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`,
      [created.apiToken.id]
    );
    await expect(UserApiTokenService.authenticate(created.token, { method: 'GET' }))
      .resolves.toMatchObject({ status: 'expired' });

    await global.db.query(
      `UPDATE user_api_tokens SET expires_at = NOW() + INTERVAL '1 hour' WHERE id = $1`,
      [created.apiToken.id]
    );
    const revoked = await UserApiTokenService.revoke(userId, created.apiToken.id);
    expect(revoked.revokedAt).toBeTruthy();
    await expect(UserApiTokenService.authenticate(created.token, { method: 'GET' }))
      .resolves.toMatchObject({ status: 'revoked' });
  });

  test('enforces DB scope constraints and per-user ownership', async () => {
    const other = await global.db.query(
      `INSERT INTO users (email, name, password_hash, role, is_active)
       VALUES ($1, 'Other User', 'x', 'member', TRUE) RETURNING id`,
      [`pat-other-${suffix}@example.test`]
    );
    const otherId = other.rows[0].id;
    try {
      const created = await UserApiTokenService.create(userId, { name: 'Owned', scopes: ['read'] });
      await expect(UserApiTokenService.revoke(otherId, created.apiToken.id))
        .rejects.toThrow('API token not found');

      await expect(global.db.query(
        `INSERT INTO user_api_tokens
           (user_id, name, token_prefix, token_hash, scopes, expires_at)
         VALUES ($1, 'Bad scopes', 'pat_bad', $2, ARRAY['admin'], NOW() + INTERVAL '1 day')`,
        [userId, 'a'.repeat(64)]
      )).rejects.toThrow();
    } finally {
      await global.db.query('DELETE FROM user_api_tokens WHERE user_id = $1', [otherId]);
      await global.db.query('DELETE FROM users WHERE id = $1', [otherId]);
    }
  });
});
