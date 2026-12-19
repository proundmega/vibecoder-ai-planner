const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { verifyToken, verifyTokenOrAgent } = require('../middleware/auth');
const { requireAnyPermission } = require('../middleware/permissions');
const { requireRuntime, requireTicketGrant } = require('../middleware/agentRole');
const { forTicketParam } = require('../middleware/agentProjectScope');
const {
  requireHumanStatusPermission,
  requireHumanProjectMembership,
} = require('../middleware/humanActor');
const { validate, validatePathParams } = require('../middleware/validate');
const { pathParams } = require('../validators/pathParams');
const {
  policySchema,
  globalControlSchema,
  canaryProjectSchema,
  canaryEvidenceSchema,
  specReviewSchema,
  assessmentSchema,
  decisionSchema,
  vetoSchema,
  cohortSchema,
  pauseSchema,
  resumePauseSchema,
  sampleRespondSchema,
  sampleListQuerySchema,
  metricsQuerySchema,
  rolloutEvaluateSchema,
} = require('../validators/autonomy');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const AutonomyRiskService = require('../services/AutonomyRiskService');
const AutonomyRolloutService = require('../services/AutonomyRolloutService');
const AutonomySamplingService = require('../services/AutonomySamplingService');
const AutonomyMetricsService = require('../services/AutonomyMetricsService');
const SpecReviewService = require('../services/SpecReviewService');
const AssessmentService = require('../services/AssessmentService');
const AutonomyGateService = require('../services/AutonomyGateService');
const CanaryEvidenceService = require('../services/CanaryEvidenceService');
const { ForbiddenError, NotFoundError } = require('../errors/HttpError');

/**
 * fg-52 core: autonomy policy, spec review, assessment and shadow decisions.
 */

function actor(req) {
  return {
    actorType: req.agent ? 'agent' : 'human',
    actorId: req.runtime?.id ?? req.agent?.id ?? req.user?.userId ?? req.user?.id ?? null,
  };
}

/**
 * pg serializes NUMERIC as a string. The assessment contract is numeric
 * (`confidence` in [0,1]), so normalize it at the API boundary for both the
 * state read and the assessment write response.
 */
function serializeAssessment(row) {
  if (!row) return row;
  return {
    ...row,
    confidence: row.confidence == null ? null : Number(row.confidence),
  };
}

async function requireProjectPolicyAccess(req, res, next) {
  try {
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw new NotFoundError('Project not found');
    }
    if (req.user?.role === 'super_admin') return next();
    const result = await pool.query(
      `SELECT p.owner_id,
              EXISTS (
                SELECT 1 FROM project_memberships pm
                 WHERE pm.project_id = p.id AND pm.user_id = $2
              ) AS is_member
         FROM projects p
        WHERE p.id = $1`,
      [projectId, req.user?.userId ?? req.user?.id]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundError('Project not found');
    if (Number(row.owner_id) !== Number(req.user?.userId ?? req.user?.id) && !row.is_member) {
      throw new ForbiddenError('Project membership required');
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

function requireSuperAdmin(req, res, next) {
  if (req.user?.role !== 'super_admin') {
    return next(new ForbiddenError('super_admin is required'));
  }
  return next();
}

function requireSecurityReviewApprover(req, res, next) {
  if (req.body?.kind === 'security_review' && req.user?.role !== 'super_admin') {
    return next(new ForbiddenError('security_review requires a super_admin approver'));
  }
  return next();
}

/**
 * @openapi
 * /projects/{projectId}/autonomy-policy:
 *   get:
 *     tags: [Projects]
 *     summary: Read the project autonomy policy
 *     responses:
 *       200: { description: Policy }
 */
router.get(
  '/projects/:projectId/autonomy-policy',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  async (req, res, next) => {
    try {
      const data = await AutonomyPolicyService.getProjectPolicy(req.params.projectId);
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy-policy:
 *   put:
 *     tags: [Projects]
 *     summary: Update the project autonomy policy (audited)
 *     responses:
 *       200: { description: Updated policy }
 */
router.put(
  '/projects/:projectId/autonomy-policy',
  verifyToken,
  requireAnyPermission('PROJECT_UPDATE'),
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  validate({ body: policySchema }),
  async (req, res, next) => {
    try {
      const { reason, ...patch } = req.body;
      const data = await AutonomyPolicyService.updateProjectPolicy(
        req.params.projectId,
        patch,
        { ...actor(req), reason: reason || null }
      );
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/global-control:
 *   get:
 *     tags: [Autonomy]
 *     summary: Read the platform-global autonomy kill switch
 *     responses:
 *       200: { description: Global control }
 */
router.get(
  '/autonomy/global-control',
  verifyToken,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const data = await AutonomyPolicyService.getGlobalControl();
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/global-control:
 *   put:
 *     tags: [Autonomy]
 *     summary: Update the platform-global kill switch or rollout stage (super_admin only)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               killSwitch: { type: boolean }
 *               rolloutStage: { type: string, enum: [off, auto_approve, low_risk] }
 *               reason: { type: string, nullable: true }
 *     responses:
 *       200: { description: Updated global control }
 *       409: { description: Canary evidence is missing or expired }
 */
router.put(
  '/autonomy/global-control',
  verifyToken,
  requireSuperAdmin,
  validate({ body: globalControlSchema }),
  async (req, res, next) => {
    try {
      const patch = {};
      if (req.body.killSwitch !== undefined) patch.killSwitch = req.body.killSwitch;
      if (req.body.rolloutStage !== undefined) patch.rolloutStage = req.body.rolloutStage;
      const data = await AutonomyPolicyService.updateGlobalControl(
        patch,
        { ...actor(req), reason: req.body.reason || null }
      );
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/canary-projects:
 *   get:
 *     tags: [Autonomy]
 *     summary: List projects on the auto-merge canary allowlist (super_admin only)
 *     responses:
 *       200:
 *         description: Canary projects
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       projectId: { type: integer }
 *                       projectName: { type: string, nullable: true }
 *                       enabledBy: { type: integer, nullable: true }
 *                       createdAt: { type: string, format: date-time }
 */
router.get(
  '/autonomy/canary-projects',
  verifyToken,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const data = await AutonomyPolicyService.listCanaryProjects();
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/canary-projects/{projectId}:
 *   put:
 *     tags: [Autonomy]
 *     summary: Add or remove a project from the canary allowlist (super_admin only)
 *     description: >
 *       Adding a project requires current shadow-smoke, calibration and
 *       security-review evidence. Removing it is immediate.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [enabled]
 *             properties:
 *               enabled: { type: boolean }
 *               reason: { type: string, nullable: true }
 *     responses:
 *       200: { description: Updated canary membership }
 *       409: { description: Canary evidence is missing or expired }
 */
router.put(
  '/autonomy/canary-projects/:projectId',
  verifyToken,
  requireSuperAdmin,
  validatePathParams({ projectId: pathParams.projectId }),
  validate({ body: canaryProjectSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyPolicyService.setCanaryProject(
        req.params.projectId,
        req.body.enabled,
        { ...actor(req), reason: req.body.reason || null }
      );
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/canary-evidence:
 *   get:
 *     tags: [Autonomy]
 *     summary: List platform-wide canary evidence (super_admin only)
 *     responses:
 *       200:
 *         description: Evidence rows and the completeness gate
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     evidence: { type: array, items: { type: object } }
 *                     gate: { type: object }
 */
router.get(
  '/autonomy/canary-evidence',
  verifyToken,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const [evidence, gate] = await Promise.all([
        CanaryEvidenceService.list(null),
        CanaryEvidenceService.gate(null),
      ]);
      return res.json({ success: true, data: { evidence, gate } });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/canary-evidence:
 *   post:
 *     tags: [Autonomy]
 *     summary: Record platform-wide canary evidence (super_admin only)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [kind, evidence, expiresAt]
 *             properties:
 *               projectId: { type: integer, nullable: true }
 *               kind: { type: string, enum: [shadow_smoke, calibration, security_review] }
 *               evidence: { type: object }
 *               expiresAt: { type: string, format: date-time }
 *               reason: { type: string, nullable: true }
 *     responses:
 *       201: { description: Evidence recorded }
 */
router.post(
  '/autonomy/canary-evidence',
  verifyToken,
  requireSuperAdmin,
  validate({ body: canaryEvidenceSchema }),
  async (req, res, next) => {
    try {
      const data = await CanaryEvidenceService.record(
        req.body.projectId ?? null,
        req.body,
        {
          actorType: 'human',
          actorId: req.user?.userId ?? req.user?.id ?? null,
          recordedBy: req.user?.userId ?? req.user?.id ?? null,
        }
      );
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/canary:
 *   get:
 *     tags: [Projects]
 *     summary: Read the project's canary stage, allowlist and evidence readiness
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Canary readiness including the effective kill switch
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     projectId: { type: integer }
 *                     rolloutStage: { type: string, enum: [off, auto_approve, low_risk] }
 *                     allowlisted: { type: boolean }
 *                     killSwitch: { type: boolean }
 *                     evidence: { type: object }
 *                     missingEvidence: { type: array, items: { type: string } }
 *                     keysAllowed:
 *                       type: object
 *                       properties:
 *                         auto_approve: { type: boolean }
 *                         auto_merge_low_risk: { type: boolean }
 *                     allowed:
 *                       type: object
 *                       properties:
 *                         auto_approve: { type: boolean }
 *                         auto_merge_low_risk: { type: boolean }
 */
router.get(
  '/projects/:projectId/autonomy/canary',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  async (req, res, next) => {
    try {
      const data = await AutonomyPolicyService.canaryState(req.params.projectId);
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/canary-evidence:
 *   get:
 *     tags: [Projects]
 *     summary: List a project's canary evidence and completeness gate
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Evidence rows and the gate
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     evidence: { type: array, items: { type: object } }
 *                     gate: { type: object }
 */
router.get(
  '/projects/:projectId/autonomy/canary-evidence',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  async (req, res, next) => {
    try {
      const [evidence, gate] = await Promise.all([
        CanaryEvidenceService.list(req.params.projectId),
        CanaryEvidenceService.gate(req.params.projectId),
      ]);
      return res.json({ success: true, data: { evidence, gate } });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/canary-evidence:
 *   post:
 *     tags: [Projects]
 *     summary: Record canary evidence for a project (human-recorded summary)
 *     description: >
 *       Evidence is a human-recorded summary of the shadow smoke, calibration
 *       or security review. Evidence is append-only and expires; a canary tier
 *       cannot be enabled without one current row of each kind. A
 *       security_review requires a super_admin approver.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [kind, evidence, expiresAt]
 *             properties:
 *               kind: { type: string, enum: [shadow_smoke, calibration, security_review] }
 *               evidence: { type: object }
 *               expiresAt: { type: string, format: date-time }
 *               reason: { type: string, nullable: true }
 *     responses:
 *       201: { description: Evidence recorded }
 *       403: { description: security_review requires a super_admin approver }
 */
router.post(
  '/projects/:projectId/autonomy/canary-evidence',
  verifyToken,
  requireAnyPermission('PROJECT_UPDATE'),
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  validate({ body: canaryEvidenceSchema }),
  requireSecurityReviewApprover,
  async (req, res, next) => {
    try {
      const data = await CanaryEvidenceService.record(
        req.params.projectId,
        req.body,
        {
          actorType: 'human',
          actorId: req.user?.userId ?? req.user?.id ?? null,
          recordedBy: req.user?.userId ?? req.user?.id ?? null,
        }
      );
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/autonomy:
 *   get:
 *     tags: [Autonomy]
 *     summary: Read the current spec review, assessment and decisions
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Autonomy state
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     specRevision: { type: string, nullable: true }
 *                     review:
 *                       type: object
 *                       nullable: true
 *                       properties:
 *                         id: { type: string }
 *                         spec_revision: { type: string }
 *                         round: { type: integer }
 *                         verdict: { type: string, enum: [approve, request_changes] }
 *                         findings: { type: array, items: { type: object } }
 *                         reviewer_agent: { type: string, nullable: true }
 *                         reviewer_model: { type: string, nullable: true }
 *                         created_at: { type: string, format: date-time }
 *                     assessment:
 *                       type: object
 *                       nullable: true
 *                       properties:
 *                         id: { type: string }
 *                         spec_revision: { type: string }
 *                         effort: { type: integer }
 *                         risk: { type: integer }
 *                         confidence:
 *                           type: number
 *                           description: Normalized to a number by the API
 *                         band: { type: string, enum: [low, medium, high] }
 *                         signals: { type: object }
 *                         missing_info: { type: array, items: { type: string } }
 *                         rationale: { type: string }
 *                         estimator_agent: { type: string, nullable: true }
 *                         estimator_model: { type: string, nullable: true }
 *                         created_at: { type: string, format: date-time }
 *                     policy:
 *                       type: object
 *                       description: Effective project autonomy policy
 *                     killSwitch:
 *                       type: object
 *                       description: >
 *                         Effective kill switch. `active` is the OR of the
 *                         environment, platform-global and project switches.
 *                       properties:
 *                         active: { type: boolean }
 *                         env: { type: boolean }
 *                         global: { type: boolean }
 *                         project: { type: boolean }
 *                     decisions:
 *                       type: array
 *                       items: { type: object }
 *       404: { description: Ticket not found }
 */
router.get(
  '/tickets/:ticketId/autonomy',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  async (req, res, next) => {
    try {
      const ticketId = req.params.ticketId;
      const [policy, decisions] = await Promise.all([
        pool.query(
          `SELECT t.project_id FROM tickets t WHERE t.id = $1 AND t.deleted_at IS NULL`,
          [ticketId]
        ),
        AutonomyGateService.listDecisions(ticketId, { limit: 20 }),
      ]);
      if (!policy.rows[0]) throw new NotFoundError('Ticket not found');
      const projectId = policy.rows[0].project_id;
      const projectPolicy = await AutonomyPolicyService.getProjectPolicy(projectId);
      // The agent must see the effective switch, not only the project row:
      // the env and platform-global stops also halt autonomy work.
      const killSwitch = await AutonomyPolicyService.killSwitchState(projectId);
      let revision = null;
      let review = null;
      let assessment = null;
      try {
        revision = await SpecReviewService.currentRevision(ticketId);
        review = await SpecReviewService.latestReview(ticketId, revision);
        assessment = await AssessmentService.latestAssessment(ticketId, revision);
      } catch (error) {
        if (!/no planning spec/.test(error.message)) throw error;
      }
      return res.json({
        success: true,
        data: {
          specRevision: revision,
          review,
          assessment: serializeAssessment(assessment),
          policy: projectPolicy,
          killSwitch,
          decisions,
        },
      });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/autonomy/spec-reviews:
 *   post:
 *     tags: [Autonomy]
 *     summary: Record a structured spec review for the current revision
 *     responses:
 *       201: { description: Review recorded }
 */
router.post(
  '/tickets/:ticketId/autonomy/spec-reviews',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('planner', 'reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: specReviewSchema }),
  async (req, res, next) => {
    try {
      const data = await SpecReviewService.recordReview(req.params.ticketId, req.body);
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/autonomy/assessments:
 *   post:
 *     tags: [Autonomy]
 *     summary: Record an effort/risk/confidence assessment for the current spec
 *     responses:
 *       201: { description: Assessment recorded }
 */
router.post(
  '/tickets/:ticketId/autonomy/assessments',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('planner', 'reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: assessmentSchema }),
  async (req, res, next) => {
    try {
      const data = await AssessmentService.recordAssessment(
        req.params.ticketId, req.body);
      return res.status(201).json({ success: true, data: serializeAssessment(data) });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/autonomy/decide:
 *   post:
 *     tags: [Autonomy]
 *     summary: Evaluate the deterministic gates and record a shadow decision
 *     responses:
 *       200: { description: Decision }
 */
router.post(
  '/tickets/:ticketId/autonomy/decide',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: decisionSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyGateService.decide(
        req.params.ticketId, req.body, actor(req));
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/autonomy/final-diff:
 *   post:
 *     tags: [Autonomy]
 *     summary: Re-score the actual diff before merge (D11)
 *     description: >
 *       Re-reads the provider diff, compares its file and line size with the
 *       assessment estimate signals, and records a final shadow decision. A
 *       larger diff or an unscored estimate downgrades to human; sensitive
 *       categories are still enforced by the unconditional baseline.
 *     parameters:
 *       - in: path
 *         name: ticketId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200: { description: Final-diff decision }
 *       404: { description: Ticket not found }
 */
router.post(
  '/tickets/:ticketId/autonomy/final-diff',
  verifyTokenOrAgent,
  requireRuntime('running'),
  forTicketParam(),
  requireTicketGrant('reviewer'),
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: decisionSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyGateService.decide(
        req.params.ticketId, { finalDiff: true }, actor(req));
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /tickets/{ticketId}/autonomy/veto:
 *   post:
 *     tags: [Autonomy]
 *     summary: Veto autonomy for a ticket (human)
 *     responses:
 *       201: { description: Veto recorded }
 */
router.post(
  '/tickets/:ticketId/autonomy/veto',
  verifyToken,
  requireHumanStatusPermission,
  requireHumanProjectMembership,
  validatePathParams({ ticketId: pathParams.ticketId }),
  validate({ body: vetoSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyGateService.veto(
        req.params.ticketId, req.body, actor(req));
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);


/**
 * @openapi
 * /projects/{projectId}/autonomy/template:
 *   get:
 *     tags: [Autonomy]
 *     summary: Read the effective risk template and bounded limits
 *     description: >
 *       Returns the effective policy template (conservative/standard/high_throughput),
 *       the project opt-in state, explainable limits and the sample rate. Templates
 *       never relax the fixed security baseline or fg-139 canary keys.
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Effective template and explanation defaults
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     projectId: { type: integer }
 *                     policyTemplate: { type: string, enum: [conservative, standard, high_throughput] }
 *                     templateEnabled: { type: boolean }
 *                     sampleRate: { type: number }
 *                     template: { type: object }
 *                     tiers: { type: array, items: { type: string } }
 *                     actions: { type: array, items: { type: string } }
 */
router.get(
  '/projects/:projectId/autonomy/template',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  async (req, res, next) => {
    try {
      const policy = await AutonomyPolicyService.getProjectPolicy(req.params.projectId);
      const effective = AutonomyRiskService.effectiveTemplateFromPolicy(policy);
      return res.json({
        success: true,
        data: {
          projectId: Number(req.params.projectId),
          policyTemplate: policy.policyTemplate || effective.template.name,
          templateEnabled: effective.templateEnabled,
          sampleRate: effective.template.sampleRate,
          template: effective.template,
          tiers: AutonomyRiskService.TIERS,
          actions: AutonomyRiskService.ACTIONS,
        },
      });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/metrics:
 *   get:
 *     tags: [Autonomy]
 *     summary: Bounded outcome, sampling and escaped-defect metrics
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: tier
 *         schema: { type: string, enum: [low, medium, high, critical] }
 *       - in: query
 *         name: template
 *         schema: { type: string, enum: [conservative, standard, high_throughput] }
 *       - in: query
 *         name: model
 *         schema: { type: string, maxLength: 120 }
 *     responses:
 *       200: { description: Project autonomy metrics }
 *       400: { description: Invalid date range or metric filter }
 */
router.get(
  '/projects/:projectId/autonomy/metrics',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  validate({ query: metricsQuerySchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyMetricsService.getProjectMetrics(
        req.params.projectId,
        req.query
      );
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/rollout:
 *   get:
 *     tags: [Autonomy]
 *     summary: Read effective cohort stage, pause markers and triggers for a project
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Effective rollout state
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     projectId: { type: integer }
 *                     rolloutStage: { type: string, enum: [off, auto_approve, low_risk] }
 *                     allowlisted: { type: boolean }
 *                     paused: { type: boolean }
 *                     cohort: { type: object, nullable: true }
 *                     pauseReasons: { type: array, items: { type: object } }
 *                     triggers: { type: array, items: { type: object } }
 *                     keysAllowed: { type: object }
 *                     allowed: { type: object }
 */
router.get(
  '/projects/:projectId/autonomy/rollout',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  async (req, res, next) => {
    try {
      const data = await AutonomyRolloutService.evaluateProject(req.params.projectId, {
        recordPause: false,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/samples:
 *   get:
 *     tags: [Autonomy]
 *     summary: List deterministic human audit samples for a project
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [pending, confirmed, vetoed, expired] }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200 }
 *     responses:
 *       200:
 *         description: Sample review rows (token-free evidence packets)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { type: array, items: { type: object } }
 */
router.get(
  '/projects/:projectId/autonomy/samples',
  verifyToken,
  validatePathParams({ projectId: pathParams.projectId }),
  requireProjectPolicyAccess,
  validate({ query: sampleListQuerySchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomySamplingService.listSamples(
        req.params.projectId,
        req.query
      );
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/samples/{sampleId}:
 *   get:
 *     tags: [Autonomy]
 *     summary: Read one audit sample with its curated evidence packet
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: sampleId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Sample review row }
 *       404: { description: Sample not found in the project }
 */
router.get(
  '/projects/:projectId/autonomy/samples/:sampleId',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    sampleId: pathParams.sampleId,
  }),
  requireProjectPolicyAccess,
  async (req, res, next) => {
    try {
      const data = await AutonomySamplingService.getSample(
        req.params.projectId,
        req.params.sampleId
      );
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

async function respondSample(req, res, next, forcedAction = null) {
  try {
    const data = await AutonomySamplingService.respond({
      projectId: req.params.projectId,
      sampleId: req.params.sampleId,
      action: forcedAction || req.body.action,
      rationale: req.body.rationale,
    }, {
      userId: req.user?.userId ?? req.user?.id ?? null,
      role: req.user?.role ?? 'member',
    });
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
}

/**
 * @openapi
 * /projects/{projectId}/autonomy/samples/{sampleId}/respond:
 *   post:
 *     tags: [Autonomy]
 *     summary: Confirm or veto a pending audit sample with a required rationale
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: sampleId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [action, rationale]
 *             properties:
 *               action: { type: string, enum: [confirm, veto] }
 *               rationale: { type: string, minLength: 1, maxLength: 2000 }
 *     responses:
 *       200: { description: Sample transitioned (or idempotent replay) }
 *       400: { description: Missing/oversized rationale or invalid action }
 *       403: { description: Project owner or super_admin required }
 *       409:
 *         description: Sample already resolved, expired or conflicted
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ApiResponse' }
 */
router.post(
  '/projects/:projectId/autonomy/samples/:sampleId/respond',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    sampleId: pathParams.sampleId,
  }),
  requireProjectPolicyAccess,
  validate({ body: sampleRespondSchema }),
  async (req, res, next) => respondSample(req, res, next)
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/samples/{sampleId}/confirm:
 *   post:
 *     tags: [Autonomy]
 *     summary: Confirm a pending audit sample (owner or super_admin)
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: sampleId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [rationale]
 *             properties:
 *               rationale: { type: string, minLength: 1, maxLength: 2000 }
 *     responses:
 *       200: { description: Sample confirmed (or idempotent replay) }
 *       400: { description: Missing or oversized rationale }
 *       403: { description: Project owner or super_admin required }
 *       409: { description: Sample already resolved, expired or conflicted }
 */
router.post(
  '/projects/:projectId/autonomy/samples/:sampleId/confirm',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    sampleId: pathParams.sampleId,
  }),
  requireProjectPolicyAccess,
  validate({ body: sampleRespondSchema.fork('action', (schema) => schema.optional()) }),
  async (req, res, next) => respondSample(req, res, next, 'confirm')
);

/**
 * @openapi
 * /projects/{projectId}/autonomy/samples/{sampleId}/veto:
 *   post:
 *     tags: [Autonomy]
 *     summary: Veto a pending audit sample and open an incident/rollback handoff
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: sampleId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [rationale]
 *             properties:
 *               rationale: { type: string, minLength: 1, maxLength: 2000 }
 *     responses:
 *       200: { description: Sample vetoed with incident handoff (or idempotent replay) }
 *       400: { description: Missing or oversized rationale }
 *       403: { description: Project owner or super_admin required }
 *       409: { description: Sample already resolved, expired or conflicted }
 */
router.post(
  '/projects/:projectId/autonomy/samples/:sampleId/veto',
  verifyToken,
  validatePathParams({
    projectId: pathParams.projectId,
    sampleId: pathParams.sampleId,
  }),
  requireProjectPolicyAccess,
  validate({ body: sampleRespondSchema.fork('action', (schema) => schema.optional()) }),
  async (req, res, next) => respondSample(req, res, next, 'veto')
);

/**
 * @openapi
 * /autonomy/rollout/cohorts:
 *   get:
 *     tags: [Autonomy]
 *     summary: List rollout cohorts (super_admin only)
 *     responses:
 *       200:
 *         description: Ordered cohorts with explicit project membership
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { type: array, items: { type: object } }
 */
router.get(
  '/autonomy/rollout/cohorts',
  verifyToken,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      return res.json({ success: true, data: await AutonomyRolloutService.listCohorts() });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/rollout/cohorts:
 *   post:
 *     tags: [Autonomy]
 *     summary: Create a rollout cohort (super_admin only, audited)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, stage]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 100 }
 *               stage: { type: string, enum: [off, auto_approve, low_risk] }
 *               percentage: { type: number, minimum: 0, maximum: 100 }
 *               rolloutEpoch: { type: integer, minimum: 1 }
 *               position: { type: integer, minimum: 0, maximum: 100000 }
 *               active: { type: boolean }
 *               projectIds:
 *                 type: array
 *                 maxItems: 1000
 *                 items: { type: integer }
 *               reason: { type: string, maxLength: 500, nullable: true }
 *     responses:
 *       201: { description: Cohort created }
 *       400: { description: Invalid cohort payload }
 *       403: { description: super_admin required }
 */
router.post(
  '/autonomy/rollout/cohorts',
  verifyToken,
  requireSuperAdmin,
  validate({ body: cohortSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyRolloutService.upsertCohort(req.body, {
        actorType: 'human',
        actorId: req.user?.userId ?? req.user?.id ?? null,
        reason: req.body.reason || null,
      });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/rollout/cohorts/{cohortId}:
 *   put:
 *     tags: [Autonomy]
 *     summary: Update a rollout cohort (super_admin only, audited)
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, stage]
 *             properties:
 *               name: { type: string, minLength: 1, maxLength: 100 }
 *               stage: { type: string, enum: [off, auto_approve, low_risk] }
 *               percentage: { type: number, minimum: 0, maximum: 100 }
 *               rolloutEpoch: { type: integer, minimum: 1 }
 *               position: { type: integer, minimum: 0, maximum: 100000 }
 *               active: { type: boolean }
 *               projectIds:
 *                 type: array
 *                 maxItems: 1000
 *                 items: { type: integer }
 *               reason: { type: string, maxLength: 500, nullable: true }
 *     responses:
 *       200: { description: Cohort updated }
 *       400: { description: Invalid cohort payload }
 *       403: { description: super_admin required }
 */
router.put(
  '/autonomy/rollout/cohorts/:cohortId',
  verifyToken,
  requireSuperAdmin,
  validatePathParams({ cohortId: pathParams.cohortId }),
  validate({ body: cohortSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyRolloutService.upsertCohort(req.body, {
        cohortId: req.params.cohortId,
        actorType: 'human',
        actorId: req.user?.userId ?? req.user?.id ?? null,
        reason: req.body.reason || null,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/rollout/cohorts/{cohortId}:
 *   delete:
 *     tags: [Autonomy]
 *     summary: Remove a rollout cohort immediately (super_admin only, audited)
 *     parameters:
 *       - in: path
 *         name: cohortId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Cohort removed }
 *       403: { description: super_admin required }
 */
router.delete(
  '/autonomy/rollout/cohorts/:cohortId',
  verifyToken,
  requireSuperAdmin,
  validatePathParams({ cohortId: pathParams.cohortId }),
  async (req, res, next) => {
    try {
      const data = await AutonomyRolloutService.removeCohort(req.params.cohortId, {
        actorType: 'human',
        actorId: req.user?.userId ?? req.user?.id ?? null,
        reason: req.body?.reason || null,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/rollout/pauses:
 *   get:
 *     tags: [Autonomy]
 *     summary: List active rollout pause markers (super_admin only)
 *     parameters:
 *       - in: query
 *         name: activeOnly
 *         schema: { type: boolean, default: true }
 *       - in: query
 *         name: projectId
 *         schema: { type: integer }
 *     responses:
 *       200: { description: Pause markers }
 *       403: { description: super_admin required }
 */
router.get(
  '/autonomy/rollout/pauses',
  verifyToken,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const activeOnly = String(req.query.activeOnly ?? 'true').toLowerCase() !== 'false';
      const projectId = req.query.projectId ? Number(req.query.projectId) : null;
      return res.json({
        success: true,
        data: await AutonomyRolloutService.listPauses({ activeOnly, projectId }),
      });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/rollout/pauses:
 *   post:
 *     tags: [Autonomy]
 *     summary: Create a manual rollout pause marker (super_admin only, audited)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [scope, reason]
 *             properties:
 *               scope: { type: string, enum: [global, cohort, project] }
 *               projectId: { type: integer, nullable: true }
 *               cohortId: { type: string, format: uuid, nullable: true }
 *               triggerCode: { type: string, maxLength: 64, nullable: true }
 *               reason: { type: string, minLength: 1, maxLength: 1000 }
 *     responses:
 *       201: { description: Pause marker created }
 *       400: { description: Invalid pause payload }
 *       403: { description: super_admin required }
 */
router.post(
  '/autonomy/rollout/pauses',
  verifyToken,
  requireSuperAdmin,
  validate({ body: pauseSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyRolloutService.createManualPause({
        ...req.body,
        actorType: 'human',
        actorId: req.user?.userId ?? req.user?.id ?? null,
      });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/rollout/pauses/{pauseId}/resume:
 *   post:
 *     tags: [Autonomy]
 *     summary: Resume a rollout pause after fresh evidence is verified (super_admin only)
 *     parameters:
 *       - in: path
 *         name: pauseId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, maxLength: 1000, nullable: true }
 *     responses:
 *       200: { description: Pause resumed }
 *       403: { description: super_admin required }
 *       409: { description: Canary evidence is missing or expired }
 */
router.post(
  '/autonomy/rollout/pauses/:pauseId/resume',
  verifyToken,
  requireSuperAdmin,
  validatePathParams({ pauseId: pathParams.pauseId }),
  validate({ body: resumePauseSchema }),
  async (req, res, next) => {
    try {
      const data = await AutonomyRolloutService.resumePause(req.params.pauseId, {
        actorType: 'human',
        actorId: req.user?.userId ?? req.user?.id ?? null,
        reason: req.body?.reason || null,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * @openapi
 * /autonomy/rollout/evaluate:
 *   post:
 *     tags: [Autonomy]
 *     summary: Evaluate rollout triggers for one project or a bounded batch (super_admin only)
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               projectId: { type: integer }
 *               limit: { type: integer, minimum: 1, maximum: 500 }
 *               recordPause: { type: boolean, default: true }
 *     responses:
 *       200: { description: Effective rollout state or bounded evaluation summary }
 *       403: { description: super_admin required }
 */
router.post(
  '/autonomy/rollout/evaluate',
  verifyToken,
  requireSuperAdmin,
  validate({ body: rolloutEvaluateSchema }),
  async (req, res, next) => {
    try {
      if (req.body?.projectId) {
        const data = await AutonomyRolloutService.evaluateProject(req.body.projectId, {
          recordPause: req.body.recordPause !== false,
          actorType: 'human',
          actorId: req.user?.userId ?? req.user?.id ?? null,
        });
        return res.json({ success: true, data });
      }
      const data = await AutonomyRolloutService.evaluateAllProjects({
        limit: req.body?.limit,
        recordPause: req.body?.recordPause !== false,
        actorType: 'human',
        actorId: req.user?.userId ?? req.user?.id ?? null,
      });
      return res.json({ success: true, data });
    } catch (error) {
      return next(error);
    }
  }
);

module.exports = router;
