const request = require('supertest');

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

jest.mock('../services/ProjectIntakeService', () => ({
  createProposal: jest.fn(),
  listProposals: jest.fn(),
  getProposal: jest.fn(),
  updateDraft: jest.fn(),
  approveProposal: jest.fn(),
  rejectProposal: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const ProjectIntakeService = require('../services/ProjectIntakeService');
const { ForbiddenError, ConflictError, NotFoundError } = require('../errors/HttpError');
const app = require('../index');

const PROJECT_ID = '5';
const PROPOSAL_ID = '11111111-1111-4111-8111-000000000001';

function authHeader() {
  return { Authorization: 'Bearer mock-token' };
}

function proposal(overrides = {}) {
  return {
    id: PROPOSAL_ID,
    projectId: 5,
    createdBy: 7,
    status: 'draft',
    revision: 1,
    items: [],
    constraints: { maxItems: 20, defaultTemplate: 'simple' },
    createdTicketIds: [],
    ...overrides,
  };
}

const validItems = [{
  title: 'Build API',
  description: 'Implement endpoints',
  acceptanceCriteria: ['Returns 200'],
  priority: 'high',
  estimate: 3,
  risk: 'medium',
  rationale: 'Core work',
  dependsOn: [],
}];

describe('Project intake routes fg-154', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: 7, role: 'member' });
    ProjectIntakeService.createProposal.mockResolvedValue(proposal());
    ProjectIntakeService.listProposals.mockResolvedValue([proposal()]);
    ProjectIntakeService.getProposal.mockResolvedValue(proposal());
    ProjectIntakeService.updateDraft.mockResolvedValue(proposal({ revision: 2 }));
    ProjectIntakeService.approveProposal.mockResolvedValue(proposal({
      status: 'approved',
      revision: 2,
      createdTicketIds: [101],
    }));
    ProjectIntakeService.rejectProposal.mockResolvedValue(proposal({
      status: 'rejected',
      revision: 2,
      rejectionReason: 'Not right',
    }));
  });

  test('FR1 POST proposal validates bounds and returns the proposal record', async () => {
    const response = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals`)
      .set(authHeader())
      .send({
        idea: 'Build an intake workflow',
        constraints: { maxItems: 5, defaultTemplate: 'technical', budgetCapUsd: 2 },
      });

    expect(response.statusCode).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.data.id).toBe(PROPOSAL_ID);
    expect(ProjectIntakeService.createProposal).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({ userId: 7, role: 'member' }),
      expect.objectContaining({
        idea: 'Build an intake workflow',
        constraints: {
          maxItems: 5,
          defaultTemplate: 'technical',
          budgetCapUsd: 2,
        },
      })
    );
  });

  test('FR1/NFR2 rejects invalid create bounds/fields before the service runs', async () => {
    const badIdea = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals`)
      .set(authHeader())
      .send({ idea: '' });
    expect(badIdea.statusCode).toBe(400);
    expect(ProjectIntakeService.createProposal).not.toHaveBeenCalled();

    const badConstraint = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals`)
      .set(authHeader())
      .send({ idea: 'Valid', constraints: { maxItems: 51 } });
    expect(badConstraint.statusCode).toBe(400);

    const unknownField = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals`)
      .set(authHeader())
      .send({ idea: 'Valid', constraints: { unexpected: true } });
    expect(unknownField.statusCode).toBe(400);

    const badPath = await request(app)
      .post('/api/v1/projects/not-a-number/intake/proposals')
      .set(authHeader())
      .send({ idea: 'Valid' });
    expect(badPath.statusCode).toBe(400);
  });

  test('FR3 reads, updates, approves and rejects proposals through the service', async () => {
    const list = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals?limit=5`)
      .set(authHeader());
    expect(list.statusCode).toBe(200);
    expect(ProjectIntakeService.listProposals).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({ limit: 5 })
    );

    const get = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}`)
      .set(authHeader());
    expect(get.statusCode).toBe(200);
    expect(ProjectIntakeService.getProposal).toHaveBeenCalledWith(
      PROJECT_ID, PROPOSAL_ID, expect.objectContaining({ userId: 7 })
    );

    const update = await request(app)
      .patch(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}`)
      .set(authHeader())
      .send({
        expectedRevision: 1,
        items: validItems,
        constraints: { maxItems: 10 },
      });
    expect(update.statusCode).toBe(200);
    expect(ProjectIntakeService.updateDraft).toHaveBeenCalledWith(
      PROJECT_ID,
      PROPOSAL_ID,
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({
        expectedRevision: 1,
        items: validItems,
        constraints: { maxItems: 10 },
      })
    );

    const approve = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/approve`)
      .set(authHeader())
      .send({ expectedRevision: 1 });
    expect(approve.statusCode).toBe(200);
    expect(approve.body.data.createdTicketIds).toEqual([101]);
    expect(ProjectIntakeService.approveProposal).toHaveBeenCalledWith(
      PROJECT_ID,
      PROPOSAL_ID,
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({ expectedRevision: 1 })
    );

    const reject = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/reject`)
      .set(authHeader())
      .send({ expectedRevision: 1, reason: 'Not right' });
    expect(reject.statusCode).toBe(200);
    expect(ProjectIntakeService.rejectProposal).toHaveBeenCalledWith(
      PROJECT_ID,
      PROPOSAL_ID,
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({ expectedRevision: 1, reason: 'Not right' })
    );
  });

  test('FR3/NFR2 rejects invalid UUIDs, revisions, item shapes and reasons', async () => {
    const badUuid = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals/not-a-uuid`)
      .set(authHeader());
    expect(badUuid.statusCode).toBe(400);

    const badRevision = await request(app)
      .patch(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}`)
      .set(authHeader())
      .send({ expectedRevision: -1, constraints: { maxItems: 3 } });
    expect(badRevision.statusCode).toBe(400);

    const emptyUpdate = await request(app)
      .patch(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}`)
      .set(authHeader())
      .send({ expectedRevision: 1 });
    expect(emptyUpdate.statusCode).toBe(400);

    const badItems = await request(app)
      .patch(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}`)
      .set(authHeader())
      .send({
        expectedRevision: 1,
        items: [{ title: 'Only title' }],
      });
    expect(badItems.statusCode).toBe(400);

    const missingReason = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}/reject`)
      .set(authHeader())
      .send({ expectedRevision: 1 });
    expect(missingReason.statusCode).toBe(400);
    expect(ProjectIntakeService.rejectProposal).not.toHaveBeenCalled();
  });

  test('NFR1 maps authorization/conflict/not-found errors safely', async () => {
    ProjectIntakeService.createProposal.mockRejectedValueOnce(
      new ForbiddenError('Project admin required'));
    const forbidden = await request(app)
      .post(`/api/v1/projects/${PROJECT_ID}/intake/proposals`)
      .set(authHeader())
      .send({ idea: 'Denied' });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body).toEqual({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Project admin required' },
    });

    const conflict = Object.assign(new ConflictError('stale'), {
      code: 'INTAKE_REVISION_CONFLICT',
    });
    ProjectIntakeService.updateDraft.mockRejectedValueOnce(conflict);
    const stale = await request(app)
      .patch(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}`)
      .set(authHeader())
      .send({ expectedRevision: 1, constraints: { maxItems: 2 } });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.error.code).toBe('INTAKE_REVISION_CONFLICT');

    ProjectIntakeService.getProposal.mockRejectedValueOnce(
      new NotFoundError('Intake proposal not found'));
    const missing = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals/${PROPOSAL_ID}`)
      .set(authHeader());
    expect(missing.statusCode).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');

    const unauth = await request(app)
      .get(`/api/v1/projects/${PROJECT_ID}/intake/proposals`);
    expect(unauth.statusCode).toBe(401);
  });
});
