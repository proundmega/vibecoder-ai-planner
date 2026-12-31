const AgentNodeService = require('../services/AgentNodeService');
const { recordAuthEvent } = require('./agentRole');

async function denyRuntimeMismatch(req, res, { requested, runtime, reason }) {
  await recordAuthEvent({
    nodeId: req.node ? req.node.id : null,
    projectId: runtime ? runtime.current_project_id : null,
    eventType: 'auth.runtime_mismatch',
    actorType: runtime ? 'runtime' : 'node',
    actorId: runtime ? runtime.id : (req.node ? req.node.id : null),
    ip: req.ip || null,
    metadata: {
      requested_runtime_id: requested == null ? null : String(requested),
      credential_runtime_id: runtime ? runtime.id : null,
      reason,
      path: String(req.originalUrl || req.path || '').slice(0, 300),
    },
  });
  return res.status(403).json({
    success: false,
    error: {
      code: 'RUNTIME_MISMATCH',
      message: 'Runtime credential is bound to a different runtime',
    },
  });
}

/**
 * Resolve and bind the runtime for a runtime-scoped route.
 *
 * - A per-runtime credential already carries its runtime; an
 *   `X-Agent-Runtime` header or route runtime parameter may only repeat that
 *   same id, otherwise the request is rejected (`RUNTIME_MISMATCH`).
 * - Legacy node credentials resolve the runtime from `X-Agent-Runtime`
 *   (heartbeat) or, for provider-config, the route parameter; the resolved
 *   runtime must belong to the node credential.
 *
 * Options:
 * - `runtimeParam`: route parameter carrying the runtime id (default `id`).
 * - `requireHeaderForNode`: legacy heartbeat requires `X-Agent-Runtime`
 *   (default true); provider-config allows the path parameter.
 * - `resolveNodeRuntime`: look the runtime up for a legacy node request
 *   (default true); provider-config lets its node-bound query do that.
 */
function agentRuntimeAuth(options = {}) {
  const opts = typeof options === 'object' && options !== null ? options : {};
  const runtimeParam = opts.runtimeParam || 'id';
  const requireHeaderForNode = opts.requireHeaderForNode !== false;
  const resolveNodeRuntime = opts.resolveNodeRuntime !== false;

  return async (req, res, next) => {
    try {
      const header = req.headers['x-agent-runtime'];
      const paramValue = req.params ? req.params[runtimeParam] : undefined;
      const isRuntimeCredential = Boolean(
        req.agent && (req.agent._runtimeCredential
          || req.agent._tokenKind === 'runtime_credential')
      );

      if (isRuntimeCredential) {
        const runtime = req.runtime || (req.agent && req.agent._runtime);
        if (!runtime || runtime.id == null) {
          return res.status(401).json({
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'Invalid runtime credential' },
          });
        }
        if (header != null && header !== '' && String(header) !== String(runtime.id)) {
          return denyRuntimeMismatch(req, res, {
            requested: header,
            runtime,
            reason: 'header_mismatch',
          });
        }
        if (paramValue != null && String(paramValue) !== String(runtime.id)) {
          return denyRuntimeMismatch(req, res, {
            requested: paramValue,
            runtime,
            reason: 'path_mismatch',
          });
        }
        return next();
      }

      if (!req.node && !(req.agent && req.agent._nodeRecord)) {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Node credential is required' },
        });
      }

      if (req.runtime && req.runtime.id != null) {
        if (header != null && header !== '' && String(header) !== String(req.runtime.id)) {
          return denyRuntimeMismatch(req, res, {
            requested: header,
            runtime: req.runtime,
            reason: 'header_mismatch',
          });
        }
        if (paramValue != null && String(paramValue) !== String(req.runtime.id)) {
          return denyRuntimeMismatch(req, res, {
            requested: paramValue,
            runtime: req.runtime,
            reason: 'path_mismatch',
          });
        }
        if (req.agent) {
          req.agent.runtime_id = req.runtime.id;
          req.agent._runtime = req.runtime;
        }
        return next();
      }

      if (paramValue != null && header != null && header !== ''
          && String(paramValue) !== String(header)) {
        return denyRuntimeMismatch(req, res, {
          requested: header,
          runtime: null,
          reason: 'path_mismatch',
        });
      }

      const target = requireHeaderForNode
        ? (header || null)
        : (header || paramValue || null);
      if (!target) {
        return res.status(400).json({
          success: false,
          error: { code: 'RUNTIME_REQUIRED', message: 'Missing X-Agent-Runtime header' },
        });
      }
      if (!resolveNodeRuntime) return next();

      try {
        const runtime = await AgentNodeService.getRuntimeForNode(req.node.id, target);
        if (paramValue != null && String(paramValue) !== String(runtime.id)) {
          return denyRuntimeMismatch(req, res, {
            requested: paramValue,
            runtime,
            reason: 'path_mismatch',
          });
        }
        req.runtime = runtime;
        if (req.agent) {
          req.agent._runtime = runtime;
          req.agent.runtime_id = runtime.id;
          req.agent.project_id = runtime.current_project_id;
        }
        return next();
      } catch (error) {
        if (error.status === 404) {
          return res.status(404).json({
            success: false,
            error: { code: 'RUNTIME_NOT_FOUND', message: 'Runtime not found' },
          });
        }
        return next(error);
      }
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = { agentRuntimeAuth };
