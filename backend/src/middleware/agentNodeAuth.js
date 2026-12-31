const AgentNodeService = require('../services/AgentNodeService');
const {
  authenticateAgentByApiKey,
  agentAuthFailure,
  rejectRuntimeMismatch,
  enforceRuntimeCredential,
} = require('./auth');
const { auditDenial } = require('./agentRole');

function unauthorized(res, result) {
  const code = result.status === 'expired'
    ? 'TOKEN_EXPIRED'
    : result.status === 'revoked'
      ? 'TOKEN_REVOKED'
      : 'UNAUTHORIZED';
  return res.status(401).json({
    success: false,
    error: { code, message: 'Invalid or expired node credential' },
  });
}

/** Authenticate `X-API-Key: at_…` as a node credential. */
async function agentNodeAuth(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Missing node credential' },
    });
  }
  try {
    const result = await AgentNodeService.authenticateAccessToken(apiKey);
    if (result.status !== 'ok') return unauthorized(res, result);
    req.node = result.node;
    return next();
  } catch {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Invalid node credential' },
    });
  }
}

/**
 * Authenticate a runtime-scoped route with either a per-runtime credential
 * (`rt_…`) or, in legacy compatibility mode, a node credential (`at_…`). When
 * `AGENT_RUNTIME_CREDENTIALS_ENFORCE=true` the node credential is rejected.
 * The runtime credential identifies the runtime directly; `agentRuntimeAuth`
 * rejects mismatched headers/paths.
 */
async function agentRuntimeOrNodeAuth(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Missing runtime or node credential' },
    });
  }
  try {
    const agent = await authenticateAgentByApiKey(apiKey, {
      runtimeId: req.headers['x-agent-runtime'] || null,
      ip: req.ip || null,
      path: req.originalUrl || req.path || null,
    });
    if (!agent || agent._poolLease || agent._tokenKind === 'pool_lease') {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Invalid runtime or node credential' },
      });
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
      return res.status(401).json({ success: false, error: agentAuthFailure(agent) });
    }
    if (await enforceRuntimeCredential(agent, req, res)) return;
    req.agent = agent;
    req.node = agent._nodeRecord || (agent._mock ? agent : null);
    req.runtime = agent._runtime || null;
    return next();
  } catch {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Invalid runtime or node credential' },
    });
  }
}

/** Bind a node-scoped route parameter to the presented credential. */
function bindNode(param = 'id') {
  return async (req, res, next) => {
    if (!req.node || String(req.node.id) !== String(req.params[param])) {
      await auditDenial(req, 'auth.node_binding_denied', {
        metadata: {
          presentedNodeId: req.node ? req.node.id : null,
          requestedNodeId: req.params[param],
        },
      });
      return res.status(404).json({
        success: false,
        error: { code: 'NODE_NOT_FOUND', message: 'Node not found' },
      });
    }
    return next();
  };
}

module.exports = { agentNodeAuth, agentRuntimeOrNodeAuth, bindNode };
