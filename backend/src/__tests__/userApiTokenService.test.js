const crypto = require('crypto');

jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

const UserApiTokenService = require('../services/UserApiTokenService');
const { pool } = require('../db');

describe('UserApiTokenService (AUTH-2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('token format and hashing', () => {
    test('generates a pat_ token with a short lookup prefix and SHA-256 hash', () => {
      const generated = UserApiTokenService.generate();

      expect(generated.token).toMatch(/^pat_[A-Za-z0-9_-]{43}$/);
      expect(generated.prefix).toHaveLength(12);
      expect(generated.token.startsWith(generated.prefix)).toBe(true);
      expect(generated.hash).toBe(crypto.createHash('sha256').update(generated.token).digest('hex'));
      expect(generated.hash).not.toContain(generated.token);
      expect(UserApiTokenService.isToken(generated.token)).toBe(true);
      expect(UserApiTokenService.isToken('eyJhbGciOiJIUzI1NiJ9.payload.sig')).toBe(false);
    });

    test('maps HTTP methods to read/write scopes', () => {
      expect(UserApiTokenService.scopeForMethod('GET')).toBe('read');
      expect(UserApiTokenService.scopeForMethod('head')).toBe('read');
      expect(UserApiTokenService.scopeForMethod('OPTIONS')).toBe('read');
      expect(UserApiTokenService.scopeForMethod('POST')).toBe('write');
      expect(UserApiTokenService.scopeForMethod('PATCH')).toBe('write');
      expect(UserApiTokenService.scopeForMethod('DELETE')).toBe('write');
    });
  });

  describe('create', () => {
    test('stores only the hash/prefix, defaults to read for 30 days, and returns the raw token once', async () => {
      const row = {
        id: '9',
        name: 'CI read',
        token_prefix: 'pat_abcdefgh',
        scopes: ['read'],
        expires_at: new Date(Date.now() + 30 * 86400000),
        revoked_at: null,
        last_used_at: null,
        created_at: new Date(),
      };
      pool.query.mockResolvedValueOnce({ rows: [row] });

      const result = await UserApiTokenService.create('7', { name: '  CI read  ' });

      const [sql, params] = pool.query.mock.calls[0];
      expect(sql).toContain('INSERT INTO user_api_tokens');
      expect(params[0]).toBe(7);
      expect(params[1]).toBe('CI read');
      expect(params[2]).toBe(result.token.slice(0, 12));
      expect(params[3]).toBe(UserApiTokenService.hash(result.token));
      expect(params[3]).not.toBe(result.token);
      expect(params[4]).toEqual(['read']);
      expect(params[5]).toBe(30);
      expect(result.token).toMatch(/^pat_/);
      expect(result.apiToken).toMatchObject({
        id: '9',
        name: 'CI read',
        prefix: 'pat_abcdefgh',
        scopes: ['read'],
        revokedAt: null,
        lastUsedAt: null,
      });
      expect(result.apiToken).not.toHaveProperty('token_hash');
      expect(JSON.stringify(result.apiToken)).not.toContain(result.token);
    });

    test('accepts explicit read+write scopes and expiry', async () => {
      pool.query.mockResolvedValueOnce({
        rows: [{
          id: '1', name: 'Automation', token_prefix: 'pat_12345678',
          scopes: ['read', 'write'], expires_at: new Date(Date.now() + 86400000),
          revoked_at: null, last_used_at: null, created_at: new Date(),
        }],
      });

      await UserApiTokenService.create(7, {
        name: 'Automation',
        scopes: ['read', 'write', 'read'],
        expiresInDays: 1,
      });

      expect(pool.query.mock.calls[0][1][4]).toEqual(['read', 'write']);
      expect(pool.query.mock.calls[0][1][5]).toBe(1);
    });

    test.each([
      [{}, 'name is required'],
      [{ name: 'x', scopes: [] }, 'scopes must contain at least one'],
      [{ name: 'x', scopes: ['admin'] }, 'Unsupported token scope'],
      [{ name: 'x', expiresInDays: 0 }, 'expiresInDays must be an integer between 1 and 365'],
      [{ name: 'x', expiresInDays: 366 }, 'expiresInDays must be an integer between 1 and 365'],
    ])('rejects invalid input %j', async (input, message) => {
      await expect(UserApiTokenService.create(7, input)).rejects.toThrow(message);
      expect(pool.query).not.toHaveBeenCalled();
    });
  });

  describe('list and revoke', () => {
    test('lists only the user metadata without hashes', async () => {
      pool.query.mockResolvedValueOnce({
        rows: [{
          id: '2', name: 'CI', token_prefix: 'pat_aaaaaaaa', scopes: ['read', 'write'],
          expires_at: new Date(Date.now() + 5000), revoked_at: null,
          last_used_at: new Date(), created_at: new Date(),
        }],
      });

      const tokens = await UserApiTokenService.list(7);

      expect(pool.query.mock.calls[0][0]).toContain('WHERE user_id = $1');
      expect(pool.query.mock.calls[0][0]).not.toContain('token_hash');
      expect(tokens[0]).toMatchObject({ id: '2', prefix: 'pat_aaaaaaaa', scopes: ['read', 'write'], active: true });
      expect(tokens[0]).not.toHaveProperty('hash');
    });

    test('revokes an owned token idempotently and reports missing tokens', async () => {
      pool.query.mockResolvedValueOnce({
        rows: [{
          id: '2', name: 'CI', token_prefix: 'pat_aaaaaaaa', scopes: ['read'],
          expires_at: new Date(Date.now() + 5000), revoked_at: new Date(),
          last_used_at: null, created_at: new Date(),
        }],
      });

      const token = await UserApiTokenService.revoke(7, '2');

      const [sql, params] = pool.query.mock.calls[0];
      expect(sql).toContain('COALESCE(revoked_at, NOW())');
      expect(sql).toContain('WHERE id = $1 AND user_id = $2');
      expect(params).toEqual([2, 7]);
      expect(token.revokedAt).toBeInstanceOf(Date);
      expect(token.active).toBe(false);

      pool.query.mockResolvedValueOnce({ rows: [] });
      await expect(UserApiTokenService.revoke(7, '99')).rejects.toThrow('API token not found');
    });
  });

  describe('authenticate', () => {
    const token = 'pat_' + 'a'.repeat(43);
    const baseRow = {
      token_id: '4',
      token_name: 'CI',
      token_scopes: ['read', 'write'],
      expires_at: new Date(Date.now() + 60000),
      revoked_at: null,
      user_id: '7',
      email: 'ci@example.test',
      name: 'CI User',
      role: 'member',
      is_active: true,
    };

    test('refuses non-PAT values without querying', async () => {
      await expect(UserApiTokenService.authenticate('not-a-pat')).resolves.toEqual({ status: 'invalid' });
      expect(pool.query).not.toHaveBeenCalled();
    });

    test('authenticates by hash, updates last_used_at, and returns a user identity with scopes', async () => {
      pool.query
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ id: 4 }] });

      const result = await UserApiTokenService.authenticate(token, { method: 'GET' });

      expect(pool.query.mock.calls[0][1]).toEqual([UserApiTokenService.hash(token)]);
      expect(pool.query.mock.calls[1]).toEqual([
        'UPDATE user_api_tokens SET last_used_at = NOW() WHERE id = $1',
        ['4'],
      ]);
      expect(result).toEqual({
        status: 'ok',
        user: {
          id: '7',
          userId: '7',
          email: 'ci@example.test',
          name: 'CI User',
          role: 'member',
          authType: 'pat',
          tokenId: '4',
          scopes: ['read', 'write'],
        },
        token: {
          id: '4',
          name: 'CI',
          scopes: ['read', 'write'],
          expiresAt: baseRow.expires_at,
        },
      });
    });

    test('denies a read token on a mutating method', async () => {
      pool.query.mockResolvedValueOnce({ rows: [{ ...baseRow, token_scopes: ['read'] }] });

      const result = await UserApiTokenService.authenticate(token, { method: 'POST' });

      expect(result).toEqual({ status: 'scope_denied', requiredScope: 'write', scopes: ['read'] });
      expect(pool.query).toHaveBeenCalledTimes(1);
    });

    test('denies a write token on a read method', async () => {
      pool.query.mockResolvedValueOnce({ rows: [{ ...baseRow, token_scopes: ['write'] }] });

      const result = await UserApiTokenService.authenticate(token, { method: 'GET' });

      expect(result).toEqual({ status: 'scope_denied', requiredScope: 'read', scopes: ['write'] });
    });

    test.each([
      [{ rows: [] }, 'invalid'],
      [{ rows: [{ ...baseRow, revoked_at: new Date() }] }, 'revoked'],
      [{ rows: [{ ...baseRow, expires_at: new Date(Date.now() - 1000) }] }, 'expired'],
      [{ rows: [{ ...baseRow, is_active: false }] }, 'invalid'],
    ])('rejects unusable token rows as %#', async (queryResult, status) => {
      pool.query.mockResolvedValueOnce(queryResult);

      const result = await UserApiTokenService.authenticate(token, { method: 'GET' });

      expect(result.status).toBe(status);
    });
  });
});
