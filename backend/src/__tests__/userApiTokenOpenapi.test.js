jest.mock('../db', () => ({ pool: { query: jest.fn(), connect: jest.fn() } }));
jest.mock('../utils/logger', () => ({
  warn: jest.fn(), error: jest.fn(), info: jest.fn(),
}));

const specs = require('../api/openapi-spec');
const generated = require('../api/openapi-generated.json');
const UserApiTokenService = require('../services/UserApiTokenService');

const LIST_PATH = '/user/api-tokens';
const ROTATE_PATH = '/user/api-tokens/{tokenId}/rotate';
const DELETE_PATH = '/user/api-tokens/{tokenId}';

function responseDataSchema(path, method, status) {
  return specs.paths[path][method].responses[status]
    .content['application/json'].schema.properties.data;
}

function tokenSchema() {
  return responseDataSchema(LIST_PATH, 'get', '200').items;
}

describe('OpenAPI personal API token contract (fg-176 FR5)', () => {
  test('token lifecycle routes expose typed token response schemas', () => {
    expect(responseDataSchema(LIST_PATH, 'get', '200'))
      .toMatchObject({ type: 'array', items: { type: 'object' } });
    expect(responseDataSchema(LIST_PATH, 'post', '201')).toMatchObject({
      type: 'object',
      required: ['token', 'apiToken'],
    });
    const rotateData = responseDataSchema(ROTATE_PATH, 'post', '201');
    expect(rotateData).toMatchObject({
      type: 'object',
      required: ['token', 'apiToken', 'replacedToken'],
    });
    expect(rotateData.properties.apiToken).toMatchObject(tokenSchema());
    expect(rotateData.properties.replacedToken).toMatchObject(tokenSchema());
    expect(responseDataSchema(DELETE_PATH, 'delete', '200')).toMatchObject(tokenSchema());
  });

  test('rotate contract documents owner-only JWT auth and bounded expiry only', () => {
    const rotate = specs.paths[ROTATE_PATH].post;
    expect(rotate.security).toEqual([{ BearerAuth: [] }]);
    expect(rotate.responses).toHaveProperty('400');
    expect(rotate.responses).toHaveProperty('403');
    expect(rotate.responses).toHaveProperty('404');
    expect(rotate.responses).toHaveProperty('409');
    const requestSchema = rotate.requestBody.content['application/json'].schema;
    expect(Object.keys(requestSchema.properties)).toEqual(['expiresInDays']);
    expect(requestSchema.properties.expiresInDays).toMatchObject({
      type: 'integer', minimum: 1, maximum: 365,
    });
  });

  test('token schemas match the service metadata and expose no hash or raw storage fields', () => {
    const token = UserApiTokenService.formatToken({
      id: '4',
      name: 'CI',
      token_prefix: 'pat_aaaaaaaa',
      scopes: ['read'],
      expires_at: new Date('2026-12-31T00:00:00Z'),
      revoked_at: null,
      last_used_at: null,
      created_at: new Date('2026-12-30T00:00:00Z'),
      rotated_from_id: null,
      replaced_by_token_id: null,
    });
    const schema = tokenSchema();
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(token).sort());
    expect([...schema.required].sort()).toEqual(Object.keys(token).sort());
    expect(Object.keys(schema.properties)).not.toContain('tokenHash');
    expect(Object.keys(schema.properties)).not.toContain('token_hash');
    expect(Object.keys(schema.properties)).not.toContain('rawToken');
    expect(schema.properties.scopes).toMatchObject({
      type: 'array', items: { enum: ['read', 'write'] },
    });
  });

  test('tracked generated spec matches live JSDoc output', () => {
    expect(generated).toEqual(specs);
  });
});
