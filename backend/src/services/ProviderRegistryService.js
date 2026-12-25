const { pool } = require('../db');
const { encrypt, decrypt } = require('../utils/crypto');
const { providerFailureMessage } = require('../utils/providerDiagnostics');
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');

const ROLES = ['worker', 'reviewer', 'planner', 'merger'];
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'max'];
const PROVIDER_TYPES = [
  'claude', 'anthropic', 'openai', 'opencode', 'opencode-go',
  'generic', 'custom', 'ollama', 'vllm', 'llamacpp',
];

class RegistryError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function invalidateRoutingCache(projectId) {
  const ProviderService = require('./ProviderService');
  if (projectId == null) {
    ProviderService.invalidateProviderCache();
  } else {
    ProviderService.invalidateProviderCache(projectId);
  }
}

function fail(status, code, message, details = null) {
  return new RegistryError(status, code, message, details);
}

function isPrivateIp(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 10 || a === 127 || a === 0
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127);
  }
  const lower = String(address).toLowerCase();
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd')
    || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb');
}

async function assertSafeBaseUrl(raw) {
  if (process.env.PROVIDER_REGISTRY_ALLOW_PRIVATE_HOSTS === '1') return raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw fail(400, 'INVALID_BASE_URL', 'baseUrl must be an absolute URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw fail(400, 'INVALID_BASE_URL', 'baseUrl must use http or https');
  }
  const host = url.hostname;
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw fail(400, 'UNSAFE_BASE_URL', 'baseUrl host is not allowed');
  }
  const literal = net.isIP(host);
  const addresses = literal
    ? [{ address: host }]
    : await dns.promises.lookup(host, { all: true }).catch(() => []);
  if (addresses.some((entry) => isPrivateIp(entry.address))) {
    throw fail(400, 'UNSAFE_BASE_URL', 'baseUrl host is not allowed');
  }
  return raw;
}

async function audit({ projectId = null, credentialId = null, modelId = null, actorId = null, eventType, metadata = {} }) {
  await pool.query(
    `INSERT INTO provider_registry_events
       (project_id, credential_id, model_id, actor_id, event_type, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [projectId, credentialId, modelId, actorId, eventType, JSON.stringify(metadata)]
  ).catch(() => {});
}

function publicCredential(row) {
  if (!row) return row;
  const copy = { ...row };
  delete copy.api_key_encrypted;
  return copy;
}

// Registry verification and the legacy agent runtime share the inference
// endpoints. Keep this aligned with providerDefaults.js so a credential without
// an explicit base cannot verify against a different URL than the agent uses.
function defaultBase(providerType) {
  switch (providerType) {
    case 'claude':
    case 'anthropic':
      return 'https://api.anthropic.com';
    case 'openai':
      return 'https://api.openai.com';
    case 'opencode':
      return 'https://opencode.ai/inference/openai/v1';
    case 'opencode-go':
      return 'https://opencode.ai/inference/go/openai/v1';
    default:
      return null;
  }
}

function v1Url(base, suffix = '') {
  const trimmed = String(base || '').trim();
  if (!trimmed) return trimmed;
  try {
    const url = new URL(trimmed);
    let path = url.pathname.replace(/\/+$/, '');
    if (!/\/v1$/.test(path)) path = `${path}/v1`;
    url.pathname = `${path}${suffix}`;
    return url.toString();
  } catch {
    const fallback = trimmed.replace(/\/+$/, '');
    const withV1 = /\/v1$/.test(fallback) ? fallback : `${fallback}/v1`;
    return `${withV1}${suffix}`;
  }
}

function withOpencodeSession(providerType, headers) {
  if (providerType !== 'opencode' && providerType !== 'opencode-go') {
    return headers;
  }
  return {
    ...headers,
    // Discovery and verification are one-shot requests, so a fresh routing id
    // per request is fine. Chat loops should reuse one id per conversation.
    'x-opencode-session': `ses_${crypto.randomBytes(16).toString('hex')}`,
  };
}

async function fetchJson(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { raw: text.slice(0, 300) };
    }
    return { ok: response.ok, status: response.status, body, headers: response.headers };
  } finally {
    clearTimeout(timer);
  }
}

class ProviderRegistryService {
  static RegistryError = RegistryError;

  async canManageProject(user, projectId) {
    if (!user) return false;
    if (user.role === 'super_admin') return true;
    const result = await pool.query(
      `SELECT 1 FROM projects p
       WHERE p.id = $1
         AND (p.owner_id = $2
              OR ($3 IN ('project_admin','super_admin')
                  AND EXISTS (SELECT 1 FROM project_memberships m
                              WHERE m.project_id = p.id AND m.user_id = $2)))`,
      [projectId, user.userId, user.role]
    );
    return result.rows.length > 0;
  }

  async assertScope(user, credential) {
    if (!user) throw fail(401, 'UNAUTHORIZED', 'Authentication required');
    if (user.role === 'super_admin') return;
    if (credential.project_id == null) {
      if (String(credential.owner_id) !== String(user.userId)) {
        throw fail(404, 'CREDENTIAL_NOT_FOUND', 'Credential not found');
      }
      return;
    }
    if (!(await this.canManageProject(user, credential.project_id))) {
      throw fail(404, 'CREDENTIAL_NOT_FOUND', 'Credential not found');
    }
  }

  async loadCredential(id) {
    const result = await pool.query('SELECT * FROM provider_credentials WHERE id = $1', [id]);
    if (result.rows.length === 0) {
      throw fail(404, 'CREDENTIAL_NOT_FOUND', 'Credential not found');
    }
    return result.rows[0];
  }

  async loadModel(id) {
    const result = await pool.query(
      `SELECT pm.*, pc.owner_id, pc.project_id
       FROM provider_models pm
       JOIN provider_credentials pc ON pc.id = pm.credential_id
       WHERE pm.id = $1`,
      [id]
    );
    if (result.rows.length === 0) throw fail(404, 'MODEL_NOT_FOUND', 'Model not found');
    return result.rows[0];
  }

  async list(user) {
    if (!user) throw fail(401, 'UNAUTHORIZED', 'Authentication required');
    const result =
      user.role === 'super_admin'
        ? await pool.query('SELECT * FROM provider_credentials ORDER BY created_at DESC')
        : await pool.query(
          `SELECT DISTINCT pc.* FROM provider_credentials pc
           WHERE pc.owner_id = $1
              OR (pc.project_id IS NOT NULL AND (
                    EXISTS (SELECT 1 FROM projects p
                            WHERE p.id = pc.project_id AND p.owner_id = $1)
                    OR ($2 IN ('project_admin','super_admin')
                        AND EXISTS (SELECT 1 FROM project_memberships m
                                    WHERE m.project_id = pc.project_id AND m.user_id = $1))))
           ORDER BY pc.created_at DESC`,
          [user.userId, user.role]
        );
    return result.rows.map(publicCredential);
  }

  async create(user, {
    projectId = null,
    name,
    providerType,
    apiKey,
    baseUrl = null,
  }) {
    if (!user) throw fail(401, 'UNAUTHORIZED', 'Authentication required');
    if (!name || !String(name).trim()) throw fail(400, 'NAME_REQUIRED', 'name is required');
    if (!providerType) throw fail(400, 'TYPE_REQUIRED', 'providerType is required');
    if (!PROVIDER_TYPES.includes(providerType)) throw fail(400, 'INVALID_PROVIDER_TYPE', 'Unsupported provider type');
    if (baseUrl) await assertSafeBaseUrl(baseUrl);
    if (!apiKey) throw fail(400, 'KEY_REQUIRED', 'apiKey is required');
    if (projectId != null && !(await this.canManageProject(user, projectId))) {
      throw fail(403, 'FORBIDDEN', 'Project admin required');
    }
    try {
      const result = await pool.query(
        `INSERT INTO provider_credentials
           (owner_id, project_id, name, provider_type, api_key_encrypted, base_url, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $1)
         RETURNING *`,
        [user.userId, projectId, name, providerType, encrypt(apiKey), baseUrl]
      );
      await audit({
        projectId, credentialId: result.rows[0].id, actorId: user.userId,
        eventType: 'provider.credential_created',
      });
      invalidateRoutingCache(projectId);
      return publicCredential(result.rows[0]);
    } catch (error) {
      if (error.code === '23505') throw fail(409, 'CREDENTIAL_EXISTS', 'Credential name already exists');
      throw error;
    }
  }

  async update(user, id, { apiKey, baseUrl, status, providerType }) {
    const credential = await this.loadCredential(id);
    await this.assertScope(user, credential);
    const nextStatus = status || credential.status;
    if (!['active', 'disabled'].includes(nextStatus)) {
      throw fail(400, 'INVALID_STATUS', 'Invalid status');
    }
    if (providerType != null && !PROVIDER_TYPES.includes(providerType)) {
      throw fail(400, 'INVALID_PROVIDER_TYPE', 'Unsupported provider type');
    }
    const rotating = apiKey != null && String(apiKey).length > 0;
    const result = await pool.query(
      `UPDATE provider_credentials
       SET api_key_encrypted = COALESCE($2, api_key_encrypted),
           base_url = COALESCE($3, base_url),
           status = $4,
           provider_type = COALESCE($5, provider_type),
           version = version + CASE WHEN $6 THEN 1 ELSE 0 END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, rotating ? encrypt(apiKey) : null, baseUrl ?? null, nextStatus, providerType ?? null, rotating]
    );
    await audit({
      projectId: credential.project_id, credentialId: id, actorId: user.userId,
      eventType: rotating ? 'provider.credential_rotated' : 'provider.credential_updated',
      metadata: {
        status: nextStatus,
        version: result.rows[0].version,
        providerType: result.rows[0].provider_type,
      },
    });
    invalidateRoutingCache(credential.project_id);
    return publicCredential(result.rows[0]);
  }

  async remove(user, id) {
    const credential = await this.loadCredential(id);
    await this.assertScope(user, credential);
    const models = await pool.query(
      'SELECT id, model FROM provider_models WHERE credential_id = $1',
      [id]
    );
    if (models.rows.length > 0) {
      throw fail(409, 'CREDENTIAL_IN_USE', 'Detach or delete its models first', {
        models: models.rows,
      });
    }
    await pool.query('DELETE FROM provider_credentials WHERE id = $1', [id]);
    await audit({
      projectId: credential.project_id, credentialId: id, actorId: user.userId,
      eventType: 'provider.credential_deleted',
    });
    invalidateRoutingCache(credential.project_id);
    return { id };
  }

  async addModel(user, credentialId, {
    model,
    displayName = null,
    roles = [],
    effort = 'medium',
    maxTokens = null,
    contextWindow = null,
  }) {
    const credential = await this.loadCredential(credentialId);
    await this.assertScope(user, credential);
    if (!model) throw fail(400, 'MODEL_REQUIRED', 'model is required');
    if (!Array.isArray(roles) || roles.some((role) => !ROLES.includes(role))) {
      throw fail(400, 'INVALID_ROLE', 'roles must be worker/reviewer/planner/merger');
    }
    if (!EFFORTS.includes(effort)) throw fail(400, 'INVALID_EFFORT', 'Invalid effort');
    try {
      const result = await pool.query(
        `INSERT INTO provider_models
           (credential_id, model, display_name, source, status, roles, effort, max_tokens, context_window)
         VALUES ($1, $2, $3, 'manual', 'unverified', $4, $5, $6, $7)
         RETURNING *`,
        [credentialId, model, displayName, roles, effort, maxTokens, contextWindow]
      );
      await audit({
        projectId: credential.project_id, credentialId, modelId: result.rows[0].id,
        actorId: user.userId, eventType: 'provider.model_added',
      });
      invalidateRoutingCache(credential.project_id);
      return result.rows[0];
    } catch (error) {
      if (error.code === '23505') throw fail(409, 'MODEL_EXISTS', 'Model already exists');
      throw error;
    }
  }

  async patchModel(user, id, body) {
    const { roles, status, effort, maxTokens } = body;
    const model = await this.loadModel(id);
    await this.assertScope(user, {
      owner_id: model.owner_id,
      project_id: model.project_id,
    });
    if (roles !== undefined && (!Array.isArray(roles) || roles.some((r) => !ROLES.includes(r)))) {
      throw fail(400, 'INVALID_ROLE', 'roles must be worker/reviewer/planner/merger');
    }
    if (status !== undefined && !['unverified', 'verified', 'disabled'].includes(status)) {
      throw fail(400, 'INVALID_STATUS', 'Invalid status');
    }
    if (effort !== undefined && !EFFORTS.includes(effort)) {
      throw fail(400, 'INVALID_EFFORT', 'Invalid effort');
    }
    const hasMax = Object.prototype.hasOwnProperty.call(body, 'maxTokens');
    const result = await pool.query(
      `UPDATE provider_models
       SET roles = COALESCE($2, roles),
           status = COALESCE($3, status),
           effort = COALESCE($4, effort),
           max_tokens = CASE WHEN $6 THEN $5 ELSE max_tokens END,
           updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, roles ?? null, status ?? null, effort ?? null, maxTokens ?? null, hasMax]
    );
    await audit({
      projectId: model.project_id, credentialId: model.credential_id, modelId: id,
      actorId: user.userId, eventType: 'provider.model_updated',
      metadata: { status: status ?? null, effort: effort ?? null },
    });
    invalidateRoutingCache(model.project_id);
    return result.rows[0];
  }

  async removeModel(user, id) {
    const model = await this.loadModel(id);
    await this.assertScope(user, { owner_id: model.owner_id, project_id: model.project_id });
    const used = await pool.query(
      'SELECT id, name FROM agent_runtimes WHERE model_id = $1',
      [id]
    );
    if (used.rows.length > 0) {
      throw fail(409, 'MODEL_IN_USE', 'Model is attached to runtimes', {
        runtimes: used.rows,
      });
    }
    await pool.query('DELETE FROM provider_models WHERE id = $1', [id]);
    await audit({
      projectId: model.project_id, credentialId: model.credential_id, modelId: id,
      actorId: user.userId, eventType: 'provider.model_deleted',
    });
    invalidateRoutingCache(model.project_id);
    return { id };
  }

  async listModels(user, credentialId) {
    const credential = await this.loadCredential(credentialId);
    await this.assertScope(user, credential);
    const result = await pool.query(
      `SELECT * FROM provider_models WHERE credential_id = $1 ORDER BY created_at DESC`,
      [credentialId]
    );
    return result.rows;
  }

  async discover(user, credentialId) {
    const credential = await this.loadCredential(credentialId);
    await this.assertScope(user, credential);
    const base = credential.base_url || defaultBase(credential.provider_type);
    if (!base) throw fail(400, 'NO_ENDPOINT', 'Credential has no base URL for discovery');
    if (credential.base_url) await assertSafeBaseUrl(base);
    const key = decrypt(credential.api_key_encrypted);
    const headers = { 'Content-Type': 'application/json' };
    let url;
    if (credential.provider_type === 'anthropic' || credential.provider_type === 'claude') {
      url = v1Url(base, '/models');
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else if (credential.provider_type === 'ollama') {
      url = `${base.replace(/\/$/, '')}/api/tags`;
    } else {
      url = v1Url(base, '/models');
      headers.Authorization = `Bearer ${key}`;
    }

    let response;
    try {
      response = await fetchJson(url, {
        headers: withOpencodeSession(credential.provider_type, headers),
      });
    } catch (error) {
      const message = error.name === 'AbortError' ? 'Provider timeout' : 'Provider unreachable';
      throw fail(502, 'DISCOVERY_FAILED', message);
    }
    if (!response.ok) {
      throw fail(502, 'DISCOVERY_FAILED', providerFailureMessage({
        status: response.status,
        body: response.body,
        headers: response.headers,
        apiKey: key,
      }));
    }
    const body = response.body || {};
    const names = Array.isArray(body.data)
      ? body.data.map((item) => item.id).filter(Boolean)
      : Array.isArray(body.models)
        ? body.models.map((item) => item.name || item.model).filter(Boolean)
        : [];
    const inserted = [];
    for (const name of names) {
      const result = await pool.query(
        `INSERT INTO provider_models (credential_id, model, source, status, roles)
         VALUES ($1, $2, 'discovered', 'unverified', '{}')
         ON CONFLICT (credential_id, model) DO NOTHING
         RETURNING *`,
        [credentialId, name]
      );
      if (result.rows[0]) inserted.push(result.rows[0]);
    }
    await audit({
      projectId: credential.project_id, credentialId, actorId: user.userId,
      eventType: 'provider.models_discovered',
      metadata: { added: inserted.length },
    });
    invalidateRoutingCache(credential.project_id);
    const all = await pool.query(
      'SELECT * FROM provider_models WHERE credential_id = $1 ORDER BY created_at DESC',
      [credentialId]
    );
    return all.rows;
  }

  async testModel(user, id) {
    const model = await this.loadModel(id);
    await this.assertScope(user, { owner_id: model.owner_id, project_id: model.project_id });
    const credential = await this.loadCredential(model.credential_id);
    const base = credential.base_url || defaultBase(credential.provider_type);
    const key = decrypt(credential.api_key_encrypted);
    if (!base) throw fail(400, 'NO_ENDPOINT', 'Credential has no base URL');
    if (credential.base_url) await assertSafeBaseUrl(base);

    let url;
    let headers = { 'Content-Type': 'application/json' };
    let payload;
    if (credential.provider_type === 'anthropic' || credential.provider_type === 'claude') {
      url = v1Url(base, '/messages');
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
      payload = { model: model.model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
    } else if (credential.provider_type === 'ollama') {
      url = `${base.replace(/\/$/, '')}/api/generate`;
      payload = { model: model.model, prompt: 'ping', stream: false, options: { num_predict: 1 } };
    } else {
      url = v1Url(base, '/chat/completions');
      headers.Authorization = `Bearer ${key}`;
      payload = { model: model.model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
    }

    try {
      const response = await fetchJson(url, {
        method: 'POST',
        headers: withOpencodeSession(credential.provider_type, headers),
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const message = providerFailureMessage({
          status: response.status,
          body: response.body,
          headers: response.headers,
          apiKey: key,
        });
        await pool.query(
          `UPDATE provider_models SET status = 'unverified', last_verify_error = $2,
                  last_verified_at = NULL, updated_at = NOW() WHERE id = $1`,
          [id, message]
        );
        throw fail(502, 'MODEL_TEST_FAILED', message);
      }
      const updated = await pool.query(
        `UPDATE provider_models SET status = 'verified', last_verified_at = NOW(),
                last_verify_error = NULL, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [id]
      );
      await audit({
        projectId: model.project_id, credentialId: model.credential_id, modelId: id,
        actorId: user.userId, eventType: 'provider.model_verified',
      });
      invalidateRoutingCache(model.project_id);
      return { verified: true, model: updated.rows[0] };
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      const message = error.name === 'AbortError' ? 'Provider timeout' : 'Provider unreachable';
      await pool.query(
        `UPDATE provider_models SET status = 'unverified', last_verify_error = $2,
                updated_at = NOW() WHERE id = $1`,
        [id, message]
      );
      throw fail(502, 'MODEL_TEST_FAILED', message);
    }
  }
}

module.exports = new ProviderRegistryService();
module.exports.RegistryError = RegistryError;
module.exports.ROLES = ROLES;
module.exports.EFFORTS = EFFORTS;
