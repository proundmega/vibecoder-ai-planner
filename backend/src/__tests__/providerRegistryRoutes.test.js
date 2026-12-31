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
  listVersions: jest.fn(),
  rollbackVersion: jest.fn(),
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

  it('FR3 accepts an optional label only when rotating the key', async () => {
    ProviderRegistryService.update.mockResolvedValue({
      id: 1,
      provider_type: 'openai',
      status: 'active',
      version: 2,
    });

    const res = await request(app)
      .patch('/api/v1/provider-credentials/1')
      .set('Authorization', 'Bearer token')
      .send({ apiKey: 'sk-rotated', label: 'Quarterly rotation' });

    expect(res.statusCode).toBe(200);
    expect(ProviderRegistryService.update).toHaveBeenCalledWith(
      expect.objectContaining({ userId: '7' }),
      '1',
      { apiKey: 'sk-rotated', label: 'Quarterly rotation' }
    );

    ProviderRegistryService.update.mockClear();
    const invalid = await request(app)
      .patch('/api/v1/provider-credentials/1')
      .set('Authorization', 'Bearer token')
      .send({ label: 'Label without key' });
    expect(invalid.statusCode).toBe(400);
    expect(ProviderRegistryService.update).not.toHaveBeenCalled();
  });

  it('FR2 lists credential version metadata without exposing secrets', async () => {
    ProviderRegistryService.listVersions.mockResolvedValue([
      {
        id: 11,
        credential_id: 1,
        version_number: 2,
        label: 'Rotated',
        api_key_masked: '***1234',
        is_active: true,
        created_at: '2026-12-30T10:00:00.000Z',
      },
    ]);

    const res = await request(app)
      .get('/api/v1/provider-credentials/1/versions')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: [{ id: 11, version_number: 2, is_active: true }],
    });
    expect(JSON.stringify(res.body)).not.toContain('api_key_encrypted');
    expect(ProviderRegistryService.listVersions).toHaveBeenCalledWith(
      expect.objectContaining({ userId: '7' }),
      '1'
    );
  });

  it('FR3 rolls back a credential version and returns the updated metadata', async () => {
    ProviderRegistryService.rollbackVersion.mockResolvedValue({
      credential: { id: 1, version: 1 },
      version: { id: 11, version_number: 1, is_active: true },
      changed: true,
    });

    const res = await request(app)
      .post('/api/v1/provider-credentials/1/versions/11/rollback')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: { changed: true, version: { id: 11, version_number: 1 } },
    });
    expect(ProviderRegistryService.rollbackVersion).toHaveBeenCalledWith(
      expect.objectContaining({ userId: '7' }),
      '1',
      '11'
    );
  });

  it('FR3 maps a missing or foreign version rollback to 404', async () => {
    ProviderRegistryService.rollbackVersion.mockRejectedValue(Object.assign(
      new Error('Version not found'),
      { status: 404, code: 'VERSION_NOT_FOUND' }
    ));

    const res = await request(app)
      .post('/api/v1/provider-credentials/1/versions/999/rollback')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'VERSION_NOT_FOUND', message: 'Version not found' },
    });
  });
});
