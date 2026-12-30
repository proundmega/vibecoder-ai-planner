const { pool } = require('../db');

/**
 * Project scope for enrollment-issued agents (fg-53).
 *
 * `agents.project_id` is authoritative; legacy `ak_` agents have it NULL and
 * keep the existing owner-scoped checks. The assertion runs before any
 * owner/admin bypass in the handlers.
 *
 * Every middleware carries `agentScope` so the wiring test can enumerate all
 * agent-authenticated project routes and prove none is missing an assertion.
 */
// Node credentials are always project-scoped. A node token without a runtime
// header (or a runtime without an active project) must not be treated like a
// legacy agent with an unrestricted scope, so return a value that can never
// match a real project id.
const UNBOUND_NODE_SCOPE = '__node_runtime_required__';

function isNodeToken(req) {
  return Boolean(req.agent && req.agent._node);
}

function scopedProject(req) {
  if (isNodeToken(req)) {
    if (!req.runtime || req.runtime.current_project_id == null) {
      return UNBOUND_NODE_SCOPE;
    }
    return String(req.runtime.current_project_id);
  }
  return req.agent && req.agent.project_id != null ? String(req.agent.project_id) : null;
}

function deny(res) {
  return res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: 'Agent is not authorized for this project' },
  });
}

function denyTicket(res) {
  return res.status(403).json({
    success: false,
    error: { code: 'FORBIDDEN', message: 'Agent lease is not authorized for this ticket' },
  });
}

function poolLeaseOf(req) {
  if (req.agent && req.agent._poolLease) return req.agent._poolLease;
  return req.poolLease || null;
}

/**
 * Project-wide work distribution/listing endpoints are forbidden to ephemeral
 * pool leases: a lease may only act on its single assigned ticket.
 */
function forbidPoolLease(req, res, next) {
  if (!poolLeaseOf(req)) return next();
  return res.status(403).json({
    success: false,
    error: {
      code: 'FORBIDDEN',
      message: 'Pool lease is restricted to its assigned ticket',
    },
  });
}

/** An ephemeral pool lease may only touch its single assigned ticket. */
function assertLeaseTicket(req, ticketId, res) {
  const lease = poolLeaseOf(req);
  if (!lease) return true;
  if (ticketId == null || String(ticketId) !== String(lease.ticketId)) {
    denyTicket(res);
    return false;
  }
  return true;
}

function assertAgentProject(req, projectId) {
  const scope = scopedProject(req);
  if (scope == null) return true;
  return projectId != null && String(projectId) === scope;
}

function mark(fn, scope) {
  fn.agentScope = scope;
  return fn;
}

function forQueryProject(param = 'projectId') {
  return mark((req, res, next) => {
    if (scopedProject(req) == null) return next();
    if (!assertAgentProject(req, req.query[param])) return deny(res);
    next();
  }, 'query-project');
}

function forProjectParam(param = 'projectId') {
  return mark((req, res, next) => {
    if (!assertAgentProject(req, req.params[param])) return deny(res);
    next();
  }, 'project');
}

function forBodyProject(field = 'projectId') {
  return mark((req, res, next) => {
    if (!assertAgentProject(req, (req.body || {})[field])) return deny(res);
    next();
  }, 'body-project');
}

async function projectForTicket(ticketId) {
  const result = await pool.query('SELECT project_id FROM tickets WHERE id = $1', [ticketId]);
  return result.rows[0] ? result.rows[0].project_id : null;
}

async function runFor(runId) {
  const result = await pool.query(
    'SELECT project_id, ticket_id, work_task_id FROM harness_runs WHERE id = $1',
    [runId]
  );
  return result.rows[0] || null;
}

/** An ephemeral task lease may only touch its assigned work task. */
function assertLeaseTask(req, taskId, res) {
  const lease = poolLeaseOf(req);
  if (!lease) return true;
  const leaseTask = lease.workTaskId || lease.work_task_id || null;
  if (!leaseTask) return true;
  if (taskId == null || String(taskId) !== String(leaseTask)) {
    res.status(403).json({
      success: false,
      error: { code: 'TASK_LEASE_SCOPE_DENIED', message: 'Lease is not authorized for this task' },
    });
    return false;
  }
  return true;
}

function forBodyTicket(field = 'ticketId') {
  return mark(async (req, res, next) => {
    if (scopedProject(req) == null) return next();
    try {
      const ticketId = (req.body || {})[field];
      if (ticketId == null) return next();
      if (!/^\d+$/.test(String(ticketId))) return next();
      if (!assertLeaseTicket(req, ticketId, res)) return;
      const projectId = await projectForTicket(ticketId);
      if (projectId != null && !assertAgentProject(req, projectId)) return deny(res);
      next();
    } catch (error) {
      next(error);
    }
  }, 'body-ticket');
}

function forTicketParam(param = 'ticketId') {
  return mark(async (req, res, next) => {
    if (scopedProject(req) == null) return next();
    // Leave malformed ids to validatePathParams (400) instead of sending them
    // to PostgreSQL, which would raise 22P02 and become a 500.
    if (!/^\d+$/.test(String(req.params[param]))) return next();
    if (!assertLeaseTicket(req, req.params[param], res)) return;
    try {
      const projectId = await projectForTicket(req.params[param]);
      if (projectId != null) {
        req.ticketProjectId = projectId;
        if (!assertAgentProject(req, projectId)) return deny(res);
      }
      next();
    } catch (error) {
      next(error);
    }
  }, 'ticket');
}

function forRunParam(param = 'runId') {
  return mark(async (req, res, next) => {
    if (scopedProject(req) == null) return next();
    // harness_runs.id is a UUID; let the path validator reject malformed ids.
    if (!/^[0-9a-fA-F-]{1,64}$/.test(String(req.params[param]))) return next();
    try {
      const run = await runFor(req.params[param]);
      if (run) {
        if (!assertAgentProject(req, run.project_id)) return deny(res);
        if (!assertLeaseTicket(req, run.ticket_id, res)) return;
        if (!assertLeaseTask(req, run.work_task_id, res)) return;
      }
      next();
    } catch (error) {
      next(error);
    }
  }, 'run');
}

/**
 * Harness events may reference a project, ticket and/or run. Every reference
 * that is present must match the agent's project, and a pool lease may only
 * reference its assigned ticket/run.
 */
function forHarnessEventBody() {
  return mark(async (req, res, next) => {
    if (scopedProject(req) == null) return next();
    try {
      const body = req.body || {};
      if (body.projectId != null && !assertAgentProject(req, body.projectId)) return deny(res);
      if (body.workTaskId != null && !assertLeaseTask(req, body.workTaskId, res)) return;
      if (body.taskId != null && !assertLeaseTask(req, body.taskId, res)) return;
      if (body.ticketId != null) {
        if (!/^\d+$/.test(String(body.ticketId))) return next();
        if (!assertLeaseTicket(req, body.ticketId, res)) return;
        const projectId = await projectForTicket(body.ticketId);
        if (projectId != null && !assertAgentProject(req, projectId)) return deny(res);
      }
      if (body.runId != null) {
        if (!/^[0-9a-fA-F-]{1,64}$/.test(String(body.runId))) return next();
        const run = await runFor(body.runId);
        if (run) {
          if (!assertAgentProject(req, run.project_id)) return deny(res);
          if (!assertLeaseTicket(req, run.ticket_id, res)) return;
          if (!assertLeaseTask(req, run.work_task_id, res)) return;
        }
      }
      next();
    } catch (error) {
      next(error);
    }
  }, 'event');
}

function selfAgentOnly(param = 'agentId') {
  return mark((req, res, next) => {
    if (!req.agent) return next(); // JWT operator
    if (String(req.agent.id) !== String(req.params[param])) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Agent can only read its own resources' },
      });
    }
    next();
  }, 'self');
}

module.exports = {
  assertAgentProject,
  assertLeaseTicket,
  poolLeaseOf,
  assertLeaseTask,
  forbidPoolLease,
  isNodeToken,
  forProjectParam,
  forQueryProject,
  forBodyProject,
  forBodyTicket,
  forTicketParam,
  forRunParam,
  forHarnessEventBody,
  selfAgentOnly,
};
