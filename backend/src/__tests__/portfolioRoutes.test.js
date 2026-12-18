const request = require('supertest');

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

jest.mock('../services/PortfolioService', () => ({
  getOverview: jest.fn(),
  getAttention: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const PortfolioService = require('../services/PortfolioService');
const { ForbiddenError } = require('../errors/HttpError');
const app = require('../index');

function authHeader() {
  return { Authorization: 'Bearer mock-token' };
}

describe('Portfolio routes fg-153', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: 7, role: 'member' });
    PortfolioService.getOverview.mockResolvedValue({
      projects: [],
      page: { limit: 50, hasMore: false, nextCursor: null },
    });
    PortfolioService.getAttention.mockResolvedValue({
      items: [],
      page: { limit: 50, hasMore: false, nextCursor: null },
    });
  });

  test('FR1/NFR3 GET /api/v1/portfolio/overview returns the service payload', async () => {
    const response = await request(app)
      .get('/api/v1/portfolio/overview?limit=5&cursor=abc')
      .set(authHeader());

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: {
        projects: [],
        page: { limit: 50, hasMore: false, nextCursor: null },
      },
    });
    expect(PortfolioService.getOverview).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, role: 'member' }),
      { limit: 5, cursor: 'abc' }
    );
  });

  test('FR2 GET /api/v1/portfolio/attention validates and forwards filters', async () => {
    const response = await request(app)
      .get('/api/v1/portfolio/attention?projectId=1&type=approval_pending&severity=high&limit=10')
      .set(authHeader());

    expect(response.statusCode).toBe(200);
    expect(response.body.success).toBe(true);
    expect(PortfolioService.getAttention).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, role: 'member' }),
      {
        projectId: 1,
        type: 'approval_pending',
        severity: 'high',
        limit: 10,
        cursor: undefined,
      }
    );
  });

  test('FR2 accepts check_failure as an attention type filter', async () => {
    const response = await request(app)
      .get('/api/v1/portfolio/attention?type=check_failure')
      .set(authHeader());
    expect(response.statusCode).toBe(200);
    expect(PortfolioService.getAttention).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7 }),
      expect.objectContaining({ type: 'check_failure' })
    );
  });

  test('NFR1/NFR2 rejects invalid query bounds and filters before the service runs', async () => {
    const badLimit = await request(app)
      .get('/api/v1/portfolio/attention?limit=101')
      .set(authHeader());
    expect(badLimit.statusCode).toBe(400);
    expect(PortfolioService.getAttention).not.toHaveBeenCalled();

    const badSeverity = await request(app)
      .get('/api/v1/portfolio/attention?severity=urgent')
      .set(authHeader());
    expect(badSeverity.statusCode).toBe(400);

    const badOverview = await request(app)
      .get('/api/v1/portfolio/overview?limit=0')
      .set(authHeader());
    expect(badOverview.statusCode).toBe(400);
    expect(PortfolioService.getOverview).not.toHaveBeenCalled();
  });

  test('NFR1 maps cross-project visibility failures to 403 without leaking data', async () => {
    PortfolioService.getAttention.mockRejectedValueOnce(
      new ForbiddenError('Project is not visible'));
    const response = await request(app)
      .get('/api/v1/portfolio/attention?projectId=99')
      .set(authHeader());

    expect(response.statusCode).toBe(403);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Project is not visible' },
    });
  });

  test('NFR1 requires authentication', async () => {
    const response = await request(app).get('/api/v1/portfolio/overview');
    expect(response.statusCode).toBe(401);
    expect(PortfolioService.getOverview).not.toHaveBeenCalled();
  });
});
