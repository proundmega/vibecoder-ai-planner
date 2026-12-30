const request = require('supertest');

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(() => ({ userId: 1, id: 1, role: 'super_admin', email: 'admin@test.com' })),
}));

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../services/AgentNodeService', () => ({
  authenticateAccessToken: jest.fn(),
  getRuntimeForNode: jest.fn(),
}));

jest.mock('../services/AutonomyPolicyService', () => ({
  getProjectPolicy: jest.fn(),
  updateProjectPolicy: jest.fn(),
  getGlobalControl: jest.fn(),
  updateGlobalControl: jest.fn(),
  killSwitchState: jest.fn(),
  listCanaryProjects: jest.fn(),
  setCanaryProject: jest.fn(),
  canaryState: jest.fn(),
}));

jest.mock('../services/CanaryEvidenceService', () => ({
  record: jest.fn(),
  list: jest.fn(),
  gate: jest.fn(),
  requireComplete: jest.fn(),
}));

jest.mock('../services/SpecReviewService', () => ({
  currentRevision: jest.fn(),
  latestReview: jest.fn(),
  recordReview: jest.fn(),
}));

jest.mock('../services/AssessmentService', () => ({
  latestAssessment: jest.fn(),
  recordAssessment: jest.fn(),
}));

jest.mock('../services/AutonomyGateService', () => ({
  decide: jest.fn(),
  listDecisions: jest.fn(),
  veto: jest.fn(),
}));

jest.mock('../services/AutonomyRiskService', () => ({
  TIERS: ['low', 'medium', 'high', 'critical'],
  ACTIONS: ['off', 'shadow', 'auto_approve', 'auto_merge_low_risk'],
  effectiveTemplateFromPolicy: jest.fn(),
}));

jest.mock('../services/AutonomyRolloutService', () => ({
  listCohorts: jest.fn(),
  upsertCohort: jest.fn(),
  removeCohort: jest.fn(),
  listPauses: jest.fn(),
  createManualPause: jest.fn(),
  resumePause: jest.fn(),
  evaluateProject: jest.fn(),
  evaluateAllProjects: jest.fn(),
}));

jest.mock('../services/AutonomySamplingService', () => ({
  listSamples: jest.fn(),
  getSample: jest.fn(),
  respond: jest.fn(),
}));

jest.mock('../services/AutonomyMetricsService', () => ({
  getProjectMetrics: jest.fn(),
}));

const app = require('../index');
const jsonwebtoken = require('jsonwebtoken');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const SpecReviewService = require('../services/SpecReviewService');
const AssessmentService = require('../services/AssessmentService');
const AutonomyGateService = require('../services/AutonomyGateService');
const CanaryEvidenceService = require('../services/CanaryEvidenceService');
const AutonomyRiskService = require('../services/AutonomyRiskService');
const AutonomyRolloutService = require('../services/AutonomyRolloutService');
const AutonomySamplingService = require('../services/AutonomySamplingService');
const AutonomyMetricsService = require('../services/AutonomyMetricsService');

const TICKET_ID = '42';
const PROJECT_ID = '5';
const SHA = 'a'.repeat(64);
const SAMPLE_ID = '11111111-1111-4111-8111-111111111111';
const COHORT_ID = '22222222-2222-4222-8222-222222222222';
const PAUSE_ID = '33333333-3333-4333-8333-333333333333';

function jwt() {
  return { Authorization: 'Bearer mock-token' };
}

function mockReviewerRuntime() {
  AgentNodeService.authenticateAccessToken.mockResolvedValue({
    status: 'ok',
    node: { id: 12, owner_id: 7 },
  });
  AgentNodeService.getRuntimeForNode.mockResolvedValue({
    id: 3,
    role: 'reviewer',
    status: 'running',
    current_project_id: 5,
  });
  pool.query.mockImplementation((sql) => {
    if (sql.includes('SELECT project_id FROM tickets')
        || sql.includes('SELECT t.project_id FROM tickets')) {
      return Promise.resolve({ rows: [{ project_id: 5 }] });
    }
    if (sql.includes('FROM tickets') && sql.includes('WHERE id = $1')) {
      return Promise.resolve({ rows: [{
        id: 42, project_id: 5, title: 'T', status: 'review', phase: 'review',
      }] });
    }
    if (sql.includes('SELECT id FROM tickets')) {
      return Promise.resolve({ rows: [{ id: 42 }] });
    }
    if (sql.includes('FROM agent_node_grants')) {
      return Promise.resolve({ rows: [{ id: 1 }] });
    }
    if (sql.includes('SELECT p.owner_id')) {
      return Promise.resolve({ rows: [{ owner_id: 1, is_member: false }] });
    }
    if (sql.includes('SELECT id, name FROM projects')) {
      return Promise.resolve({ rows: [{ id: 5, name: 'Project' }] });
    }
    return Promise.resolve({ rows: [] });
  });
}

function agentRequest(path) {
  return request(app)
    .post(`/api/v1${path}`)
    .set('X-API-Key', 'at_valid')
    .set('X-Agent-Runtime', '3');
}

describe('fg-52 autonomy routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReviewerRuntime();
    AutonomyPolicyService.getProjectPolicy.mockResolvedValue({ mode: 'shadow' });
    AutonomyPolicyService.updateProjectPolicy.mockResolvedValue({ mode: 'shadow' });
    AutonomyPolicyService.getGlobalControl.mockResolvedValue({ killSwitch: false });
    AutonomyPolicyService.updateGlobalControl.mockResolvedValue({ killSwitch: true });
    AutonomyPolicyService.killSwitchState.mockResolvedValue({
      active: false, env: false, global: false, project: false,
    });
    SpecReviewService.recordReview.mockResolvedValue({ id: 'review-1', verdict: 'approve' });
    AssessmentService.recordAssessment.mockResolvedValue({ id: 'assessment-1', effort: 10 });
    AutonomyGateService.decide.mockResolvedValue({ decision: 'would_merge', reasons: [] });
    AutonomyGateService.listDecisions.mockResolvedValue([]);
    AutonomyGateService.veto.mockResolvedValue({ id: 'decision-1', decision: 'vetoed' });
    AutonomyPolicyService.listCanaryProjects.mockResolvedValue([]);
    AutonomyPolicyService.setCanaryProject.mockResolvedValue({ projectId: 5, canary: true });
    CanaryEvidenceService.record.mockResolvedValue({ id: 'evidence-1', kind: 'shadow_smoke' });
    CanaryEvidenceService.list.mockResolvedValue([]);
    CanaryEvidenceService.gate.mockResolvedValue({ ok: false, missing: ['security_review'], evidence: {} });
    AutonomyRiskService.effectiveTemplateFromPolicy.mockImplementation((policy = {}) => ({
      templateEnabled: policy.templateEnabled === true,
      template: {
        name: policy.policyTemplate || 'conservative',
        maxTier: 'low',
        allowedAction: 'shadow',
        dailyCap: 2,
        sampleRate: 100,
      },
    }));
    AutonomyRolloutService.listCohorts.mockResolvedValue([]);
    AutonomyRolloutService.upsertCohort.mockResolvedValue({ id: COHORT_ID, name: 'wave-1' });
    AutonomyRolloutService.removeCohort.mockResolvedValue({ id: COHORT_ID, removed: true });
    AutonomyRolloutService.listPauses.mockResolvedValue([]);
    AutonomyRolloutService.createManualPause.mockResolvedValue({
      created: true, pause: { id: PAUSE_ID, active: true },
    });
    AutonomyRolloutService.resumePause.mockResolvedValue({ id: PAUSE_ID, active: false });
    AutonomyRolloutService.evaluateProject.mockResolvedValue({
      projectId: 5, rolloutStage: 'off', allowed: {}, paused: false, triggers: [],
    });
    AutonomyRolloutService.evaluateAllProjects.mockResolvedValue({
      evaluated: 1, paused: 0, errors: 0, projects: [],
    });
    AutonomySamplingService.listSamples.mockResolvedValue([]);
    AutonomySamplingService.getSample.mockResolvedValue({ id: SAMPLE_ID, status: 'pending' });
    AutonomySamplingService.respond.mockResolvedValue({
      sample: { id: SAMPLE_ID, status: 'confirmed' },
      idempotent: false,
      action: 'confirm',
    });
    AutonomyMetricsService.getProjectMetrics.mockResolvedValue({
      projectId: 5, decisions: { total: 0 }, samples: {}, merge: {}, rates: {},
    });
  });

  test('reads and updates the project policy', async () => {
    const read = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy-policy`)
      .set(jwt());
    expect(read.statusCode).toBe(200);
    expect(AutonomyPolicyService.getProjectPolicy).toHaveBeenCalledWith(PROJECT_ID);

    const write = await request(app)
      .put(`/api/v1/projects/${PROJECT_ID}/autonomy-policy`)
      .set(jwt())
      .send({ mode: 'shadow', additionalDenyPaths: ['frontend/src/views/**'] });
    expect(write.statusCode).toBe(200);
    expect(AutonomyPolicyService.updateProjectPolicy).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({
        mode: 'shadow',
        additionalDenyPaths: ['frontend/src/views/**'],
      }),
      expect.objectContaining({ actorType: 'human' })
    );
  });

  test('FR1 accepts bounded per-project overrides and rejects out-of-range values', async () => {
    AutonomyPolicyService.updateProjectPolicy.mockResolvedValue({
      projectId: 5, mode: 'shadow', maxEffort: 20,
      additionalRequiredGates: ['lint'], maxAutoMergesPerDay: 2,
    });
    const response = await request(app)
      .put(`/api/v1/projects/${PROJECT_ID}/autonomy-policy`)
      .set(jwt())
      .send({
        mode: 'shadow',
        maxEffort: 20,
        maxRisk: 15,
        minConfidence: 0.9,
        maxReviewRounds: 2,
        maxAutoMergesPerDay: 2,
        requireTests: false,
        maxFiles: 5,
        maxChangedLines: 100,
        additionalRequiredGates: ['lint'],
      });
    expect(response.statusCode).toBe(200);
    expect(AutonomyPolicyService.updateProjectPolicy).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({
        maxEffort: 20,
        maxRisk: 15,
        minConfidence: 0.9,
        maxReviewRounds: 2,
        maxAutoMergesPerDay: 2,
        requireTests: false,
        maxFiles: 5,
        maxChangedLines: 100,
        additionalRequiredGates: ['lint'],
      }),
      expect.objectContaining({ actorType: 'human' })
    );

    AutonomyPolicyService.updateProjectPolicy.mockClear();
    const invalid = await request(app)
      .put(`/api/v1/projects/${PROJECT_ID}/autonomy-policy`)
      .set(jwt())
      .send({ mode: 'shadow', maxEffort: 101, minConfidence: 2 });
    expect(invalid.statusCode).toBe(400);
    expect(AutonomyPolicyService.updateProjectPolicy).not.toHaveBeenCalled();
  });

  test('super_admin can read and update the global control', async () => {
    const read = await request(app)
      .get('/api/v1/autonomy/global-control')
      .set(jwt());
    expect(read.statusCode).toBe(200);

    const write = await request(app)
      .put('/api/v1/autonomy/global-control')
      .set(jwt())
      .send({ killSwitch: true, reason: 'incident' });
    expect(write.statusCode).toBe(200);
    expect(AutonomyPolicyService.updateGlobalControl).toHaveBeenCalledWith(
      { killSwitch: true },
      expect.objectContaining({ reason: 'incident' })
    );
  });

  test('updates the global rollout stage', async () => {
    const write = await request(app)
      .put('/api/v1/autonomy/global-control')
      .set(jwt())
      .send({ rolloutStage: 'low_risk' });
    expect(write.statusCode).toBe(200);
    expect(AutonomyPolicyService.updateGlobalControl).toHaveBeenCalledWith(
      { rolloutStage: 'low_risk' },
      expect.objectContaining({ actorType: 'human' })
    );
  });

  test('manages the canary allowlist', async () => {
    const read = await request(app)
      .get('/api/v1/autonomy/canary-projects')
      .set(jwt());
    expect(read.statusCode).toBe(200);

    const write = await request(app)
      .put(`/api/v1/autonomy/canary-projects/${PROJECT_ID}`)
      .set(jwt())
      .send({ enabled: true, reason: 'pilot' });
    expect(write.statusCode).toBe(200);
    expect(AutonomyPolicyService.setCanaryProject).toHaveBeenCalledWith(
      PROJECT_ID,
      true,
      expect.objectContaining({ reason: 'pilot' })
    );
  });

  test('records platform and project canary evidence', async () => {
    const platform = await request(app)
      .post('/api/v1/autonomy/canary-evidence')
      .set(jwt())
      .send({
        kind: 'security_review',
        evidence: { reviewer: 'security' },
        expiresAt: '2027-01-01T00:00:00Z',
      });
    expect(platform.statusCode).toBe(201);
    expect(CanaryEvidenceService.record).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ kind: 'security_review' }),
      expect.objectContaining({ actorType: 'human' })
    );

    const project = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/autonomy/canary-evidence`)
      .set(jwt())
      .send({
        kind: 'shadow_smoke',
        evidence: { decisions: 3 },
        expiresAt: '2027-01-01T00:00:00Z',
      });
    expect(project.statusCode).toBe(201);
    expect(CanaryEvidenceService.record).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({ kind: 'shadow_smoke' }),
      expect.objectContaining({ actorType: 'human' })
    );
  });

  test('reads the project canary readiness state', async () => {
    AutonomyPolicyService.canaryState.mockResolvedValue({
      projectId: 5,
      rolloutStage: 'low_risk',
      allowlisted: true,
      killSwitch: false,
      evidence: {},
      missingEvidence: [],
      keysAllowed: { auto_approve: true, auto_merge_low_risk: true },
      allowed: { auto_approve: true, auto_merge_low_risk: true },
    });
    const response = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/canary`)
      .set(jwt());
    expect(response.statusCode).toBe(200);
    expect(response.body.data.allowed.auto_merge_low_risk).toBe(true);
    expect(AutonomyPolicyService.canaryState).toHaveBeenCalledWith(PROJECT_ID);
  });

  test('only a super_admin can record a project security review', async () => {
    pool.query.mockImplementation(() => Promise.resolve({
      rows: [{ owner_id: 2, is_member: true }],
    }));
    jsonwebtoken.verify.mockReturnValueOnce({
      userId: 2, id: 2, role: 'project_admin', email: 'admin@test.com',
    });
    const denied = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/autonomy/canary-evidence`)
      .set(jwt())
      .send({
        kind: 'security_review',
        evidence: { reviewer: 'project admin' },
        expiresAt: '2027-01-01T00:00:00Z',
      });
    expect(denied.statusCode).toBe(403);
    expect(CanaryEvidenceService.record).not.toHaveBeenCalled();

    const allowed = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/autonomy/canary-evidence`)
      .set(jwt())
      .send({
        kind: 'shadow_smoke',
        evidence: { decisions: 2 },
        expiresAt: '2027-01-01T00:00:00Z',
      });
    expect(allowed.statusCode).toBe(201);
    expect(CanaryEvidenceService.record).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({ kind: 'shadow_smoke' }),
      expect.objectContaining({ actorType: 'human' })
    );
  });

  test('records a spec review from a reviewer runtime', async () => {
    const response = await agentRequest(`/tickets/${TICKET_ID}/autonomy/spec-reviews`)
      .send({ verdict: 'approve', findings: [] });
    expect(response.statusCode).toBe(201);
    expect(SpecReviewService.recordReview).toHaveBeenCalledWith(
      TICKET_ID, expect.objectContaining({ verdict: 'approve' }));
  });

  test('records an assessment from a reviewer runtime with numeric confidence', async () => {
    AssessmentService.recordAssessment.mockResolvedValueOnce({
      id: 'assessment-1', effort: 10, risk: 10, confidence: '0.90', band: 'low',
    });
    const response = await agentRequest(`/tickets/${TICKET_ID}/autonomy/assessments`)
      .send({ effort: 10, risk: 10, confidence: 0.9, rationale: 'small' });
    expect(response.statusCode).toBe(201);
    expect(AssessmentService.recordAssessment).toHaveBeenCalledWith(
      TICKET_ID, expect.objectContaining({ effort: 10 }));
    expect(response.body.data.confidence).toBe(0.9);
    expect(typeof response.body.data.confidence).toBe('number');
  });

  test('records a shadow decision', async () => {
    const response = await agentRequest(`/tickets/${TICKET_ID}/autonomy/decide`)
      .send({});
    expect(response.statusCode).toBe(200);
    expect(AutonomyGateService.decide).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({}),
      expect.objectContaining({ actorType: 'agent' })
    );
  });

  test('records a final-diff re-score', async () => {
    const response = await agentRequest(`/tickets/${TICKET_ID}/autonomy/final-diff`)
      .send({});
    expect(response.statusCode).toBe(200);
    expect(AutonomyGateService.decide).toHaveBeenCalledWith(
      TICKET_ID,
      { finalDiff: true },
      expect.objectContaining({ actorType: 'agent' })
    );
  });

  test('documents the canary endpoints with path params, request bodies and typed clients', () => {
    const fs = require('fs');
    const path = require('path');
    const spec = require('../api/openapi-generated.json');
    const hasProjectParam = (pathName, method) => {
      expect(spec.paths[pathName][method].parameters).toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'path', name: 'projectId', required: true }),
      ]));
    };

    hasProjectParam('/autonomy/canary-projects/{projectId}', 'put');
    expect(spec.paths['/autonomy/canary-projects/{projectId}'].put.requestBody)
      .toBeDefined();
    expect(spec.paths['/autonomy/canary-evidence'].post.requestBody).toBeDefined();
    expect(spec.paths['/autonomy/global-control'].put.requestBody).toBeDefined();
    hasProjectParam('/projects/{projectId}/autonomy/canary', 'get');
    hasProjectParam('/projects/{projectId}/autonomy/canary-evidence', 'get');
    hasProjectParam('/projects/{projectId}/autonomy/canary-evidence', 'post');
    expect(spec.paths['/projects/{projectId}/autonomy/canary-evidence'].post.requestBody)
      .toBeDefined();

    const generated = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/api/generated/services/AutonomyService.ts'),
      'utf8'
    );
    expect(generated).toMatch(
      /putAutonomyCanaryProjects\(\s*projectId: NumericId,\s*requestBody:/);
    expect(generated).toMatch(/postAutonomyCanaryEvidence\(\s*requestBody:/);
    expect(generated).toMatch(/putAutonomyGlobalControl\(\s*requestBody:/);
    const projectsGenerated = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/api/generated/services/ProjectsService.ts'),
      'utf8'
    );
    expect(projectsGenerated).toMatch(
      /getProjectsAutonomyCanary\(\s*projectId: NumericId,/);
    expect(projectsGenerated).toMatch(
      /getProjectsAutonomyCanaryEvidence\(\s*projectId: NumericId,/);
    expect(projectsGenerated).toMatch(
      /postProjectsAutonomyCanaryEvidence\(\s*projectId: NumericId,\s*requestBody:/);

    const wrapper = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/api/autonomy.ts'),
      'utf8'
    );
    for (const fn of [
      'updateGlobalRolloutStage',
      'fetchCanaryProjects',
      'updateCanaryProject',
      'fetchProjectCanaryState',
      'fetchProjectCanaryEvidence',
      'recordProjectCanaryEvidence',
      'fetchPlatformCanaryEvidence',
      'recordPlatformCanaryEvidence',
    ]) {
      expect(wrapper).toContain(`export function ${fn}`);
    }
  });

  test('documents the final-diff ticket path for the generated client', () => {
    const spec = require('../api/openapi-generated.json');
    const operation = spec.paths['/tickets/{ticketId}/autonomy/final-diff'].post;
    expect(operation.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ in: 'path', name: 'ticketId', required: true }),
    ]));
    const generated = require('fs').readFileSync(
      require('path').join(__dirname, '../../../frontend/src/api/generated/services/AutonomyService.ts'),
      'utf8'
    );
    expect(generated).toContain('postTicketsAutonomyFinalDiff(');
    expect(generated).toContain('ticketId: NumericId');
  });

  test('reads the autonomy state including the effective kill switch', async () => {
    SpecReviewService.currentRevision.mockResolvedValue(SHA);
    SpecReviewService.latestReview.mockResolvedValue({ verdict: 'approve' });
    AssessmentService.latestAssessment.mockResolvedValue({
      effort: 10, risk: 5, confidence: '0.90', band: 'low',
    });
    AutonomyPolicyService.killSwitchState.mockResolvedValue({
      active: true, env: false, global: true, project: false,
    });
    const response = await request(app)
      .get(`/api/v1/tickets/${TICKET_ID}/autonomy`)
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');
    expect(response.statusCode).toBe(200);
    expect(response.body.data.specRevision).toBe(SHA);
    expect(response.body.data.assessment.confidence).toBe(0.9);
    expect(typeof response.body.data.assessment.confidence).toBe('number');
    expect(AutonomyPolicyService.killSwitchState).toHaveBeenCalledWith(5);
    expect(response.body.data.killSwitch).toEqual({
      active: true, env: false, global: true, project: false,
    });
  });

  test('a human can veto autonomy', async () => {
    const response = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/autonomy/veto`)
      .set(jwt())
      .send({ reason: 'review it myself' });
    expect(response.statusCode).toBe(201);
    expect(AutonomyGateService.veto).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({ reason: 'review it myself' }),
      expect.objectContaining({ actorType: 'human' })
    );
  });

  test('fg-156 reads effective risk template with bounded limits', async () => {
    AutonomyPolicyService.getProjectPolicy.mockResolvedValueOnce({
      policyTemplate: 'standard', templateEnabled: true, sampleRate: 25,
    });
    const response = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/template`)
      .set(jwt());
    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      projectId: 5,
      policyTemplate: 'standard',
      templateEnabled: true,
      sampleRate: 100,
      template: expect.objectContaining({
        name: 'standard', maxTier: 'low', allowedAction: 'shadow',
        dailyCap: 2, sampleRate: 100,
      }),
      tiers: ['low', 'medium', 'high', 'critical'],
      actions: ['off', 'shadow', 'auto_approve', 'auto_merge_low_risk'],
    });
    expect(AutonomyRiskService.effectiveTemplateFromPolicy).toHaveBeenCalledWith({
      policyTemplate: 'standard', templateEnabled: true, sampleRate: 25,
    });
  });

  test('fg-156 reads scoped outcome metrics with validated filters', async () => {
    const response = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/metrics`)
      .query({ from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', tier: 'low', template: 'standard', model: 'claude' })
      .set(jwt());
    expect(response.statusCode).toBe(200);
    expect(AutonomyMetricsService.getProjectMetrics).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({ tier: 'low', template: 'standard', model: 'claude' })
    );

    const invalid = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/metrics`)
      .query({ tier: 'legendary' })
      .set(jwt());
    expect(invalid.statusCode).toBe(400);
  });

  test('fg-156 reads effective rollout state without persisting a pause', async () => {
    const response = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/rollout`)
      .set(jwt());
    expect(response.statusCode).toBe(200);
    expect(AutonomyRolloutService.evaluateProject).toHaveBeenCalledWith(
      PROJECT_ID, { recordPause: false }
    );
  });

  test('fg-156 lists/fetches samples and records rationale-gated confirm or veto', async () => {
    const list = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/samples`)
      .query({ status: 'pending', limit: 10 })
      .set(jwt());
    expect(list.statusCode).toBe(200);
    expect(AutonomySamplingService.listSamples).toHaveBeenCalledWith(
      PROJECT_ID, expect.objectContaining({ status: 'pending', limit: 10 })
    );

    const detail = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/samples/${SAMPLE_ID}`)
      .set(jwt());
    expect(detail.statusCode).toBe(200);
    expect(AutonomySamplingService.getSample).toHaveBeenCalledWith(PROJECT_ID, SAMPLE_ID);

    const missingRationale = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/autonomy/samples/${SAMPLE_ID}/respond`)
      .set(jwt())
      .send({ action: 'confirm', rationale: '   ' });
    expect(missingRationale.statusCode).toBe(400);
    expect(AutonomySamplingService.respond).not.toHaveBeenCalled();

    const invalidAction = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/autonomy/samples/${SAMPLE_ID}/respond`)
      .set(jwt())
      .send({ action: 'approve', rationale: 'looks good' });
    expect(invalidAction.statusCode).toBe(400);

    const confirm = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/autonomy/samples/${SAMPLE_ID}/respond`)
      .set(jwt())
      .send({ action: 'confirm', rationale: 'looks good' });
    expect(confirm.statusCode).toBe(200);
    expect(AutonomySamplingService.respond).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'confirm',
      rationale: 'looks good',
    }, { userId: 1, role: 'super_admin' });

    const vetoAlias = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/autonomy/samples/${SAMPLE_ID}/veto`)
      .set(jwt())
      .send({ rationale: 'regression found' });
    expect(vetoAlias.statusCode).toBe(200);
    expect(AutonomySamplingService.respond).toHaveBeenLastCalledWith({
      projectId: PROJECT_ID,
      sampleId: SAMPLE_ID,
      action: 'veto',
      rationale: 'regression found',
    }, { userId: 1, role: 'super_admin' });

    const badPath = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/autonomy/samples/not-a-uuid`)
      .set(jwt());
    expect(badPath.statusCode).toBe(400);
  });

  test('fg-156 rejects non-super_admin cohort/pause/evaluate tooling', async () => {
    jsonwebtoken.verify.mockReturnValue({
      userId: 2, id: 2, role: 'project_admin', email: 'admin@test.com',
    });
    try {
      for (const [method, url] of [
        ['get', '/api/v1/autonomy/rollout/cohorts'],
        ['post', '/api/v1/autonomy/rollout/cohorts'],
        ['put', `/api/v1/autonomy/rollout/cohorts/${COHORT_ID}`],
        ['delete', `/api/v1/autonomy/rollout/cohorts/${COHORT_ID}`],
        ['get', '/api/v1/autonomy/rollout/pauses'],
        ['post', '/api/v1/autonomy/rollout/pauses'],
        ['post', `/api/v1/autonomy/rollout/pauses/${PAUSE_ID}/resume`],
        ['post', '/api/v1/autonomy/rollout/evaluate'],
      ]) {
        const response = await request(app)[method](url).set(jwt()).send({});
        expect(response.statusCode).toBe(403);
      }
    } finally {
      jsonwebtoken.verify.mockReturnValue({
        userId: 1, id: 1, role: 'super_admin', email: 'admin@test.com',
      });
    }
  });

  test('fg-156 super_admin manages cohorts, pauses and bounded evaluation', async () => {
    const list = await request(app)
      .get('/api/v1/autonomy/rollout/cohorts')
      .set(jwt());
    expect(list.statusCode).toBe(200);
    expect(AutonomyRolloutService.listCohorts).toHaveBeenCalled();

    const invalidCohort = await request(app)
      .post('/api/v1/autonomy/rollout/cohorts')
      .set(jwt())
      .send({ name: 'bad', stage: 'yolo' });
    expect(invalidCohort.statusCode).toBe(400);

    const create = await request(app)
      .post('/api/v1/autonomy/rollout/cohorts')
      .set(jwt())
      .send({ name: 'wave-1', stage: 'low_risk', percentage: 50, projectIds: [5], reason: 'pilot' });
    expect(create.statusCode).toBe(201);
    expect(AutonomyRolloutService.upsertCohort).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'wave-1', stage: 'low_risk', percentage: 50 }),
      expect.objectContaining({ actorType: 'human', actorId: 1, reason: 'pilot' })
    );

    const update = await request(app)
      .put(`/api/v1/autonomy/rollout/cohorts/${COHORT_ID}`)
      .set(jwt())
      .send({ name: 'wave-1', stage: 'auto_approve' });
    expect(update.statusCode).toBe(200);
    expect(AutonomyRolloutService.upsertCohort).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'wave-1', stage: 'auto_approve' }),
      expect.objectContaining({ cohortId: COHORT_ID, actorId: 1 })
    );

    const remove = await request(app)
      .delete(`/api/v1/autonomy/rollout/cohorts/${COHORT_ID}`)
      .set(jwt());
    expect(remove.statusCode).toBe(200);
    expect(AutonomyRolloutService.removeCohort).toHaveBeenCalledWith(
      COHORT_ID, expect.objectContaining({ actorId: 1 })
    );

    const pauses = await request(app)
      .get('/api/v1/autonomy/rollout/pauses')
      .query({ activeOnly: 'false', projectId: '5' })
      .set(jwt());
    expect(pauses.statusCode).toBe(200);
    expect(AutonomyRolloutService.listPauses).toHaveBeenCalledWith({
      activeOnly: false, projectId: 5,
    });

    const invalidPause = await request(app)
      .post('/api/v1/autonomy/rollout/pauses')
      .set(jwt())
      .send({ scope: 'project', projectId: 5, reason: '' });
    expect(invalidPause.statusCode).toBe(400);

    const pause = await request(app)
      .post('/api/v1/autonomy/rollout/pauses')
      .set(jwt())
      .send({ scope: 'project', projectId: 5, triggerCode: 'manual', reason: 'investigate' });
    expect(pause.statusCode).toBe(201);
    expect(AutonomyRolloutService.createManualPause).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'project', projectId: 5, triggerCode: 'manual', reason: 'investigate',
        actorType: 'human', actorId: 1,
      })
    );

    const resume = await request(app)
      .post(`/api/v1/autonomy/rollout/pauses/${PAUSE_ID}/resume`)
      .set(jwt())
      .send({ reason: 'fixed' });
    expect(resume.statusCode).toBe(200);
    expect(AutonomyRolloutService.resumePause).toHaveBeenCalledWith(
      PAUSE_ID, expect.objectContaining({ actorId: 1, reason: 'fixed' })
    );

    const evaluateOne = await request(app)
      .post('/api/v1/autonomy/rollout/evaluate')
      .set(jwt())
      .send({ projectId: 5, recordPause: false });
    expect(evaluateOne.statusCode).toBe(200);
    expect(AutonomyRolloutService.evaluateProject).toHaveBeenCalledWith(
      5, expect.objectContaining({ recordPause: false, actorId: 1 })
    );

    const evaluateAll = await request(app)
      .post('/api/v1/autonomy/rollout/evaluate')
      .set(jwt())
      .send({ limit: 10 });
    expect(evaluateAll.statusCode).toBe(200);
    expect(AutonomyRolloutService.evaluateAllProjects).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 10, recordPause: true, actorId: 1 })
    );
    expect(AutonomyRolloutService.evaluateAllProjects.mock.calls[0][0].limit)
      .toBeLessThanOrEqual(500);
  });

  test('fg-156 policy update accepts template opt-in and sample rate', async () => {
    const response = await request(app)
      .put(`/api/v1/projects/${PROJECT_ID}/autonomy-policy`)
      .set(jwt())
      .send({ policyTemplate: 'standard', templateEnabled: true, sampleRate: 25 });
    expect(response.statusCode).toBe(200);
    expect(AutonomyPolicyService.updateProjectPolicy).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({
        policyTemplate: 'standard', templateEnabled: true, sampleRate: 25,
      }),
      expect.objectContaining({ actorType: 'human' })
    );
  });

  test('fg-156 documents template/metrics/rollout/sample/cohort/pause routes', () => {
    const fs = require('fs');
    const path = require('path');
    const spec = require('../api/openapi-generated.json');
    const hasParam = (pathName, method, name) => {
      expect(spec.paths[pathName][method].parameters).toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'path', name, required: true }),
      ]));
    };
    for (const pathName of [
      '/projects/{projectId}/autonomy/template',
      '/projects/{projectId}/autonomy/metrics',
      '/projects/{projectId}/autonomy/rollout',
      '/projects/{projectId}/autonomy/samples',
    ]) {
      hasParam(pathName, 'get', 'projectId');
    }
    expect(spec.paths['/projects/{projectId}/autonomy/samples'].get.parameters)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'query', name: 'status' }),
        expect.objectContaining({ in: 'query', name: 'limit' }),
      ]));
    expect(spec.paths['/projects/{projectId}/autonomy/metrics'].get.parameters)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'query', name: 'from' }),
        expect.objectContaining({ in: 'query', name: 'to' }),
        expect.objectContaining({ in: 'query', name: 'tier' }),
        expect.objectContaining({ in: 'query', name: 'template' }),
        expect.objectContaining({ in: 'query', name: 'model' }),
      ]));

    const sampleBase = '/projects/{projectId}/autonomy/samples/{sampleId}';
    for (const [pathName, method] of [
      [sampleBase, 'get'],
      [`${sampleBase}/respond`, 'post'],
      [`${sampleBase}/confirm`, 'post'],
      [`${sampleBase}/veto`, 'post'],
    ]) {
      hasParam(pathName, method, 'projectId');
      hasParam(pathName, method, 'sampleId');
    }
    for (const pathName of [
      `${sampleBase}/respond`,
      `${sampleBase}/confirm`,
      `${sampleBase}/veto`,
    ]) {
      expect(spec.paths[pathName].post.requestBody).toBeDefined();
    }

    expect(spec.paths['/autonomy/rollout/cohorts'].get).toBeDefined();
    expect(spec.paths['/autonomy/rollout/cohorts'].post.requestBody).toBeDefined();
    for (const method of ['put', 'delete']) {
      hasParam('/autonomy/rollout/cohorts/{cohortId}', method, 'cohortId');
    }
    expect(spec.paths['/autonomy/rollout/cohorts/{cohortId}'].put.requestBody).toBeDefined();
    expect(spec.paths['/autonomy/rollout/pauses'].get.parameters)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'query', name: 'activeOnly' }),
      ]));
    expect(spec.paths['/autonomy/rollout/pauses'].post.requestBody).toBeDefined();
    hasParam('/autonomy/rollout/pauses/{pauseId}/resume', 'post', 'pauseId');
    expect(spec.paths['/autonomy/rollout/pauses/{pauseId}/resume'].post.requestBody)
      .toBeDefined();
    expect(spec.paths['/autonomy/rollout/evaluate'].post.requestBody).toBeDefined();

    const generated = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/api/generated/services/AutonomyService.ts'),
      'utf8'
    );
    expect(generated).toMatch(/getProjectsAutonomyTemplate\(\s*projectId: NumericId,/);
    expect(generated).toMatch(/getProjectsAutonomyMetrics\(\s*projectId: NumericId,/);
    expect(generated).toMatch(/getProjectsAutonomyRollout\(\s*projectId: NumericId,/);
    expect(generated).toMatch(/getProjectsAutonomySamples\(\s*projectId: NumericId,/);
    expect(generated).toMatch(/getProjectsAutonomySamples1\(\s*projectId: NumericId,\s*sampleId: string,/);
    expect(generated).toMatch(/postProjectsAutonomySamplesConfirm\(\s*projectId: NumericId,\s*sampleId: string,\s*requestBody:/);
    expect(generated).toMatch(/postProjectsAutonomySamplesVeto\(\s*projectId: NumericId,\s*sampleId: string,\s*requestBody:/);
    expect(generated).toMatch(/putAutonomyRolloutCohorts\(\s*cohortId: string,\s*requestBody:/);
    expect(generated).toMatch(/deleteAutonomyRolloutCohorts\(\s*cohortId: string,/);
    expect(generated).toMatch(/postAutonomyRolloutPausesResume\(\s*pauseId: string,/);
    expect(generated).toMatch(/postAutonomyRolloutEvaluate\(\s*requestBody\?:/);
  });
});
