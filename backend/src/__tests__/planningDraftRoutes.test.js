const request = require('supertest');

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

jest.mock('../services/PlanningDraftService', () => ({
  generateDraft: jest.fn(),
  getDraft: jest.fn(),
  applyDraft: jest.fn(),
  discardDraft: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const PlanningDraftService = require('../services/PlanningDraftService');
const { AppError, ForbiddenError, ConflictError, NotFoundError } = require('../errors/HttpError');
const app = require('../index');

const TICKET_ID = '11';
const DRAFT_ID = '33333333-3333-4333-8333-000000000001';

function authHeader() {
  return { Authorization: 'Bearer mock-token' };
}

function draft(overrides = {}) {
  return {
    id: DRAFT_ID,
    ticketId: 11,
    projectId: 5,
    fileKey: '01_ARCHITECT_REQUIREMENT.md',
    templateName: 'architecture',
    status: 'draft',
    content: '# Requirement\n\n## Assumptions\n...\n\n## Failure modes and recovery\n...',
    diff: { changed: true, added: 1, removed: 0, preview: '--- current\n+++ draft' },
    baseVersion: null,
    metadata: { schemaVersion: 1 },
    ...overrides,
  };
}

describe('Planning draft routes fg-182', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: 7, role: 'project_admin' });
    PlanningDraftService.generateDraft.mockResolvedValue(draft());
    PlanningDraftService.getDraft.mockResolvedValue(draft());
    PlanningDraftService.applyDraft.mockResolvedValue({
      draft: draft({ status: 'applied', appliedFileVersion: 2 }),
      file: { key: '01_ARCHITECT_REQUIREMENT.md', content: '# Requirement', version: 2 },
    });
    PlanningDraftService.discardDraft.mockResolvedValue(draft({ status: 'discarded' }));
  });

  test('FR1/FR3 POST generate validates input and returns a preview draft', async () => {
    const response = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({
        fileKey: '01_ARCHITECT_REQUIREMENT.md',
        templateName: 'architecture',
        guidance: 'Focus on failure modes',
      });

    expect(response.statusCode).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.data.id).toBe(DRAFT_ID);
    expect(PlanningDraftService.generateDraft).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({ userId: 7, role: 'project_admin' }),
      expect.objectContaining({
        fileKey: '01_ARCHITECT_REQUIREMENT.md',
        templateName: 'architecture',
        guidance: 'Focus on failure modes',
      })
    );
  });

  test('FR1/Fr3 rejects invalid draft inputs before the service runs', async () => {
    const badFileKey = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({ fileKey: '../escape.md' });
    expect(badFileKey.statusCode).toBe(400);

    const missingFileKey = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({ guidance: 'x' });
    expect(missingFileKey.statusCode).toBe(400);

    const longGuidance = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({ fileKey: '01_ARCHITECT_REQUIREMENT.md', guidance: 'x'.repeat(4001) });
    expect(longGuidance.statusCode).toBe(400);

    const unknownField = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({ fileKey: '01_ARCHITECT_REQUIREMENT.md', extra: true });
    expect(unknownField.statusCode).toBe(400);

    const badTicketId = await request(app)
      .post('/api/v1/tickets/not-a-number/planning/drafts')
      .set(authHeader())
      .send({ fileKey: '01_ARCHITECT_REQUIREMENT.md' });
    expect(badTicketId.statusCode).toBe(400);
    expect(PlanningDraftService.generateDraft).not.toHaveBeenCalled();
  });

  test('FR3/FR5 get/apply/discard routes map payloads and reject invalid UUID/version', async () => {
    const get = await request(app)
      .get(`/api/v1/tickets/${TICKET_ID}/planning/drafts/${DRAFT_ID}`)
      .set(authHeader());
    expect(get.statusCode).toBe(200);
    expect(PlanningDraftService.getDraft).toHaveBeenCalledWith(
      TICKET_ID,
      DRAFT_ID,
      expect.objectContaining({ userId: 7 })
    );

    const badDraftId = await request(app)
      .get(`/api/v1/tickets/${TICKET_ID}/planning/drafts/not-a-uuid`)
      .set(authHeader());
    expect(badDraftId.statusCode).toBe(400);

    const apply = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts/${DRAFT_ID}/apply`)
      .set(authHeader())
      .send({ expectedVersion: 0 });
    expect(apply.statusCode).toBe(200);
    expect(apply.body.data.draft.status).toBe('applied');
    expect(PlanningDraftService.applyDraft).toHaveBeenCalledWith(
      TICKET_ID,
      DRAFT_ID,
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({ expectedVersion: 0 })
    );

    const badApply = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts/${DRAFT_ID}/apply`)
      .set(authHeader())
      .send({ expectedVersion: -1 });
    expect(badApply.statusCode).toBe(400);

    const discard = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts/${DRAFT_ID}/discard`)
      .set(authHeader());
    expect(discard.statusCode).toBe(200);
    expect(PlanningDraftService.discardDraft).toHaveBeenCalledWith(
      TICKET_ID,
      DRAFT_ID,
      expect.objectContaining({ userId: 7 })
    );
  });

  test('NFR1 maps authorization, disabled, stale, invalid-output and not-found errors safely', async () => {
    PlanningDraftService.generateDraft.mockRejectedValueOnce(
      new ForbiddenError('Not a project member'));
    const forbidden = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({ fileKey: '01_ARCHITECT_REQUIREMENT.md' });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body).toEqual({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Not a project member' },
    });

    const disabled = new ConflictError('AI planning drafting is disabled');
    disabled.code = 'PLANNING_DRAFT_DISABLED';
    PlanningDraftService.generateDraft.mockRejectedValueOnce(disabled);
    const disabledResponse = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({ fileKey: '01_ARCHITECT_REQUIREMENT.md' });
    expect(disabledResponse.statusCode).toBe(409);
    expect(disabledResponse.body.error.code).toBe('PLANNING_DRAFT_DISABLED');

    const invalidOutput = new AppError('Draft is missing required sections', 502, 'PLANNING_DRAFT_INVALID_OUTPUT');
    PlanningDraftService.generateDraft.mockRejectedValueOnce(invalidOutput);
    const invalid = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts`)
      .set(authHeader())
      .send({ fileKey: '01_ARCHITECT_REQUIREMENT.md' });
    expect(invalid.statusCode).toBe(502);
    expect(invalid.body.error.code).toBe('PLANNING_DRAFT_INVALID_OUTPUT');

    const stale = new ConflictError('stale');
    stale.code = 'PLANNING_DRAFT_STALE';
    PlanningDraftService.applyDraft.mockRejectedValueOnce(stale);
    const staleResponse = await request(app)
      .post(`/api/v1/tickets/${TICKET_ID}/planning/drafts/${DRAFT_ID}/apply`)
      .set(authHeader())
      .send({ expectedVersion: 0 });
    expect(staleResponse.statusCode).toBe(409);
    expect(staleResponse.body.error.code).toBe('PLANNING_DRAFT_STALE');

    PlanningDraftService.getDraft.mockRejectedValueOnce(
      new NotFoundError('Planning draft not found'));
    const missing = await request(app)
      .get(`/api/v1/tickets/${TICKET_ID}/planning/drafts/${DRAFT_ID}`)
      .set(authHeader());
    expect(missing.statusCode).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });
});
