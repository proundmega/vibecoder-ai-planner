const RequirementTraceService = require('../services/RequirementTraceService');

function actorFrom(req) {
  // verifyTokenOrAgent sets both req.agent and a synthetic req.user for agent
  // credentials. The agent must win so evidence recompute is recorded as the
  // agent/supervisor path instead of being rejected as a human caller.
  if (req.agent) {
    return { type: 'agent', userId: null, agentId: req.agent.id };
  }
  if (req.user && req.user.userId) {
    return { type: 'user', userId: req.user.userId, role: req.user.role };
  }
  return { type: 'system' };
}

class TraceabilityController {
  async get(req, res) {
    const report = await RequirementTraceService.getLatest(req.params.ticketId);
    res.json({ success: true, data: report });
  }

  async events(req, res) {
    const events = await RequirementTraceService.listEvents(req.params.ticketId, {
      runId: req.query.runId || null,
    });
    res.json({ success: true, data: events });
  }

  async recompute(req, res) {
    const report = await RequirementTraceService.recompute(
      req.params.ticketId,
      req.body || {},
      actorFrom(req),
      req.body?.runId || req.get('X-Run-Id') || null
    );
    res.json({ success: true, data: report });
  }

  async waive(req, res) {
    const ids = req.body?.requirementIds || req.body?.ids || [];
    const report = await RequirementTraceService.waive(
      req.params.ticketId,
      ids,
      { reason: req.body?.reason, expiresAt: req.body?.expiresAt || null },
      actorFrom(req)
    );
    res.json({ success: true, data: report, message: 'Traceability waiver granted' });
  }

  async revokeWaiver(req, res) {
    const report = await RequirementTraceService.revokeWaiver(
      req.params.ticketId,
      req.params.requirementId,
      actorFrom(req)
    );
    res.json({ success: true, data: report, message: 'Traceability waiver revoked' });
  }
}

module.exports = new TraceabilityController();
