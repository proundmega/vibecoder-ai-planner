const crypto = require('crypto');

jest.mock('../db', () => ({
  pool: { query: jest.fn(), connect: jest.fn() },
}));

const UserApiTokenService = require('../services/UserApiTokenService');
const { pool } = require('../db');

describe('UserApiTokenService (AUTH-2; fg-176 FR1/NFR1/NFR2)', () => {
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

      expect(pool.query.mock.calls[0][0]).toContain('WHERE t.user_id = $1');
      expect(pool.query.mock.calls[0][0]).not.toContain('token_hash');
      expect(pool.query.mock.calls[0][0]).toContain('rotated_from_id');
      expect(pool.query.mock.calls[0][0]).toContain('replaced_by_token_id');
      expect(tokens[0]).toMatchObject({
        id: '2',
        prefix: 'pat_aaaaaaaa',
        scopes: ['read', 'write'],
        active: true,
        rotatedFromId: null,
        replacedByTokenId: null,
      });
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

  describe('rotate (fg-176 FR1)', () => {
    const now = new Date('2026-12-30T12:00:00.000Z');

    function existingRow(overrides = {}) {
      return {
        id: '5',
        name: 'CI automation',
        token_prefix: 'pat_oldprefix',
        scopes: ['read', 'write'],
        expires_at: new Date(now.getTime() + 7 * 86400000),
        revoked_at: null,
        last_used_at: null,
        created_at: now,
        rotated_from_id: null,
        ...overrides,
      };
    }

    function setupRotationClient(existing, options = {}) {
      let inserted = null;
      const client = {
        query: jest.fn(async (sql, params) => {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('FOR UPDATE')) return { rows: existing ? [existing] : [] };
          if (sql.includes('INSERT INTO user_api_tokens')) {
            if (options.uniqueViolation) {
              const error = new Error('duplicate key value violates unique constraint');
              error.code = '23505';
              throw error;
            }
            inserted = {
              id: '10',
              name: params[1],
              token_prefix: params[2],
              scopes: params[4],
              expires_at: new Date(now.getTime() + params[5] * 86400000),
              revoked_at: null,
              last_used_at: null,
              created_at: now,
              rotated_from_id: params[6],
            };
            return { rows: [inserted] };
          }
          if (sql.includes('UPDATE user_api_tokens')) {
            return {
              rows: [{
                ...existing,
                revoked_at: now,
              }],
            };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        }),
        release: jest.fn(),
      };
      pool.connect.mockResolvedValueOnce(client);
      return { client, getInserted: () => inserted };
    }

    test('atomically creates a same-scope replacement, revokes the old token and returns the raw token once', async () => {
      const { client, getInserted } = setupRotationClient(existingRow());

      const result = await UserApiTokenService.rotate(7, '5');

      expect(pool.connect).toHaveBeenCalledTimes(1);
      const sqls = client.query.mock.calls.map(([sql]) => sql);
      expect(sqls[0]).toBe('BEGIN');
      expect(sqls[sqls.length - 1]).toBe('COMMIT');
      expect(sqls.some(sql => sql.includes('ROLLBACK'))).toBe(false);
      expect(client.release).toHaveBeenCalledTimes(1);

      const selectCall = client.query.mock.calls.find(([sql]) => sql.includes('FOR UPDATE'));
      expect(selectCall[0]).toContain('WHERE id = $1 AND user_id = $2');
      expect(selectCall[1]).toEqual([5, 7]);

      const insertCall = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO user_api_tokens'));
      expect(insertCall[0]).toContain('rotated_from_id');
      const params = insertCall[1];
      expect(params[0]).toBe(7);
      expect(params[1]).toBe('CI automation');
      expect(params[2]).toBe(result.token.slice(0, 12));
      expect(params[3]).toBe(UserApiTokenService.hash(result.token));
      expect(params[3]).not.toBe(result.token);
      expect(params[4]).toEqual(['read', 'write']);
      expect(params[5]).toBe(7);
      expect(params[6]).toBe('5');

      const updateCall = client.query.mock.calls.find(([sql]) => sql.includes('UPDATE user_api_tokens'));
      expect(updateCall[0]).toContain('COALESCE(revoked_at, NOW())');
      expect(updateCall[1]).toEqual(['5', 7]);

      expect(result.token).toMatch(/^pat_/);
      expect(result.apiToken).toMatchObject({
        id: '10',
        name: 'CI automation',
        prefix: result.token.slice(0, 12),
        scopes: ['read', 'write'],
        rotatedFromId: '5',
        active: true,
      });
      expect(result.replacedToken).toMatchObject({
        id: '5',
        replacedByTokenId: '10',
        active: false,
      });
      expect(result.replacedToken.revokedAt).toBeInstanceOf(Date);
      expect(JSON.stringify(result.apiToken)).not.toContain(result.token);
      expect(JSON.stringify(result.apiToken)).not.toContain(params[3]);
      expect(JSON.stringify(result.replacedToken)).not.toContain(result.token);
      expect(getInserted().token_prefix).toBe(result.token.slice(0, 12));
    });

    test('never escalates scopes or accepts them from the request body', async () => {
      const { client } = setupRotationClient(existingRow({ scopes: ['read'] }));

      await UserApiTokenService.rotate(7, '5', {
        scopes: ['read', 'write'],
        expiresInDays: 14,
      });

      const insertCall = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO user_api_tokens'));
      expect(insertCall[1][4]).toEqual(['read']);
      expect(insertCall[1][5]).toBe(14);
    });

    test('defaults rotation expiry to the original token lifetime within bounds', async () => {
      const longLived = existingRow({
        expires_at: new Date(now.getTime() + 700 * 86400000),
      });
      const first = setupRotationClient(longLived);
      await UserApiTokenService.rotate(7, '5');
      expect(
        first.client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO user_api_tokens'))[1][5]
      ).toBe(365);

      const invalidLifetime = existingRow({
        expires_at: new Date(now.getTime() - 1),
      });
      // An expired token is rejected before any expiry computation.
      const second = setupRotationClient(invalidLifetime);
      await expect(UserApiTokenService.rotate(7, '5')).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
      expect(second.client.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
    });

    test('rejects invalid expiry before opening a transaction', async () => {
      await expect(UserApiTokenService.rotate(7, '5', { expiresInDays: 0 }))
        .rejects.toThrow('expiresInDays must be an integer between 1 and 365');
      await expect(UserApiTokenService.rotate(7, '5', { expiresInDays: 366 }))
        .rejects.toThrow('expiresInDays must be an integer between 1 and 365');
      expect(pool.connect).not.toHaveBeenCalled();
    });

    test('returns 404 and rolls back for a missing or foreign token', async () => {
      const { client } = setupRotationClient(null);

      await expect(UserApiTokenService.rotate(7, '99')).rejects.toMatchObject({
        statusCode: 404,
        message: 'API token not found',
      });
      const sqls = client.query.mock.calls.map(([sql]) => sql);
      expect(sqls).toContain('ROLLBACK');
      expect(sqls).not.toContain('COMMIT');
      expect(sqls.some(sql => sql.includes('INSERT'))).toBe(false);
      expect(client.release).toHaveBeenCalledTimes(1);
    });

    test.each([
      ['already revoked', existingRow({ revoked_at: now }), 'TOKEN_REVOKED'],
      ['expired', existingRow({ expires_at: new Date(now.getTime() - 1000) }), 'TOKEN_EXPIRED'],
    ])('rejects an %s token without creating a replacement', async (_label, row, code) => {
      const { client } = setupRotationClient(row);

      await expect(UserApiTokenService.rotate(7, '5')).rejects.toMatchObject({
        statusCode: 409,
        code,
      });
      const sqls = client.query.mock.calls.map(([sql]) => sql);
      expect(sqls).toContain('ROLLBACK');
      expect(sqls).not.toContain('COMMIT');
      expect(sqls.some(sql => sql.includes('INSERT'))).toBe(false);
      expect(client.release).toHaveBeenCalledTimes(1);
    });

    test('maps a unique rotation race to a conflict and rolls back', async () => {
      const { client } = setupRotationClient(existingRow(), { uniqueViolation: true });

      await expect(UserApiTokenService.rotate(7, '5')).rejects.toMatchObject({
        statusCode: 409,
        code: 'TOKEN_REVOKED',
      });
      expect(client.query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
      expect(client.release).toHaveBeenCalledTimes(1);
    });
  });
});
