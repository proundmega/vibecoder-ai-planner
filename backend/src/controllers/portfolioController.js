const PortfolioService = require('../services/PortfolioService');

async function getOverview(req, res, next) {
  try {
    const data = await PortfolioService.getOverview(req.user, {
      limit: req.query.limit,
      cursor: req.query.cursor,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function getAttention(req, res, next) {
  try {
    const data = await PortfolioService.getAttention(req.user, {
      projectId: req.query.projectId,
      type: req.query.type,
      severity: req.query.severity,
      limit: req.query.limit,
      cursor: req.query.cursor,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getOverview,
  getAttention,
};
