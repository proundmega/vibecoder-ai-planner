const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const AgentRuntimeCredentialService = require('../services/AgentRuntimeCredentialService');
const PoolLeaseService = require('../services/PoolLeaseService');
const UserApiTokenService = require('../services/UserApiTokenService');
const { recordAuthEvent } = require('./agentRole');
const { authFailureCounter } = require('../services/AgentEnrollmentMetrics');
const { getSecret } = require('../utils/jwt');
const IpWhitelistService = require('../services/IpWhitelistService');
const {
  getRedis,
  isRedisAvailable,
  set,
  get,
  del,
  evalScript,
} = require('../utils/redis');

const AUTH_LOCKOUT_ATTEMPTS = parseInt(process.env.AUTH_LOCKOUT_ATTEMPTS) || 10;
const AUTH_LOCKOUT_WINDOW_MS = parseInt(process.env.AUTH_LOCKOUT_WINDOW_MS) || 15 * 60 * 1000;

// In-memory fallback stores
const failedAttempts = new Map();
const rateLimits = new Map();

// Lua script for atomic sliding window rate limiting
const RATE_LIMIT_LUA_SCRIPT = `
  redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
  local count = redis.call('ZCARD', KEYS[1])
  if count >= tonumber(ARGV[2]) then
    return {1, count, 0}
  end
  redis.call('ZADD', KEYS[1], ARGV[3], ARGV[3] .. ':' .. math.random())
  redis.call('EXPIRE', KEYS[1], math.ceil(ARGV[4] / 1000) + 1)
  return {0, count + 1, ARGV[4]}
`;

async function checkAccountLockout(ip) {
  // Skip lockout during integration tests
  if (process.env.INTEGRATION_TESTS === '1') return false;
  
  // Try Redis first
  if (isRedisAvailable()) {
    try {
      const data = await getRedis().get(`lockout:${ip}`);
      if (data) {
        const parsed = JSON.parse(data);
        if (parsed.count >= AUTH_LOCKOUT_ATTEMPTS) {
          if (Date.now() < parsed.lockedUntil) {
            return true;
          }
          await del(`lockout:${ip}`);
          return false;
        }
      }
      return false;
    } catch (err) {
      // Fall through to in-memory
    }
  }

  // In-memory fallback
  const attempt = failedAttempts.get(ip);
  if (!attempt) return false;
  if (attempt.count >= AUTH_LOCKOUT_ATTEMPTS) {
    if (Date.now() < attempt.lockedUntil) {
      return true;
    }
    failedAttempts.delete(ip);
    return false;
  }
  return false;
}

async function getLockoutRemainingMs(ip) {
  // Try Redis first
  if (isRedisAvailable()) {
    try {
      const data = await getRedis().get(`lockout:${ip}`);
      if (data) {
        const parsed = JSON.parse(data);
        if (parsed.lockedUntil) {
          const remaining = parsed.lockedUntil - Date.now();
          return remaining > 0 ? remaining : 0;
        }
      }
      return 0;
    } catch (err) {
      // Fall through to in-memory
    }
  }

  // In-memory fallback
  const attempt = failedAttempts.get(ip);
  if (!attempt || !attempt.lockedUntil) return 0;
  const remaining = attempt.lockedUntil - Date.now();
  return remaining > 0 ? remaining : 0;
}

async function recordFailedAttempt(ip) {
  // Try Redis first
  if (isRedisAvailable()) {
    try {
      const existing = await get(`lockout:${ip}`);
      let count = 1;
      let lockedUntil = 0;

      if (existing) {
        const parsed = JSON.parse(existing);
        count = parsed.count + 1;
        lockedUntil = parsed.lockedUntil || 0;
      }

      if (count >= AUTH_LOCKOUT_ATTEMPTS && lockedUntil === 0) {
        lockedUntil = Date.now() + AUTH_LOCKOUT_WINDOW_MS;
      }

      await set(`lockout:${ip}`, JSON.stringify({ count, lockedUntil }), Math.ceil(AUTH_LOCKOUT_WINDOW_MS / 1000));
      return;
    } catch (err) {
      // Fall through to in-memory
    }
  }

  // In-memory fallback
  let attempt = failedAttempts.get(ip);
  if (!attempt) {
    attempt = { count: 0, lockedUntil: 0 };
    failedAttempts.set(ip, attempt);
  }
  attempt.count++;
  if (attempt.count >= AUTH_LOCKOUT_ATTEMPTS) {
    attempt.lockedUntil = Date.now() + AUTH_LOCKOUT_WINDOW_MS;
  }
}

async function clearFailedAttempts(ip) {
  // Try Redis first
  if (isRedisAvailable()) {
    try {
      await del(`lockout:${ip}`);
    } catch (err) {
      // Fall through to in-memory
    }
  }

  // In-memory fallback
  failedAttempts.delete(ip);
}

exports.checkAccountLockout = checkAccountLockout;
exports.getLockoutRemainingMs = getLockoutRemainingMs;
exports.recordFailedAttempt = recordFailedAttempt;
exports.clearFailedAttempts = clearFailedAttempts;

exports.verifyToken = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    
    if (!token) {
      return res.status(401).json({ error: 'Missing authentication token' });
    }

    if (UserApiTokenService.isToken(token)) {
      const auth = await UserApiTokenService.authenticate(token, {
        method: req.method,
      });
      if (auth.status === 'scope_denied') {
        return res.status(403).json({
          success: false,
          error: {
            code: 'INSUFFICIENT_SCOPE',
            message: `API token requires the '${auth.requiredScope}' scope`,
          },
        });
      }
      if (auth.status !== 'ok') {
        return res.status(401).json({ error: 'Invalid authentication token' });
      }
      req.user = auth.user;
      req.apiToken = auth.token;
      return next();
    }

    const decoded = jwt.verify(token, getSecret());
    req.user = decoded;
    next();
  } catch (error) {
    console.error('verifyToken:', error);
    return res.status(401).json({ error: 'Invalid authentication token' });
  }
};

// Token management and other session-only operations must be performed from a
// login JWT, not from a personal API token (a PAT must not mint more PATs).
exports.requireJwtSession = (req, res, next) => {
  if (req.user?.authType === 'pat') {
    return res.status(403).json({
      success: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Personal API tokens cannot manage API tokens',
      },
    });
  }
  return next();
};

exports.requireRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ 
        error: 'Forbidden',
        required: allowedRoles,
        actual: req.user.role
      });
    }
    
    next();
  };
};

exports.requireActiveUser = async (req, res, next) => {
  if (!req.user || !req.user.userId) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Account deactivated' } });
  }
  
  try {
    const result = await pool.query('SELECT is_active FROM users WHERE id = $1', [req.user.userId]);
    if (result.rows.length === 0 || !result.rows[0].is_active) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Account deactivated' } });
    }
    next();
  } catch (err) {
    console.error('requireActiveUser DB error:', err.message);
    return res.status(500).json({ success: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal server error' } });
  }
};

/**
 * A node credential authenticates the host; every node call must name the
 * child runtime it acts for. Rejecting runtime-less node tokens here keeps a
 * host token from falling back to the legacy unscoped agent path.
 */
async function requireNodeRuntime(agent, req, res) {
  if (!agent._node || agent._runtime) return true;
  await recordAuthEvent({
    nodeId: agent._nodeRecord ? agent._nodeRecord.id : null,
    eventType: 'auth.runtime_missing',
    actorType: 'node',
    actorId: agent._nodeRecord ? agent._nodeRecord.id : null,
    ip: req.ip || null,
    metadata: { path: req.originalUrl || req.path || null },
  });
  res.status(400).json({
    success: false,
    error: {
      code: 'RUNTIME_REQUIRED',
      message: 'X-Agent-Runtime header is required for node credentials',
    },
  });
  return false;
}

function agentAuthFailure(agent) {
  if (agent._tokenKind === 'runtime_credential') {
    if (agent._revoked) {
      return {
        code: agent._runtimeCredentialCode || 'RUNTIME_CREDENTIAL_REVOKED',
        message: 'Runtime credential has been revoked',
      };
    }
    return {
      code: agent._runtimeCredentialCode || 'RUNTIME_CREDENTIAL_EXPIRED',
      message: 'Runtime credential expired; rotate the runtime credential',
    };
  }
  if (agent._revoked) {
    return {
      code: 'TOKEN_REVOKED',
      message: 'Node credentials have been revoked',
    };
  }
  return {
    code: 'TOKEN_EXPIRED',
    message: 'Node access token expired; refresh the node credentials',
    expiredAt: agent.api_key_expires_at || undefined,
  };
}

/**
 * fg-177: a runtime credential authenticated as one runtime cannot select
 * another runtime with the shared node header/path.
 */
async function rejectRuntimeMismatch(req, res, agent) {
  const credentialRuntime = agent && agent._runtime ? agent._runtime : null;
  const requested = req.headers ? req.headers['x-agent-runtime'] : null;
  await recordAuthEvent({
    nodeId: agent && agent._nodeRecord ? agent._nodeRecord.id : null,
    projectId: credentialRuntime ? credentialRuntime.current_project_id : null,
    eventType: 'auth.runtime_mismatch',
    actorType: 'runtime',
    actorId: credentialRuntime ? credentialRuntime.id : null,
    ip: req.ip || null,
    metadata: {
      requested_runtime_id: requested == null ? null : String(requested),
      credential_runtime_id: credentialRuntime ? credentialRuntime.id : null,
      path: String(req.originalUrl || req.path || '').slice(0, 300),
    },
  });
  res.status(403).json({
    success: false,
    error: {
      code: 'RUNTIME_MISMATCH',
      message: 'Runtime credential is bound to a different runtime',
    },
  });
  return true;
}

/**
 * fg-177: when enforcement is enabled, runtime-scoped routes reject the shared
 * node credential (and legacy mock agent keys) even when `X-Agent-Runtime` is
 * supplied. Pool lease tokens are already per-lease/runtime bound and stay
 * valid. Returns true when the response was sent.
 */
async function enforceRuntimeCredential(agent, req, res) {
  if (!AgentRuntimeCredentialService.isEnforcementEnabled()) return false;
  if (!agent || agent._poolLease || agent._runtimeCredential) return false;
  if (agent._tokenKind !== 'access' && !agent._mock) return false;
  const node = agent._nodeRecord || (agent._node ? agent : null);
  await recordAuthEvent({
    nodeId: node && node.id ? node.id : (agent.node_id || agent.id || null),
    eventType: 'auth.runtime_credential_required',
    actorType: node ? 'node' : 'agent',
    actorId: agent.node_id || agent.id || null,
    ip: req.ip || null,
    metadata: {
      path: String(req.originalUrl || req.path || '').slice(0, 300),
      method: req.method,
    },
  });
  res.status(403).json({
    success: false,
    error: {
      code: 'RUNTIME_CREDENTIAL_REQUIRED',
      message: 'A per-runtime credential is required for this route',
    },
  });
  return true;
}

exports.rejectRuntimeMismatch = rejectRuntimeMismatch;
exports.enforceRuntimeCredential = enforceRuntimeCredential;

async function authenticateAgentByApiKey(apiKey, {
  mock = true,
  runtimeId = null,
  ip = null,
  path = null,
} = {}) {
  // Mock validation for test keys (unit tests only; never in a deployment).
  if (mock && process.env.NODE_ENV === 'test') {
    if (apiKey === 'agent-key') {
      return {
        id: 7,
        owner_id: 1,
        name: 'Test Agent',
        rateLimitCount: 0,
        _mock: true,
      };
    }
    if (apiKey.startsWith('test-') || apiKey === 'mock-agent-key') {
      return {
        id: 1,
        owner_id: 1,
        name: 'Test Agent',
        rateLimitCount: 0,
        _mock: true,
      };
    }
  }

  // fg-177: backend-issued per-runtime credentials (`rt_…`). The credential
  // authenticates the exact runtime; an explicit header may only repeat it.
  // Routed by prefix so a malformed `rt_` shape is still audited as an
  // invalid runtime credential instead of falling through to node lookup.
  if (AgentRuntimeCredentialService.isRuntimeToken(apiKey)
      || (typeof apiKey === 'string' && apiKey.startsWith('rt_'))) {
    let result;
    try {
      result = await AgentRuntimeCredentialService.authenticate(apiKey, { ip, path });
    } catch {
      result = { status: 'invalid' };
    }
    if (result.status === 'ok') {
      const { runtime, node, credential } = result;
      if (runtimeId != null && String(runtimeId) !== String(runtime.id)) {
        return {
          _tokenKind: 'runtime_credential',
          _runtimeMismatch: true,
          _nodeRecord: node,
          _runtime: runtime,
          _credentialId: credential.id,
        };
      }
      return {
        id: runtime.id,
        owner_id: node.owner_id,
        name: `runtime-${runtime.id}`,
        project_id: runtime.current_project_id,
        node_id: node.id,
        runtime_id: runtime.id,
        _node: true,
        _nodeRecord: node,
        _runtime: runtime,
        _runtimeCredential: true,
        _credentialId: credential.id,
        _tokenKind: 'runtime_credential',
      };
    }
    if (result.status === 'expired') {
      authFailureCounter.inc({ reason: 'expired' });
      return {
        _tokenKind: 'runtime_credential',
        _expired: true,
        _runtimeCredentialCode: result.code || 'RUNTIME_CREDENTIAL_EXPIRED',
      };
    }
    if (result.status === 'revoked') {
      authFailureCounter.inc({ reason: 'revoked' });
      return {
        _tokenKind: 'runtime_credential',
        _revoked: true,
        _runtimeCredentialCode: result.code || 'RUNTIME_CREDENTIAL_REVOKED',
      };
    }
    authFailureCounter.inc({ reason: 'invalid' });
    return null;
  }

  // fg-155: short-lived ephemeral pool lease credentials.
  if (PoolLeaseService.isLeaseToken(apiKey)) {
    const result = await PoolLeaseService.authenticateToken(apiKey);
    if (result.status === 'ok') {
      const { lease, runtime, node } = result;
      if (runtimeId != null && String(runtimeId) !== String(runtime.id)) {
        return null;
      }
      return {
        id: runtime.id,
        owner_id: node.owner_id,
        name: `pool-lease-${lease.id}`,
        project_id: lease.project_id,
        role: 'member',
        node_id: node.id,
        runtime_id: runtime.id,
        _node: true,
        _nodeRecord: node,
        _runtime: runtime,
        _tokenKind: 'pool_lease',
        _poolLease: {
          id: lease.id,
          projectId: Number(lease.project_id),
          ticketId: Number(lease.ticket_id),
          role: lease.role,
          workTaskId: lease.work_task_id || null,
          leaseExpiresAt: lease.lease_expires_at || null,
        },
      };
    }
    if (result.status === 'expired') {
      return {
        _tokenKind: 'pool_lease',
        _expired: true,
        _leaseFailure: true,
        _leaseCode: result.code || 'LEASE_TOKEN_EXPIRED',
        _leaseMessage: 'Pool lease credential or lease has expired',
      };
    }
    if (result.status === 'revoked') {
      return {
        _tokenKind: 'pool_lease',
        _revoked: true,
        _leaseFailure: true,
        _leaseCode: result.code || 'LEASE_TOKEN_REVOKED',
        _leaseMessage: 'Pool lease credential has been revoked',
      };
    }
    if (result.status === 'killed') {
      return {
        _tokenKind: 'pool_lease',
        _leaseDenied: true,
        _leaseStatus: 403,
        _leaseCode: result.code || 'LEASE_POLICY_DENIED',
        _leaseMessage: 'Pool lease is blocked by current project policy',
      };
    }
    return null;
  }

  // Node access tokens use the X-API-Key header.
  if (apiKey.startsWith('at_')) {
    const result = await AgentNodeService.authenticateAccessToken(apiKey);
    if (result.status === 'ok') {
      const node = result.node;
      let runtime = null;
      if (runtimeId) {
        try {
          runtime = await AgentNodeService.getRuntimeForNode(node.id, runtimeId);
        } catch {
          authFailureCounter.inc({ reason: 'invalid' });
          return null;
        }
      }
      return {
        ...node,
        id: runtime ? runtime.id : node.id,
        node_id: node.id,
        runtime_id: runtime ? runtime.id : null,
        project_id: runtime ? runtime.current_project_id : null,
        _node: true,
        _nodeRecord: node,
        _runtime: runtime,
        _tokenKind: 'access',
      };
    }
    if (result.status === 'expired') {
      authFailureCounter.inc({ reason: 'expired' });
      return {
        _tokenKind: 'access',
        _expired: true,
        api_key_expires_at: result.expiresAt || null,
      };
    }
    if (result.status === 'revoked') {
      authFailureCounter.inc({ reason: 'revoked' });
      return { _tokenKind: 'access', _revoked: true };
    }
    authFailureCounter.inc({ reason: 'invalid' });
    return null;
  }

  authFailureCounter.inc({ reason: 'invalid' });
  return null;
}

exports.authenticateAgentByApiKey = authenticateAgentByApiKey;
exports.agentAuthFailure = agentAuthFailure;

exports.agentAuth = async (req, res, next) => {
  try {
    const apiKey = req.headers['x-api-key'];
    
    if (!apiKey) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Missing API key' } });
    }

    const agent = await authenticateAgentByApiKey(apiKey, {
      runtimeId: req.headers['x-agent-runtime'] || null,
      ip: req.ip || null,
      path: req.originalUrl || req.path || null,
    });
    if (!agent) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } });
    }
    if (agent._runtimeMismatch) {
      await rejectRuntimeMismatch(req, res, agent);
      return;
    }

    if (agent._leaseDenied) {
      return res.status(agent._leaseStatus || 403).json({
        success: false,
        error: { code: agent._leaseCode, message: agent._leaseMessage },
      });
    }
    if (agent._expired || agent._revoked) {
      if (agent._leaseFailure) {
        return res.status(401).json({
          success: false,
          error: { code: agent._leaseCode, message: agent._leaseMessage },
        });
      }
      return res.status(401).json({ success: false, error: agentAuthFailure(agent) });
    }

    if (await enforceRuntimeCredential(agent, req, res)) return;
    if (!(await requireNodeRuntime(agent, req, res))) return;

    req.agent = agent;
    if (agent._node) {
      req.node = agent._nodeRecord;
      req.runtime = agent._runtime;
    }
    if (agent._poolLease) {
      req.poolLease = agent._poolLease;
      if (denyTaskLeasePath(req, res, agent._poolLease)) return;
    }
    req.rateLimitCount = req.rateLimitCount || 0;
    next();
  } catch (error) {
    console.error('agentAuth:', error);
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid agent credentials' } });
  }
};

// Combined auth: accepts either JWT token or agent API key

function taskLeasePathAllowed(req, lease) {
  if (!lease || !lease.workTaskId) return true;
  const rawPath = String(req.originalUrl || req.url || '').split('?')[0];
  const base = `/api/v1/tickets/${lease.ticketId}/work`;
  return rawPath === base
    || rawPath.startsWith(`${base}/`)
    || rawPath === '/api/v1/pool/leases/current'
    || rawPath.startsWith('/api/v1/pool/leases/current/')
    || rawPath === '/api/v1/harness/runs'
    || rawPath.startsWith('/api/v1/harness/runs/')
    || rawPath === '/api/v1/harness/events';
}

function denyTaskLeasePath(req, res, lease) {
  if (taskLeasePathAllowed(req, lease)) return false;
  recordAuthEvent({
    nodeId: (req.node && req.node.id) || null,
    projectId: lease.projectId || null,
    eventType: 'auth.task_lease_path_denied',
    actorType: 'runtime',
    actorId: req.runtime ? req.runtime.id : null,
    ip: req.ip || null,
    metadata: {
      path: String(req.originalUrl || req.path || '').slice(0, 300),
      workTaskId: lease.workTaskId,
      ticketId: lease.ticketId,
    },
  }).catch(() => {});
  res.status(403).json({
    success: false,
    error: {
      code: 'TASK_LEASE_SCOPE_DENIED',
      message: 'Task lease credential is restricted to its assigned task/ticket',
    },
  });
  return true;
}

exports.verifyTokenOrAgent = async (req, res, next) => {
  // Try JWT first
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return exports.verifyToken(req, res, next);
  }
  
  // Fall back to agent API key
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Missing authentication token' } });
  }

  try {
    const agent = await authenticateAgentByApiKey(apiKey, {
      runtimeId: req.headers['x-agent-runtime'] || null,
      ip: req.ip || null,
      path: req.originalUrl || req.path || null,
    });
    if (!agent) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } });
    }
    if (agent._runtimeMismatch) {
      await rejectRuntimeMismatch(req, res, agent);
      return;
    }

    if (agent._leaseDenied) {
      return res.status(agent._leaseStatus || 403).json({
        success: false,
        error: { code: agent._leaseCode, message: agent._leaseMessage },
      });
    }
    if (agent._expired || agent._revoked) {
      if (agent._leaseFailure) {
        return res.status(401).json({
          success: false,
          error: { code: agent._leaseCode, message: agent._leaseMessage },
        });
      }
      return res.status(401).json({ success: false, error: agentAuthFailure(agent) });
    }

    if (await enforceRuntimeCredential(agent, req, res)) return;
    if (!(await requireNodeRuntime(agent, req, res))) return;

    req.agent = agent;
    if (agent._node) {
      req.node = agent._nodeRecord;
      req.runtime = agent._runtime;
    }
    if (agent._poolLease) {
      req.poolLease = agent._poolLease;
      if (denyTaskLeasePath(req, res, agent._poolLease)) return;
    }
    req.user = {
      userId: agent.owner_id,
      id: agent.id,
      email: agent.email || 'agent@vibecode.local',
      role: agent.role || 'member',
    };
    // Ensure role always has a value (agents table has no role column)
    if (!req.user.role) {
      req.user.role = 'member';
    }
    next();
  } catch {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid agent credentials' } });
  }
};

// Rate limiting middleware with Redis-backed sliding window. The optional
// keyGenerator selects a non-IP bucket (for example an authenticated user id);
// the default keeps the existing per-IP behavior for the auth routes.
exports.rateLimiter = (maxRequests = 10, timeWindow = 60 * 1000, options = {}) => {
  const retryBody = (retryAfter) => {
    const seconds = retryAfter > 0 ? retryAfter : 1;
    if (options.standardErrorEnvelope === true) {
      return {
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, please try again later.',
          retryAfter: seconds,
        },
      };
    }
    return {
      error: 'Too many requests, please try again later.',
      retryAfter: seconds,
    };
  };
  return async (req, res, next) => {
    // Skip rate limiting during integration tests
    if (process.env.INTEGRATION_TESTS === '1') return next();
    
    // Check IP whitelist unless the caller opts out (for a per-user limit
    // that must also apply on trusted networks).
    if (options.skipIpWhitelist !== true) {
      try {
        const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
        const isWhitelisted = await IpWhitelistService.isWhitelisted(clientIp);
        if (isWhitelisted) {
          return next();
        }
      } catch (error) {
        console.error('IP whitelist check failed:', error.message);
      }
    }
    
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const identity = typeof options.keyGenerator === 'function'
      ? options.keyGenerator(req)
      : null;
    const bucket = identity || clientIp;
    const key = `ratelimit:${bucket}`;
    
    // Try Redis sliding window first
    if (isRedisAvailable()) {
      try {
        const now = Date.now();
        const windowStart = now - timeWindow; // Prune entries outside the window
        
        const result = await evalScript(
          RATE_LIMIT_LUA_SCRIPT,
          [key],
          [String(windowStart), String(maxRequests), String(now), String(timeWindow)]
        );
        
        if (result) {
          const [limited, count, _ttl] = result;
          const resetTimestamp = Math.ceil((now + timeWindow) / 1000);
          const retryAfter = Math.ceil((now + timeWindow - now) / 1000);
          
          res.set({
            'X-RateLimit-Limit': String(maxRequests),
            'X-RateLimit-Remaining': String(Math.max(0, maxRequests - count)),
            'X-RateLimit-Reset': String(resetTimestamp),
          });
          
          if (limited === 1) {
            res.set('Retry-After', String(retryAfter > 0 ? retryAfter : 1));
            return res.status(429).json(retryBody(retryAfter));
          }
          
          req.rateLimits = { [bucket]: { count, resetAt: now + timeWindow } };
          return next();
        }
      } catch (err) {
        // Fall through to in-memory
      }
    }
    
    // In-memory fallback
    let requests = rateLimits.get(bucket);
    
    if (!requests) {
      requests = { count: 1, resetAt: Date.now() + timeWindow };
      rateLimits.set(bucket, requests);
    } else if (Date.now() > requests.resetAt) {
      requests = { count: 1, resetAt: Date.now() + timeWindow };
      rateLimits.set(bucket, requests);
    } else {
      requests.count++;
    }

    const resetTimestamp = Math.ceil(requests.resetAt / 1000);
    const retryAfter = Math.ceil((requests.resetAt - Date.now()) / 1000);

    res.set({
      'X-RateLimit-Limit': String(maxRequests),
      'X-RateLimit-Remaining': String(Math.max(0, maxRequests - requests.count)),
      'X-RateLimit-Reset': String(resetTimestamp),
    });

    if (requests.count > maxRequests) {
      res.set('Retry-After', String(retryAfter > 0 ? retryAfter : 1));
      return res.status(429).json(retryBody(retryAfter));
    }

    req.rateLimits = { [bucket]: requests };
    next();
  };
};

// Agent action tracking with cost
exports.trackAgentAction = (req, res, next) => {
  req.isAgentAction = true;
  req.agentActionData = {
    action_type: req.method,
    table_name: req.tableName || 'unknown',
    record_id: req.recordId,
    ai_id: req.agent?.name,
    cost_incurred: 0.05
  };
  next();
};
