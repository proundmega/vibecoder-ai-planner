const { pool } = require('../db');
const { ValidationError } = require('../errors/HttpError');

const KINDS = Object.freeze(['agent', 'human']);

function optionalSessionId(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') {
    throw new ValidationError('sessionId must be a non-empty string');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 255) {
    throw new ValidationError('sessionId exceeds 255 characters');
  }
  return trimmed;
}

function optionalText(value, max = 255) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

function normalizeKind(value) {
  if (value == null) return null;
  const kind = String(value).trim().toLowerCase();
  return KINDS.includes(kind) ? kind : null;
}

/**
 * Resolve the reviewer identity from the authenticated caller, never from
 * model-controlled request prose. Node runtimes are authoritative for their
 * configured provider/model; legacy/human callers keep body values as fallback.
 */
class ReviewerIdentityService {
  constructor({ db = pool } = {}) {
    this.db = db;
  }

  async resolve(req = {}, body = {}) {
    const runtime = req.runtime && req.runtime.id ? req.runtime : null;
    const isAgent = Boolean(req.agent) || Boolean(runtime);
    const reviewerKind = isAgent ? 'agent' : 'human';
    const reviewerRuntimeId = runtime ? Number(runtime.id) : null;
    const reviewerSessionId = optionalSessionId(body.sessionId);
    let provider = optionalText(body.provider);
    let model = optionalText(body.model);

    if (reviewerRuntimeId) {
      try {
        const { rows } = await this.db.query(
          `SELECT pm.model, pc.provider_type
             FROM agent_runtimes r
             JOIN provider_models pm ON pm.id = r.model_id
             JOIN provider_credentials pc ON pc.id = pm.credential_id
            WHERE r.id = $1`,
          [reviewerRuntimeId]
        );
        if (rows[0]) {
          if (rows[0].provider_type) {
            provider = optionalText(rows[0].provider_type) || provider;
          }
          if (rows[0].model) {
            model = optionalText(rows[0].model) || model;
          }
        }
      } catch (error) {
        // A test/legacy pool without the join tables falls back to body values.
        if (process.env.NODE_ENV !== 'test') throw error;
      }
    }

    return {
      reviewerRuntimeId,
      reviewerSessionId,
      reviewerKind,
      provider,
      model,
    };
  }
}

const service = new ReviewerIdentityService();
module.exports = service;
module.exports.ReviewerIdentityService = ReviewerIdentityService;
module.exports.normalizeKind = normalizeKind;
