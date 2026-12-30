const { pool } = require('../db');
const logger = require('../utils/logger');

/**
 * Runtime role/grant enforcement for node-authenticated requests.
 *
 * A node credential authenticates the host; the `X-Agent-Runtime` header
 * selects the child. Every node call is checked here against the runtime's
 * server-side role, status and `(node, project, role)` grant, so a runtime
 * cannot escalate with an environment variable or header.
 *
 * Legacy agent-key requests (no `_node`) pass through unchanged until the
 * joint clean cut removes them.
 */
const REVIEW_EVENT_TYPES = new Set(['review.result', 'fix.requested']);
const NUMERIC_ID = /^\d+$/;
const UUIDISH = /^[0-9a-fA-F-]{1,64}$/;

function isNodeRequest(req) {
  return Boolean(req.agent && (req.agent._node || req.agent._poolLease));
}

function leaseOf(req) {
  if (req.agent && req.agent._poolLease) return req.agent._poolLease;
  return req.poolLease || null;
}

function leaseTaskId(req) {
  const lease = leaseOf(req);
  if (!lease) return null;
  return lease.workTaskId || lease.work_task_id || null;
}

function leaseTaskAllowed(req, taskId) {
  const task = leaseTaskId(req);
  if (!task) return true;
  return taskId != null && String(taskId) === String(task);
}

function leaseTicketAllowed(req, ticketId) {
  const lease = leaseOf(req);
  if (!lease) return true;
  return ticketId != null && String(ticketId) === String(lease.ticketId);
}

/**
 * Record an authorization denial without letting an audit failure change the
 * response. Node/runtime identity is retained when available.
 */
async function recordAuthEvent({
  nodeId = null,
  projectId = null,
  eventType,
  actorType = 'system',
  actorId = null,
  ip = null,
  metadata = {},
}) {
  try {
    await pool.query(
      `INSERT INTO agent_node_auth_events
         (node_id, project_id, event_type, actor_type, actor_id, ip_address, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        nodeId == null ? null : nodeId,
        projectId == null ? null : projectId,
        eventType,
        actorType,
        actorId == null ? null : String(actorId),
        ip || null,
        JSON.stringify(metadata),
      ]
    );
  } catch (error) {
    // Authorization already failed closed; auditing is best effort.
    logger.warn(`Authorization audit failed: ${error.message}`);
  }
}

async function auditDenial(req, eventType, { projectId = null, metadata = {} } = {}) {
  const nodeId = (req.node && req.node.id) || (req.nodeRecord && req.nodeRecord.id) || null;
  const actorId = (req.runtime && req.runtime.id)
    ?? (req.agent && req.agent.id)
    ?? (req.user && req.user.userId)
    ?? nodeId
    ?? null;
  return recordAuthEvent({
    nodeId,
    projectId,
    eventType,
    actorType: req.runtime ? 'runtime' : (req.user ? 'user' : (nodeId ? 'node' : 'agent')),
    actorId,
    ip: req.ip || null,
    metadata,
  });
}

function deny(res, status, code, message) {
  return res.status(status).json({ success: false, error: { code, message } });
}

/**
 * Validate a node request's runtime, optional status allowlist and optional
 * role allowlist. Returns true when the caller may continue.
 */
async function checkRuntime(req, res, { roles = null, statuses = null } = {}) {
  if (!isNodeRequest(req)) return true;

  if (!req.runtime) {
    // auth.js rejects runtime-less node tokens earlier and audits them.
    deny(res, 400, 'RUNTIME_REQUIRED', 'Missing X-Agent-Runtime header');
    return false;
  }
  if (statuses && !statuses.includes(req.runtime.status)) {
    await auditDenial(req, 'auth.runtime_inactive', {
      metadata: {
        status: req.runtime.status,
        path: req.originalUrl || req.path || null,
      },
    });
    deny(res, 403, 'RUNTIME_INACTIVE', 'Runtime is not running');
    return false;
  }
  if (roles && !roles.includes(req.runtime.role)) {
    await auditDenial(req, 'auth.role_denied', {
      metadata: {
        role: req.runtime.role,
        allowed: roles,
        path: req.originalUrl || req.path || null,
      },
    });
    deny(res, 403, 'FORBIDDEN', 'Runtime role cannot perform this action');
    return false;
  }
  return true;
}

async function hasGrant(nodeId, projectId, role) {
  const result = await pool.query(
    `SELECT 1 FROM agent_node_grants
     WHERE node_id = $1 AND project_id = $2 AND role = $3 AND revoked_at IS NULL`,
    [nodeId, projectId, role]
  );
  return result.rows.length > 0;
}

function validId(res, value, field, pattern) {
  if (pattern.test(String(value))) return true;
  deny(res, 400, 'VALIDATION_ERROR', `${field} is invalid`);
  return false;
}

function projectIdFromBody(body = {}) {
  if (body.projectId != null) return body.projectId;
  if (body.project_id != null) return body.project_id;
  return null;
}

/**
 * Require a runtime header, with an optional list of allowed statuses.
 * Called without arguments it only enforces that a runtime was presented.
 */
function requireRuntime(...statuses) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, {
      statuses: statuses.length ? statuses : null,
    }))) return;
    return next();
  };
}

/** Require one of `roles` for node requests; legacy agent keys pass. */
function requireRole(...roles) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, { roles }))) return;
    return next();
  };
}

/**
 * Require a runtime role plus an active grant for the ticket's project.
 * Resolves `:ticketId` from the route.
 */
function requireTicketGrant(...roles) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, { roles }))) return;
    if (!isNodeRequest(req)) return next();
    if (!validId(res, req.params.ticketId, 'ticketId', NUMERIC_ID)) return;

    try {
      if (!leaseTicketAllowed(req, req.params.ticketId)) {
        await auditDenial(req, 'auth.lease_ticket_denied', {
          metadata: { resource: 'ticket', ticketId: req.params.ticketId },
        });
        return deny(res, 403, 'FORBIDDEN', 'Lease is not authorized for this ticket');
      }
      const ticket = await pool.query(
        'SELECT project_id FROM tickets WHERE id = $1',
        [req.params.ticketId]
      );
      if (ticket.rows.length === 0) {
        return deny(res, 404, 'NOT_FOUND', 'Ticket not found');
      }
      const projectId = ticket.rows[0].project_id;
      if (!(await hasGrant(req.node.id, projectId, req.runtime.role))) {
        await auditDenial(req, 'auth.grant_denied', {
          projectId,
          metadata: {
            role: req.runtime.role,
            resource: 'ticket',
            ticketId: req.params.ticketId,
          },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'No active grant for this project/role');
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Require a runtime role plus an active grant on `?projectId=` (or a body
 * project). Used by project-scoped agent queues that are not ticket-bound.
 */
function requireQueryProjectGrant(...roles) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, { roles }))) return;
    if (!isNodeRequest(req)) return next();
    const projectId = req.query.projectId ?? req.body?.projectId;
    if (!validId(res, projectId, 'projectId', NUMERIC_ID)) return;
    if (!(await hasGrant(req.node.id, projectId, req.runtime.role))) {
      await auditDenial(req, 'auth.grant_denied', {
        projectId,
        metadata: { role: req.runtime.role, resource: 'project' },
      });
      return deny(res, 403, 'GRANT_REQUIRED', 'No active grant for this project/role');
    }
    return next();
  };
}

/**
 * Require a runtime role plus an active grant on the project named by the
 * request body, a referenced ticket, or a referenced harness run.
 */
function requireBodyGrant(...roles) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, { roles }))) return;
    if (!isNodeRequest(req)) return next();

    try {
      const body = req.body || {};
      let projectId = projectIdFromBody(body);
      if (projectId != null && !validId(res, projectId, 'projectId', NUMERIC_ID)) return;
      if (projectId == null && body.ticketId != null) {
        if (!validId(res, body.ticketId, 'ticketId', NUMERIC_ID)) return;
        if (!leaseTicketAllowed(req, body.ticketId)) {
          await auditDenial(req, 'auth.lease_ticket_denied', {
            metadata: { resource: 'body-ticket', ticketId: body.ticketId },
          });
          return deny(res, 403, 'FORBIDDEN', 'Lease is not authorized for this ticket');
        }
        const ticket = await pool.query(
          'SELECT project_id FROM tickets WHERE id = $1',
          [body.ticketId]
        );
        if (ticket.rows.length === 0) {
          return deny(res, 404, 'NOT_FOUND', 'Ticket not found');
        }
        projectId = ticket.rows[0].project_id;
      }
      if (projectId == null && body.runId != null) {
        if (!validId(res, body.runId, 'runId', UUIDISH)) return;
        const run = await pool.query(
          'SELECT project_id, ticket_id, work_task_id FROM harness_runs WHERE id = $1',
          [body.runId]
        );
        if (run.rows.length === 0) {
          return deny(res, 404, 'NOT_FOUND', 'Harness run not found');
        }
        if (!leaseTicketAllowed(req, run.rows[0].ticket_id)) {
          await auditDenial(req, 'auth.lease_ticket_denied', {
            metadata: { resource: 'body-run', runId: body.runId },
          });
          return deny(res, 403, 'FORBIDDEN', 'Lease is not authorized for this ticket');
        }
        if (!leaseTaskAllowed(req, run.rows[0].work_task_id)) {
          await auditDenial(req, 'auth.task_lease_denied', {
            metadata: { resource: 'body-run', runId: body.runId },
          });
          return deny(res, 403, 'FORBIDDEN', 'Task lease is not authorized for this run');
        }
        projectId = run.rows[0].project_id;
      }

      if (leaseTaskId(req) && body.workTaskId != null
          && !leaseTaskAllowed(req, body.workTaskId)) {
        await auditDenial(req, 'auth.task_lease_denied', {
          metadata: { resource: 'body-task', workTaskId: body.workTaskId },
        });
        return deny(res, 403, 'FORBIDDEN', 'Task lease is not authorized for another task');
      }
      if (projectId == null) {
        await auditDenial(req, 'auth.grant_denied', {
          metadata: { role: req.runtime.role, resource: 'body', reason: 'project_required' },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'Project is required for this action');
      }
      if (!(await hasGrant(req.node.id, projectId, req.runtime.role))) {
        await auditDenial(req, 'auth.grant_denied', {
          projectId,
          metadata: { role: req.runtime.role, resource: 'body' },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'No active grant for this project/role');
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Require a runtime role plus an active grant on the project of the QA
 * verification named by `:qaId`.
 */
function requireQaGrant(...roles) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, { roles }))) return;
    if (!isNodeRequest(req)) return next();
    if (!validId(res, req.params.qaId, 'qaId', UUIDISH)) return;

    try {
      const result = await pool.query(
        'SELECT project_id, ticket_id FROM qa_verifications WHERE id = $1',
        [req.params.qaId]
      );
      const job = result.rows[0];
      if (!job) {
        return deny(res, 404, 'NOT_FOUND', 'QA verification not found');
      }
      if (!leaseTicketAllowed(req, job.ticket_id)) {
        await auditDenial(req, 'auth.lease_ticket_denied', {
          metadata: { resource: 'qa', qaId: req.params.qaId },
        });
        return deny(res, 403, 'FORBIDDEN', 'Lease is not authorized for this ticket');
      }
      if (!(await hasGrant(req.node.id, job.project_id, req.runtime.role))) {
        await auditDenial(req, 'auth.grant_denied', {
          projectId: job.project_id,
          metadata: {
            role: req.runtime.role,
            resource: 'qa',
            qaId: req.params.qaId,
          },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'No active grant for this project/role');
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Require a runtime role plus an active grant on the project of the harness
 * run named by `:runId`.
 */
function requireRunGrant(...roles) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, { roles }))) return;
    if (!isNodeRequest(req)) return next();
    if (!validId(res, req.params.runId, 'runId', UUIDISH)) return;

    try {
      const run = await pool.query(
        'SELECT project_id, ticket_id, work_task_id FROM harness_runs WHERE id = $1',
        [req.params.runId]
      );
      if (run.rows.length === 0) {
        return deny(res, 404, 'NOT_FOUND', 'Harness run not found');
      }
      if (!leaseTicketAllowed(req, run.rows[0].ticket_id)) {
        await auditDenial(req, 'auth.lease_ticket_denied', {
          metadata: { resource: 'run', runId: req.params.runId },
        });
        return deny(res, 403, 'FORBIDDEN', 'Lease is not authorized for this ticket');
      }
      if (!leaseTaskAllowed(req, run.rows[0].work_task_id)) {
        await auditDenial(req, 'auth.task_lease_denied', {
          metadata: { resource: 'run', runId: req.params.runId },
        });
        return deny(res, 403, 'FORBIDDEN', 'Task lease is not authorized for this run');
      }
      const projectId = run.rows[0].project_id;
      if (projectId == null) {
        await auditDenial(req, 'auth.grant_denied', {
          metadata: { role: req.runtime.role, resource: 'run', reason: 'project_missing' },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'Run project is not available');
      }
      if (!(await hasGrant(req.node.id, projectId, req.runtime.role))) {
        await auditDenial(req, 'auth.grant_denied', {
          projectId,
          metadata: { role: req.runtime.role, resource: 'run', runId: req.params.runId },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'No active grant for this project/role');
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Require a runtime role plus an active grant on the route's project param.
 */
function requireProjectGrant(...roles) {
  return async (req, res, next) => {
    if (!(await checkRuntime(req, res, { roles }))) return;
    if (!isNodeRequest(req)) return next();

    try {
      const projectId = req.params.projectId ?? req.params.id;
      if (projectId == null) {
        await auditDenial(req, 'auth.grant_denied', {
          metadata: { role: req.runtime.role, resource: 'project', reason: 'project_required' },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'Project is required for this action');
      }
      if (!validId(res, projectId, 'projectId', NUMERIC_ID)) return;
      if (!(await hasGrant(req.node.id, projectId, req.runtime.role))) {
        await auditDenial(req, 'auth.grant_denied', {
          projectId,
          metadata: { role: req.runtime.role, resource: 'project' },
        });
        return deny(res, 403, 'GRANT_REQUIRED', 'No active grant for this project/role');
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Review findings (`review.result`, `fix.requested`) are a reviewer
 * capability. Other harness events keep their existing role rules.
 */
function requireReviewEventGrant() {
  return (req, res, next) => {
    if (!isNodeRequest(req)) return next();
    const type = req.body && req.body.type;
    if (!REVIEW_EVENT_TYPES.has(type)) return next();
    return requireBodyGrant('reviewer')(req, res, next);
  };
}

module.exports = {
  auditDenial,
  leaseOf,
  leaseTaskId,
  leaseTaskAllowed,
  requireRuntime,
  requireRole,
  requireTicketGrant,
  requireBodyGrant,
  requireProjectGrant,
  requireQueryProjectGrant,
  requireRunGrant,
  requireQaGrant,
  requireReviewEventGrant,
  recordAuthEvent,
};
