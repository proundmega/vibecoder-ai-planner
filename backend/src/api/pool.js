const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { verifyToken } = require('../middleware/auth');
const { leaseAuth } = require('../middleware/leaseAuth');
const { decrypt } = require('../utils/crypto');
const PoolLeaseService = require('../services/PoolLeaseService');
const PoolSchedulerService = require('../services/PoolSchedulerService');
const ProjectAccessService = require('../services/ProjectAccessService');
const { loadPoolConfig } = require('../services/PoolConfig');

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function errorBody(code, message) {
  return { success: false, error: { code, message } };
}

function operatorUserId(req) {
  if (!req.user || req.user.agent) return null;
  const value = Number(req.user.userId ?? req.user.id);
  return Number.isInteger(value) && value > 0 ? value : null;
}

async function requireOperatorProject(req, res, projectId) {
  const userId = operatorUserId(req);
  if (!userId) {
    res.status(403).json(errorBody('FORBIDDEN', 'Human operator required'));
    return false;
  }
  if (req.user.role !== 'super_admin') {
    await ProjectAccessService.assertProjectMember(
      userId,
      projectId,
      { role: req.user.role }
    );
  }
  return true;
}

function parseOptionalProjectId(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return undefined;
  return parsed;
}

/**
 * @openapi
 * /pool/leases/current:
 *   get:
 *     tags: [Pool]
 *     summary: Lease-scoped bootstrap context for the ephemeral pool worker
 *     security:
 *       - ApiKeyAuth: []
 *     responses:
 *       200:
 *         description: The single project/ticket/role bound to the presented lease token
 *       401:
 *         description: Missing, invalid, expired or revoked lease token
 *       403:
 *         description: Lease blocked by current project policy
 */
router.get('/leases/current', leaseAuth, (req, res) => {
  const lease = req.poolLease;
  const runtime = req.poolLeaseRuntime;
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    data: {
      leaseId: lease.id,
      projectId: Number(lease.project_id),
      ticketId: Number(lease.ticket_id),
      role: lease.role,
      workTaskId: lease.work_task_id || null,
      modelId: lease.model_id != null ? Number(lease.model_id) : null,
      provider: lease.provider || null,
      model: lease.model || null,
      runtimeId: runtime.id,
      nodeId: runtime.node_id,
      expiresAt: lease.token_expires_at || null,
    },
  });
});

/**
 * @openapi
 * /pool/leases/current/heartbeat:
 *   post:
 *     tags: [Pool]
 *     summary: Extend the ephemeral pool lease heartbeat/expiry
 *     security:
 *       - ApiKeyAuth: []
 *     responses:
 *       200:
 *         description: Lease heartbeat recorded
 *       401:
 *         description: Lease token is no longer active
 */
router.post('/leases/current/heartbeat', leaseAuth, async (req, res, next) => {
  try {
    const config = loadPoolConfig();
    const updated = await PoolLeaseService.heartbeat({
      leaseId: req.poolLease.id,
      ttlSeconds: config.leaseTtlSeconds,
      maxLifetimeSeconds: config.maxLeaseLifetimeSeconds,
    });
    if (!updated) {
      return res.status(401).json(errorBody(
        'LEASE_TOKEN_REVOKED',
        'Pool lease is no longer active'
      ));
    }
    res.json({
      success: true,
      data: {
        leaseId: updated.id,
        state: updated.state,
        heartbeatAt: updated.heartbeat_at,
        leaseExpiresAt: updated.lease_expires_at,
        tokenExpiresAt: updated.token_expires_at,
      },
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * @openapi
 * /pool/leases/current/result:
 *   post:
 *     tags: [Pool]
 *     summary: Report the single-ticket pool worker terminal result
 *     security:
 *       - ApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               state: { type: string, enum: [succeeded, failed] }
 *               errorCode: { type: string, maxLength: 64, nullable: true }
 *     responses:
 *       200:
 *         description: Result recorded; lease enters cleanup and the token is revoked
 *       400:
 *         description: Invalid result payload
 *       409:
 *         description: Lease is no longer active
 */
router.post('/leases/current/result', leaseAuth, async (req, res, next) => {
  try {
    const state = req.body && req.body.state !== undefined ? req.body.state : 'succeeded';
    const errorCode = req.body && req.body.errorCode !== undefined
      ? req.body.errorCode
      : null;
    if (!['succeeded', 'failed'].includes(state)) {
      return res.status(400).json(errorBody(
        'VALIDATION_ERROR',
        "state must be 'succeeded' or 'failed'"
      ));
    }
    if (errorCode != null && (typeof errorCode !== 'string' || errorCode.length > 64)) {
      return res.status(400).json(errorBody(
        'VALIDATION_ERROR',
        'errorCode must be a string of at most 64 characters'
      ));
    }
    const lease = await PoolLeaseService.reportResult({
      leaseId: req.poolLease.id,
      state,
      errorCode,
    });
    res.json({
      success: true,
      data: {
        leaseId: lease.id,
        state: lease.state,
        projectId: Number(lease.project_id),
        ticketId: Number(lease.ticket_id),
        errorCode: lease.error_code || null,
      },
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * @openapi
 * /pool/leases/current/provider-config:
 *   get:
 *     tags: [Pool]
 *     summary: Decrypted provider config for the lease's ephemeral runtime
 *     security:
 *       - ApiKeyAuth: []
 *     responses:
 *       200:
 *         description: Per-run provider config (no-store)
 *       401:
 *         description: Lease token is inactive
 *       404:
 *         description: Runtime/provider config is unavailable
 */
router.get('/leases/current/provider-config', leaseAuth, async (req, res, next) => {
  try {
    const runtime = req.poolLeaseRuntime;
    const lease = req.poolLease;
    const result = await pool.query(
      `SELECT r.id, r.name, r.role, r.effort, r.node_id, r.current_project_id,
              r.status AS runtime_status,
              pc.id AS credential_id, pc.status AS credential_status,
              pm.model, pm.max_tokens, pm.effort AS model_effort, pm.status AS model_status,
              pc.api_key_encrypted, pc.provider_type, pc.base_url
         FROM agent_runtimes r
         JOIN provider_models pm ON pm.id = r.model_id
         JOIN provider_credentials pc ON pc.id = pm.credential_id
        WHERE r.id = $1 AND r.node_id = $2`,
      [runtime.id, runtime.node_id]
    );
    const row = result.rows[0];
    if (!row
        || row.runtime_status === 'stopped'
        || row.runtime_status === 'draining'
        || String(row.current_project_id) !== String(lease.project_id)
        || row.model_status !== 'verified'
        || row.credential_status !== 'active') {
      return res.status(404).json(errorBody('RUNTIME_NOT_FOUND', 'Runtime not found'));
    }
    await pool.query(
      `INSERT INTO agent_node_auth_events
         (node_id, project_id, event_type, actor_type, actor_id, metadata)
       VALUES ($1, $2, 'provider_config.read', 'node', $3, $4::jsonb)`,
      [
        runtime.node_id,
        lease.project_id,
        String(runtime.node_id),
        JSON.stringify({
          runtime_id: row.id,
          lease_id: lease.id,
          credential_id: row.credential_id || null,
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
    return next(error);
  }
});

/**
 * @openapi
 * /pool/status:
 *   get:
 *     tags: [Pool]
 *     summary: Pool scheduler status and bounded recent lease inventory
 *     parameters:
 *       - in: query
 *         name: projectId
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200 }
 *     responses:
 *       200:
 *         description: Redacted pool scheduler configuration, state counts and leases
 *       403:
 *         description: Project membership or platform admin required
 */
router.get('/status', verifyToken, async (req, res, next) => {
  try {
    const projectId = parseOptionalProjectId(req.query.projectId);
    if (projectId === undefined) {
      return res.status(400).json(errorBody('VALIDATION_ERROR', 'projectId is invalid'));
    }
    if (projectId == null) {
      const userId = operatorUserId(req);
      if (!userId || req.user.role !== 'super_admin') {
        return res.status(403).json(errorBody(
          'FORBIDDEN',
          'super_admin is required to list pool leases across projects'
        ));
      }
    } else if (!(await requireOperatorProject(req, res, projectId))) {
      return;
    }
    const data = await PoolSchedulerService.getStatus({
      projectId,
      limit: req.query.limit,
    });
    res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
});

/**
 * @openapi
 * /pool/leases/{leaseId}/events:
 *   get:
 *     tags: [Pool]
 *     summary: Redacted audit events for one pool lease
 *     parameters:
 *       - in: path
 *         name: leaseId
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 500 }
 *     responses:
 *       200:
 *         description: Append-only lease lifecycle/audit events without secrets
 *       400:
 *         description: Invalid lease id
 *       404:
 *         description: Lease not found
 *       403:
 *         description: Project membership or platform admin required
 */
router.get('/leases/:leaseId/events', verifyToken, async (req, res, next) => {
  try {
    if (!UUID_PATTERN.test(String(req.params.leaseId))) {
      return res.status(400).json(errorBody('VALIDATION_ERROR', 'leaseId must be a UUID'));
    }
    const lease = await PoolLeaseService.getLease(req.params.leaseId);
    if (!(await requireOperatorProject(req, res, lease.project_id))) return;
    const events = await PoolSchedulerService.listLeaseEvents(lease.id, {
      limit: req.query.limit,
    });
    res.json({
      success: true,
      data: {
        lease: {
          id: lease.id,
          projectId: Number(lease.project_id),
          ticketId: Number(lease.ticket_id),
          state: lease.state,
          errorCode: lease.error_code || null,
        },
        events,
      },
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
