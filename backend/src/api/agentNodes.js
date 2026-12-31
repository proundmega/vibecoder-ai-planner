const express = require('express');
const { pool } = require('../db');
const { decrypt } = require('../utils/crypto');
const AgentNodeService = require('../services/AgentNodeService');
const AgentRuntimeCredentialService = require('../services/AgentRuntimeCredentialService');
const { verifyToken } = require('../middleware/auth');
const { requireAnyPermission } = require('../middleware/permissions');
const { validate } = require('../middleware/validate');
const {
  agentNodeAuth,
  agentRuntimeOrNodeAuth,
  bindNode,
} = require('../middleware/agentNodeAuth');
const { agentRuntimeAuth } = require('../middleware/agentRuntimeAuth');
const {
  loadNode,
  requireNodeOwner,
  requireProjectAdmin,
  requireGrantProjectAdmin,
} = require('../middleware/agentNodeAccess');
const {
  enrollSchema,
  refreshSchema,
  mintSchema,
  grantSchema,
  declareRuntimesSchema,
  heartbeatSchema,
  runtimePatchSchema,
} = require('../validators/agentFleet');
const { requireSecureTransport } = require('./agentEnrollmentGate');
const agentEnrollmentRateLimit = require('../middleware/agentEnrollmentRateLimit');

const router = express.Router();

function errorBody(code, message) {
  return { success: false, error: { code, message } };
}

function fail(res, error) {
  const status = error.status || 500;
  return res
    .status(status)
    .json(errorBody(error.code || 'INTERNAL_SERVER_ERROR', error.message || 'Request failed'));
}

// ---------------------------------------------------------------------------
// Enrollment and credentials (bearer secrets; TLS required outside tests)
// ---------------------------------------------------------------------------

router.post(
  '/agent-nodes/enroll',
  agentEnrollmentRateLimit({ max: 10, windowMs: 60 * 1000, scope: 'node-enroll' }),
  requireSecureTransport,
  validate(enrollSchema), async (req, res, next) => {
  try {
    const data = await AgentNodeService.enroll({
      token: req.body.token,
      name: req.body.name,
      hostname: req.body.hostname || null,
      fingerprint: req.body.fingerprint || null,
      ip: req.ip,
    });
    res.status(201).json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

router.post(
  '/agent-nodes/refresh',
  agentEnrollmentRateLimit({ max: 30, windowMs: 60 * 1000, scope: 'node-refresh' }),
  requireSecureTransport,
  validate(refreshSchema), async (req, res, next) => {
  try {
    const data = await AgentNodeService.refresh({
      token: req.body.refresh_token,
      idempotencyKey: req.body.idempotency_key || null,
      ip: req.ip,
    });
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Admin (JWT) — owner-scoped
// ---------------------------------------------------------------------------

router.get('/agent-nodes', verifyToken, requireAnyPermission('AGENT_READ'), async (req, res, next) => {
  try {
    const nodes = await AgentNodeService.listNodes(req.user);
    res.json({ success: true, data: nodes });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

router.post(
  '/agent-nodes',
  verifyToken,
  requireAnyPermission('AGENT_CREATE'),
  validate(mintSchema),
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.mint({
        ownerId: req.user.userId,
        name: req.body.name,
        ttlSeconds: req.body.ttl_seconds,
        maxUses: req.body.max_uses,
        createdBy: req.user.userId,
        ip: req.ip,
      });
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.get(
  '/agent-nodes/:id',
  verifyToken,
  requireAnyPermission('AGENT_READ'),
  loadNode,
  async (req, res) => {
    res.json({ success: true, data: req.nodeRecord });
  }
);

router.post(
  '/agent-nodes/:id/revoke',
  verifyToken,
  requireAnyPermission('AGENT_REVOKE'),
  loadNode,
  requireNodeOwner,
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.revoke(req.nodeRecord.id, {
        actorId: req.user.userId,
        ip: req.ip,
      });
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.post(
  '/agent-nodes/:id/drain',
  verifyToken,
  requireAnyPermission('AGENT_REVOKE'),
  loadNode,
  requireNodeOwner,
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.drain(req.nodeRecord.id, {
        actorId: req.user.userId,
        ip: req.ip,
      });
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.get(
  '/agent-nodes/:id/grants',
  verifyToken,
  requireAnyPermission('AGENT_READ'),
  loadNode,
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.listGrants(req.nodeRecord.id, req.user);
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.post(
  '/agent-nodes/:id/grants',
  verifyToken,
  requireAnyPermission('AGENT_CREATE'),
  loadNode,
  requireNodeOwner,
  validate(grantSchema),
  requireProjectAdmin('projectId'),
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.createGrant(
        req.nodeRecord.id,
        req.body.projectId,
        req.body.role,
        { actorId: req.user.userId, ip: req.ip }
      );
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.delete(
  '/agent-nodes/:id/grants/:grantId',
  verifyToken,
  requireAnyPermission('AGENT_CREATE'),
  loadNode,
  requireNodeOwner,
  requireGrantProjectAdmin,
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.deleteGrant(
        req.nodeRecord.id,
        req.params.grantId,
        { actorId: req.user.userId, ip: req.ip }
      );
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

// ---------------------------------------------------------------------------
// Node-scoped runtime operations (node credential; :id must match)
// ---------------------------------------------------------------------------

router.get(
  '/agent-nodes/:id/config',
  agentNodeAuth,
  bindNode('id'),
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.config(req.node.id);
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.post(
  '/agent-nodes/:id/runtimes',
  agentNodeAuth,
  bindNode('id'),
  validate(declareRuntimesSchema),
  async (req, res, next) => {
    try {
      const items = Array.isArray(req.body) ? req.body : req.body.runtimes;
      const data = await AgentNodeService.declareRuntimes(req.node, items);
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

/**
 * @openapi
 * /agent-nodes/{id}/runtimes/{runtimeId}/credential:
 *   post:
 *     tags: [Agent Nodes]
 *     summary: Issue or rotate a per-runtime credential (secret returned once)
 *     description: >
 *       Node-credential-only control-plane route. Revokes the previous active
 *       credential for the runtime in the same transaction and returns the new
 *       bearer token once; only its SHA-256 hash and prefix are stored. The
 *       response is no-store and the secret is never logged or audited.
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: runtimeId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       201:
 *         description: Issued runtime credential (plaintext token returned once)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   required: [id, runtime_id, token, token_prefix, expires_at, rotated]
 *                   properties:
 *                     id: { type: integer }
 *                     runtime_id: { type: integer }
 *                     token: { type: string, description: 'One-time secret (`rt_…`); never returned again' }
 *                     token_prefix: { type: string }
 *                     expires_at: { type: string, format: date-time }
 *                     rotated: { type: boolean }
 *       401:
 *         description: Missing/invalid node credential
 *       404:
 *         description: Runtime does not belong to the node
 *       409:
 *         description: Node revoked or runtime stopped
 */
router.post(
  '/agent-nodes/:id/runtimes/:runtimeId/credential',
  agentNodeAuth,
  bindNode('id'),
  async (req, res, next) => {
    try {
      const data = await AgentRuntimeCredentialService.issueForRuntime(
        req.node.id,
        req.params.runtimeId,
        { ip: req.ip }
      );
      res.set('Cache-Control', 'no-store');
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

/**
 * @openapi
 * /agent-nodes/{id}/runtimes/{runtimeId}/credential:
 *   delete:
 *     tags: [Agent Nodes]
 *     summary: Revoke the active per-runtime credential
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: runtimeId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Active credential(s) revoked
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     runtime_id: { type: integer }
 *                     revoked: { type: integer }
 *       401:
 *         description: Missing/invalid node credential
 *       404:
 *         description: Runtime does not belong to the node
 */
router.delete(
  '/agent-nodes/:id/runtimes/:runtimeId/credential',
  agentNodeAuth,
  bindNode('id'),
  async (req, res, next) => {
    try {
      const data = await AgentRuntimeCredentialService.revokeForRuntime(
        req.node.id,
        req.params.runtimeId,
        { ip: req.ip }
      );
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.get(
  '/agent-nodes/:id/runtimes/:runtimeId/provider-config',
  agentRuntimeOrNodeAuth,
  bindNode('id'),
  agentRuntimeAuth({
    runtimeParam: 'runtimeId',
    requireHeaderForNode: false,
    resolveNodeRuntime: false,
  }),
  async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT r.id, r.name, r.role, r.effort, r.node_id, r.status AS runtime_status,
                pc.id AS credential_id, pc.status AS credential_status,
                pm.model, pm.max_tokens, pm.effort AS model_effort, pm.status AS model_status,
                pc.api_key_encrypted, pc.provider_type, pc.base_url
         FROM agent_runtimes r
         JOIN provider_models pm ON pm.id = r.model_id
         JOIN provider_credentials pc ON pc.id = pm.credential_id
         WHERE r.id = $1 AND r.node_id = $2`,
        [req.params.runtimeId, req.node.id]
      );
      const row = result.rows[0];
      if (
        !row ||
        row.runtime_status === 'stopped' ||
        row.runtime_status === 'draining' ||
        row.model_status !== 'verified' ||
        row.credential_status !== 'active'
      ) {
        return res.status(404).json(errorBody('RUNTIME_NOT_FOUND', 'Runtime not found'));
      }
      const runtimeCredential = Boolean(
        req.agent && (req.agent._runtimeCredential
          || req.agent._tokenKind === 'runtime_credential')
      );
      await pool.query(
        `INSERT INTO agent_node_auth_events
           (node_id, event_type, actor_type, actor_id, metadata)
         VALUES ($1, 'provider_config.read', $2, $3, $4::jsonb)`,
        [
          req.node.id,
          runtimeCredential ? 'runtime' : 'node',
          String(runtimeCredential && req.runtime ? req.runtime.id : req.node.id),
          JSON.stringify({
            runtime_id: row.id,
            credential_id: row.credential_id || null,
            auth_kind: runtimeCredential ? 'runtime_credential' : 'node',
          }),
        ]
      );
      res.set('Cache-Control', 'no-store');
      res.json({
        success: true,
        data: {
          runtime_id: row.id,
          role: row.role,
          provider_type: row.provider_type,
          base_url: row.base_url,
          model: row.model,
          max_tokens: row.max_tokens,
          effort: row.effort || row.model_effort,
          api_key: decrypt(row.api_key_encrypted),
        },
      });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

// ---------------------------------------------------------------------------
// Runtime heartbeat and admin patch
// ---------------------------------------------------------------------------

/**
 * @openapi
 * /agent-runtimes/{id}/heartbeat:
 *   post:
 *     tags: [Agent Nodes]
 *     summary: Report runtime heartbeat
 *     description: >
 *       Accepts a per-runtime credential (`rt_…`) or, unless runtime credential
 *       enforcement is enabled, a node credential plus matching
 *       `X-Agent-Runtime`. The credential runtime must match the path id.
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               status: { type: string, enum: [pending, running, draining, stopped] }
 *               currentProjectId: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Heartbeat recorded
 *       400:
 *         description: Missing runtime identity
 *       401:
 *         description: Invalid, expired or revoked credential
 *       403:
 *         description: RUNTIME_MISMATCH or RUNTIME_CREDENTIAL_REQUIRED
 *       404:
 *         description: Runtime not found
 */
router.post(
  '/agent-runtimes/:id/heartbeat',
  agentRuntimeOrNodeAuth,
  agentRuntimeAuth({ runtimeParam: 'id' }),
  validate(heartbeatSchema),
  async (req, res, next) => {
    try {
      const data = await AgentNodeService.heartbeat(req.node, req.runtime.id, {
        status: req.body.status,
        currentProjectId: req.body.currentProjectId,
      });
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.patch(
  '/agent-runtimes/:id',
  verifyToken,
  requireAnyPermission('AGENT_CREATE'),
  validate(runtimePatchSchema),
  async (req, res, next) => {
    try {
      const runtime = await pool.query('SELECT * FROM agent_runtimes WHERE id = $1', [
        req.params.id,
      ]);
      if (runtime.rows.length === 0) {
        return res.status(404).json(errorBody('RUNTIME_NOT_FOUND', 'Runtime not found'));
      }
      const node = await pool.query('SELECT * FROM agent_nodes WHERE id = $1', [
        runtime.rows[0].node_id,
      ]);
      if (
        node.rows.length === 0 ||
        (req.user.role !== 'super_admin' &&
          String(node.rows[0].owner_id) !== String(req.user.userId))
      ) {
        return res.status(404).json(errorBody('RUNTIME_NOT_FOUND', 'Runtime not found'));
      }
      const hasEffort = Object.prototype.hasOwnProperty.call(req.body, 'effort');
      const updated = await pool.query(
        `UPDATE agent_runtimes
         SET effort = CASE WHEN $5 THEN $2 ELSE effort END,
             concurrency = COALESCE($3, concurrency),
             status = COALESCE($4, status),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [req.params.id, req.body.effort, req.body.concurrency, req.body.status, hasEffort]
      );
      if (req.body.status === 'stopped') {
        await AgentRuntimeCredentialService.revokeByRuntimeId(runtime.rows[0].id, {
          nodeId: runtime.rows[0].node_id,
          actorType: 'user',
          actorId: req.user.userId,
          ip: req.ip,
          reason: 'runtime_stopped',
        });
      }
      await pool.query(
        `INSERT INTO agent_node_auth_events
           (node_id, event_type, actor_type, actor_id, metadata)
         VALUES ($1, 'runtime.updated', 'user', $2, $3::jsonb)`,
        [
          runtime.rows[0].node_id,
          String(req.user.userId),
          JSON.stringify({ runtime_id: updated.rows[0].id, effort: req.body.effort ?? null }),
        ]
      );
      res.json({ success: true, data: updated.rows[0] });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
