const logger = require('../utils/logger');
const { RateLimitError, ValidationError } = require('../errors/HttpError');

/**
 * fg-181 D1: authenticated, bounded Server-Sent Events stream for portfolio
 * attention updates. Every event carries only the curated attention item
 * fields returned by PortfolioService (never prompts, credentials or raw logs).
 */

const DEFAULT_DRAIN_TIMEOUT_MS = 30000;

const ALLOWED_ITEM_KEYS = [
  'id',
  'type',
  'projectId',
  'projectName',
  'ticketId',
  'runId',
  'questionId',
  'approvalId',
  'sampleId',
  'evidence',
  'severity',
  'title',
  'summary',
  'createdAt',
  'link',
  'action',
  'state',
  'stateUpdatedAt',
];

function boundedInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseEnvConfig(env = process.env) {
  return {
    maxPerUser: boundedInt(env.PORTFOLIO_STREAM_MAX_PER_USER, 3, 1, 20),
    maxTotal: boundedInt(env.PORTFOLIO_STREAM_MAX_TOTAL, 200, 1, 2000),
    pollIntervalMs: boundedInt(env.PORTFOLIO_STREAM_POLL_MS, 15000, 1000, 300000),
    heartbeatMs: boundedInt(env.PORTFOLIO_STREAM_HEARTBEAT_MS, 25000, 1000, 120000),
    maxBufferBytes: boundedInt(env.PORTFOLIO_STREAM_MAX_BUFFER_BYTES, 524288, 1024, 1048576),
    maxEventBytes: boundedInt(env.PORTFOLIO_STREAM_MAX_EVENT_BYTES, 262144, 4096, 2097152),
    retryMs: boundedInt(env.PORTFOLIO_STREAM_RETRY_MS, 5000, 500, 60000),
  };
}

function mergeConfig(overrides = {}) {
  const base = parseEnvConfig();
  if (!overrides || typeof overrides !== 'object') return base;
  const config = { ...base };
  if (overrides.maxPerUser !== undefined) {
    config.maxPerUser = boundedInt(overrides.maxPerUser, base.maxPerUser, 1, 20);
  }
  if (overrides.maxTotal !== undefined) {
    config.maxTotal = boundedInt(overrides.maxTotal, base.maxTotal, 1, 2000);
  }
  if (overrides.pollIntervalMs !== undefined) {
    config.pollIntervalMs = boundedInt(overrides.pollIntervalMs, base.pollIntervalMs, 5, 300000);
  }
  if (overrides.heartbeatMs !== undefined) {
    config.heartbeatMs = boundedInt(overrides.heartbeatMs, base.heartbeatMs, 5, 120000);
  }
  if (overrides.maxBufferBytes !== undefined) {
    config.maxBufferBytes = boundedInt(
      overrides.maxBufferBytes, base.maxBufferBytes, 64, 1048576);
  }
  if (overrides.maxEventBytes !== undefined) {
    config.maxEventBytes = boundedInt(
      overrides.maxEventBytes, base.maxEventBytes, 128, 2097152);
  }
  config.drainTimeoutMs = boundedInt(
    overrides.drainTimeoutMs, DEFAULT_DRAIN_TIMEOUT_MS, 10, 120000);
  return config;
}

function sanitizeStreamItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const clean = {};
    if (!item || typeof item !== 'object') return clean;
    for (const key of ALLOWED_ITEM_KEYS) {
      if (item[key] !== undefined) clean[key] = item[key];
    }
    return clean;
  });
}

const activeConnections = new Map();
const userConnections = new Map();
let nextConnectionId = 1;

function activeCount() {
  return activeConnections.size;
}

function userCount(userId) {
  return (userConnections.get(userId) || new Set()).size;
}

function connectionSafeToWrite(connection) {
  if (connection.closed) return false;
  const res = connection.res;
  if (!res || res.writableEnded || res.destroyed) return false;
  if (Number(res.writableLength || 0) > connection.config.maxBufferBytes) return false;
  return true;
}

function attachDrainHandler(connection) {
  const res = connection.res;
  if (connection.drainListener || !res || typeof res.once !== 'function') return;
  const onDrain = () => {
    connection.drainListener = null;
    if (connection.drainTimer) {
      clearTimeout(connection.drainTimer);
      connection.drainTimer = null;
    }
  };
  connection.drainListener = onDrain;
  res.once('drain', onDrain);
  connection.drainTimer = setTimeout(() => {
    connection.drainTimer = null;
    if (!connection.closed) closeConnection(connection);
  }, connection.config.drainTimeoutMs);
  if (connection.drainTimer.unref) connection.drainTimer.unref();
}

function writeRaw(connection, chunk) {
  if (!connectionSafeToWrite(connection)) {
    closeConnection(connection);
    return false;
  }
  const bytes = Buffer.byteLength(chunk, 'utf8');
  if (bytes > connection.config.maxEventBytes) {
    logger.warn('Portfolio attention stream event exceeded size limit; closing connection');
    closeConnection(connection);
    return false;
  }
  try {
    const ok = connection.res.write(chunk);
    // Write returning false is normal backpressure, not a dead connection.
    // Leave the frame buffered, wait for drain, and close only if the client
    // stays backed up past the bounded drain timeout (or over the buffer cap
    // on a later write).
    if (ok === false) attachDrainHandler(connection);
  } catch {
    closeConnection(connection);
    return false;
  }
  return true;
}

function sendEvent(connection, eventName, data) {
  let payload;
  try {
    payload = JSON.stringify(data);
  } catch {
    closeConnection(connection);
    return false;
  }
  const frame = `event: ${eventName}\ndata: ${payload}\n\n`;
  return writeRaw(connection, frame);
}

async function refreshConnection(connection) {
  if (connection.closed || connection.refreshing) return;
  connection.refreshing = true;
  try {
    const result = await connection.loader(connection.user, connection.filters);
    if (connection.closed) return;
    const items = sanitizeStreamItems(result && Array.isArray(result.items) ? result.items : []);
    const fingerprint = JSON.stringify(items);
    if (fingerprint === connection.lastFingerprint) return;
    connection.lastFingerprint = fingerprint;
    connection.errorSent = false;
    sendEvent(connection, 'attention', {
      items,
      generatedAt: new Date().toISOString(),
    });
  } catch {
    if (connection.closed) return;
    if (!connection.errorSent) {
      connection.errorSent = true;
      sendEvent(connection, 'stream_error', { code: 'ATTENTION_REFRESH_FAILED' });
    }
  } finally {
    connection.refreshing = false;
  }
}

function closeConnection(connection) {
  if (!connection || connection.closed) return;
  connection.closed = true;
  if (connection.heartbeatTimer) {
    clearInterval(connection.heartbeatTimer);
    connection.heartbeatTimer = null;
  }
  if (connection.pollTimer) {
    clearInterval(connection.pollTimer);
    connection.pollTimer = null;
  }
  if (connection.drainTimer) {
    clearTimeout(connection.drainTimer);
    connection.drainTimer = null;
  }
  if (connection.drainListener && connection.res
      && typeof connection.res.removeListener === 'function') {
    connection.res.removeListener('drain', connection.drainListener);
    connection.drainListener = null;
  }
  const userSet = userConnections.get(connection.userId);
  if (userSet) {
    userSet.delete(connection);
    if (userSet.size === 0) userConnections.delete(connection.userId);
  }
  activeConnections.delete(connection.id);

  const req = connection.req;
  if (req && typeof req.removeListener === 'function') {
    for (const [event, handler] of connection.reqListeners) {
      req.removeListener(event, handler);
    }
  }
  const res = connection.res;
  if (res && typeof res.removeListener === 'function') {
    for (const [event, handler] of connection.resListeners) {
      res.removeListener(event, handler);
    }
  }
  if (res && !res.writableEnded && !res.destroyed) {
    try {
      if (typeof res.end === 'function') res.end();
    } catch {
      // Connection is already gone.
    }
  }
}

function subscribe({
  user,
  req,
  res,
  initialItems = [],
  filters = {},
  loader,
  options = {},
}) {
  if (!user || user.agent) throw new ValidationError('Human user required');
  const rawId = user.userId ?? user.id;
  const userId = Number(rawId);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new ValidationError('Human user required');
  }
  if (!res || typeof res.write !== 'function') {
    throw new ValidationError('SSE response is required');
  }

  const config = mergeConfig(options);
  if (activeConnections.size >= config.maxTotal) {
    throw new RateLimitError('Too many portfolio streams');
  }
  if (userCount(userId) >= config.maxPerUser) {
    throw new RateLimitError('Too many portfolio streams for this user');
  }

  const connection = {
    id: nextConnectionId,
    userId,
    user,
    req,
    res,
    filters: { ...filters },
    loader: typeof loader === 'function' ? loader : async () => ({ items: [] }),
    config,
    closed: false,
    refreshing: false,
    errorSent: false,
    heartbeatTimer: null,
    pollTimer: null,
    reqListeners: [],
    resListeners: [],
    drainListener: null,
    drainTimer: null,
    lastFingerprint: null,
  };
  nextConnectionId += 1;

  activeConnections.set(connection.id, connection);
  let set = userConnections.get(userId);
  if (!set) {
    set = new Set();
    userConnections.set(userId, set);
  }
  set.add(connection);

  const onClose = () => closeConnection(connection);
  connection.reqListeners.push(['close', onClose], ['aborted', onClose]);
  connection.resListeners.push(['close', onClose], ['error', onClose]);
  for (const [event, handler] of connection.reqListeners) {
    if (req && typeof req.on === 'function') req.on(event, handler);
  }
  for (const [event, handler] of connection.resListeners) {
    if (res && typeof res.on === 'function') res.on(event, handler);
  }

  try {
    if (typeof res.status === 'function') res.status(200);
    if (typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
    }
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
  } catch {
    closeConnection(connection);
    throw new RateLimitError('Could not open portfolio stream');
  }

  writeRaw(connection, `retry: ${config.retryMs}\n\n`);
  const items = sanitizeStreamItems(initialItems);
  connection.lastFingerprint = JSON.stringify(items);
  sendEvent(connection, 'snapshot', {
    items,
    generatedAt: new Date().toISOString(),
  });

  if (!connection.closed) {
    connection.heartbeatTimer = setInterval(() => {
      if (connection.closed) return;
      writeRaw(connection, ': heartbeat\n\n');
    }, config.heartbeatMs);
    connection.pollTimer = setInterval(() => {
      refreshConnection(connection);
    }, config.pollIntervalMs);
    if (connection.heartbeatTimer.unref) connection.heartbeatTimer.unref();
    if (connection.pollTimer.unref) connection.pollTimer.unref();
  }

  return {
    id: connection.id,
    close: () => closeConnection(connection),
    refresh: () => refreshConnection(connection),
    isClosed: () => connection.closed,
  };
}

function resetForTests() {
  for (const connection of [...activeConnections.values()]) {
    closeConnection(connection);
  }
  activeConnections.clear();
  userConnections.clear();
  nextConnectionId = 1;
}

module.exports = {
  parseEnvConfig,
  mergeConfig,
  sanitizeStreamItems,
  subscribe,
  closeConnection,
  refreshConnection,
  resetForTests,
  activeCount,
  userCount,
  getActiveConnectionCount: activeCount,
  getUserConnectionCount: userCount,
};
