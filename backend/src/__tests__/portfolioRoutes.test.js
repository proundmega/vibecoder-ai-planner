const request = require('supertest');
const http = require('http');

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

jest.mock('../services/PortfolioService', () => ({
  getOverview: jest.fn(),
  getAttention: jest.fn(),
  listAttentionStates: jest.fn(),
  setAttentionState: jest.fn(),
  listSavedViews: jest.fn(),
  saveView: jest.fn(),
  deleteView: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const PortfolioService = require('../services/PortfolioService');
const streamService = require('../services/PortfolioAttentionStreamService');
const { ForbiddenError, ConflictError } = require('../errors/HttpError');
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
    PortfolioService.listAttentionStates.mockResolvedValue({ states: [], limit: 500 });
    PortfolioService.setAttentionState.mockResolvedValue({
      state: {
        itemId: 'approval:10',
        projectId: 1,
        itemType: 'approval',
        state: 'read',
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:05:00.000Z',
      },
    });
    PortfolioService.listSavedViews.mockResolvedValue({ views: [] });
    PortfolioService.saveView.mockResolvedValue({
      view: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Critical',
        filters: { severity: 'critical' },
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
    });
    PortfolioService.deleteView.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      deleted: true,
    });
    streamService.resetForTests();
  });

  afterEach(() => {
    streamService.resetForTests();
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
        state: undefined,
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

  test('FR1 stream requires auth, validates filters and enforces project visibility', async () => {
    const noAuth = await request(app).get('/api/v1/portfolio/attention/stream');
    expect(noAuth.statusCode).toBe(401);

    const badFilter = await request(app)
      .get('/api/v1/portfolio/attention/stream?severity=urgent')
      .set(authHeader());
    expect(badFilter.statusCode).toBe(400);
    expect(PortfolioService.getAttention).not.toHaveBeenCalled();

    PortfolioService.getAttention.mockRejectedValueOnce(
      new ForbiddenError('Project is not visible'));
    const hidden = await request(app)
      .get('/api/v1/portfolio/attention/stream?projectId=99')
      .set(authHeader());
    expect(hidden.statusCode).toBe(403);
    expect(hidden.body.error.code).toBe('FORBIDDEN');
  });

  test('FR1 stream sends a sanitized snapshot event and cleans up on disconnect', async () => {
    PortfolioService.getAttention.mockResolvedValue({
      items: [{
        id: 'approval:10',
        type: 'approval_pending',
        projectId: 1,
        projectName: 'Alpha',
        ticketId: 42,
        approvalId: 10,
        severity: 'high',
        title: 'Approval requested',
        summary: 'Alpha · Ticket #42',
        createdAt: '2026-12-10T10:00:00.000Z',
        link: '/projects/1/tickets/42',
        action: { type: 'approval', actions: ['approve', 'reject'] },
        state: 'unread',
        stateUpdatedAt: null,
        apiToken: 'ghp_SENTINELSTREAMSECRET',
      }],
      page: { limit: 100, hasMore: false, nextCursor: null },
    });

    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    const port = server.address().port;
    let received = '';
    let contentType = '';
    try {
      await new Promise((resolve, reject) => {
        const req = http.get({
          host: '127.0.0.1',
          port,
          path: '/api/v1/portfolio/attention/stream?projectId=1&state=all',
          headers: { Authorization: 'Bearer mock-token' },
        }, (res) => {
          contentType = res.headers['content-type'] || '';
          res.on('data', (chunk) => {
            received += chunk.toString('utf8');
            if (received.includes('event: snapshot')) {
              req.destroy();
              resolve();
            }
          });
        });
        req.on('error', (err) => {
          if (err.code === 'ECONNRESET' || err.code === 'ECONNABORTED') resolve();
          else reject(err);
        });
      });
      expect(contentType).toContain('text/event-stream');
      expect(received).toContain('retry: 5000');
      expect(received).toContain('event: snapshot');
      expect(received).toContain('approval:10');
      expect(received).not.toContain('SENTINELSTREAMSECRET');
      expect(PortfolioService.getAttention).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 7 }),
        {
          projectId: 1,
          type: undefined,
          severity: undefined,
          state: 'all',
          limit: 100,
        }
      );
      for (let i = 0; i < 20 && streamService.activeCount() > 0; i += 1) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(streamService.activeCount()).toBe(0);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('FR4 attention state routes validate and forward mutations', async () => {
    const list = await request(app)
      .get('/api/v1/portfolio/attention/state?projectId=1')
      .set(authHeader());
    expect(list.statusCode).toBe(200);
    expect(PortfolioService.listAttentionStates).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7 }),
      { projectId: 1 }
    );

    const update = await request(app)
      .put('/api/v1/portfolio/attention/state')
      .set(authHeader())
      .send({ itemId: 'approval:10', projectId: 1, state: 'read' });
    expect(update.statusCode).toBe(200);
    expect(update.body.data.state.state).toBe('read');
    expect(PortfolioService.setAttentionState).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7 }),
      { itemId: 'approval:10', projectId: 1, state: 'read' }
    );

    const bad = await request(app)
      .put('/api/v1/portfolio/attention/state')
      .set(authHeader())
      .send({ itemId: 'approval:10', projectId: 1, state: 'bogus' });
    expect(bad.statusCode).toBe(400);
    expect(PortfolioService.setAttentionState).toHaveBeenCalledTimes(1);
  });

  test('FR5 saved view routes are authenticated, scoped and map conflicts', async () => {
    const noAuth = await request(app).get('/api/v1/portfolio/views');
    expect(noAuth.statusCode).toBe(401);

    const list = await request(app)
      .get('/api/v1/portfolio/views')
      .set(authHeader());
    expect(list.statusCode).toBe(200);
    expect(list.body).toEqual({
      success: true,
      data: { views: [] },
    });

    const saved = await request(app)
      .put('/api/v1/portfolio/views')
      .set(authHeader())
      .send({ name: 'Critical', filters: { severity: 'critical' } });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.data.view.name).toBe('Critical');
    expect(PortfolioService.saveView).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7 }),
      { name: 'Critical', filters: { severity: 'critical' } }
    );

    const invalid = await request(app)
      .put('/api/v1/portfolio/views')
      .set(authHeader())
      .send({ name: '', filters: {} });
    expect(invalid.statusCode).toBe(400);

    PortfolioService.saveView.mockRejectedValueOnce(
      new ConflictError('Saved view limit reached (20)'));
    const conflict = await request(app)
      .put('/api/v1/portfolio/views')
      .set(authHeader())
      .send({ name: 'Another', filters: {} });
    expect(conflict.statusCode).toBe(409);

    const removed = await request(app)
      .delete('/api/v1/portfolio/views/11111111-1111-4111-8111-111111111111')
      .set(authHeader());
    expect(removed.statusCode).toBe(200);
    expect(removed.body.data.deleted).toBe(true);
    expect(PortfolioService.deleteView).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7 }),
      '11111111-1111-4111-8111-111111111111'
    );
  });
});
