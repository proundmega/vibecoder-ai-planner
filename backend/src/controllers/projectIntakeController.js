const ProjectIntakeService = require('../services/ProjectIntakeService');

async function createProposal(req, res, next) {
  try {
    const data = await ProjectIntakeService.createProposal(
      req.params.projectId,
      req.user,
      req.body || {}
    );
    res.status(201).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function listProposals(req, res, next) {
  try {
    const data = await ProjectIntakeService.listProposals(
      req.params.projectId,
      req.user,
      req.query
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function getProposal(req, res, next) {
  try {
    const data = await ProjectIntakeService.getProposal(
      req.params.projectId,
      req.params.proposalId,
      req.user
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function updateDraft(req, res, next) {
  try {
    const data = await ProjectIntakeService.updateDraft(
      req.params.projectId,
      req.params.proposalId,
      req.user,
      req.body || {}
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function approveProposal(req, res, next) {
  try {
    const data = await ProjectIntakeService.approveProposal(
      req.params.projectId,
      req.params.proposalId,
      req.user,
      req.body || {}
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function rejectProposal(req, res, next) {
  try {
    const data = await ProjectIntakeService.rejectProposal(
      req.params.projectId,
      req.params.proposalId,
      req.user,
      req.body || {}
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function refineProposal(req, res, next) {
  try {
    const data = await ProjectIntakeService.refineProposal(
      req.params.projectId,
      req.params.proposalId,
      req.user,
      req.body || {}
    );
    res.status(201).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function listRefinements(req, res, next) {
  try {
    const data = await ProjectIntakeService.listRefinements(
      req.params.projectId,
      req.params.proposalId,
      req.user,
      req.query
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function applyRefinement(req, res, next) {
  try {
    const data = await ProjectIntakeService.applyRefinement(
      req.params.projectId,
      req.params.proposalId,
      req.params.refinementId,
      req.user,
      req.body || {}
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function discardRefinement(req, res, next) {
  try {
    const data = await ProjectIntakeService.discardRefinement(
      req.params.projectId,
      req.params.proposalId,
      req.params.refinementId,
      req.user
    );
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  createProposal,
  listProposals,
  getProposal,
  updateDraft,
  approveProposal,
  rejectProposal,
  refineProposal,
  listRefinements,
  applyRefinement,
  discardRefinement,
};
