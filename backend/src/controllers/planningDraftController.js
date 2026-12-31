const PlanningDraftService = require('../services/PlanningDraftService');

async function generate(req, res, next) {
  try {
    const data = await PlanningDraftService.generateDraft(
      req.params.ticketId,
      req.user,
      req.body || {}
    );
    res.status(201).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function get(req, res, next) {
  try {
    const data = await PlanningDraftService.getDraft(
      req.params.ticketId,
      req.params.draftId,
      req.user
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function apply(req, res, next) {
  try {
    const data = await PlanningDraftService.applyDraft(
      req.params.ticketId,
      req.params.draftId,
      req.user,
      req.body || {}
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function discard(req, res, next) {
  try {
    const data = await PlanningDraftService.discardDraft(
      req.params.ticketId,
      req.params.draftId,
      req.user
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  generate,
  get,
  apply,
  discard,
};
