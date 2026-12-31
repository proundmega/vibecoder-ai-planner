const request = require('supertest');

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

jest.mock('../services/ProjectIntakeService', () => ({
  refineProposal: jest.fn(),
  listRefinements: jest.fn(),
  applyRefinement: jest.fn(),
  discardRefinement: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const ProjectIntakeService = require('../services/ProjectIntakeService');
const { ForbiddenError, ConflictError, NotFoundError } = require('../errors/HttpError');
const app = require('../index');

const PROJECT_ID = '5';
const PROPOSAL_ID = '11111111-1111-4111-8111-000000000001';
const REFINEMENT_ID = '22222222-2222-4222-8222-000000000001';

function authHeader() {
  return { Authorization: 'Bearer mock-token' };
}

function refinement(overrides = {}) {
  return {
    id: REFINEMENT_ID,
    proposalId: PROPOSAL_ID,
    projectId: 5,
    turn: 1,
    baseRevision: 1,
    feedback: 'Tighten the scope',
    status: 'proposed',
    summary: 'Critique summary',
    critique: { summary: 'Critique', issues: [] },
    proposedItems: [],
    diff: { summary: {}, changes: [] },
    metadata: { schemaVersion: 1 },
    ...overrides,
  };
}

describe('Project intake refinement routes fg-182', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: 7, role: 'project_admin' });
    ProjectIntakeService.refineProposal.mockResolvedValue(refinement());
    ProjectIntakeService.listRefinements.mockResolvedValue([refinement()]);
    ProjectIntakeService.applyRefinement.mockResolvedValue({
      proposal: { id: PROPOSAL_ID, status: 'draft', revision: 2 },
      refinement: refinement({ status: 'applied', appliedRevision: 2 }),
    });
    ProjectIntakeService.discardRefinement.mockResolvedValue(refinement({ status: 'discarded' }));
  });

  test('FR1 POST refine validates feedback/expectedRevision and returns the refinement turn', async () => {
    const response = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refine`)
      .set(authHeader())
      .send({ expectedRevision: 1, feedback: 'Tighten the scope' });

    expect(response.statusCode).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.data.id).toBe(REFINEMENT_ID);
    expect(ProjectIntakeService.refineProposal).toHaveBeenCalledWith(
      PROJECT_ID,
      PROPOSAL_ID,
      expect.objectContaining({ userId: 7, role: 'project_admin' }),
      expect.objectContaining({ expectedRevision: 1, feedback: 'Tighten the scope' })
    );
  });

  test('FR1/NFR2 rejects invalid feedback, revision, UUIDs and unknown fields before the service runs', async () => {
    const emptyFeedback = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refine`)
      .set(authHeader())
      .send({ expectedRevision: 1, feedback: '   ' });
    expect(emptyFeedback.statusCode).toBe(400);

    const longFeedback = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refine`)
      .set(authHeader())
      .send({ expectedRevision: 1, feedback: 'x'.repeat(4001) });
    expect(longFeedback.statusCode).toBe(400);

    const badRevision = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refine`)
      .set(authHeader())
      .send({ expectedRevision: -1, feedback: 'valid' });
    expect(badRevision.statusCode).toBe(400);

    const unknown = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refine`)
      .set(authHeader())
      .send({ expectedRevision: 1, feedback: 'valid', extra: true });
    expect(unknown.statusCode).toBe(400);

    const badProposal = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/not-a-uuid/refine`)
      .set(authHeader())
      .send({ expectedRevision: 1, feedback: 'valid' });
    expect(badProposal.statusCode).toBe(400);
    expect(ProjectIntakeService.refineProposal).not.toHaveBeenCalled();
  });

  test('FR3 reads, applies and discards refinement history with bounded inputs', async () => {
    const list = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refinements?limit=5`)
      .set(authHeader());
    expect(list.statusCode).toBe(200);
    expect(ProjectIntakeService.listRefinements).toHaveBeenCalledWith(
      PROJECT_ID,
      PROPOSAL_ID,
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({ limit: 5 })
    );

    const badLimit = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refinements?limit=51`)
      .set(authHeader());
    expect(badLimit.statusCode).toBe(400);

    const apply = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refinements/${REFINEMENT_ID}/apply`)
      .set(authHeader())
      .send({ expectedRevision: 1 });
    expect(apply.statusCode).toBe(200);
    expect(apply.body.data.refinement.status).toBe('applied');
    expect(ProjectIntakeService.applyRefinement).toHaveBeenCalledWith(
      PROJECT_ID,
      PROPOSAL_ID,
      REFINEMENT_ID,
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({ expectedRevision: 1 })
    );

    const badApply = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refinements/${REFINEMENT_ID}/apply`)
      .set(authHeader())
      .send({ expectedRevision: 1, extra: true });
    expect(badApply.statusCode).toBe(400);

    const badRefinementId = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refinements/not-a-uuid/discard`)
      .set(authHeader());
    expect(badRefinementId.statusCode).toBe(400);

    const discard = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refinements/${REFINEMENT_ID}/discard`)
      .set(authHeader());
    expect(discard.statusCode).toBe(200);
    expect(ProjectIntakeService.discardRefinement).toHaveBeenCalledWith(
      PROJECT_ID,
      PROPOSAL_ID,
      REFINEMENT_ID,
      expect.objectContaining({ userId: 7 })
    );
  });

  test('NFR1 maps authorization, conflict and not-found errors safely', async () => {
    ProjectIntakeService.refineProposal.mockRejectedValueOnce(
      new ForbiddenError('Project admin required'));
    const forbidden = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refine`)
      .set(authHeader())
      .send({ expectedRevision: 1, feedback: 'valid' });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body).toEqual({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Project admin required' },
    });

    const conflictError = new ConflictError('stale');
    conflictError.code = 'INTAKE_REFINEMENT_LIMIT';
    ProjectIntakeService.refineProposal.mockRejectedValueOnce(conflictError);
    const conflict = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refine`)
      .set(authHeader())
      .send({ expectedRevision: 1, feedback: 'valid' });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.error.code).toBe('INTAKE_REFINEMENT_LIMIT');

    ProjectIntakeService.listRefinements.mockRejectedValueOnce(
      new NotFoundError('Intake proposal not found'));
    const missing = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/refinements`)
      .set(authHeader());
    expect(missing.statusCode).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });
});
