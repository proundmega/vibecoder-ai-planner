const express = require('express');
const router = express.Router();
const { verifyToken, verifyTokenOrAgent, rateLimiter } = require('../middleware/auth');
const { forProjectParam, forTicketParam, forbidPoolLease } = require('../middleware/agentProjectScope');
const {
  requireRuntime, requireProjectGrant, requireTicketGrant,
} = require('../middleware/agentRole');
const { requireAnyPermission } = require('../middleware/permissions');
const { validate, validatePathParams } = require('../middleware/validate');
const gitController = require('../controllers/gitController');
const {
  connectRepoSchema, reviewRequestSchema, reviewReportSchema, updateBranchSchema,
  mergeReviewSchema, mergeVerifySchema, rollbackSchema,
  conflictReportSchema, queueIdPathParam, webhookDeliveriesSchema,
  idPathParam, providerPathParam,
} = require('../validators/git');
const { tokenRequestSchema } = require('../validators/github');
const { mergeForceRateLimitConfig } = require('../config/mergeForceRateLimit');

const FORCE_LIMIT_OPTIONS = Object.freeze({
  keyGenerator: (req) => {
    const userId = req.user?.userId ?? req.user?.id;
    return userId ? `user:${userId}` : null;
  },
  // The operator-facing limit must hold on trusted networks too.
  skipIpWhitelist: true,
  standardErrorEnvelope: true,
});

function forceRateLimiter(req, res, next) {
  const { maxRequests, windowMs } = mergeForceRateLimitConfig();
  return rateLimiter(maxRequests, windowMs, FORCE_LIMIT_OPTIONS)(req, res, next);
}

/**
 * The merge route accepts either a human with TICKET_STATUS_CHANGE or a
 * merger-role node runtime with a project/ticket grant. Legacy agent keys and
 * other runtime roles fail closed.
 */
function mergerOrHumanMergePermission(req, res, next) {
  if (!req.agent) {
    return requireAnyPermission('TICKET_STATUS_CHANGE')(req, res, next);
  }
  if (!req.runtime) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Merger runtime credential required',
      },
    });
  }
  return requireRuntime('running')(req, res, (error) => {
    if (error) return next(error);
    return requireTicketGrant('merger')(req, res, next);
  });
}

/**
 * @openapi
 * /git/webhooks/{projectId}/{provider}:
 *   post:
 *     tags: [Git]
 *     summary: Receive a signed provider webhook
 *     description: >
 *       Verifies the provider signature over the raw body, binds the payload
 *       repository to the connected `(project, provider)` row, matches the
 *       ticket by PR URL or branch, and applies only `tickets.pr_state`.
 *       Delivery ids are idempotent. Review events are audit-only until the
 *       phase C fix handoff. Unauthenticated by design: signature plus
 *       repository binding is the authorization boundary.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: provider
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Applied, ignored or duplicate delivery
 *       400:
 *         description: Invalid JSON after a valid signature
 *       401:
 *         description: Unsupported provider, missing secret or invalid signature
 *       404:
 *         description: Webhooks disabled or no connected repository
 *       413:
 *         description: Body over the 1 MiB limit
 */
router.post(
  '/webhooks/:projectId/:provider',
  validatePathParams({ projectId: idPathParam }),
  gitController.receiveWebhook
);

/**
 * @openapi
 * /git/providers:
 *   get:
 *     tags: [Git]
 *     summary: List Git providers and their capabilities
 *     responses:
 *       200:
 *         description: Providers with capability flags and registration state
 */
router.get('/providers', verifyToken, gitController.listProviders);

/**
 * @openapi
 * /git/{projectId}/repos:
 *   get:
 *     tags: [Git]
 *     summary: List repository connections for a project
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Repository connections
 */
router.get('/:projectId/repos', verifyToken, validatePathParams({ projectId: idPathParam }), gitController.listRepos);

/**
 * @openapi
 * /git/{projectId}/repo:
 *   get:
 *     tags: [Git]
 *     summary: Get repository connection status
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: provider
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Repository status or null
 */
router.get('/:projectId/repo', verifyToken, validatePathParams({ projectId: idPathParam }), gitController.getRepoStatus);

/**
 * @openapi
 * /git/{projectId}/repo/agent:
 *   get:
 *     tags: [Git]
 *     summary: Get the provider-scoped repository credential for the agent
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Provider, clone URL, auth mode and credential (or SSH key)
 */
router.get(
  '/:projectId/repo/agent',
  verifyTokenOrAgent,
  validatePathParams({ projectId: idPathParam }),
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker', 'reviewer'),
  gitController.getRepoForAgent
);

/**
 * @openapi
 * /git/{projectId}/base-branch:
 *   get:
 *     tags: [Git]
 *     summary: Resolve the base branch for a project
 *     description: >
 *       Active repo profile `base_branch` > `projects.base_branch` > the
 *       connected repository default > `main`. Returns the branch and the
 *       source that won.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Resolved base branch and source
 *       404:
 *         description: Project not found
 */
router.get(
  '/:projectId/base-branch',
  verifyTokenOrAgent,
  validatePathParams({ projectId: idPathParam }),
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker', 'reviewer'),
  gitController.getBaseBranch
);

/**
 * @openapi
 * /git/{projectId}/token:
 *   post:
 *     tags: [Git]
 *     summary: Mint or return the provider-scoped Git credential for the agent
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: provider
 *         required: false
 *         description: Select one connected provider; defaults to the newest active repo
 *         schema: { type: string }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               operation: { type: string }
 *               repo: { type: string, description: Optional repo binding checked against the connected repo }
 *               forceRefresh: { type: boolean }
 *     responses:
 *       200:
 *         description: Token, mode, expiry and provider
 *       400:
 *         description: The repository uses SSH and cannot return a bearer token
 *       404:
 *         description: No repository connected to this project
 */
router.post(
  '/:projectId/token',
  verifyTokenOrAgent,
  validatePathParams({ projectId: idPathParam }),
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker', 'reviewer'),
  validate(tokenRequestSchema),
  gitController.requestToken
);

/**
 * @openapi
 * /git/{projectId}/repo/connect:
 *   post:
 *     tags: [Git]
 *     summary: Connect a repository using any registered provider
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [repoUrl]
 *             properties:
 *               provider: { type: string }
 *               repoUrl: { type: string }
 *               baseUrl: { type: string }
 *               authMode: { type: string }
 *               token: { type: string }
 *               accessToken: { type: string, description: 'GitHub-compatible alias for token' }
 *               sshKey: { type: string }
 *     responses:
 *       201:
 *         description: Repository connected
 */
router.post(
  '/:projectId/repo/connect',
  verifyToken,
  validatePathParams({ projectId: idPathParam }),
  requireAnyPermission('PROJECT_MANAGE_MEMBERS'),
  validate(connectRepoSchema),
  gitController.connectRepo
);

/**
 * @openapi
 * /git/{projectId}/repo:
 *   delete:
 *     tags: [Git]
 *     summary: Disconnect a repository (optionally scoped to one provider)
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: provider
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Repository disconnected
 */
router.delete(
  '/:projectId/repo',
  verifyToken,
  validatePathParams({ projectId: idPathParam }),
  requireAnyPermission('PROJECT_MANAGE_MEMBERS'),
  gitController.disconnectRepo
);

/**
 * @openapi
 * /git/{projectId}/repo/{provider}/webhook:
 *   get:
 *     tags: [Git]
 *     summary: Read webhook configuration for one connected provider
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: provider
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Configured flag, current/previous-secret usability (null current when unconfigured), receiver URL, creation time and active previous-secret expiry (never the secret)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/GitWebhookInfo' }
 */
router.get(
  '/:projectId/repo/:provider/webhook',
  verifyToken,
  validatePathParams({ projectId: idPathParam, provider: providerPathParam }),
  gitController.getWebhookInfo
);

/**
 * @openapi
 * /git/{projectId}/repo/{provider}/webhook/secret:
 *   post:
 *     tags: [Git]
 *     summary: Rotate the webhook secret for one connected provider
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: provider
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: New secret, receiver URL, current/previous-secret usability and active previous-secret expiry (the secret is returned once)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/GitWebhookSecret' }
 */
router.post(
  '/:projectId/repo/:provider/webhook/secret',
  verifyToken,
  validatePathParams({ projectId: idPathParam, provider: providerPathParam }),
  gitController.rotateWebhookSecret
);

/**
 * @openapi
 * /git/{projectId}/repo/{provider}/webhook/deliveries:
 *   get:
 *     tags: [Git]
 *     summary: List recent webhook deliveries for one provider repository
 *     description: Owner or super admin only. Audit fields only; no payload, hash or secret.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: provider
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: before
 *         description: Exclusive delivery id cursor from the previous page
 *         schema: { type: string }
 *       - in: query
 *         name: outcome
 *         description: Filter by delivery outcome
 *         schema: { type: string, enum: [received, applied, ignored, failed] }
 *       - in: query
 *         name: event
 *         description: Filter by stored event name (normalized or raw header)
 *         schema: { type: string, maxLength: 128 }
 *       - in: query
 *         name: ticketId
 *         description: Filter by bound ticket id
 *         schema: { type: string, pattern: '^[1-9][0-9]{0,18}$' }
 *     responses:
 *       200:
 *         description: Newest-first delivery page with a hasMore flag
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/GitWebhookDeliveryPage' }
 *       400:
 *         description: Invalid provider, limit, cursor or filter, or webhooks unavailable
 *       403:
 *         description: Not the project owner or a super admin
 *       404:
 *         description: No active repository for the provider
 */
router.get(
  '/:projectId/repo/:provider/webhook/deliveries',
  verifyToken,
  validatePathParams({ projectId: idPathParam, provider: providerPathParam }),
  validate({ query: webhookDeliveriesSchema }),
  gitController.listWebhookDeliveries
);

/**
 * @openapi
 * /git/{projectId}/branches:
 *   get:
 *     tags: [Git]
 *     summary: List ticket branches for a project
 *     responses:
 *       200:
 *         description: Branch names
 */
router.get('/:projectId/branches', verifyToken, validatePathParams({ projectId: idPathParam }), gitController.listBranches);

/**
 * @openapi
 * /git/{projectId}/reviews:
 *   get:
 *     tags: [Git]
 *     summary: List open review requests for a project
 *     responses:
 *       200:
 *         description: Review requests
 */
router.get('/:projectId/reviews', verifyToken, validatePathParams({ projectId: idPathParam }), gitController.listReviews);

/**
 * @openapi
 * /git/{projectId}/merge-queue:
 *   get:
 *     tags: [Git]
 *     summary: List the project's merge queue
 *     description: >
 *       fg-36c: returns recent entries newest first. `status` filters to one
 *       of queued, merging, merged, failed or cancelled. The queue serializes
 *       merges per project and records the head SHA, check evidence, method
 *       and merge commit.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Merge queue entries
 *       403:
 *         description: Not the project owner or a granted node
 */
router.get(
  '/:projectId/merge-queue',
  verifyTokenOrAgent,
  forbidPoolLease,
  validatePathParams({ projectId: idPathParam }),
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker', 'reviewer'),
  gitController.listMergeQueue
);

/**
 * @openapi
 * /git/{projectId}/merge-queue-policy:
 *   get:
 *     tags: [Git]
 *     summary: Read the effective merge-queue force limit
 *     description: >
 *       fg-126 (fg-122 D1): returns the per-user force limit and window the
 *       manual force route enforces, from the same bounded env helper
 *       (`mergeForceRateLimitConfig`). Read access matches the merge-queue
 *       list (owner/super-admin, node grant preserved).
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Effective force limit and window seconds
 *       403:
 *         description: Not the project owner or a granted node
 */
router.get(
  '/:projectId/merge-queue-policy',
  verifyTokenOrAgent,
  forbidPoolLease,
  validatePathParams({ projectId: idPathParam }),
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker', 'reviewer'),
  gitController.getMergeQueuePolicy
);

/**
 * @openapi
 * /git/{projectId}/merge-queue/{queueId}:
 *   get:
 *     tags: [Git]
 *     summary: Read one merge queue entry
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: queueId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Merge queue entry
 *       404:
 *         description: Entry not found
 */
router.get(
  '/:projectId/merge-queue/:queueId',
  verifyTokenOrAgent,
  forbidPoolLease,
  validatePathParams({ projectId: idPathParam, queueId: queueIdPathParam }),
  requireRuntime('running'),
  forProjectParam(),
  requireProjectGrant('worker', 'reviewer'),
  gitController.getMergeQueueEntry
);

/**
 * @openapi
 * /git/{projectId}/merge-queue/process:
 *   post:
 *     tags: [Git]
 *     summary: Process the next queued merge
 *     description: >
 *       Claims the oldest queued entry under a per-project advisory lock,
 *       re-checks the pinned head SHA and the project check policy, then runs
 *       the approval/audit merge gate. Returns `processed=false` when the
 *       queue is empty or another merge is active. Human owner/super-admin
 *       only, matching POST /review/merge.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Processing result (entry or reason)
 *       403:
 *         description: Not the project owner or a super admin
 */
router.post(
  '/:projectId/merge-queue/process',
  verifyToken,
  validatePathParams({ projectId: idPathParam }),
  requireAnyPermission('TICKET_STATUS_CHANGE'),
  gitController.processMergeQueue
);

/**
 * @openapi
 * /git/{projectId}/merge-queue/{queueId}/force:
 *   post:
 *     tags: [Git]
 *     summary: Force a queued merge entry to run now
 *     description: >
 *       fg-118 (fg-82 D3): clears one queued entry's retry backoff and
 *       processes that entry through the normal merge gate. Human
 *       owner/super-admin only. An unknown entry is 404; a non-queued entry is
 *       409 `MERGE_BLOCKED` with its current state. Other queued entries keep
 *       their backoff, and the head pin, checks and approval gates still run.
 *       At most `MERGE_FORCE_RATE_LIMIT` calls (default 10) per authenticated
 *       user per `MERGE_FORCE_RATE_WINDOW_SECONDS` (default 60); the next call
 *       is 429 with `Retry-After` (fg-121/fg-122).
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: queueId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Processing result (entry or reason)
 *       403:
 *         description: Not the project owner or a super admin
 *       404:
 *         description: Merge queue entry not found
 *       409:
 *         description: The entry is not queued
 *       429:
 *         description: Too many force calls for this user; RATE_LIMITED envelope with retryAfter seconds
 */
router.post(
  '/:projectId/merge-queue/:queueId/force',
  verifyToken,
  forceRateLimiter,
  validatePathParams({ projectId: idPathParam, queueId: queueIdPathParam }),
  requireAnyPermission('TICKET_STATUS_CHANGE'),
  gitController.forceMergeQueueEntry
);

/**
 * @openapi
 * /git/{projectId}/merge-verify/process:
 *   post:
 *     tags: [Git]
 *     summary: Process pending post-merge verifications
 *     description: >
 *       fg-36d1: evaluates up to `limit` due verifications for the project
 *       (provider checks on the recorded merge commit). A real failure or an
 *       unknown state opens one incident and notifies the project audience; a
 *       pending/absent check stays pending until the project deadline. Human
 *       owner/super-admin only, matching the merge route. `limit` is bounded
 *       to 1..100 (default 20).
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Sweep result (processed count and verification rows)
 *       403:
 *         description: Not the project owner or a super admin
 */
router.post(
  '/:projectId/merge-verify/process',
  verifyToken,
  validatePathParams({ projectId: idPathParam }),
  requireAnyPermission('TICKET_STATUS_CHANGE'),
  gitController.processMergeVerifications
);

/**
 * @openapi
 * /git/{ticketId}/branch:
 *   post:
 *     tags: [Git]
 *     summary: Create the ticket branch through the connected provider
 *     responses:
 *       201:
 *         description: Branch created
 *   delete:
 *     tags: [Git]
 *     summary: Delete the ticket branch
 *     responses:
 *       200:
 *         description: Branch deleted
 */
router.post('/:ticketId/branch', verifyToken, validatePathParams({ ticketId: idPathParam }), gitController.createBranch);
router.delete('/:ticketId/branch', verifyToken, validatePathParams({ ticketId: idPathParam }), gitController.deleteBranch);

/**
 * @openapi
 * /git/{ticketId}/review:
 *   post:
 *     tags: [Git]
 *     summary: Create or reuse the ticket review request
 *     description: Agents pass the pushed headBranch (and optional baseBranch); humans may omit them to use the ticket branch.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               provider: { type: string }
 *               description: { type: string }
 *               headBranch: { type: string, description: Branch the agent pushed }
 *               baseBranch: { type: string, description: Branch the review targets }
 *     responses:
 *       201:
 *         description: Review request created or reused (or branch + SHA for branch-only providers)
 */
router.post(
  '/:ticketId/review',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker'),
  validate(reviewRequestSchema),
  gitController.createReview
);

/**
 * @openapi
 * /git/{ticketId}/review/report:
 *   post:
 *     tags: [Git]
 *     summary: Publish or update a marker-keyed review report
 *     description: >
 *       Provider-neutral report publishing used by reviewer runtimes. The
 *       provider updates an existing marker comment/review in place so reruns
 *       replace stale reports; the report never approves or merges.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       201:
 *         description: Report published or updated
 */
router.post(
  '/:ticketId/review/report',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  validate(reviewReportSchema),
  gitController.publishReviewReport
);

/**
 * @openapi
 * /git/{ticketId}/review/mergeability:
 *   get:
 *     tags: [Git]
 *     summary: Read the review mergeability state
 *     description: >
 *       Normalizes the provider's mergeable state for the ticket's PR:
 *       `clean`, `conflict`, `behind`, `blocked`, `unstable`, `draft`,
 *       `unknown` or `unsupported`. `state` is authoritative; `mergeable` is
 *       the provider boolean (on GitLab it is only the conflict signal).
 *       GitHub may return `unknown` while it computes mergeability, and
 *       transient GitLab CI is `unstable`; both are retryable with backoff.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: provider
 *         schema: { type: string }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Normalized mergeability state
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     ticketId: { type: integer }
 *                     reviewNumber: { type: integer }
 *                     provider: { type: string, nullable: true }
 *                     state: { type: string }
 *                     mergeable: { type: boolean, nullable: true }
 *                     mergeableState: { type: string, nullable: true }
 *                     baseBranch: { type: string, nullable: true }
 *                     baseSha: { type: string, nullable: true }
 *                     headRef: { type: string, nullable: true }
 *                     headSha: { type: string, nullable: true }
 *                     checkedAt: { type: string }
 *       400:
 *         description: No review request is linked to the ticket
 *       404:
 *         description: Project or ticket not found
 */
router.get(
  '/:ticketId/review/mergeability',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer'),
  gitController.getReviewMergeability
);

/**
 * @openapi
 * /git/{ticketId}/review/update-branch:
 *   post:
 *     tags: [Git]
 *     summary: Update a review branch with its base
 *     description: >
 *       Merges the base branch into the ticket's review branch through the
 *       provider (no force) and re-reads mergeability. `expectedHeadSha` pins
 *       the reviewed commit; a moved head is a 409. A provider conflict is a
 *       structured `state=conflict`; `unknown`/`unstable` are retryable. A
 *       provider that cannot update without rewriting history (GitLab) returns
 *       `state=unsupported` and the agent updates the branch locally. After a
 *       successful update the backend re-reads mergeability up to
 *       `MERGE_UPDATE_POLL_ATTEMPTS` times, waiting `MERGE_UPDATE_POLL_SECONDS`
 *       for GitHub's async computation; a still-unchanged state is retryable.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               expectedHeadSha: { type: string, description: Full reviewed head SHA }
 *               provider: { type: string }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Update result
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     updated: { type: boolean }
 *                     state: { type: string }
 *                     previousState: { type: string, nullable: true }
 *                     retryable: { type: boolean }
 *                     headSha: { type: string, nullable: true }
 *                     message: { type: string, nullable: true }
 *                     error: { type: string, nullable: true }
 *                     polls: { type: integer, description: Extra mergeability re-reads performed }
 *                     pollError: { type: string, nullable: true, description: Why the last re-read stopped polling }
 *                     before: { type: object }
 *                     after: { type: object }
 *       400:
 *         description: The review is not updatable (a local repository has no review request)
 *       409:
 *         description: The review head moved; refresh and retry
 *       502:
 *         description: The provider refused or failed the update (rate limit, 5xx, not allowed)
 */
router.post(
  '/:ticketId/review/update-branch',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer'),
  validate(updateBranchSchema),
  gitController.updateReviewBranch
);

/**
 * @openapi
 * /git/{ticketId}/review/conflicts:
 *   post:
 *     tags: [Git]
 *     summary: Classify a review conflict and hand it off
 *     description: >
 *       The agent reports the files it could not merge. A lockfile-only
 *       conflict returns `action=regenerate` (no fix round); a source conflict
 *       becomes a fix request through the fg-32 path (`action=fixer`), or
 *       `action=escalate` when the round cap is reached. A reviewer hand-off
 *       requires `attemptId`: the completed review is the idempotency key and
 *       supplies the round and the pinned head, so the cap and no-progress
 *       rules apply. A human may omit it (a manual request is never capped).
 *       `headSha` is optional; when present it must equal both the provider
 *       head and the attempt head, otherwise the call is a 409. Dispatch mode
 *       (`FIX_LOOP_MODE`) is asserted for the caller's source (`reviewer` for a
 *       node, `human` for a person), so `off`/`manual` still refuse an
 *       automatic hand-off.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [files]
 *             properties:
 *               files:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 100
 *                 items: { type: string, description: Repo-relative conflicting path }
 *               headSha: { type: string, description: Optional merged head SHA }
 *               attemptId:
 *                 type: string
 *                 description: >
 *                   Completed review attempt. Required for a node (reviewer)
 *                   caller; optional for a human.
 *               provider: { type: string }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Conflict decision
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     state: { type: string, enum: [lockfile, source, unknown] }
 *                     action: { type: string, enum: [regenerate, fixer, escalate] }
 *                     headSha: { type: string, nullable: true }
 *                     baseSha: { type: string, nullable: true }
 *                     mergeState: { type: string, nullable: true }
 *                     lockfiles: { type: array, items: { type: string } }
 *                     sources: { type: array, items: { type: string } }
 *                     created: { type: boolean }
 *                     request: { type: object }
 *                     reason: { type: string, nullable: true }
 *                     round: { type: integer, nullable: true }
 *       400:
 *         description: Validation error or a provider without a review request
 *       409:
 *         description: >
 *           The review head moved, the attempt does not match the reported
 *           head, or the head is not available yet
 */
router.post(
  '/:ticketId/review/conflicts',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer'),
  validate(conflictReportSchema),
  gitController.reportReviewConflict
);

/**
 * @openapi
 * /git/{ticketId}/review/checks:
 *   get:
 *     tags: [Git]
 *     summary: Read the checks attached to the review head
 *     description: >
 *       Returns the provider's check runs and legacy commit statuses
 *       normalized to `success`/`pending`/`failure`, plus the aggregate
 *       `state` (`success`, `pending`, `failure`, `none` or `unsupported`).
 *       A provider without a checks API is `unsupported`; the merge gate then
 *       fails closed when `MERGE_REQUIRE_CHECKS` is on. The response also
 *       includes `reviewGate` with the exact-SHA review-attestation state
 *       (`mode`, `state`, `approved`, `reason`, reviewer/writer evidence).
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: provider
 *         schema: { type: string }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Normalized check state
 *       400:
 *         description: No review request is linked to the ticket
 *       404:
 *         description: Project or ticket not found
 */
router.get(
  '/:ticketId/review/checks',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer'),
  gitController.getReviewChecks
);

/**
 * @openapi
 * /git/{ticketId}/review/merge:
 *   post:
 *     tags: [Git]
 *     summary: Merge an approved review
 *     description: >
 *       Enqueues the ticket's review request and makes one processing pass.
 *       The ticket must be in `human_approval`, the review must be open (or
 *       already merged, which reconciles it), and its head must equal the
 *       approved `reviewed_sha`. The project merge policy
 *       (`merge_require_checks`/`merge_checks_required`) must be green; a
 *       provider without a checks API fails closed. `expectedHeadSha` pins the
 *       head and is re-checked before the provider call. `method` overrides
 *       the project `merge_method` (`squash` by default). One merge runs per
 *       project at a time; if another entry is active the request returns
 *       `202` with the queued entry. When a newer approved head replaces a
 *       still-queued entry, the replaced row is returned in `superseded`; an
 *       unapproved head never cancels a valid queued merge. The merge is
 *       audited and the ticket moves to `done`. A `merger` runtime can call
 *       this route only for an allowlisted `auto_merge_low_risk` project; the
 *       backend re-checks policy, kill switch, actor separation, final-diff,
 *       daily cap and queue before any provider merge.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               method: { type: string, enum: [squash, merge, rebase] }
 *               expectedHeadSha: { type: string, description: Full approved head SHA }
 *               provider: { type: string }
 *               priority:
 *                 type: integer
 *                 minimum: -1000
 *                 maximum: 1000
 *                 description: Queue priority; higher is processed first
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Merge result (or the reconciled terminal queue entry)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     merged: { type: boolean }
 *                     alreadyMerged: { type: boolean }
 *                     method: { type: string }
 *                     reviewNumber: { type: integer }
 *                     headSha: { type: string, nullable: true }
 *                     mergeCommitSha: { type: string, nullable: true }
 *                     checks: { type: object }
 *                     auditRecorded: { type: boolean }
 *                     ticketPhase: { type: string }
 *                     warning: { type: string, nullable: true }
 *                     queueEntry: { type: object, description: The merge queue row }
 *                     verification: { type: object, nullable: true, description: Post-merge verification row when started }
 *                     superseded: { type: object, nullable: true, description: The cancelled queue row when a newer approved head replaced it }
 *       202:
 *         description: Queued behind the project's active merge
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     queued: { type: boolean }
 *                     entry: { type: object, description: The queued merge row }
 *                     superseded: { type: object, nullable: true, description: The cancelled queue row when a newer approved head replaced it }
 *       400:
 *         description: The ticket has no review request or the body is invalid
 *       403:
 *         description: Only the project owner or a super admin can merge
 *       409:
 *         description: >
 *           Wrong phase, moved head, required checks not green, or the review
 *           is not open/mergeable
 *       502:
 *         description: The provider failed the merge (rate limit or 5xx)
 */
router.post(
  '/:ticketId/review/merge',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  validate(mergeReviewSchema),
  mergerOrHumanMergePermission,
  gitController.mergeReview
);

/**
 * @openapi
 * /git/{ticketId}/review/verification:
 *   get:
 *     tags: [Git]
 *     summary: Read the latest post-merge verification
 *     description: >
 *       fg-36d1: returns the verification row for the ticket's latest merged
 *       queue entry, its normalized check evidence, and the incident when the
 *       verification failed or timed out. Reads allow the project owner, a
 *       super admin or a granted ticket node.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     security:
 *       - ApiKeyAuth: []
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Latest verification (and incident, if any)
 *       404:
 *         description: No verification for this ticket
 */
router.get(
  '/:ticketId/review/verification',
  verifyTokenOrAgent,
  validatePathParams({ ticketId: idPathParam }),
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('worker', 'reviewer'),
  gitController.getReviewVerification
);

/**
 * @openapi
 * /git/{ticketId}/review/verify:
 *   post:
 *     tags: [Git]
 *     summary: Run or retry post-merge verification
 *     description: >
 *       fg-36d1: evaluates the latest merged queue entry for the ticket now
 *       (one provider snapshot). It is idempotent: a terminal verification is
 *       returned as-is and never opens a second incident. Human
 *       owner/super-admin only.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               provider: { type: string }
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Verification result
 *       403:
 *         description: Only the project owner or a super admin can verify a merge
 *       404:
 *         description: Project or ticket not found
 */
router.post(
  '/:ticketId/review/verify',
  verifyToken,
  validatePathParams({ ticketId: idPathParam }),
  requireAnyPermission('TICKET_STATUS_CHANGE'),
  validate(mergeVerifySchema),
  gitController.verifyReview
);

/**
 * @openapi
 * /git/{ticketId}/review/rollback:
 *   post:
 *     tags: [Git]
 *     summary: Open a revert PR/MR for a merged review
 *     description: >
 *       fg-36d2: rolls back a merged change without rewriting history. GitHub
 *       opens a revert pull request; GitLab creates a `vibecode/revert-*`
 *       branch, reverts the merge commit and opens a merge request. The merge
 *       commit is pinned from the incident, the incident is claimed once, the
 *       ticket moves back to `in_progress`, the rollback is audited and the
 *       project audience is notified. A fresh concurrent request returns
 *       `inProgress`; a stale claim is retried after 15 minutes. Human
 *       owner/super-admin only.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               incidentId: { type: string, format: uuid }
 *               expectedMergeCommitSha: { type: string, description: Pinned merge commit }
 *               reason: { type: string, maxLength: 1000 }
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Rollback request (or the already-requested incident)
 *       400:
 *         description: The incident has no merge commit
 *       403:
 *         description: Only the project owner or a super admin can roll back a merge
 *       404:
 *         description: No merge incident to roll back
 *       409:
 *         description: Closed incident, moved merge commit or an unsupported provider
 */
router.post(
  '/:ticketId/review/rollback',
  verifyToken,
  validatePathParams({ ticketId: idPathParam }),
  requireAnyPermission('TICKET_STATUS_CHANGE'),
  validate(rollbackSchema),
  gitController.rollbackReview
);

/**
 * @openapi
 * /git/{ticketId}/review/diff:
 *   get:
 *     tags: [Git]
 *     summary: Read the ticket review diff
 *     responses:
 *       200:
 *         description: Review files
 */
router.get('/:ticketId/review/diff', verifyToken, validatePathParams({ ticketId: idPathParam }), gitController.getReviewDiff);

module.exports = router;
