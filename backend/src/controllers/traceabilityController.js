const RequirementTraceService = require('../services/RequirementTraceService');

function actorFrom(req) {
  if (req.user && req.user.userId) {
    return { type: 'user', userId: req.user.userId, role: req.user.role };
  }
  if (req.agent) {
    return { type: 'agent', userId: null, agentId: req.agent.id };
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
}

module.exports = new TraceabilityController();
