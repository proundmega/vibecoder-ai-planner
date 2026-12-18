const crypto = require('crypto');
const { TextDecoder } = require('util');
const { pool } = require('../db');
const { decrypt } = require('../utils/crypto');
const { resolveProviderEndpoint } = require('../utils/providerDefaults');

/**
 * fg-154: bounded server-side model call for project intake.
 *
 * Resolves only active/verified registry models visible to the project (or
 * the owner's global scope), decrypts the credential server-side, applies a
 * timeout and at most one retry for transient failures, and returns bounded
 * text plus normalized usage. Raw provider bodies never cross this boundary.
 */

const DEFAULT_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 10;
const MAX_TIMEOUT_MS = 120000;
const DEFAULT_MAX_TOKENS = 4096;
const HARD_MAX_TOKENS = 8192;
const DEFAULT_MAX_RETRIES = 1;
const MAX_RESPONSE_BYTES = 512 * 1024;

function envInt(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function makeError(code, message, { retryable = false, status = null } = {}) {
  const error = new Error(message);
  error.code = code;
  error.retryable = retryable;
  if (status !== null) error.status = status;
  return error;
}

function trimBase(base) {
  return String(base || '').trim().replace(/\/+$/, '');
}

function v1Url(base, suffix = '') {
  const trimmed = trimBase(base);
  if (!trimmed) return trimmed;
  try {
    const url = new URL(trimmed);
    let path = url.pathname.replace(/\/+$/, '');
    if (!/\/v1$/.test(path)) path = `${path}/v1`;
    url.pathname = `${path}${suffix}`;
    return url.toString();
  } catch {
    const withV1 = /\/v1$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
    return `${withV1}${suffix}`;
  }
}

function defaultBase(providerType) {
  if (providerType === 'claude' || providerType === 'anthropic') {
    return 'https://api.anthropic.com';
  }
  if (providerType === 'openai') return 'https://api.openai.com';
  return resolveProviderEndpoint({ providerType });
}

function assertSafeBaseUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw makeError('INTAKE_MODEL_UNAVAILABLE', 'The intake model endpoint is not configured');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)
      || parsed.username || parsed.password) {
    throw makeError('INTAKE_MODEL_UNAVAILABLE', 'The intake model endpoint is invalid');
  }
  return parsed;
}

function withOpencodeSession(providerType, headers) {
  if (providerType !== 'opencode' && providerType !== 'opencode-go') return headers;
  return {
    ...headers,
    'x-opencode-session': `ses_${crypto.randomBytes(16).toString('hex')}`,
  };
}

function extractText(body, providerType) {
  if (!body || typeof body !== 'object') return '';
  if (providerType === 'claude' || providerType === 'anthropic') {
    if (typeof body.content === 'string') return body.content;
    if (Array.isArray(body.content)) {
      return body.content
        .map((part) => (typeof part === 'string' ? part : part?.text || ''))
        .join('');
    }
    return '';
  }
  if (providerType === 'ollama' && typeof body.response === 'string') {
    return body.response;
  }
  const content = body.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
  }
  return '';
}

function extractUsage(body, providerType, prompt, content) {
  const raw = body?.usage || {};
  let inputTokens = 0;
  let outputTokens = 0;
  if (providerType === 'claude' || providerType === 'anthropic') {
    inputTokens = Number(body?.usage?.input_tokens || 0);
    outputTokens = Number(body?.usage?.output_tokens || 0);
  } else if (providerType === 'ollama') {
    inputTokens = Number(body?.prompt_eval_count || 0);
    outputTokens = Number(body?.eval_count || 0);
  } else {
    inputTokens = Number(raw.prompt_tokens ?? raw.input_tokens ?? 0);
    outputTokens = Number(raw.completion_tokens ?? raw.output_tokens ?? 0);
  }
  const safeInput = Number.isFinite(inputTokens) && inputTokens >= 0
    ? Math.floor(inputTokens)
    : 0;
  const safeOutput = Number.isFinite(outputTokens) && outputTokens >= 0
    ? Math.floor(outputTokens)
    : 0;
  return {
    inputTokens: safeInput || Math.ceil(String(prompt || '').length / 4),
    outputTokens: safeOutput || Math.ceil(String(content || '').length / 4),
  };
}

async function readBoundedResponseBody(response, maxBytes = MAX_RESPONSE_BYTES) {
  const header = response.headers && typeof response.headers.get === 'function'
    ? response.headers.get('content-length')
    : null;
  const declared = Number(header);
  if (header !== null && Number.isFinite(declared) && declared > maxBytes) {
    try { await response.body?.cancel?.(); } catch { /* ignore */ }
    throw makeError(
      'INTAKE_RESPONSE_TOO_LARGE',
      'Intake provider response exceeded the size limit'
    );
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let text = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw makeError(
            'INTAKE_RESPONSE_TOO_LARGE',
            'Intake provider response exceeded the size limit'
          );
        }
        text += decoder.decode(chunk, { stream: true });
      }
      text += decoder.decode();
      return text;
    } finally {
      try { reader.releaseLock?.(); } catch { /* ignore */ }
    }
  }
  if (typeof response.text === 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw makeError(
        'INTAKE_RESPONSE_TOO_LARGE',
        'Intake provider response exceeded the size limit'
      );
    }
    return text;
  }
  throw makeError(
    'INTAKE_PROVIDER_INVALID_RESPONSE',
    'Intake provider returned an unreadable response'
  );
}

class IntakeModelClient {
  constructor({
    db = pool,
    fetchImpl = null,
    timeoutMs = null,
    maxRetries = null,
  } = {}) {
    this.db = db;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
  }

  get fetch() {
    if (typeof this.fetchImpl === 'function') return this.fetchImpl;
    if (typeof globalThis.fetch === 'function') return globalThis.fetch;
    return null;
  }

  resolvedTimeout() {
    if (this.timeoutMs !== null && this.timeoutMs !== undefined) {
      const parsed = Number(this.timeoutMs);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(parsed)));
      }
    }
    return envInt('INTAKE_MODEL_TIMEOUT_MS', DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  }

  resolvedRetries() {
    if (this.maxRetries !== null && this.maxRetries !== undefined) {
      const parsed = Number(this.maxRetries);
      if (Number.isFinite(parsed)) return Math.min(1, Math.max(0, Math.floor(parsed)));
    }
    return envInt('INTAKE_MAX_RETRIES', DEFAULT_MAX_RETRIES, 0, 1);
  }

  resolvedMaxTokens(maxTokens = null) {
    const requested = Number(maxTokens);
    const modelCap = Number.isFinite(requested) && requested > 0
      ? Math.floor(requested)
      : DEFAULT_MAX_TOKENS;
    const envCap = envInt('INTAKE_MAX_OUTPUT_TOKENS', DEFAULT_MAX_TOKENS, 64, HARD_MAX_TOKENS);
    return Math.min(modelCap, envCap, HARD_MAX_TOKENS);
  }

  async resolve({ projectId, actorId, modelId = null, credentialId = null }) {
    const result = await this.db.query(
      `SELECT pm.id AS model_id, pm.model, pm.max_tokens, pm.roles, pm.effort,
              pc.id AS credential_id, pc.provider_type, pc.api_key_encrypted,
              pc.base_url, pc.project_id, pc.owner_id
       FROM provider_models pm
       JOIN provider_credentials pc ON pc.id = pm.credential_id
       WHERE pc.status = 'active'
         AND pm.status = 'verified'
         AND ($3::bigint IS NULL OR pm.id = $3)
         AND ($4::bigint IS NULL OR pc.id = $4)
         AND (
           pc.project_id = $1
           OR (pc.project_id IS NULL AND pc.owner_id = $2)
         )
         AND ('planner' = ANY(pm.roles) OR 'worker' = ANY(pm.roles))
       ORDER BY (pc.project_id IS NULL) ASC, pc.id ASC, pm.id ASC
       LIMIT 1`,
      [projectId, actorId, modelId, credentialId]
    );
    const row = result.rows?.[0];
    if (!row) {
      throw makeError(
        'INTAKE_MODEL_UNAVAILABLE',
        'No active verified intake model is configured for this project',
        { status: 409 }
      );
    }
    const baseUrl = row.base_url || defaultBase(row.provider_type);
    if (!baseUrl) {
      throw makeError(
        'INTAKE_MODEL_UNAVAILABLE',
        'The configured intake model has no endpoint',
        { status: 409 }
      );
    }
    assertSafeBaseUrl(baseUrl);
    return {
      modelId: Number(row.model_id),
      credentialId: Number(row.credential_id),
      provider: row.provider_type,
      model: row.model,
      baseUrl,
      maxTokens: row.max_tokens == null ? DEFAULT_MAX_TOKENS : Number(row.max_tokens),
      apiKeyEncrypted: row.api_key_encrypted,
    };
  }

  async generate({
    provider,
    baseUrl,
    apiKeyEncrypted,
    model,
    maxTokens = null,
    prompt,
    timeoutMs = null,
    maxRetries = null,
  } = {}) {
    if (!provider || !baseUrl || !model || !apiKeyEncrypted || !prompt) {
      throw makeError('INTAKE_MODEL_UNAVAILABLE', 'Intake model configuration is incomplete');
    }
    const fetchImpl = this.fetch;
    if (!fetchImpl) {
      throw makeError('INTAKE_PROVIDER_UNAVAILABLE', 'The intake model provider is unavailable');
    }
    assertSafeBaseUrl(baseUrl);
    let apiKey;
    try {
      apiKey = decrypt(apiKeyEncrypted);
    } catch {
      throw makeError('INTAKE_PROVIDER_UNAVAILABLE', 'The intake model credential could not be used');
    }
    if (!apiKey) {
      throw makeError('INTAKE_PROVIDER_UNAVAILABLE', 'The intake model credential could not be used');
    }

    const tokenLimit = this.resolvedMaxTokens(maxTokens);
    let url;
    let headers = { 'Content-Type': 'application/json' };
    let payload;
    if (provider === 'claude' || provider === 'anthropic') {
      url = v1Url(baseUrl, '/messages');
      headers = {
        ...headers,
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      };
      payload = {
        model,
        max_tokens: tokenLimit,
        messages: [{ role: 'user', content: prompt }],
      };
    } else if (provider === 'ollama') {
      url = `${trimBase(baseUrl)}/api/generate`;
      payload = {
        model,
        prompt,
        stream: false,
        options: { num_predict: tokenLimit },
      };
    } else {
      url = v1Url(baseUrl, '/chat/completions');
      headers = { ...headers, Authorization: `Bearer ${apiKey}` };
      payload = {
        model,
        max_tokens: tokenLimit,
        temperature: 0,
        messages: [{ role: 'user', content: prompt }],
      };
    }

    const requestedTimeout = timeoutMs === null || timeoutMs === undefined
      ? null
      : Number(timeoutMs);
    const effectiveTimeout = requestedTimeout !== null
      && Number.isFinite(requestedTimeout)
      && requestedTimeout > 0
      ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(requestedTimeout)))
      : this.resolvedTimeout();
    const retries = maxRetries === null || maxRetries === undefined
      ? this.resolvedRetries()
      : Math.min(1, Math.max(0, Math.floor(Number(maxRetries) || 0)));
    const attempts = retries + 1;
    let lastError = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), effectiveTimeout);
      const started = Date.now();
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: withOpencodeSession(provider, headers),
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const text = await readBoundedResponseBody(response);
        if (!response.ok) {
          const error = makeError(
            'INTAKE_PROVIDER_HTTP_ERROR',
            `Intake provider returned HTTP ${response.status}`,
            { retryable: response.status === 429 || response.status >= 500 }
          );
          throw error;
        }
        let body;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          throw makeError(
            'INTAKE_PROVIDER_INVALID_RESPONSE',
            'Intake provider returned an unreadable response'
          );
        }
        const content = extractText(body, provider);
        if (!content || typeof content !== 'string' || !content.trim()) {
          throw makeError(
            'INTAKE_PROVIDER_EMPTY_RESPONSE',
            'Intake provider returned no content'
          );
        }
        const usage = extractUsage(body, provider, prompt, content);
        return {
          text: content,
          provider,
          model,
          usage: {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
          },
          durationMs: Math.max(0, Date.now() - started),
          attempts: attempt,
        };
      } catch (error) {
        const aborted = error?.name === 'AbortError';
        const mapped = aborted
          ? makeError('INTAKE_PROVIDER_TIMEOUT', 'Intake model request timed out', {
            retryable: true,
          })
          : (error?.code ? error : makeError(
            'INTAKE_PROVIDER_UNAVAILABLE',
            'The intake model provider is unavailable',
            { retryable: true }
          ));
        lastError = mapped;
        if (!mapped.retryable || attempt >= attempts) break;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || makeError(
      'INTAKE_PROVIDER_UNAVAILABLE',
      'The intake model provider is unavailable'
    );
  }
}

module.exports = IntakeModelClient;
module.exports.IntakeModelClient = IntakeModelClient;
module.exports.DEFAULT_MAX_TOKENS = DEFAULT_MAX_TOKENS;
module.exports.MAX_RESPONSE_BYTES = MAX_RESPONSE_BYTES;
module.exports._private = { extractText, extractUsage, v1Url, defaultBase, readBoundedResponseBody };
