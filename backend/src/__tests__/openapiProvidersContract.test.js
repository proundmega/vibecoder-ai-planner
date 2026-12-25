jest.mock('../utils/crypto', () => ({
  decrypt: jest.fn(() => 'sk-test'),
  encrypt: jest.fn(value => `enc:${value}`),
}));

const specs = require('../api/openapi-spec');
const generated = require('../api/openapi-generated.json');
const ProviderService = require('../services/ProviderService');

const PATH = '/providers/resolve';

function responseSchema(status) {
  return specs.paths[PATH].post.responses[status]
    .content['application/json'].schema;
}

describe('OpenAPI provider resolve contract (PROV-2)', () => {
  test('200 data schema matches the service payload keys', () => {
    const config = ProviderService._registryProviderConfig({
      provider_type: 'openai',
      base_url: 'https://api.example.test/v1',
      api_key_encrypted: 'enc:sk-test',
      model: 'gpt-4o',
      max_tokens: 2048,
    });
    const schema = responseSchema('200');
    const dataSchema = schema.properties.data;

    expect(Object.keys(dataSchema.properties).sort()).toEqual(Object.keys(config).sort());
    expect([...dataSchema.required].sort()).toEqual(Object.keys(config).sort());
    expect(config).toMatchObject({
      provider: 'openai',
      endpoint_url: 'https://api.example.test/v1',
      model: 'gpt-4o',
      api_key: 'sk-test',
      max_tokens: 2048,
      is_fallback: false,
    });
  });

  test('200 response wraps data in the success envelope', () => {
    const schema = responseSchema('200');

    expect([...schema.required].sort()).toEqual(['data', 'success']);
    expect(schema.properties.success.type).toBe('boolean');
    expect(schema.properties.data.type).toBe('object');
  });

  test('400, 403 and 500 document the wrapped error envelope', () => {
    for (const status of ['400', '403', '500']) {
      const schema = responseSchema(status);
      expect([...schema.required].sort()).toEqual(['error', 'success']);
      expect(schema.properties.success).toMatchObject({
        type: 'boolean',
        enum: [false],
      });
      expect(schema.properties.error.$ref).toBe('#/components/schemas/Error');
    }
  });

  test('401 documents the legacy verifyToken string error shape', () => {
    const schema = responseSchema('401');
    expect([...schema.required]).toEqual(['error']);
    expect(schema.properties.error).toMatchObject({
      type: 'string',
      enum: ['Missing authentication token', 'Invalid authentication token'],
    });
  });

  test('the tracked generated spec matches the live JSDoc output', () => {
    expect(generated).toEqual(specs);
  });
});
