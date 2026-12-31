const net = require('net');
const { pool } = require('../db');
const AgentTokenService = require('./AgentTokenService');

/**
 * fg-177 (fg-54 D2): per-runtime credentials.
 *
 * A runtime credential is a bearer token (`rt_…`) issued by the backend to the
 * node supervisor for one `agent_runtimes` row. Only its SHA-256 hash and a
 * short lookup prefix are stored; the raw secret is returned once. The token
 * authenticates the exact runtime, so a runtime-scoped request cannot select
 * another runtime with the shared node credential or an `X-Agent-Runtime`
 * header. Node credentials remain for the supervisor control plane.
 *
 * Rotation revokes the previous active credential in the same transaction. A
 * runtime has at most one active credential (partial unique index). Expiry is
 * bounded by `AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS` (default 24h, 300s..7d).
 * `AGENT_RUNTIME_CREDENTIALS_ENFORCE=true` makes runtime-scoped routes reject
 * node credentials; the default preserves legacy node+header compatibility.
 *
 * Retention: rows are kept for audit/rotation history and cascade-delete when
 * their runtime is deleted. Expired/revoked rows are not purged by a scheduled
 * job yet (fg-177 D5).
 */
const TOKEN_PATTERN = /^rt_[A-Za-z0-9_-]{20,200}$/;
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const MIN_TTL_SECONDS = 5 * 60;
const MAX_TTL_SECONDS = 7 * 24 * 60 * 60;

class AgentRuntimeCredentialError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  return new AgentRuntimeCredentialError(status, code, message);
}

function safeIp(value) {
  return typeof value === 'string' && net.isIP(value) !== 0 ? value : null;
}

function isTruthyEnv(value) {
  return typeof value === 'string'
    && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function isEnforcementEnabled() {
  return isTruthyEnv(process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE);
}

function ttlSeconds() {
  const raw = process.env.AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS;
  if (raw == null || String(raw).trim() === '') return DEFAULT_TTL_SECONDS;
  const parsed = Number(String(raw).trim());
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return DEFAULT_TTL_SECONDS;
  return Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, parsed));
}

function isRuntimeToken(raw) {
  return typeof raw === 'string' && TOKEN_PATTERN.test(raw);
}

async function audit(db, {
  nodeId = null,
  projectId = null,
  eventType,
  actorType = 'system',
  actorId = null,
  ip = null,
  metadata = {},
}) {
  try {
    await db.query(
      `INSERT INTO agent_node_auth_events
         (node_id, project_id, event_type, actor_type, actor_id, ip_address, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        nodeId,
        projectId,
        eventType,
        actorType,
        actorId == null ? null : String(actorId),
        safeIp(ip),
        JSON.stringify(metadata),
      ]
    );
  } catch {
    // Authorization/issuance already succeeded or failed closed; audit is
    // best effort and must never log the secret.
  }
}

function runtimeFromRow(row) {
  return {
    id: row.runtime_id,
    node_id: row.node_id,
    name: row.runtime_name,
    role: row.runtime_role,
    model_id: row.model_id,
    concurrency: row.concurrency,
    effort: row.effort,
    status: row.runtime_status,
    current_project_id: row.current_project_id,
    last_seen_at: row.runtime_last_seen_at,
    created_at: row.runtime_created_at,
    updated_at: row.runtime_updated_at,
  };
}

function nodeFromRow(row) {
  return {
    id: row.node_record_id != null ? row.node_record_id : row.node_id,
    owner_id: row.owner_id,
    name: row.node_name,
    hostname: row.hostname,
    fingerprint: row.fingerprint,
    status: row.node_status,
    last_seen_at: row.node_last_seen_at,
    created_at: row.node_created_at,
  };
}

class AgentRuntimeCredentialService {
  static AgentRuntimeCredentialError = AgentRuntimeCredentialError;
  static TOKEN_PATTERN = TOKEN_PATTERN;
  static DEFAULT_TTL_SECONDS = DEFAULT_TTL_SECONDS;
  static MIN_TTL_SECONDS = MIN_TTL_SECONDS;
  static MAX_TTL_SECONDS = MAX_TTL_SECONDS;

  isRuntimeToken(raw) {
    return isRuntimeToken(raw);
  }

  isEnforcementEnabled() {
    return isEnforcementEnabled();
  }

  ttlSeconds() {
    return ttlSeconds();
  }

  /**
   * Issue (or rotate) the credential for a runtime owned by `nodeId`. Any
   * active credential for that runtime is revoked in the same transaction and
   * linked via `replaced_by_id`. The raw token is returned once and never
   * stored or audited.
   */
  async issueForRuntime(nodeId, runtimeId, { ip = null } = {}) {
    if (!/^\d+$/.test(String(nodeId)) || !/^\d+$/.test(String(runtimeId))) {
      throw fail(404, 'RUNTIME_NOT_FOUND', 'Runtime not found');
    }
    const runtimeKey = Number(runtimeId);
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const found = await db.query(
        `SELECT r.id, r.status AS runtime_status, n.status AS node_status
           FROM agent_runtimes r
           JOIN agent_nodes n ON n.id = r.node_id
          WHERE r.id = $1 AND r.node_id = $2
          FOR UPDATE OF r`,
        [runtimeKey, nodeId]
      );
      const runtime = found.rows[0];
      if (!runtime) throw fail(404, 'RUNTIME_NOT_FOUND', 'Runtime not found');
      if (runtime.node_status === 'revoked') {
        throw fail(409, 'NODE_REVOKED', 'Node is revoked');
      }
      if (runtime.runtime_status === 'stopped') {
        throw fail(409, 'RUNTIME_STOPPED', 'Runtime is stopped');
      }

      const prior = await db.query(
        `SELECT id FROM agent_runtime_credentials
          WHERE runtime_id = $1 AND revoked_at IS NULL
          FOR UPDATE`,
        [runtimeKey]
      );
      const priorIds = prior.rows.map((row) => row.id);
      if (priorIds.length > 0) {
        await db.query(
          `UPDATE agent_runtime_credentials
              SET revoked_at = NOW(), rotated_at = NOW()
            WHERE runtime_id = $1 AND revoked_at IS NULL`,
          [runtimeKey]
        );
      }

      const token = AgentTokenService.generate('runtime');
      const ttl = ttlSeconds();
      const expiresAt = new Date(Date.now() + ttl * 1000);
      const inserted = await db.query(
        `INSERT INTO agent_runtime_credentials
           (runtime_id, token_prefix, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING id, runtime_id, token_prefix, expires_at, created_at`,
        [
          runtimeKey,
          AgentTokenService.lookupPrefix(token),
          AgentTokenService.hash(token),
          expiresAt,
        ]
      );
      const row = inserted.rows[0];
      if (priorIds.length > 0 && row && row.id != null) {
        await db.query(
          `UPDATE agent_runtime_credentials
              SET replaced_by_id = $1
            WHERE id = ANY($2::bigint[]) AND revoked_at IS NOT NULL`,
          [row.id, priorIds]
        );
      }
      await audit(db, {
        nodeId,
        eventType: 'runtime_credential.issued',
        actorType: 'node',
        actorId: nodeId,
        ip,
        metadata: {
          runtime_id: runtimeKey,
          credential_id: row ? row.id : null,
          expires_at: expiresAt.toISOString(),
          rotated: priorIds.length > 0,
        },
      });
      await db.query('COMMIT');
      return {
        id: row ? row.id : null,
        runtime_id: runtimeKey,
        token,
        token_prefix: row ? row.token_prefix : AgentTokenService.lookupPrefix(token),
        expires_at: (row && row.expires_at) || expiresAt,
        rotated: priorIds.length > 0,
      };
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  /** Revoke all active credentials for a runtime (node-scoped route). */
  async revokeForRuntime(nodeId, runtimeId, { ip = null } = {}) {
    if (!/^\d+$/.test(String(nodeId)) || !/^\d+$/.test(String(runtimeId))) {
      throw fail(404, 'RUNTIME_NOT_FOUND', 'Runtime not found');
    }
    const runtimeKey = Number(runtimeId);
    const found = await pool.query(
      'SELECT id FROM agent_runtimes WHERE id = $1 AND node_id = $2',
      [runtimeKey, nodeId]
    );
    if (found.rows.length === 0) throw fail(404, 'RUNTIME_NOT_FOUND', 'Runtime not found');
    return this.revokeByRuntimeId(runtimeKey, {
      nodeId,
      actorType: 'node',
      actorId: nodeId,
      ip,
      reason: 'explicit_revoke',
    });
  }

  /**
   * Revoke active credentials by runtime id. Used by node revoke (bulk SQL),
   * the admin stop route and the explicit node-scoped revoke route.
   */
  async revokeByRuntimeId(runtimeId, {
    nodeId = null,
    actorType = 'system',
    actorId = null,
    ip = null,
    reason = 'revoked',
  } = {}) {
    const runtimeKey = Number(runtimeId);
    const revoked = await pool.query(
      `UPDATE agent_runtime_credentials
          SET revoked_at = NOW()
        WHERE runtime_id = $1 AND revoked_at IS NULL
        RETURNING id`,
      [runtimeKey]
    );
    await audit(pool, {
      nodeId,
      eventType: 'runtime_credential.revoked',
      actorType,
      actorId,
      ip,
      metadata: {
        runtime_id: runtimeKey,
        reason,
        revoked_count: revoked.rows.length,
      },
    });
    return { runtime_id: runtimeKey, revoked: revoked.rows.length };
  }

  /** Bulk revocation inside the node-revoke transaction (no own audit row). */
  async revokeAllForNode(db, nodeId) {
    return db.query(
      `UPDATE agent_runtime_credentials c
          SET revoked_at = NOW()
         FROM agent_runtimes r
        WHERE r.id = c.runtime_id
          AND r.node_id = $1
          AND c.revoked_at IS NULL`,
      [nodeId]
    );
  }

  /**
   * Authenticate a runtime bearer token. Returns a discriminated result:
   * ok / expired / revoked / invalid. The raw token is never included.
   */
  async authenticate(rawToken, { ip = null, path = null } = {}) {
    if (!isRuntimeToken(rawToken)) {
      await audit(pool, {
        eventType: 'auth.runtime_credential_invalid',
        actorType: 'runtime',
        ip,
        metadata: { path: path == null ? null : String(path).slice(0, 300) },
      });
      return { status: 'invalid', code: 'RUNTIME_CREDENTIAL_INVALID' };
    }
    let result;
    try {
      result = await pool.query(
        `SELECT c.id AS credential_id, c.token_hash, c.expires_at AS credential_expires_at,
                c.revoked_at AS credential_revoked_at,
                r.id AS runtime_id, r.node_id, r.name AS runtime_name,
                r.role AS runtime_role, r.model_id, r.concurrency, r.effort,
                r.status AS runtime_status, r.current_project_id,
                r.last_seen_at AS runtime_last_seen_at,
                r.created_at AS runtime_created_at, r.updated_at AS runtime_updated_at,
                n.id AS node_record_id, n.owner_id, n.name AS node_name,
                n.hostname, n.fingerprint, n.status AS node_status,
                n.last_seen_at AS node_last_seen_at, n.created_at AS node_created_at
           FROM agent_runtime_credentials c
           JOIN agent_runtimes r ON r.id = c.runtime_id
           JOIN agent_nodes n ON n.id = r.node_id
          WHERE c.token_hash = $1
          LIMIT 1`,
        [AgentTokenService.hash(rawToken)]
      );
    } catch {
      return { status: 'invalid', code: 'RUNTIME_CREDENTIAL_INVALID' };
    }
    const row = result.rows[0];
    if (!row || !AgentTokenService.matches(rawToken, row.token_hash)) {
      await audit(pool, {
        eventType: 'auth.runtime_credential_invalid',
        actorType: 'runtime',
        ip,
        metadata: { path: path == null ? null : String(path).slice(0, 300) },
      });
      return { status: 'invalid', code: 'RUNTIME_CREDENTIAL_INVALID' };
    }

    const runtime = runtimeFromRow(row);
    const node = nodeFromRow(row);
    const projectId = runtime.current_project_id || null;

    if (row.credential_revoked_at) {
      await audit(pool, {
        nodeId: node.id,
        projectId,
        eventType: 'auth.runtime_credential_revoked',
        actorType: 'runtime',
        actorId: runtime.id,
        ip,
        metadata: { credential_id: row.credential_id, runtime_id: runtime.id, path },
      });
      return { status: 'revoked', code: 'RUNTIME_CREDENTIAL_REVOKED', runtime, node };
    }
    if (new Date(row.credential_expires_at).getTime() <= Date.now()) {
      await audit(pool, {
        nodeId: node.id,
        projectId,
        eventType: 'auth.runtime_credential_expired',
        actorType: 'runtime',
        actorId: runtime.id,
        ip,
        metadata: { credential_id: row.credential_id, runtime_id: runtime.id, path },
      });
      return { status: 'expired', code: 'RUNTIME_CREDENTIAL_EXPIRED', runtime, node };
    }
    if (row.node_status === 'revoked') {
      await audit(pool, {
        nodeId: node.id,
        projectId,
        eventType: 'auth.runtime_credential_revoked',
        actorType: 'runtime',
        actorId: runtime.id,
        ip,
        metadata: {
          credential_id: row.credential_id,
          runtime_id: runtime.id,
          reason: 'node_revoked',
          path,
        },
      });
      return { status: 'revoked', code: 'RUNTIME_CREDENTIAL_REVOKED', runtime, node };
    }

    await pool
      .query('UPDATE agent_runtime_credentials SET last_used_at = NOW() WHERE id = $1', [
        row.credential_id,
      ])
      .catch(() => {});

    return {
      status: 'ok',
      credential: {
        id: row.credential_id,
        runtime_id: runtime.id,
        expires_at: row.credential_expires_at,
      },
      runtime,
      node,
    };
  }
}

module.exports = new AgentRuntimeCredentialService();
module.exports.AgentRuntimeCredentialError = AgentRuntimeCredentialError;
