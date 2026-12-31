const PortfolioService = require('../services/PortfolioService');
const PortfolioAttentionStreamService = require('../services/PortfolioAttentionStreamService');

const STREAM_ITEM_LIMIT = 100;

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
      state: req.query.state,
      limit: req.query.limit,
      cursor: req.query.cursor,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function streamAttention(req, res, next) {
  try {
    const filters = {
      projectId: req.query.projectId,
      type: req.query.type,
      severity: req.query.severity,
      state: req.query.state,
    };
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isInteger(requestedLimit) && requestedLimit >= 1 && requestedLimit <= 100
      ? requestedLimit
      : STREAM_ITEM_LIMIT;
    const initial = await PortfolioService.getAttention(req.user, {
      ...filters,
      limit,
    });
    PortfolioAttentionStreamService.subscribe({
      user: req.user,
      req,
      res,
      initialItems: initial.items,
      filters: { ...filters, limit },
      loader: (user, loaderFilters) => (
        PortfolioService.getAttention(user, loaderFilters)
      ),
    });
  } catch (error) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        // Stream already closed.
      }
      return;
    }
    next(error);
  }
}

async function getAttentionState(req, res, next) {
  try {
    const data = await PortfolioService.listAttentionStates(req.user, {
      projectId: req.query.projectId,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function setAttentionState(req, res, next) {
  try {
    const data = await PortfolioService.setAttentionState(req.user, {
      itemId: req.body.itemId,
      projectId: req.body.projectId,
      state: req.body.state,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function listViews(req, res, next) {
  try {
    const data = await PortfolioService.listSavedViews(req.user);
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function saveView(req, res, next) {
  try {
    const data = await PortfolioService.saveView(req.user, {
      name: req.body.name,
      filters: req.body.filters,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

async function deleteView(req, res, next) {
  try {
    const data = await PortfolioService.deleteView(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getOverview,
  getAttention,
  streamAttention,
  getAttentionState,
  setAttentionState,
  listViews,
  saveView,
  deleteView,
};
