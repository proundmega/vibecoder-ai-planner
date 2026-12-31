const express = require('express');
const { verifyToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const agentEnrollmentRateLimit = require('../middleware/agentEnrollmentRateLimit');
const ProviderRegistryService = require('../services/ProviderRegistryService');
const {
  credentialCreateSchema,
  credentialUpdateSchema,
  modelCreateSchema,
  modelPatchSchema,
} = require('../validators/providerRegistry');

const router = express.Router();

function errorBody(code, message) {
  return { success: false, error: { code, message } };
}

function fail(res, error) {
  if (error.status) {
    const body = errorBody(error.code, error.message);
    if (error.details) body.error.details = error.details;
    return res.status(error.status).json(body);
  }
  return res.status(500).json(errorBody('INTERNAL_SERVER_ERROR', 'Request failed'));
}

router.get('/provider-credentials', verifyToken, async (req, res, next) => {
  try {
    const data = await ProviderRegistryService.list(req.user);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

router.post(
  '/provider-credentials',
  verifyToken,
  validate(credentialCreateSchema),
  async (req, res, next) => {
    try {
      const data = await ProviderRegistryService.create(req.user, {
        projectId: req.body.projectId ?? null,
        name: req.body.name,
        providerType: req.body.providerType,
        apiKey: req.body.apiKey,
        baseUrl: req.body.baseUrl || null,
      });
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.patch(
  '/provider-credentials/:id',
  verifyToken,
  validate(credentialUpdateSchema),
  async (req, res, next) => {
    try {
      const data = await ProviderRegistryService.update(req.user, req.params.id, req.body);
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

/**
 * @openapi
 * /v1/provider-credentials/{id}/versions:
 *   get:
 *     tags: [ProviderCredentials]
 *     summary: List credential secret versions (metadata only, never secrets)
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Bounded newest-first credential version metadata
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [id, credential_id, version_number, api_key_masked, is_active, created_at]
 *                     properties:
 *                       id: { $ref: '#/components/schemas/NumericId' }
 *                       credential_id: { $ref: '#/components/schemas/NumericId' }
 *                       version_number: { type: integer, minimum: 1 }
 *                       label: { type: string, nullable: true }
 *                       provider_type: { type: string, nullable: true }
 *                       base_url: { type: string, nullable: true }
 *                       api_key_masked: { type: string }
 *                       model_info:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             model: { type: string }
 *                             display_name: { type: string, nullable: true }
 *                       metadata: { type: object }
 *                       created_by: { $ref: '#/components/schemas/NumericId', nullable: true }
 *                       actor_name: { type: string, nullable: true }
 *                       actor_email: { type: string, nullable: true }
 *                       is_active: { type: boolean }
 *                       created_at: { type: string, format: date-time }
 *       401:
 *         description: Authentication required
 *       404:
 *         description: Credential not found or not visible to the caller
 */
router.get('/provider-credentials/:id/versions', verifyToken, async (req, res, next) => {
  try {
    const data = await ProviderRegistryService.listVersions(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

/**
 * @openapi
 * /v1/provider-credentials/{id}/versions/{versionId}/rollback:
 *   post:
 *     tags: [ProviderCredentials]
 *     summary: Atomically roll back a credential to an earlier secret version
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *       - in: path
 *         name: versionId
 *         required: true
 *         schema: { $ref: '#/components/schemas/NumericId' }
 *     responses:
 *       200:
 *         description: Prior version activated (or already active); history preserved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [success, data]
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   required: [credential, version, changed]
 *                   properties:
 *                     changed: { type: boolean }
 *                     credential: { type: object }
 *                     version: { type: object }
 *       401:
 *         description: Authentication required
 *       404:
 *         description: Credential or version not found for this owner/project
 */
router.post(
  '/provider-credentials/:id/versions/:versionId/rollback',
  verifyToken,
  async (req, res, next) => {
    try {
      const data = await ProviderRegistryService.rollbackVersion(
        req.user, req.params.id, req.params.versionId
      );
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.delete('/provider-credentials/:id', verifyToken, async (req, res, next) => {
  try {
    const data = await ProviderRegistryService.remove(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

router.get('/provider-credentials/:id/models', verifyToken, async (req, res, next) => {
  try {
    const data = await ProviderRegistryService.listModels(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

router.post(
  '/provider-credentials/:id/discover',
  verifyToken,
  agentEnrollmentRateLimit({ max: 10, windowMs: 60 * 1000, scope: 'provider-discover' }),
  async (req, res, next) => {
  try {
    const data = await ProviderRegistryService.discover(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
  }
);

router.post(
  '/provider-credentials/:id/models',
  verifyToken,
  validate(modelCreateSchema),
  async (req, res, next) => {
    try {
      const data = await ProviderRegistryService.addModel(req.user, req.params.id, req.body);
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.patch(
  '/provider-models/:id',
  verifyToken,
  validate(modelPatchSchema),
  async (req, res, next) => {
    try {
      const data = await ProviderRegistryService.patchModel(req.user, req.params.id, req.body);
      res.json({ success: true, data });
    } catch (error) {
      if (error.status) return fail(res, error);
      next(error);
    }
  }
);

router.delete('/provider-models/:id', verifyToken, async (req, res, next) => {
  try {
    const data = await ProviderRegistryService.removeModel(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
});

router.post(
  '/provider-models/:id/test',
  verifyToken,
  agentEnrollmentRateLimit({ max: 20, windowMs: 60 * 1000, scope: 'provider-test' }),
  async (req, res, next) => {
  try {
    const data = await ProviderRegistryService.testModel(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status) return fail(res, error);
    next(error);
  }
  }
);

module.exports = router;
