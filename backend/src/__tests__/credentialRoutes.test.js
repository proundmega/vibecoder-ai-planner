// fg-168 FR1 FR2 NFR1 NFR2 credential route membership and secret-leak regressions.
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../index');
const { pool } = require('../db');
const CredentialService = require('../services/CredentialService');
const PermissionService = require('../services/PermissionService');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
  sign: jest.fn(() => 'mock-token'),
}));

jest.mock('../services/CredentialService', () => ({
  addCredential: jest.fn(),
  listCredentials: jest.fn(),
  getCredential: jest.fn(),
  updateCredential: jest.fn(),
  deleteCredential: jest.fn(),
  rotateCredential: jest.fn(),
  getDecryptedKey: jest.fn(),
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
}));

const SECRET = 'sk-project-secret-value-1234567890';

function authAs(user) {
  jwt.verify.mockReturnValue(user);
}

function mockProjectAndMembership({ ownerId = 7, member = false, exists = true } = {}) {
  if (!exists) {
    // Project.findById existence check.
    pool.query.mockResolvedValueOnce({ rows: [] });
    return;
  }
  // Project.findById existence check, then ProjectAccessService.isProjectMember lookup.
  pool.query.mockResolvedValueOnce({ rows: [{ id: 5, owner_id: ownerId }] });
  pool.query.mockResolvedValueOnce({ rows: [{ id: 5, owner_id: ownerId }] });
  if (member) {
    pool.query.mockResolvedValueOnce({ rows: [{ ok: 1 }] });
  } else if (String(ownerId) !== '7') {
    pool.query.mockResolvedValueOnce({ rows: [] });
  }
}

describe('Credential routes project membership scoping (fg-168 FR1/FR2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
    PermissionService.hasAnyPermission.mockResolvedValue(true);
    CredentialService.getDecryptedKey.mockResolvedValue(SECRET);
    CredentialService.listCredentials.mockResolvedValue([{
      id: 1,
      project_id: 5,
      name: 'API key',
      credential_type: 'api_key',
      key_masked: '****7890',
      metadata: {},
      expires_at: null,
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    }]);
    CredentialService.deleteCredential.mockResolvedValue({ id: 1, is_active: false });
    CredentialService.rotateCredential.mockResolvedValue({
      id: 2,
      project_id: 5,
      name: 'API key',
      credential_type: 'api_key',
      key_masked: '****1234',
      metadata: {},
      expires_at: null,
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    });
  });

  it('allows the project owner to decrypt', async () => {
    authAs({ userId: '7', role: 'project_admin' });
    mockProjectAndMembership({ ownerId: 7 });

    const res = await request(app)
      .get('/api/v1/credentials/5/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ credentialType: 'api_key', key: SECRET });
    expect(pool.query.mock.calls[0][0]).toContain('FROM projects');
    expect(pool.query.mock.calls[0][1]).toEqual(['5']);
  });

  it('allows a project member to decrypt and list', async () => {
    authAs({ userId: '7', role: 'member' });
    mockProjectAndMembership({ ownerId: 99, member: true });

    const decrypt = await request(app)
      .get('/api/v1/credentials/5/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer token');
    expect(decrypt.statusCode).toBe(200);
    expect(decrypt.body.data.key).toBe(SECRET);

    jest.clearAllMocks();
    PermissionService.hasAnyPermission.mockResolvedValue(true);
    CredentialService.listCredentials.mockResolvedValue([]);
    authAs({ userId: '7', role: 'member' });
    mockProjectAndMembership({ ownerId: 99, member: true });

    const list = await request(app)
      .get('/api/v1/credentials/5/credentials')
      .set('Authorization', 'Bearer token');
    expect(list.statusCode).toBe(200);
    expect(CredentialService.listCredentials).toHaveBeenCalledWith('5');
  });

  it('rejects an unrelated caller without leaking the secret', async () => {
    authAs({ userId: '7', role: 'project_admin' });
    mockProjectAndMembership({ ownerId: 99, member: false });

    const res = await request(app)
      .get('/api/v1/credentials/5/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect(CredentialService.getDecryptedKey).not.toHaveBeenCalled();
  });

  it('rejects an unrelated caller on list and by credential id', async () => {
    authAs({ userId: '7', role: 'project_admin' });
    mockProjectAndMembership({ ownerId: 99, member: false });

    const list = await request(app)
      .get('/api/v1/credentials/5/credentials')
      .set('Authorization', 'Bearer token');
    expect(list.statusCode).toBe(403);
    expect(CredentialService.listCredentials).not.toHaveBeenCalled();

    mockProjectAndMembership({ ownerId: 99, member: false });
    const del = await request(app)
      .delete('/api/v1/credentials/5/credentials/11')
      .set('Authorization', 'Bearer token');
    expect(del.statusCode).toBe(403);
    expect(CredentialService.deleteCredential).not.toHaveBeenCalled();

    mockProjectAndMembership({ ownerId: 99, member: false });
    const rotate = await request(app)
      .post('/api/v1/credentials/5/credentials/11/rotate')
      .set('Authorization', 'Bearer token')
      .send({ key: 'sk-new-key-1234567890' });
    expect(rotate.statusCode).toBe(403);
    expect(CredentialService.rotateCredential).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing project instead of exposing whether a credential exists', async () => {
    authAs({ userId: '7', role: 'project_admin' });
    mockProjectAndMembership({ exists: false });

    const res = await request(app)
      .get('/api/v1/credentials/404/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(404);
    expect(CredentialService.getDecryptedKey).not.toHaveBeenCalled();
  });

  it('lets super_admin bypass membership scoping after the project existence check', async () => {
    authAs({ userId: '1', role: 'super_admin' });
    pool.query.mockResolvedValueOnce({ rows: [{ id: 5, owner_id: 99 }] });

    const res = await request(app)
      .get('/api/v1/credentials/5/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(200);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toContain('FROM projects');
    expect(CredentialService.getDecryptedKey).toHaveBeenCalledWith('5', 'api_key');
  });

  it('returns 404 for super_admin on a missing project for decrypt, list and add', async () => {
    authAs({ userId: '1', role: 'super_admin' });

    pool.query.mockResolvedValueOnce({ rows: [] });
    const decrypt = await request(app)
      .get('/api/v1/credentials/404/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer token');
    expect(decrypt.statusCode).toBe(404);
    expect(CredentialService.getDecryptedKey).not.toHaveBeenCalled();

    pool.query.mockResolvedValueOnce({ rows: [] });
    const list = await request(app)
      .get('/api/v1/credentials/404/credentials')
      .set('Authorization', 'Bearer token');
    expect(list.statusCode).toBe(404);
    expect(CredentialService.listCredentials).not.toHaveBeenCalled();

    pool.query.mockResolvedValueOnce({ rows: [] });
    const add = await request(app)
      .post('/api/v1/credentials/404/credentials')
      .set('Authorization', 'Bearer token')
      .send({ name: 'API key', type: 'api_key', key: SECRET });
    expect(add.statusCode).toBe(404);
    expect(CredentialService.addCredential).not.toHaveBeenCalled();
  });

  it('requires the existing permission on writes in addition to membership', async () => {
    authAs({ userId: '7', role: 'member' });
    PermissionService.hasAnyPermission.mockResolvedValue(false);

    const res = await request(app)
      .post('/api/v1/credentials/5/credentials/11/rotate')
      .set('Authorization', 'Bearer token')
      .send({ key: 'sk-new-key-1234567890' });

    expect(res.statusCode).toBe(403);
    expect(CredentialService.rotateCredential).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('passes the project scope to delete and rotate for a manager', async () => {
    authAs({ userId: '7', role: 'project_admin' });
    mockProjectAndMembership({ ownerId: 99, member: true });
    // requireAnyPermission resolves first, membership checks run after.
    const del = await request(app)
      .delete('/api/v1/credentials/5/credentials/11')
      .set('Authorization', 'Bearer token');
    expect(del.statusCode).toBe(200);
    expect(CredentialService.deleteCredential).toHaveBeenCalledWith('5', '11');

    jest.clearAllMocks();
    PermissionService.hasAnyPermission.mockResolvedValue(true);
    CredentialService.rotateCredential.mockResolvedValue({
      id: 12, project_id: 5, name: 'API key', credential_type: 'api_key',
      key_masked: '****1234', metadata: {}, is_active: true,
    });
    authAs({ userId: '7', role: 'project_admin' });
    mockProjectAndMembership({ ownerId: 99, member: true });
    const rotate = await request(app)
      .post('/api/v1/credentials/5/credentials/11/rotate')
      .set('Authorization', 'Bearer token')
      .send({ key: 'sk-new-key-1234567890' });
    expect(rotate.statusCode).toBe(200);
    expect(CredentialService.rotateCredential).toHaveBeenCalledWith(
      '5', '11', 'sk-new-key-1234567890', '7'
    );
  });

  it('rejects agent credentials and malformed agent bearer tokens', async () => {
    const agentKey = await request(app)
      .get('/api/v1/credentials/5/credentials/decrypt?type=api_key')
      .set('X-API-Key', 'at_agent_access_token');
    expect(agentKey.statusCode).toBe(401);
    expect(CredentialService.getDecryptedKey).not.toHaveBeenCalled();

    jwt.verify.mockImplementation(() => {
      throw new Error('invalid token');
    });
    const agentBearer = await request(app)
      .get('/api/v1/credentials/5/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer at_agent_access_token');
    expect(agentBearer.statusCode).toBe(401);
    expect(CredentialService.getDecryptedKey).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('does not reflect credentials when decryption fails', async () => {
    authAs({ userId: '7', role: 'project_admin' });
    mockProjectAndMembership({ ownerId: 7 });
    CredentialService.getDecryptedKey.mockRejectedValueOnce(
      new Error('Credential decrypt failed')
    );

    const res = await request(app)
      .get('/api/v1/credentials/5/credentials/decrypt?type=api_key')
      .set('Authorization', 'Bearer token');

    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });
});
