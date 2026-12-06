jest.mock('../db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../models/project');
jest.mock('../models/ticket');
jest.mock('../models/user');
jest.mock('../services/PermissionService', () => ({ hasPermission: jest.fn() }));
jest.mock('../services/GitHubAppAuthService', () => ({
  getAuthMode: jest.fn(),
  isPatAllowed: jest.fn(),
  assertProjectEnabled: jest.fn(),
  mintToken: jest.fn(),
  clearCacheForProject: jest.fn(),
}));
jest.mock('../utils/crypto', () => ({
  encrypt: jest.fn(value => `enc:${value}`),
  decrypt: jest.fn(value => String(value).replace(/^enc:/, '')),
}));
jest.mock('../utils/logger', () => ({
  warn: jest.fn(), error: jest.fn(), info: jest.fn(),
}));

const specs = require('../api/openapi-spec');
const generated = require('../api/openapi-generated.json');
const GitProjectService = require('../services/GitProjectService');
const Project = require('../models/project');
const { pool } = require('../db');

const READ_PATH = '/git/{projectId}/repo/{provider}/webhook';
const ROTATE_PATH = '/git/{projectId}/repo/{provider}/webhook/secret';
const future = () => new Date(Date.now() + 60 * 60 * 1000);

function responseDataRef(path, method) {
  return specs.paths[path][method].responses['200']
    .content['application/json'].schema.properties.data.$ref;
}

describe('OpenAPI webhook contract (fg-92)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
    Project.findById.mockResolvedValue({ id: 1, ownerId: 'user-1' });
  });

  afterEach(() => {
    delete process.env.GIT_WEBHOOK_SECRET_GRACE_SECONDS;
    delete process.env.GIT_WEBHOOK_BASE_URL;
  });

  test('FR1: the read schema matches the service response keys', async () => {
    pool.query.mockResolvedValue({
      rows: [{
        provider: 'github',
        webhook_secret_encrypted: 'enc:current',
        webhook_secret_created_at: new Date('2026-12-01T10:00:00Z'),
        webhook_previous_secret_encrypted: 'enc:previous',
        webhook_previous_secret_expires_at: future(),
      }],
    });

    const result = await GitProjectService.getWebhookInfo(1, 'github');
    const schema = specs.components.schemas.GitWebhookInfo;

    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(result).sort());
    expect([...schema.required].sort()).toEqual(Object.keys(result).sort());
    expect(schema.properties.previousSecretExpiresAt).toMatchObject({
      type: 'string', format: 'date-time', nullable: true,
    });
    expect(schema.properties.currentSecretUsable).toMatchObject({
      type: 'boolean', nullable: true,
    });
    expect(schema.properties.previousSecretUsable).toMatchObject({
      type: 'boolean', nullable: true,
    });
    expect(Object.keys(schema.properties).some(key => key.includes('_'))).toBe(false);
  });

  test('FR1: the rotate schema adds only the one-time secret', async () => {
    pool.query.mockResolvedValue({
      rows: [{
        provider: 'forgejo',
        webhook_secret_created_at: new Date('2026-12-01T10:00:00Z'),
        webhook_previous_secret_encrypted: 'enc:previous',
        webhook_previous_secret_expires_at: future(),
      }],
    });

    const result = await GitProjectService.rotateWebhookSecret(1, 'forgejo', {
      baseUrl: 'https://api.example.test',
    });
    const info = specs.components.schemas.GitWebhookInfo;
    const schema = specs.components.schemas.GitWebhookSecret;
    const rotateKeys = Object.keys(info.properties)
      .filter(key => key !== 'configured')
      .concat('secret');

    expect(Object.keys(schema.properties).sort()).toEqual(rotateKeys.sort());
    expect(Object.keys(result).sort()).toEqual(Object.keys(schema.properties).sort());
    expect([...schema.required].sort()).toEqual(Object.keys(result).sort());
    expect(schema.properties.secret).toMatchObject({ type: 'string' });
    expect(result).not.toHaveProperty('previous_secret_expires_at');
    expect(result).not.toHaveProperty('webhook_previous_secret_encrypted');
  });

  test('FR2: both routes reference the typed schemas', () => {
    expect(responseDataRef(READ_PATH, 'get'))
      .toBe('#/components/schemas/GitWebhookInfo');
    expect(responseDataRef(ROTATE_PATH, 'post'))
      .toBe('#/components/schemas/GitWebhookSecret');
  });

  test('NFR1: the runtime payload keeps its wrapper and leaks no secret material', async () => {
    pool.query.mockResolvedValue({
      rows: [{
        provider: 'github',
        webhook_secret_encrypted: 'enc:current',
        webhook_secret_created_at: new Date('2026-12-01T10:00:00Z'),
        webhook_previous_secret_encrypted: 'enc:previous',
        webhook_previous_secret_expires_at: future(),
      }],
    });

    const read = await GitProjectService.getWebhookInfo(1, 'github');
    const properties = specs.paths[READ_PATH].get.responses['200']
      .content['application/json'].schema.properties;

    expect(read).not.toHaveProperty('secret');
    expect(read).not.toHaveProperty('webhook_previous_secret_encrypted');
    expect(properties.success).toEqual({ type: 'boolean' });
    expect(properties.data.$ref).toBe('#/components/schemas/GitWebhookInfo');
  });

  test('FR1: both webhook wrappers require success and data', () => {
    for (const [path, method] of [[READ_PATH, 'get'], [ROTATE_PATH, 'post']]) {
      const schema = specs.paths[path][method].responses['200']
        .content['application/json'].schema;
      expect([...schema.required].sort()).toEqual(['data', 'success']);
    }
  });

  test('NFR1: the tracked spec is the live JSDoc output', () => {
    expect(generated).toEqual(specs);
  });
});
