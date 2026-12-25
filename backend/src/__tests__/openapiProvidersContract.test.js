jest.mock('../utils/crypto', () => ({
  decrypt: jest.fn(() => 'sk-test'),
  encrypt: jest.fn(value => `enc:${value}`),
}));

const specs = require('../api/openapi-spec');
const generated = require('../api/openapi-generated.json');
const ProviderService = require('../services/ProviderService');

const PATH = '/providers/resolve';

describe('OpenAPI provider resolve contract (PROV-2)', () => {
  test('ResolvedProviderConfig schema matches the service payload keys', () => {
    const config = ProviderService._registryProviderConfig({
      provider_type: 'openai',
      base_url: 'https://api.example.test/v1',
      api_key_encrypted: 'enc:sk-test',
      model: 'gpt-4o',
      max_tokens: 2048,
    });
    const schema = specs.components.schemas.ResolvedProviderConfig;

    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(config).sort());
    expect([...schema.required].sort()).toEqual(Object.keys(config).sort());
    expect(config).toMatchObject({
      provider: 'openai',
      endpoint_url: 'https://api.example.test/v1',
      model: 'gpt-4o',
      api_key: 'sk-test',
      max_tokens: 2048,
      is_fallback: false,
    });
  });

  test('200 response references the typed config inside the success envelope', () => {
    const response = specs.paths[PATH].post.responses['200'];
    const schema = response.content['application/json'].schema;

    expect([...schema.required].sort()).toEqual(['data', 'success']);
    expect(schema.properties.data.$ref)
      .toBe('#/components/schemas/ResolvedProviderConfig');
  });

  test('documents 400, 401, 403 and 500 error responses', () => {
    for (const status of ['400', '401', '403', '500']) {
      const response = specs.paths[PATH].post.responses[status];
      expect(response.content['application/json'].schema.$ref)
        .toBe('#/components/schemas/Error');
    }
  });

  test('the tracked generated spec matches the live JSDoc output', () => {
    expect(generated).toEqual(specs);
  });
});
