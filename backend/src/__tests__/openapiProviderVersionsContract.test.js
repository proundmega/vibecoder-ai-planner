const specs = require('../api/openapi-spec');
const generated = require('../api/openapi-generated.json');

const LIST_PATH = '/v1/provider-credentials/{id}/versions';
const ROLLBACK_PATH = '/v1/provider-credentials/{id}/versions/{versionId}/rollback';

describe('OpenAPI credential version contract (fg-183 FR2/FR3)', () => {
  test('tracks version list and rollback routes in the generated spec', () => {
    expect(specs.paths[LIST_PATH]).toBeDefined();
    expect(specs.paths[LIST_PATH].get).toBeDefined();
    expect(specs.paths[ROLLBACK_PATH]).toBeDefined();
    expect(specs.paths[ROLLBACK_PATH].post).toBeDefined();
    expect(generated.paths[LIST_PATH]).toEqual(specs.paths[LIST_PATH]);
    expect(generated.paths[ROLLBACK_PATH]).toEqual(specs.paths[ROLLBACK_PATH]);
  });

  test('version list schema exposes metadata but never encrypted or plaintext secrets', () => {
    const item = specs.paths[LIST_PATH].get.responses['200']
      .content['application/json'].schema.properties.data.items;
    expect(item.required).toEqual(expect.arrayContaining([
      'id', 'credential_id', 'version_number', 'api_key_masked', 'is_active', 'created_at',
    ]));
    expect(item.properties.api_key_masked.type).toBe('string');
    expect(item.properties.api_key_encrypted).toBeUndefined();
    expect(item.properties.api_key).toBeUndefined();
  });

  test('rollback response shape requires credential, version and changed', () => {
    const data = specs.paths[ROLLBACK_PATH].post.responses['200']
      .content['application/json'].schema.properties.data;
    expect(data.required).toEqual(expect.arrayContaining(['credential', 'version', 'changed']));
    expect(data.properties.changed.type).toBe('boolean');
  });
});
