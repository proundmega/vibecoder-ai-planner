const { pool } = require('../db');
const { decrypt } = require('../utils/crypto');
const SecondReviewProviderService = require('../services/SecondReviewProviderService');

jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
}));

jest.mock('../utils/crypto', () => ({
  decrypt: jest.fn(() => 'second-provider-secret'),
}));

function providerRow(overrides = {}) {
  return {
    credential_id: 11,
    provider_type: 'openai',
    base_url: 'https://api.openai.com',
    api_key_encrypted: 'iv:tag:cipher',
    model_id: 22,
    model: 'gpt-second',
    max_tokens: 8192,
    effort: 'high',
    ...overrides,
  };
}

describe('fg-162 FR1 SecondReviewProviderService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    decrypt.mockReturnValue('second-provider-secret');
  });

  test('resolves only an active verified reviewer model scoped to the ticket project', async () => {
    pool.query.mockResolvedValue({ rows: [providerRow()] });

    const result = await SecondReviewProviderService.resolve(42, {
      provider: 'OpenAI',
      model: 'gpt-second',
    });

    expect(result).toEqual({
      provider: 'openai',
      model: 'gpt-second',
      baseUrl: 'https://api.openai.com',
      maxTokens: 8192,
      effort: 'high',
      credentialId: 11,
      modelId: 22,
    });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("pm.status = 'verified'");
    expect(sql).toContain("'reviewer' = ANY(pm.roles)");
    expect(sql).toContain("pc.project_id = t.project_id");
    expect(sql).toContain("pc.owner_id = p.owner_id");
    expect(sql).toContain("replace(lower(pc.provider_type), '_', '-')");
    expect(params).toEqual([42, 'OpenAI', 'gpt-second']);
  });

  test('returns null when no verified reviewer credential/model matches', async () => {
    pool.query.mockResolvedValue({ rows: [] });

    await expect(SecondReviewProviderService.resolve(42, {
      provider: 'openai',
      model: 'missing',
    })).resolves.toBeNull();
  });

  test('decrypts the configured credential only for the config path', async () => {
    pool.query.mockResolvedValue({ rows: [providerRow()] });

    const config = await SecondReviewProviderService.decryptConfig(42, {
      provider: 'openai',
      model: 'gpt-second',
    });

    expect(config).toMatchObject({
      provider: 'openai',
      model: 'gpt-second',
      apiKey: 'second-provider-secret',
    });
    expect(decrypt).toHaveBeenCalledWith('iv:tag:cipher');
  });

  test('treats an undecryptable credential as unavailable', async () => {
    pool.query.mockResolvedValue({ rows: [providerRow()] });
    decrypt.mockImplementation(() => {
      throw new Error('invalid encrypted text format');
    });

    await expect(SecondReviewProviderService.decryptConfig(42, {
      provider: 'openai',
      model: 'gpt-second',
    })).resolves.toBeNull();
  });

  test('audit records identifiers but never the credential', async () => {
    pool.query.mockResolvedValue({ rows: [] });

    await SecondReviewProviderService.auditRead({
      ticketId: 42,
      attemptId: '11111111-1111-4111-8111-111111111111',
      runtimeId: 3,
      config: {
        provider: 'openai',
        model: 'gpt-second',
        credentialId: 11,
        modelId: 22,
        apiKey: 'second-provider-secret',
      },
    });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('provider.second_review_config_read');
    expect(JSON.stringify(params)).not.toContain('second-provider-secret');
    expect(JSON.stringify(params)).toContain('gpt-second');
  });
});
