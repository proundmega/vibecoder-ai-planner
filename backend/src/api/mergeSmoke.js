const express = require('express');
const router = express.Router();
const { verifyTokenOrAgent } = require('../middleware/auth');
const { forProjectParam, forbidPoolLease } = require('../middleware/agentProjectScope');
const { requireRuntime, requireProjectGrant } = require('../middleware/agentRole');
const MergeSmokeService = require('../services/MergeSmokeService');
const { ForbiddenError, ValidationError } = require('../errors/HttpError');

function requireAgent(req) {
  if (!req.agent || !req.agent.id) {
    throw new ForbiddenError('Agent API key required');
  }
  return req.agent;
}

function requireAgentRuntime(req) {
  if (!req.runtime || !req.runtime.id) {
    throw new ForbiddenError('Agent runtime required');
  }
  return req.runtime.id;
}

// fg-115: claim the oldest queued (or lease-expired) smoke job for a project.
router.post(
  '/projects/:projectId/merge-smoke/claim',
  verifyTokenOrAgent,
  forbidPoolLease,
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker'),
  async (req, res, next) => {
    try {
      requireAgent(req);
      const job = await MergeSmokeService.claimNext(
        req.params.projectId,
        requireAgentRuntime(req),
        req.body?.lease_seconds ?? req.body?.leaseSeconds
      );
      res.json({ success: true, data: job });
    } catch (error) {
      next(error);
    }
  }
);

// fg-115: report a terminal smoke result for the job this runtime claimed.
router.post(
  '/projects/:projectId/merge-smoke/:jobId/finish',
  verifyTokenOrAgent,
  forbidPoolLease,
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker'),
  async (req, res, next) => {
    try {
      requireAgent(req);
      const status = req.body?.status;
      if (!['passed', 'failed', 'timed_out'].includes(status)) {
        throw new ValidationError('status must be passed, failed or timed_out');
      }
      const job = await MergeSmokeService.finish(
        req.params.jobId,
        requireAgentRuntime(req),
        {
          projectId: req.params.projectId,
          status,
          exitCode: req.body?.exitCode ?? req.body?.exit_code ?? null,
          output: req.body?.output ?? null,
          error: req.body?.error ?? null,
        }
      );
      res.json({ success: true, data: job });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
