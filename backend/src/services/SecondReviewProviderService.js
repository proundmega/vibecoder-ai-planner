const { pool } = require('../db');
const { decrypt } = require('../utils/crypto');
const { ValidationError } = require('../errors/HttpError');

/**
 * fg-162 D6: resolve a cross-provider second-pass credential from the
 * backend-owned provider registry.
 *
 * The agent never stores or invents the second provider's key. It asks this
 * service (through the review route) for the configured provider/model pair
 * scoped to the ticket's project and reviewer role. Only public metadata is
 * returned by `resolve`; `decryptConfig` is used only by the no-store route
 * that hands the credential to the authenticated reviewer runtime.
 */

const MAX_PROVIDER_CHARS = 255;
const MAX_MODEL_CHARS = 255;

function positiveId(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function optionalText(value, field, max = 255) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) {
    throw new ValidationError(`${field} exceeds ${max} characters`);
  }
  return text;
}

function normalizeProvider(value) {
  return String(value || '').trim().toLowerCase().replace(/_/g, '-');
}

function publicModel(row) {
  if (!row) return null;
  return {
    provider: row.provider_type,
    model: row.model,
    baseUrl: row.base_url || null,
    maxTokens: row.max_tokens == null ? null : Number(row.max_tokens),
    effort: row.effort || null,
    credentialId: row.credential_id == null ? null : Number(row.credential_id),
    modelId: row.model_id == null ? null : Number(row.model_id),
  };
}

async function resolve(ticketId, { provider = null, model = null } = {}, db = pool) {
  const id = positiveId(ticketId, 'ticketId');
  const providerName = optionalText(provider, 'provider', MAX_PROVIDER_CHARS);
  const modelName = optionalText(model, 'model', MAX_MODEL_CHARS);
  const { rows } = await db.query(
    `SELECT pc.id AS credential_id,
            pc.provider_type,
            pc.base_url,
            pm.id AS model_id,
            pm.model,
            pm.max_tokens,
            pm.effort
       FROM tickets t
       JOIN projects p ON p.id = t.project_id
       JOIN provider_credentials pc ON pc.status = 'active'
       JOIN provider_models pm ON pm.credential_id = pc.id
      WHERE t.id = $1
        AND t.deleted_at IS NULL
        AND pm.status = 'verified'
        AND 'reviewer' = ANY(pm.roles)
        AND (pc.project_id = t.project_id
             OR (pc.project_id IS NULL AND pc.owner_id = p.owner_id))
        AND ($2::text IS NULL
             OR replace(lower(pc.provider_type), '_', '-') = replace(lower($2), '_', '-'))
        AND ($3::text IS NULL OR pm.model = $3)
      ORDER BY (pc.project_id IS NULL) ASC, pc.id ASC, pm.id ASC
      LIMIT 1`,
    [id, providerName, modelName]
  );
  return publicModel(rows[0] || null);
}

/**
 * Decrypt the resolved credential for the authenticated reviewer runtime. The
 * caller must never log the returned object or persist `apiKey`.
 */
async function decryptConfig(ticketId, { provider = null, model = null } = {}, db = pool) {
  const id = positiveId(ticketId, 'ticketId');
  const providerName = optionalText(provider, 'provider', MAX_PROVIDER_CHARS);
  const modelName = optionalText(model, 'model', MAX_MODEL_CHARS);
  const { rows } = await db.query(
    `SELECT pc.id AS credential_id,
            pc.provider_type,
            pc.base_url,
            pc.api_key_encrypted,
            pm.id AS model_id,
            pm.model,
            pm.max_tokens,
            pm.effort
       FROM tickets t
       JOIN projects p ON p.id = t.project_id
       JOIN provider_credentials pc ON pc.status = 'active'
       JOIN provider_models pm ON pm.credential_id = pc.id
      WHERE t.id = $1
        AND t.deleted_at IS NULL
        AND pm.status = 'verified'
        AND 'reviewer' = ANY(pm.roles)
        AND (pc.project_id = t.project_id
             OR (pc.project_id IS NULL AND pc.owner_id = p.owner_id))
        AND ($2::text IS NULL
             OR replace(lower(pc.provider_type), '_', '-') = replace(lower($2), '_', '-'))
        AND ($3::text IS NULL OR pm.model = $3)
      ORDER BY (pc.project_id IS NULL) ASC, pc.id ASC, pm.id ASC
      LIMIT 1`,
    [id, providerName, modelName]
  );
  const row = rows[0];
  if (!row || !row.api_key_encrypted) return null;
  let apiKey;
  try {
    apiKey = decrypt(row.api_key_encrypted);
  } catch {
    // A corrupted/rotated-away ciphertext is an unavailable credential, not
    // a reason to echo an internal crypto error to the reviewer runtime.
    return null;
  }
  return {
    ...publicModel(row),
    apiKey,
  };
}

async function auditRead({
  ticketId,
  attemptId = null,
  runtimeId = null,
  config,
}, db = pool) {
  if (!config) return;
  try {
    await db.query(
      `INSERT INTO provider_registry_events
         (project_id, credential_id, model_id, actor_id, event_type, metadata)
       SELECT t.project_id, $2, $3, NULL, 'provider.second_review_config_read', $4::jsonb
         FROM tickets t
        WHERE t.id = $1`,
      [
        ticketId,
        config.credentialId ?? null,
        config.modelId ?? null,
        JSON.stringify({
          ticket_id: Number(ticketId),
          attempt_id: attemptId || null,
          runtime_id: runtimeId == null ? null : String(runtimeId),
          provider: config.provider,
          model: config.model,
        }),
      ]
    );
  } catch {
    // Audit is best-effort; the credential response is already scoped.
  }
}

module.exports = {
  normalizeProvider,
  resolve,
  decryptConfig,
  auditRead,
};
