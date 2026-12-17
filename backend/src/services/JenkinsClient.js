const { AppError, ValidationError } = require('../errors/HttpError');
const { assertSafeBaseUrl } = require('../providers/git/GitProvider');
const logger = require('../utils/logger');
const { isValidJobPath } = require('../validators/ci');

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_MAX_LOG_BYTES = 1024 * 1024;

function upstreamError(message, code = 'CI_UPSTREAM_FAILED', details = null, statusCode = 502) {
  const error = new AppError(message, statusCode, code);
  if (details) error.details = details;
  return error;
}

function timeoutMs(value, fallback = DEFAULT_TIMEOUT_MS) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1000 && parsed <= 120000
    ? parsed
    : fallback;
}

function maxBytes(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1024 && parsed <= 10 * 1024 * 1024
    ? parsed
    : fallback;
}

function validateJobPath(jobPath) {
  if (!isValidJobPath(jobPath)) {
    throw new ValidationError('job must be a valid Jenkins job path');
  }
  return jobPath.trim();
}

function jobUrl(baseUrl, jobPath, suffix = '') {
  const segments = validateJobPath(jobPath).split('/');
  const encoded = segments.map(segment => encodeURIComponent(segment))
    .join('/job/');
  return `${baseUrl}/job/${encoded}${suffix}`;
}

function basicAuth(username, apiToken) {
  return `Basic ${Buffer.from(`${username}:${apiToken}`, 'utf8').toString('base64')}`;
}

function parseJson(text, context) {
  if (!text || !text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw upstreamError(`Jenkins returned invalid JSON for ${context}`, 'CI_UPSTREAM_INVALID_RESPONSE');
  }
}

function normalizeStatus(result, building) {
  if (building === true || result == null || result === '') return 'running';
  switch (String(result).toUpperCase()) {
    case 'SUCCESS': return 'success';
    case 'FAILURE': return 'failure';
    case 'UNSTABLE': return 'unstable';
    case 'ABORTED':
    case 'NOT_BUILT': return 'aborted';
    default: return 'failure';
  }
}

async function readTextBounded(response, max, {
  signal = null,
  timeout = DEFAULT_TIMEOUT_MS,
} = {}) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > max) {
    throw upstreamError('Jenkins response exceeded the configured size limit',
      'CI_RESPONSE_TOO_LARGE', { maxBytes: max });
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await raceAbort(
      Promise.resolve().then(() => response.text()),
      signal,
      timeout
    );
    if (Buffer.byteLength(text, 'utf8') > max) {
      throw upstreamError('Jenkins response exceeded the configured size limit',
        'CI_RESPONSE_TOO_LARGE', { maxBytes: max });
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  const cancelOnAbort = () => {
    Promise.resolve(reader.cancel?.()).catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      cancelOnAbort();
      throw timeoutError(timeout);
    }
    signal.addEventListener('abort', cancelOnAbort, { once: true });
  }
  try {
    while (true) {
      const { done, value } = await raceAbort(reader.read(), signal, timeout);
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > max) {
        await reader.cancel().catch(() => {});
        throw upstreamError('Jenkins response exceeded the configured size limit',
          'CI_RESPONSE_TOO_LARGE', { maxBytes: max });
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (signal?.aborted) throw timeoutError(timeout);
    throw error;
  } finally {
    if (signal) signal.removeEventListener('abort', cancelOnAbort);
    try {
      reader.releaseLock?.();
    } catch {
      // The stream may still be settling after an abort; no lock leak matters.
    }
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function timeoutError(timeout) {
  return upstreamError('Jenkins request timed out', 'CI_TIMEOUT', { timeoutMs: timeout });
}

/**
 * Race a promise (body read/text) against the request abort signal so a
 * stalled Jenkins body is bounded even if the underlying stream ignores
 * cancellation.
 */
function raceAbort(promise, signal, timeout) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(timeoutError(timeout));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(timeoutError(timeout));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

function responseCookies(response) {
  const headers = response?.headers;
  if (!headers) return null;
  let rawValues = [];
  if (typeof headers.getSetCookie === 'function') {
    rawValues = headers.getSetCookie();
  } else {
    const combined = headers.get?.('set-cookie');
    if (combined) rawValues = Array.isArray(combined) ? combined : [combined];
  }
  const pairs = [];
  for (const raw of rawValues || []) {
    if (typeof raw !== 'string') continue;
    // Coalesce multiple cookies while tolerating commas in Expires values.
    const parts = raw.split(/,(?=\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+=)/);
    for (const part of parts) {
      const pair = part.split(';')[0].trim();
      if (!pair || !pair.includes('=')) continue;
      pairs.push(pair);
    }
  }
  return pairs.length > 0 ? pairs.join('; ') : null;
}

function applyCrumbHeaders(headers, crumb) {
  delete headers.Cookie;
  delete headers.cookie;
  if (!crumb) return headers;
  headers[crumb.field] = crumb.value;
  if (crumb.cookie) headers.Cookie = crumb.cookie;
  return headers;
}

class JenkinsClient {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || global.fetch;
    this.assertSafeUrl = options.assertSafeUrl || assertSafeBaseUrl;
    this.allowPrivateHosts = options.allowPrivateHosts;
    this.timeoutMs = timeoutMs(options.timeoutMs || process.env.CI_REQUEST_TIMEOUT_MS);
    this.maxResponseBytes = maxBytes(
      options.maxResponseBytes || process.env.CI_MAX_RESPONSE_BYTES,
      DEFAULT_MAX_RESPONSE_BYTES
    );
    this.maxLogBytes = maxBytes(
      options.maxLogBytes || process.env.CI_MAX_LOG_BYTES,
      DEFAULT_MAX_LOG_BYTES
    );
    this.lookup = options.lookup;
    this.log = options.logger || logger;
    this.crumbs = new Map();
  }

  async validateBaseUrl(raw) {
    const allowPrivateHosts = this.allowPrivateHosts === undefined
      ? (process.env.CI_ALLOW_PRIVATE_HOSTS === '1'
        || process.env.ALLOW_PRIVATE_HOSTS === '1')
      : this.allowPrivateHosts === true;
    return this.assertSafeUrl(raw, {
      allowPrivateHosts,
      ...(this.lookup ? { lookup: this.lookup } : {}),
    });
  }

  async request(config, path, {
    method = 'GET',
    headers = {},
    body = null,
    maxBytes = this.maxResponseBytes,
    timeout = this.timeoutMs,
    retryCrumb = false,
    crumbField = null,
  } = {}) {
    if (!this.fetchImpl) {
      throw upstreamError('Jenkins client fetch is unavailable', 'CI_CLIENT_UNAVAILABLE');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      let response;
      try {
        response = await this.fetchImpl(`${config.baseUrl}${path}`, {
          method,
          headers: {
            Accept: 'application/json',
            Authorization: basicAuth(config.username, config.apiToken),
            ...headers,
          },
          body,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) throw timeoutError(timeout);
        throw upstreamError(
          `Jenkins request failed: ${error.message}`,
          'CI_UNAVAILABLE'
        );
      }

      if (response.status >= 300 && response.status < 400) {
        throw upstreamError('Jenkins redirect was refused', 'CI_REDIRECT_BLOCKED');
      }
      if (response.status === 403 && retryCrumb) {
        return await this.requestWithCrumbRetry(config, path, {
          method, headers, body, maxBytes, timeout, crumbField,
        });
      }
      if (!response.ok) {
        const status = response.status;
        const detailCode = status === 401 || status === 403
          ? 'CI_AUTH_FAILED'
          : (status === 404 ? 'CI_JOB_NOT_FOUND' : 'CI_UPSTREAM_FAILED');
        let detailBody = '';
        try {
          detailBody = await readTextBounded(response, 4096, {
            signal: controller.signal,
            timeout,
          });
        } catch {
          if (controller.signal.aborted) throw timeoutError(timeout);
          detailBody = '';
        }
        throw upstreamError(
          `Jenkins request failed (${status})`,
          detailCode,
          { status, ...(detailBody ? { detail: detailBody.slice(0, 200) } : {}) }
        );
      }
      let text;
      try {
        text = await readTextBounded(response, maxBytes, {
          signal: controller.signal,
          timeout,
        });
      } catch (error) {
        if (controller.signal.aborted) throw timeoutError(timeout);
        throw error;
      }
      return { response, text };
    } finally {
      clearTimeout(timer);
    }
  }

  async getCrumb(config, { force = false } = {}) {
    const key = `${config.baseUrl}|${config.username}`;
    if (!force && this.crumbs.has(key)) return this.crumbs.get(key);
    const controller = new AbortController();
    const timeout = this.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      let response;
      try {
        response = await this.fetchImpl(`${config.baseUrl}/crumbIssuer/api/json`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: basicAuth(config.username, config.apiToken),
          },
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) throw timeoutError(timeout);
        throw upstreamError(`Jenkins crumb request failed: ${error.message}`, 'CI_UNAVAILABLE');
      }
      if (response.status === 404) {
        this.crumbs.set(key, null);
        return null;
      }
      if (response.status >= 300 && response.status < 400) {
        throw upstreamError('Jenkins redirect was refused', 'CI_REDIRECT_BLOCKED');
      }
      if (!response.ok) {
        let text = '';
        try {
          text = await readTextBounded(response, 4096, {
            signal: controller.signal,
            timeout,
          });
        } catch {
          if (controller.signal.aborted) throw timeoutError(timeout);
          text = '';
        }
        throw upstreamError(
          `Jenkins crumb request failed (${response.status})`,
          response.status === 401 || response.status === 403 ? 'CI_AUTH_FAILED' : 'CI_UPSTREAM_FAILED',
          { status: response.status, ...(text ? { detail: text.slice(0, 200) } : {}) }
        );
      }
      let bodyText;
      try {
        bodyText = await readTextBounded(response, 4096, {
          signal: controller.signal,
          timeout,
        });
      } catch (error) {
        if (controller.signal.aborted) throw timeoutError(timeout);
        throw error;
      }
      const cookie = responseCookies(response);
      const json = parseJson(bodyText, 'crumb');
      const crumb = json && json.crumbRequestField && json.crumb
        ? {
          field: String(json.crumbRequestField),
          value: String(json.crumb),
          cookie,
        }
        : null;
      this.crumbs.set(key, crumb);
      return crumb;
    } finally {
      clearTimeout(timer);
    }
  }

  async requestWithCrumbRetry(config, path, options) {
    const { crumbField = null, ...rest } = options;
    const headers = { ...(rest.headers || {}) };
    if (crumbField) delete headers[crumbField];
    const crumb = await this.getCrumb(config, { force: true });
    applyCrumbHeaders(headers, crumb);
    return this.request(config, path, {
      ...rest,
      headers,
      retryCrumb: false,
      crumbField: crumb?.field || null,
    });
  }

  async postForm(config, path, params = {}) {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params || {})) {
      if (value === undefined || value === null) continue;
      body.set(key, String(value));
    }
    const crumb = await this.getCrumb(config);
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    applyCrumbHeaders(headers, crumb);
    return this.request(config, path, {
      method: 'POST',
      headers,
      body: body.toString(),
      retryCrumb: true,
      crumbField: crumb?.field || null,
    });
  }

  async testConnection(config, { jobPath = null } = {}) {
    const base = await this.validateBaseUrl(config.baseUrl);
    const normalized = { ...config, baseUrl: base };
    await this.request(normalized, '/api/json');
    if (jobPath) {
      const job = validateJobPath(jobPath);
      await this.request(normalized, `/job/${job.split('/').map(encodeURIComponent).join('/job/')}/api/json`);
    }
    return { ok: true, message: 'Jenkins connection and job access verified' };
  }

  async triggerBuild(config, jobPathValue, parameters = {}) {
    const base = await this.validateBaseUrl(config.baseUrl);
    const job = validateJobPath(jobPathValue);
    const normalized = { ...config, baseUrl: base };
    const urlPath = `/job/${job.split('/').map(encodeURIComponent).join('/job/')}/buildWithParameters`;
    const { response } = await this.postForm(normalized, urlPath, parameters);
    const location = response.headers?.get?.('location')
      || response.headers?.get?.('Location')
      || '';
    const match = location.match(/\/queue\/item\/(\d+)\/?/);
    if (!match) {
      throw upstreamError('Jenkins did not return a queue item location',
        'CI_TRIGGER_FAILED', { location: location || null });
    }
    return {
      queueId: Number(match[1]),
      queueUrl: location.startsWith('http') ? location : `${base}${location}`,
    };
  }

  async getQueueItem(config, queueId) {
    const base = await this.validateBaseUrl(config.baseUrl);
    const normalized = { ...config, baseUrl: base };
    const id = Number(queueId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError('queue id must be a positive integer');
    }
    const { text } = await this.request(normalized, `/queue/item/${id}/api/json`);
    const json = parseJson(text, 'queue item');
    if (json.cancelled === true) {
      return { queueId: id, status: 'aborted', cancelled: true };
    }
    const executable = json.executable || null;
    if (executable && executable.number) {
      return {
        queueId: id,
        status: 'running',
        buildNumber: Number(executable.number),
        buildUrl: executable.url || null,
      };
    }
    return {
      queueId: id,
      status: 'queued',
      why: json.why || null,
      stuck: json.stuck === true,
      blocked: json.blocked === true,
    };
  }

  async getBuild(config, jobPathValue, buildNumber) {
    const base = await this.validateBaseUrl(config.baseUrl);
    const normalized = { ...config, baseUrl: base };
    const job = validateJobPath(jobPathValue);
    const number = Number(buildNumber);
    if (!Number.isInteger(number) || number <= 0) {
      throw new ValidationError('build number must be a positive integer');
    }
    const { text } = await this.request(
      normalized,
      `/job/${job.split('/').map(encodeURIComponent).join('/job/')}/${number}/api/json`
    );
    const json = parseJson(text, 'build');
    return {
      buildNumber: number,
      buildUrl: json.url || null,
      status: normalizeStatus(json.result, json.building),
      startedAt: json.timestamp ? new Date(Number(json.timestamp)) : null,
      durationMs: Number.isFinite(Number(json.duration)) ? Number(json.duration) : null,
    };
  }

  async getConsoleText(config, jobPathValue, buildNumber, { maxBytes = this.maxLogBytes } = {}) {
    const base = await this.validateBaseUrl(config.baseUrl);
    const normalized = { ...config, baseUrl: base };
    const job = validateJobPath(jobPathValue);
    const number = Number(buildNumber);
    if (!Number.isInteger(number) || number <= 0) {
      throw new ValidationError('build number must be a positive integer');
    }
    const { text } = await this.request(
      normalized,
      `/job/${job.split('/').map(encodeURIComponent).join('/job/')}/${number}/consoleText`,
      {
        headers: { Accept: 'text/plain' },
        maxBytes: maxBytes || this.maxLogBytes,
      }
    );
    return text;
  }
}

module.exports = {
  JenkinsClient,
  jobUrl,
  normalizeStatus,
  validateJobPath,
  upstreamError,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_MAX_LOG_BYTES,
};
