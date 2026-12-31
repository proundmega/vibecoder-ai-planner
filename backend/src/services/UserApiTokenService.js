const crypto = require('crypto');
const { pool } = require('../db');
const logger = require('../utils/logger');
const { ValidationError, NotFoundError, ConflictError } = require('../errors/HttpError');

const TOKEN_PREFIX = 'pat_';
const LOOKUP_PREFIX_LENGTH = 12;
const DEFAULT_EXPIRY_DAYS = 30;
const MAX_EXPIRY_DAYS = 365;
const TOKEN_SCOPES = Object.freeze(['read', 'write']);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function positiveInt(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function normalizeName(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError('name is required');
  }
  const name = value.trim();
  if (name.length > 100) {
    throw new ValidationError('name must be at most 100 characters');
  }
  return name;
}

function normalizeScopes(value = ['read']) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError('scopes must contain at least one of: read, write');
  }
  const scopes = [...new Set(value)];
  for (const scope of scopes) {
    if (!TOKEN_SCOPES.includes(scope)) {
      throw new ValidationError(`Unsupported token scope: ${scope}`);
    }
  }
  return scopes;
}

function normalizeExpiryDays(value) {
  if (value === undefined || value === null) return DEFAULT_EXPIRY_DAYS;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
    throw new ValidationError(`expiresInDays must be an integer between 1 and ${MAX_EXPIRY_DAYS}`);
  }
  return days;
}

function formatToken(row) {
  const expiresAt = row.expires_at ? new Date(row.expires_at) : null;
  const revokedAt = row.revoked_at ? new Date(row.revoked_at) : null;
  const lastUsedAt = row.last_used_at ? new Date(row.last_used_at) : null;
  const createdAt = row.created_at ? new Date(row.created_at) : null;
  return {
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
    expiresAt,
    revokedAt,
    lastUsedAt,
    createdAt,
    active: !revokedAt && Boolean(expiresAt && expiresAt.getTime() > Date.now()),
    rotatedFromId: row.rotated_from_id === undefined ? null : row.rotated_from_id,
    replacedByTokenId: row.replaced_by_token_id === undefined ? null : row.replaced_by_token_id,
  };
}

function rotationConflict(message, code) {
  const error = new ConflictError(message);
  error.code = code;
  return error;
}

function defaultRotationExpiryDays(row) {
  const created = row.created_at ? new Date(row.created_at).getTime() : NaN;
  const expires = row.expires_at ? new Date(row.expires_at).getTime() : NaN;
  if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= created) {
    return DEFAULT_EXPIRY_DAYS;
  }
  const days = Math.round((expires - created) / 86400000);
  return Math.min(MAX_EXPIRY_DAYS, Math.max(1, days));
}

class UserApiTokenService {
  static get TOKEN_SCOPES() {
    return TOKEN_SCOPES;
  }

  static get DEFAULT_EXPIRY_DAYS() {
    return DEFAULT_EXPIRY_DAYS;
  }

  static get MAX_EXPIRY_DAYS() {
    return MAX_EXPIRY_DAYS;
  }

  static isToken(value) {
    return typeof value === 'string' && value.startsWith(TOKEN_PREFIX);
  }

  static hash(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  static lookupPrefix(token) {
    return String(token).slice(0, LOOKUP_PREFIX_LENGTH);
  }

  static generate() {
    const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
    return {
      token,
      prefix: this.lookupPrefix(token),
      hash: this.hash(token),
    };
  }

  static scopeForMethod(method) {
    const upper = String(method || 'GET').toUpperCase();
    return READ_METHODS.has(upper) ? 'read' : 'write';
  }

  static async create(userId, { name, scopes, expiresInDays } = {}) {
    const ownerId = positiveInt(userId, 'userId');
    const tokenName = normalizeName(name);
    const tokenScopes = normalizeScopes(scopes === undefined ? ['read'] : scopes);
    const expiryDays = normalizeExpiryDays(expiresInDays);
    const generated = UserApiTokenService.generate();

    const result = await pool.query(
      `INSERT INTO user_api_tokens
         (user_id, name, token_prefix, token_hash, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5::text[], NOW() + ($6::int * INTERVAL '1 day'))
       RETURNING id, name, token_prefix, scopes, expires_at, revoked_at,
                 last_used_at, created_at, rotated_from_id`,
      [ownerId, tokenName, generated.prefix, generated.hash, tokenScopes, expiryDays]
    );

    return {
      token: generated.token,
      apiToken: formatToken(result.rows[0]),
    };
  }

  static async list(userId) {
    const ownerId = positiveInt(userId, 'userId');
    const result = await pool.query(
      `SELECT t.id, t.name, t.token_prefix, t.scopes, t.expires_at, t.revoked_at,
              t.last_used_at, t.created_at, t.rotated_from_id,
              (SELECT r.id
                 FROM user_api_tokens r
                WHERE r.rotated_from_id = t.id
                ORDER BY r.created_at DESC, r.id DESC
                LIMIT 1) AS replaced_by_token_id
         FROM user_api_tokens t
        WHERE t.user_id = $1
        ORDER BY t.created_at DESC, t.id DESC`,
      [ownerId]
    );
    return result.rows.map(formatToken);
  }

  static async revoke(userId, tokenId) {
    const ownerId = positiveInt(userId, 'userId');
    const id = positiveInt(tokenId, 'tokenId');
    const result = await pool.query(
      `UPDATE user_api_tokens
          SET revoked_at = COALESCE(revoked_at, NOW())
        WHERE id = $1 AND user_id = $2
        RETURNING id, name, token_prefix, scopes, expires_at, revoked_at,
                  last_used_at, created_at, rotated_from_id`,
      [id, ownerId]
    );
    if (result.rows.length === 0) {
      throw new NotFoundError('API token not found');
    }
    return formatToken(result.rows[0]);
  }

  /**
   * Atomically issue a replacement token with the same scopes and a renewed
   * bounded expiry, then revoke the old token. The row lock plus the unique
   * rotated_from_id index ensure concurrent callers never mint two
   * replacements: one wins, the rest get a 409 conflict. The raw replacement
   * token is returned once and never stored or logged.
   */
  static async rotate(userId, tokenId, { expiresInDays } = {}) {
    const ownerId = positiveInt(userId, 'userId');
    const id = positiveInt(tokenId, 'tokenId');
    const requestedDays = expiresInDays === undefined || expiresInDays === null
      ? null
      : normalizeExpiryDays(expiresInDays);
    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const existingResult = await client.query(
        `SELECT id, name, token_prefix, scopes, expires_at, revoked_at,
                last_used_at, created_at, rotated_from_id
           FROM user_api_tokens
          WHERE id = $1 AND user_id = $2
          FOR UPDATE`,
        [id, ownerId]
      );
      const existing = existingResult.rows[0];
      if (!existing) {
        throw new NotFoundError('API token not found');
      }
      if (existing.revoked_at) {
        throw rotationConflict(
          'API token has already been revoked or rotated',
          'TOKEN_REVOKED'
        );
      }
      if (!existing.expires_at || new Date(existing.expires_at).getTime() <= Date.now()) {
        throw rotationConflict('API token has expired and cannot be rotated', 'TOKEN_EXPIRED');
      }

      const tokenScopes = normalizeScopes(existing.scopes === undefined ? [] : existing.scopes);
      const expiryDays = requestedDays === null
        ? defaultRotationExpiryDays(existing)
        : requestedDays;
      const generated = UserApiTokenService.generate();

      const createdResult = await client.query(
        `INSERT INTO user_api_tokens
           (user_id, name, token_prefix, token_hash, scopes, expires_at, rotated_from_id)
         VALUES ($1, $2, $3, $4, $5::text[], NOW() + ($6::int * INTERVAL '1 day'), $7)
         RETURNING id, name, token_prefix, scopes, expires_at, revoked_at,
                   last_used_at, created_at, rotated_from_id`,
        [
          ownerId,
          existing.name,
          generated.prefix,
          generated.hash,
          tokenScopes,
          expiryDays,
          existing.id,
        ]
      );
      const revokedResult = await client.query(
        `UPDATE user_api_tokens
            SET revoked_at = COALESCE(revoked_at, NOW())
          WHERE id = $1 AND user_id = $2
          RETURNING id, name, token_prefix, scopes, expires_at, revoked_at,
                    last_used_at, created_at, rotated_from_id`,
        [existing.id, ownerId]
      );
      if (revokedResult.rows.length === 0) {
        throw rotationConflict('API token could not be revoked', 'TOKEN_REVOKED');
      }

      await client.query('COMMIT');
      committed = true;
      const created = createdResult.rows[0];
      const revoked = revokedResult.rows[0];
      return {
        token: generated.token,
        apiToken: formatToken(created),
        replacedToken: {
          ...formatToken(revoked),
          replacedByTokenId: created.id,
        },
      };
    } catch (error) {
      if (!committed) {
        await client.query('ROLLBACK').catch(() => {});
      }
      if (error && error.code === '23505') {
        throw rotationConflict(
          'API token has already been rotated',
          'TOKEN_REVOKED'
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Authenticate a raw PAT for the current request method. Returns a status
   * object instead of throwing so callers can map revoked/expired tokens to a
   * uniform 401 and scope denials to 403.
   */
  static async authenticate(rawToken, { method = 'GET' } = {}) {
    if (!UserApiTokenService.isToken(rawToken)) {
      return { status: 'invalid' };
    }
    const tokenHash = UserApiTokenService.hash(rawToken);
    const result = await pool.query(
      `SELECT t.id AS token_id,
              t.name AS token_name,
              t.scopes AS token_scopes,
              t.expires_at,
              t.revoked_at,
              u.id AS user_id,
              u.email,
              u.name,
              u.role,
              u.is_active
         FROM user_api_tokens t
         JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1
          AND u.deleted_at IS NULL`,
      [tokenHash]
    );
    const row = result.rows[0];
    if (!row) return { status: 'invalid' };
    if (row.revoked_at) return { status: 'revoked' };
    if (!row.expires_at || new Date(row.expires_at).getTime() <= Date.now()) {
      return { status: 'expired' };
    }
    if (row.is_active === false) return { status: 'invalid' };

    const scopes = Array.isArray(row.token_scopes) ? row.token_scopes : [];
    const requiredScope = UserApiTokenService.scopeForMethod(method);
    if (!scopes.includes(requiredScope)) {
      return { status: 'scope_denied', requiredScope, scopes };
    }

    try {
      await pool.query(
        'UPDATE user_api_tokens SET last_used_at = NOW() WHERE id = $1',
        [row.token_id]
      );
    } catch (error) {
      logger.warn(`Could not record last use for API token ${row.token_id}: ${error.message}`);
    }

    return {
      status: 'ok',
      user: {
        id: row.user_id,
        userId: row.user_id,
        email: row.email,
        name: row.name,
        role: row.role,
        authType: 'pat',
        tokenId: row.token_id,
        scopes,
      },
      token: {
        id: row.token_id,
        name: row.token_name,
        scopes,
        expiresAt: row.expires_at,
      },
    };
  }

  static formatToken(row) {
    return formatToken(row);
  }
}

module.exports = UserApiTokenService;
