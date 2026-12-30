const Project = require('../models/project');
const Ticket = require('../models/ticket');
const GitProjectService = require('../services/GitProjectService');
const BaseBranchResolver = require('../services/BaseBranchResolver');
const MergeabilityService = require('../services/MergeabilityService');
const BranchUpdateService = require('../services/BranchUpdateService');
const ConflictHandoffService = require('../services/ConflictHandoffService');
const MergeService = require('../services/MergeService');
const MergeQueueService = require('../services/MergeQueueService');
const AutoMergeService = require('../services/AutoMergeService');
const PostMergeVerificationService = require('../services/PostMergeVerificationService');
const PostMergeRollbackService = require('../services/PostMergeRollbackService');
const GitWebhookService = require('../services/GitWebhookService');
const {
  mergeQueueQuerySchema,
  mergeVerifyProcessSchema,
} = require('../validators/git');
const { mergeForceRateLimitConfig } = require('../config/mergeForceRateLimit');
const GitHubAppAuthService = require('../services/GitHubAppAuthService');
const gitProviders = require('../providers/git');
const {
  NotFoundError, ForbiddenError, ValidationError,
} = require('../errors/HttpError');

function requestedProvider(req) {
  const value = req.query?.provider ?? req.body?.provider;
  if (value == null || value === '') return null;
  return String(value).toLowerCase();
}

/**
 * The legacy GitHub connect body uses `accessToken`; accept it as an alias for
 * the provider-neutral `token` field.
 */
function connectInput(body = {}) {
  const input = { ...body };
  if (!input.token && input.accessToken) input.token = input.accessToken;
  delete input.accessToken;
  return input;
}

/**
 * Human reads are owner/super-admin only. Node requests are authorized by the
 * runtime project grant (and its runtime project scope) that the route already
 * enforced: a pool node is owned by whoever created the node, not necessarily
 * by the project owner. Legacy agent keys (no node runtime) keep the owner
 * check because they carry no grant.
 */
async function requireProjectAccess(req, projectId, message, { nodeGrant = false } = {}) {
  const project = await Project.findById(projectId);
  if (!project) throw new NotFoundError('Project not found');
  if (nodeGrant && req.agent?._node) return project;
  const requesterId = req.agent ? req.agent.owner_id : req.user?.userId;
  const isSuperAdmin = req.user?.role === 'super_admin';
  if (!isSuperAdmin && String(requesterId) !== String(project.ownerId)) {
    throw new ForbiddenError(message);
  }
  return project;
}

async function projectForTicket(ticketId) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket) throw new NotFoundError('Ticket not found');
  return ticket.projectId;
}

function send(res, data, status = 200) {
  res.status(status).json({ success: true, data });
}

/** A queue drain returns the failure as data, not as a thrown route error. */
function serializedError(error) {
  if (!error) return null;
  return {
    code: error.code || 'MERGE_FAILED',
    message: error.message || 'The merge failed',
    ...(error.details ? { details: error.details } : {}),
  };
}

/**
 * fg-63: prefer GIT_WEBHOOK_BASE_URL; otherwise derive from the request host
 * under TRUST_PROXY. The fallback ignores X-Forwarded-Host (production must
 * set the env when a proxy rewrites only that header).
 */
function webhookBaseUrl(req) {
  const configured = process.env.GIT_WEBHOOK_BASE_URL;
  if (configured && String(configured).trim()) return String(configured).trim();
  return `${req.protocol}://${req.get('host')}`;
}

async function listProviders(req, res, next) {
  try {
    send(res, gitProviders.registry.list());
  } catch (error) {
    next(error);
  }
}

async function connectRepo(req, res, next) {
  try {
    const projectId = req.params.projectId;
    const repo = await GitProjectService.connect(
      projectId,
      connectInput(req.body),
      req.user.userId
    );
    send(res, repo, 201);
  } catch (error) {
    next(error);
  }
}

async function disconnectRepo(req, res, next) {
  try {
    const projectId = req.params.projectId;
    const result = await GitProjectService.disconnect(projectId, {
      provider: requestedProvider(req),
    });
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function getRepoStatus(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(req, projectId, 'Only the project owner or a super admin can read repository status');
    const repo = await GitProjectService.getRepo(projectId, {
      provider: requestedProvider(req),
    });
    send(res, repo);
  } catch (error) {
    next(error);
  }
}

async function rotateWebhookSecret(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can rotate a webhook secret'
    );
    const result = await GitProjectService.rotateWebhookSecret(
      projectId,
      req.params.provider,
      { baseUrl: webhookBaseUrl(req) }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function getWebhookInfo(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can read webhook settings'
    );
    const result = await GitProjectService.getWebhookInfo(
      projectId,
      req.params.provider,
      { baseUrl: webhookBaseUrl(req) }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function listWebhookDeliveries(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can read webhook deliveries'
    );
    const result = await GitWebhookService.listDeliveries(
      projectId,
      req.params.provider,
      {
        limit: req.query.limit,
        before: req.query.before ?? null,
        outcome: req.query.outcome ?? null,
        event: req.query.event ?? null,
        ticketId: req.query.ticketId ?? null,
      }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function listRepos(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(req, projectId, 'Only the project owner or a super admin can list repositories');
    const repos = await GitProjectService.getRepos(projectId, {
      provider: requestedProvider(req),
    });
    send(res, repos);
  } catch (error) {
    next(error);
  }
}

async function getRepoForAgent(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can read agent repository config',
      { nodeGrant: true }
    );
    const credential = await GitProjectService.getAgentCredential(projectId, {
      provider: requestedProvider(req),
    });
    // GitHub's legacy credential shape omits the provider; identify it here so
    // the generic route is consistent for every provider.
    send(res, credential && {
      provider: credential.provider || 'github',
      ...credential,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Provider-neutral token endpoint used by the agent. GitHub App mode mints a
 * short-lived installation token; every other mode/provider returns the stored
 * scoped credential in the same `{ token, mode, expiresAt }` shape.
 */
async function requestToken(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can request a Git token',
      { nodeGrant: true }
    );
    const repo = await GitProjectService.getRepo(projectId, {
      provider: requestedProvider(req),
    });
    if (!repo) throw new NotFoundError('No repository connected to this project');
    const providerId = repo.provider || 'github';

    // GitHub keeps the audited mint path for both modes: mintToken dispatches
    // to App (short-lived installation token) and PAT (stored credential plus
    // the github_app_token_issued audit event and repo binding). Going straight
    // to getAgentCredential here would skip that audit and validation.
    if (providerId === 'github') {
      const minted = await GitHubAppAuthService.mintToken(projectId, {
        operation: req.body?.operation || 'agent',
        repo: req.body?.repo,
        forceRefresh: req.body?.forceRefresh === true,
      });
      send(res, { provider: 'github', ...minted });
      return;
    }

    const credential = await GitProjectService.getAgentCredential(projectId, {
      provider: providerId,
    });
    if (!credential) {
      throw new NotFoundError('No repository connected to this project');
    }
    if (!credential.accessToken) {
      throw new ValidationError(
        'This repository has no bearer token (SSH repository or a missing stored credential)'
      );
    }
    send(res, {
      provider: providerId,
      token: credential.accessToken,
      mode: credential.authMode || 'pat',
      expiresAt: null,
    });
  } catch (error) {
    next(error);
  }
}

async function listBranches(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(req, projectId, 'Only the project owner or a super admin can list branches');
    const branches = await GitProjectService.listBranches(projectId, {
      provider: requestedProvider(req),
    });
    send(res, branches);
  } catch (error) {
    next(error);
  }
}

async function createBranch(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(req, projectId, 'Only the project owner or a super admin can create a branch');
    const result = await GitProjectService.createBranch(projectId, req.params.ticketId, {
      provider: requestedProvider(req),
    });
    send(res, result, 201);
  } catch (error) {
    next(error);
  }
}

async function deleteBranch(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(req, projectId, 'Only the project owner or a super admin can delete a branch');
    const result = await GitProjectService.deleteBranch(projectId, req.params.ticketId, {
      provider: requestedProvider(req),
    });
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function listReviews(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(req, projectId, 'Only the project owner or a super admin can list reviews');
    const reviews = await GitProjectService.listReviewRequests(projectId, {
      provider: requestedProvider(req),
    });
    send(res, reviews);
  } catch (error) {
    next(error);
  }
}

async function createReview(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can create a review',
      { nodeGrant: true }
    );
    const result = await GitProjectService.createReviewRequest(
      projectId,
      req.params.ticketId,
      req.body?.description,
      {
        provider: requestedProvider(req),
        headBranch: req.body?.headBranch,
        baseBranch: req.body?.baseBranch,
      }
    );
    send(res, result, 201);
  } catch (error) {
    next(error);
  }
}

async function publishReviewReport(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can publish a review report',
      { nodeGrant: true }
    );
    const result = await GitProjectService.publishReviewReport(
      projectId,
      req.params.ticketId,
      {
        marker: req.body?.marker,
        headSha: req.body?.headSha,
        body: req.body?.body,
        provider: requestedProvider(req),
      }
    );
    send(res, result, 201);
  } catch (error) {
    next(error);
  }
}

async function getBaseBranch(req, res, next) {
  try {
    const projectId = req.params.projectId;
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can read the base branch',
      { nodeGrant: true }
    );
    const resolved = await BaseBranchResolver.resolve(projectId);
    send(res, resolved);
  } catch (error) {
    next(error);
  }
}

async function getReviewMergeability(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can read review mergeability',
      { nodeGrant: true }
    );
    const result = await MergeabilityService.check(
      projectId,
      req.params.ticketId,
      { provider: requestedProvider(req) }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function updateReviewBranch(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can update a review branch',
      { nodeGrant: true }
    );
    const result = await BranchUpdateService.update(
      projectId,
      req.params.ticketId,
      {
        expectedHeadSha: req.body?.expectedHeadSha,
        provider: requestedProvider(req),
      }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function reportReviewConflict(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can report a review conflict',
      { nodeGrant: true }
    );
    const result = await ConflictHandoffService.report(
      projectId,
      req.params.ticketId,
      {
        headSha: req.body?.headSha,
        files: req.body?.files,
        attemptId: req.body?.attemptId,
        // Only a node acts as the reviewer; a person keeps the human source,
        // so FIX_LOOP_MODE=manual still accepts their report.
        source: req.agent ? 'reviewer' : 'human',
        provider: requestedProvider(req),
        actorId: req.runtime?.id ?? req.agent?.id
          ?? req.user?.userId ?? req.user?.id ?? null,
      }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function getReviewDiff(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(req, projectId, 'Only the project owner or a super admin can read a review diff');
    const diff = await GitProjectService.getReviewDiff(projectId, req.params.ticketId, {
      provider: requestedProvider(req),
    });
    send(res, diff);
  } catch (error) {
    next(error);
  }
}

async function getReviewChecks(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can read review checks',
      { nodeGrant: true }
    );
    const policy = await MergeQueueService.settings(projectId);
    const result = await MergeService.checks(projectId, req.params.ticketId, {
      provider: requestedProvider(req),
      requireChecks: policy.mergeRequireChecks,
      requiredChecks: policy.mergeChecksRequired,
    });
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function mergeReview(req, res, next) {
  try {
    let result;
    if (req.agent) {
      result = await AutoMergeService.requestMerge({
        ticketId: req.params.ticketId,
        expectedHeadSha: req.body?.expectedHeadSha,
        method: req.body?.method,
        priority: req.body?.priority,
        provider: requestedProvider(req),
        runtime: req.runtime,
        agentId: req.runtime?.id ?? req.agent?.id ?? null,
      });
    } else {
      const projectId = await projectForTicket(req.params.ticketId);
      await requireProjectAccess(
        req,
        projectId,
        'Only the project owner or a super admin can merge a review'
      );
      result = await MergeQueueService.request(
        projectId,
        req.params.ticketId,
        {
          method: req.body?.method,
          expectedHeadSha: req.body?.expectedHeadSha,
          priority: req.body?.priority,
          provider: requestedProvider(req),
          actorId: req.user?.userId ?? req.user?.id ?? null,
        }
      );
    }
    if (result.queued) {
      send(res, {
        queued: true,
        entry: result.entry,
        superseded: result.superseded || null,
        ...(result.autonomy ? { autonomy: result.autonomy } : {}),
      }, 202);
      return;
    }
    // A replayed request returns the terminal queue row without re-running the
    // merge; shape it like a merge result so the client sees what happened.
    const merge = result.merge || (result.entry?.status === 'merged' ? {
      merged: true,
      alreadyMerged: true,
      externalMerge: result.entry.externalMerge === true,
      method: result.entry.mergeMethod || null,
      reviewNumber: result.entry.prNumber ?? null,
      headSha: result.entry.headSha || null,
      mergeCommitSha: result.entry.mergeCommitSha || null,
      checks: result.entry.checks || null,
    } : {});
    send(res, {
      ...merge,
      queueEntry: result.entry,
      verification: result.verification || null,
      superseded: result.superseded || null,
      ...(result.autonomy ? { autonomy: result.autonomy } : {}),
    });
  } catch (error) {
    next(error);
  }
}

async function getReviewVerification(req, res, next) {
  try {
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can read the merge verification',
      { nodeGrant: true }
    );
    const result = await PostMergeVerificationService.latestForTicket(
      projectId, req.params.ticketId);
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function verifyReview(req, res, next) {
  try {
    if (req.agent) {
      throw new ForbiddenError('Only a human can verify a merge');
    }
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can verify a merge'
    );
    const result = await PostMergeVerificationService.verifyForTicket(
      projectId,
      req.params.ticketId,
      {
        provider: requestedProvider(req),
        actorId: req.user?.userId ?? req.user?.id ?? null,
      }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function rollbackReview(req, res, next) {
  try {
    if (req.agent) {
      throw new ForbiddenError('Only a human can roll back a merge');
    }
    const projectId = await projectForTicket(req.params.ticketId);
    await requireProjectAccess(
      req,
      projectId,
      'Only the project owner or a super admin can roll back a merge'
    );
    const result = await PostMergeRollbackService.rollback(
      projectId,
      req.params.ticketId,
      {
        incidentId: req.body?.incidentId,
        expectedMergeCommitSha: req.body?.expectedMergeCommitSha,
        reason: req.body?.reason,
        actorId: req.user?.userId ?? req.user?.id ?? null,
      }
    );
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function processMergeVerifications(req, res, next) {
  try {
    if (req.agent) {
      throw new ForbiddenError('Only a human can process merge verifications');
    }
    await requireProjectAccess(
      req,
      req.params.projectId,
      'Only the project owner or a super admin can process merge verifications'
    );
    const { error, value } = mergeVerifyProcessSchema.validate(req.query || {});
    if (error) throw new ValidationError(error.message);
    const result = await PostMergeVerificationService.sweep({
      projectId: req.params.projectId,
      limit: value.limit,
    });
    send(res, result);
  } catch (error) {
    next(error);
  }
}

async function listMergeQueue(req, res, next) {
  try {
    await requireProjectAccess(
      req,
      req.params.projectId,
      'Only the project owner or a super admin can read the merge queue',
      { nodeGrant: true }
    );
    const { error, value } = mergeQueueQuerySchema.validate(req.query || {});
    if (error) throw new ValidationError(error.message);
    const entries = await MergeQueueService.list(req.params.projectId, {
      status: value.status,
      limit: value.limit,
    });
    send(res, entries);
  } catch (error) {
    next(error);
  }
}

async function getMergeQueuePolicy(req, res, next) {
  try {
    await requireProjectAccess(
      req,
      req.params.projectId,
      'Only the project owner or a super admin can read the merge queue',
      { nodeGrant: true }
    );
    const { maxRequests, windowMs } = mergeForceRateLimitConfig();
    send(res, {
      maxRequests,
      windowSeconds: Math.round(windowMs / 1000),
    });
  } catch (error) {
    next(error);
  }
}

async function getMergeQueueEntry(req, res, next) {
  try {
    await requireProjectAccess(
      req,
      req.params.projectId,
      'Only the project owner or a super admin can read the merge queue',
      { nodeGrant: true }
    );
    const entry = await MergeQueueService.get(
      req.params.projectId, req.params.queueId);
    send(res, entry);
  } catch (error) {
    next(error);
  }
}

async function processMergeQueue(req, res, next) {
  try {
    if (req.agent) {
      throw new ForbiddenError('Only a human can process merges');
    }
    await requireProjectAccess(
      req,
      req.params.projectId,
      'Only the project owner or a super admin can process the merge queue'
    );
    const result = await MergeQueueService.processNext(
      req.params.projectId,
      { provider: requestedProvider(req) }
    );
    send(res, result.error
      ? { ...result, error: serializedError(result.error) }
      : result);
  } catch (error) {
    next(error);
  }
}

async function forceMergeQueueEntry(req, res, next) {
  try {
    if (req.agent) {
      throw new ForbiddenError('Only a human can force merges');
    }
    await requireProjectAccess(
      req,
      req.params.projectId,
      'Only the project owner or a super admin can force the merge queue'
    );
    const result = await MergeQueueService.forceNow(
      req.params.projectId,
      req.params.queueId,
      {
        provider: requestedProvider(req),
        actorId: req.user?.userId ?? req.user?.id ?? null,
      }
    );
    send(res, result.error
      ? { ...result, error: serializedError(result.error) }
      : result);
  } catch (error) {
    next(error);
  }
}

async function receiveWebhook(req, res, next) {
  try {
    const result = await GitWebhookService.receiveAndBind(
      req.params.projectId,
      req.params.provider,
      req.headers,
      req.body
    );
    return send(res, result);
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listProviders,
  connectRepo,
  disconnectRepo,
  getRepoStatus,
  rotateWebhookSecret,
  getWebhookInfo,
  listWebhookDeliveries,
  listRepos,
  getRepoForAgent,
  getBaseBranch,
  requestToken,
  listBranches,
  createBranch,
  deleteBranch,
  listReviews,
  createReview,
  publishReviewReport,
  getReviewDiff,
  getReviewMergeability,
  updateReviewBranch,
  reportReviewConflict,
  getReviewChecks,
  mergeReview,
  listMergeQueue,
  getMergeQueuePolicy,
  getMergeQueueEntry,
  processMergeQueue,
  forceMergeQueueEntry,
  receiveWebhook,
  getReviewVerification,
  verifyReview,
  processMergeVerifications,
  rollbackReview,
};
