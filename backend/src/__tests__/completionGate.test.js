jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

const { pool } = require('../db');
const TicketCompletionService = require('../services/TicketCompletionService');
const {
  CompletionApprovalRequiredError,
  NotFoundError,
} = require('../errors/HttpError');

function factsRow(overrides = {}) {
  return {
    plan_approved_at: null,
    readiness_grandfathered_at: null,
    readiness_override_at: null,
    readiness_override_expires_at: null,
    has_approved_approval: false,
    ...overrides,
  };
}

describe('FLOW-2 completion gate service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('allows a ticket with an approved plan', async () => {
    pool.query.mockResolvedValueOnce({ rows: [factsRow({ plan_approved_at: new Date() })] });
    await expect(TicketCompletionService.assertCanComplete('1')).resolves.toMatchObject({
      allowed: true,
      hasApprovedPlan: true,
    });
  });

  test('allows a ticket with an approved approval request', async () => {
    pool.query.mockResolvedValueOnce({ rows: [factsRow({ has_approved_approval: true })] });
    await expect(TicketCompletionService.assertCanComplete('1')).resolves.toMatchObject({
      allowed: true,
      hasApprovedApproval: true,
    });
  });

  test('allows a ticket with an active readiness override', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [factsRow({
        readiness_override_at: new Date(),
        readiness_override_expires_at: new Date(Date.now() + 60_000),
      })],
    });
    await expect(TicketCompletionService.assertCanComplete('1')).resolves.toMatchObject({
      allowed: true,
      hasActiveOverride: true,
    });
  });

  test('rejects an expired override and no other approval fact', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [factsRow({
        readiness_override_at: new Date(),
        readiness_override_expires_at: new Date(Date.now() - 60_000),
      })],
    });

    await expect(TicketCompletionService.assertCanComplete('1'))
      .rejects.toBeInstanceOf(CompletionApprovalRequiredError);
  });

  test('rejects a ticket with no plan, approval or override', async () => {
    pool.query.mockResolvedValueOnce({ rows: [factsRow()] });

    await expect(TicketCompletionService.assertCanComplete('1'))
      .rejects.toMatchObject({
        statusCode: 409,
        code: 'COMPLETION_APPROVAL_REQUIRED',
        details: {
          hasApprovedPlan: false,
          hasApprovedApproval: false,
          hasActiveOverride: false,
        },
      });
  });

  test('throws NotFoundError when the ticket does not exist', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });

    await expect(TicketCompletionService.assertCanComplete('missing'))
      .rejects.toBeInstanceOf(NotFoundError);
  });
});
