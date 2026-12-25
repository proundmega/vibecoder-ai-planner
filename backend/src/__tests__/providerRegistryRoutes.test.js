const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../index');
const ProviderRegistryService = require('../services/ProviderRegistryService');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('../services/ProviderRegistryService', () => ({
  update: jest.fn(),
  testModel: jest.fn(),
  discover: jest.fn(),
}));

describe('Provider registry routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jwt.verify.mockReturnValue({ userId: '7', role: 'project_admin' });
  });

  it('accepts a credential provider type edit without touching models', async () => {
    ProviderRegistryService.update.mockResolvedValue({
      id: 1,
      provider_type: 'opencode-go',
      status: 'active',
      version: 1,
    });

    const res = await request(app)
      .patch('/api/v1/provider-credentials/1')
      .set('Authorization', 'Bearer token')
      .send({ providerType: 'opencode-go', status: 'active' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: { id: 1, provider_type: 'opencode-go' },
    });
    expect(ProviderRegistryService.update).toHaveBeenCalledWith(
      expect.objectContaining({ userId: '7' }),
      '1',
      { providerType: 'opencode-go', status: 'active' }
    );
  });

  it('rejects an empty provider type before calling the service', async () => {
    const res = await request(app)
      .patch('/api/v1/provider-credentials/1')
      .set('Authorization', 'Bearer token')
      .send({ providerType: '' });

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'providerType' })])
    );
    expect(ProviderRegistryService.update).not.toHaveBeenCalled();
  });

  it('returns sanitized upstream verification diagnostics on model test failure', async () => {
    ProviderRegistryService.testModel.mockRejectedValue(Object.assign(
      new Error('Provider returned 429: Rate limit exceeded; retry after 12s'),
      { status: 502, code: 'MODEL_TEST_FAILED' }
    ));

    const res = await request(app)
      .post('/api/v1/provider-models/9/test')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(502);
    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'MODEL_TEST_FAILED',
        message: 'Provider returned 429: Rate limit exceeded; retry after 12s',
      },
    });
  });
});
