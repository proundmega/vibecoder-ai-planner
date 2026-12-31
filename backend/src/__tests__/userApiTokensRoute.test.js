const request = require('supertest');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('../services/UserApiTokenService', () => ({
  isToken: jest.fn(() => false),
  authenticate: jest.fn(),
  list: jest.fn(),
  create: jest.fn(),
  revoke: jest.fn(),
  rotate: jest.fn(),
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
  resolvePermissions: jest.fn().mockResolvedValue(new Set()),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(() => ({ userId: 7, id: 7, email: 'user@example.test', role: 'member' })),
  sign: jest.fn(() => 'mock-token'),
}));

const app = require('../index');
const UserApiTokenService = require('../services/UserApiTokenService');
const { ConflictError, NotFoundError } = require('../errors/HttpError');

describe('personal API token routes (AUTH-2; fg-176 FR1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('GET /api/v1/user/api-tokens lists the signed-in user tokens', async () => {
    UserApiTokenService.list.mockResolvedValue([{ id: '1', name: 'CI', prefix: 'pat_aaaaaaaa' }]);

    const res = await request(app)
      .get('/api/v1/user/api-tokens')
      .set('Authorization', 'Bearer jwt-token');

    expect(res.statusCode).toBe(200);
    expect(UserApiTokenService.list).toHaveBeenCalledWith(7);
    expect(res.body).toEqual({
      success: true,
      data: [{ id: '1', name: 'CI', prefix: 'pat_aaaaaaaa' }],
    });
  });

  test('POST /api/v1/user/api-tokens creates a token and returns the raw value once', async () => {
    UserApiTokenService.create.mockResolvedValue({
      token: 'pat_newtoken',
      apiToken: { id: '2', name: 'CI', prefix: 'pat_newtoken' },
    });

    const res = await request(app)
      .post('/api/v1/user/api-tokens')
      .set('Authorization', 'Bearer jwt-token')
      .send({ name: 'CI', scopes: ['read', 'write'], expiresInDays: 7 });

    expect(res.statusCode).toBe(201);
    expect(UserApiTokenService.create).toHaveBeenCalledWith(7, {
      name: 'CI',
      scopes: ['read', 'write'],
      expiresInDays: 7,
    });
    expect(res.body.data.token).toBe('pat_newtoken');
  });

  test('POST /api/v1/user/api-tokens rejects invalid scopes and expiry', async () => {
    const res = await request(app)
      .post('/api/v1/user/api-tokens')
      .set('Authorization', 'Bearer jwt-token')
      .send({ name: 'CI', scopes: ['admin'], expiresInDays: 0 });

    expect(res.statusCode).toBe(400);
    expect(UserApiTokenService.create).not.toHaveBeenCalled();
  });

  test('POST /api/v1/user/api-tokens/:id/rotate returns the replacement raw token once', async () => {
    UserApiTokenService.rotate.mockResolvedValue({
      token: 'pat_replacement',
      apiToken: { id: '3', name: 'CI', prefix: 'pat_replacem' },
      replacedToken: { id: '2', name: 'CI', prefix: 'pat_oldprefix', revokedAt: new Date().toISOString() },
    });

    const res = await request(app)
      .post('/api/v1/user/api-tokens/2/rotate')
      .set('Authorization', 'Bearer jwt-token')
      .send({ expiresInDays: 14 });

    expect(res.statusCode).toBe(201);
    expect(UserApiTokenService.rotate).toHaveBeenCalledWith(7, '2', { expiresInDays: 14 });
    expect(res.body.data.token).toBe('pat_replacement');
    expect(res.body.data.replacedToken.id).toBe('2');
  });

  test('POST rotate accepts an empty body and uses the service default expiry', async () => {
    UserApiTokenService.rotate.mockResolvedValue({
      token: 'pat_replacement',
      apiToken: { id: '3' },
      replacedToken: { id: '2' },
    });

    const res = await request(app)
      .post('/api/v1/user/api-tokens/2/rotate')
      .set('Authorization', 'Bearer jwt-token');

    expect(res.statusCode).toBe(201);
    expect(UserApiTokenService.rotate).toHaveBeenCalledWith(7, '2', {});
  });

  test('POST rotate rejects invalid expiry values', async () => {
    let res = await request(app)
      .post('/api/v1/user/api-tokens/2/rotate')
      .set('Authorization', 'Bearer jwt-token')
      .send({ expiresInDays: 0 });
    expect(res.statusCode).toBe(400);
    expect(UserApiTokenService.rotate).not.toHaveBeenCalled();

    res = await request(app)
      .post('/api/v1/user/api-tokens/2/rotate')
      .set('Authorization', 'Bearer jwt-token')
      .send({ expiresInDays: 366 });
    expect(res.statusCode).toBe(400);
    expect(UserApiTokenService.rotate).not.toHaveBeenCalled();
  });

  test('POST rotate maps revoked/expired and missing tokens to 409 and 404', async () => {
    const conflict = new ConflictError('API token has expired and cannot be rotated');
    conflict.code = 'TOKEN_EXPIRED';
    UserApiTokenService.rotate.mockRejectedValueOnce(conflict);

    let res = await request(app)
      .post('/api/v1/user/api-tokens/2/rotate')
      .set('Authorization', 'Bearer jwt-token')
      .send({});
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');

    UserApiTokenService.rotate.mockRejectedValueOnce(new NotFoundError('API token not found'));

    res = await request(app)
      .post('/api/v1/user/api-tokens/99/rotate')
      .set('Authorization', 'Bearer jwt-token')
      .send({});
    expect(res.statusCode).toBe(404);
  });

  test('DELETE /api/v1/user/api-tokens/:id revokes an owned token', async () => {
    UserApiTokenService.revoke.mockResolvedValue({ id: '2', revokedAt: new Date().toISOString() });

    const res = await request(app)
      .delete('/api/v1/user/api-tokens/2')
      .set('Authorization', 'Bearer jwt-token');

    expect(res.statusCode).toBe(200);
    expect(UserApiTokenService.revoke).toHaveBeenCalledWith(7, '2');
  });

  test('returns 404 when a token does not belong to the caller', async () => {
    const error = new Error('API token not found');
    error.statusCode = 404;
    error.code = 'NOT_FOUND';
    error.isOperational = true;
    UserApiTokenService.revoke.mockRejectedValue(error);

    const res = await request(app)
      .delete('/api/v1/user/api-tokens/99')
      .set('Authorization', 'Bearer jwt-token');

    expect(res.statusCode).toBe(404);
  });

  test('rejects a personal API token on token-management routes', async () => {
    UserApiTokenService.isToken.mockReturnValue(true);
    UserApiTokenService.authenticate.mockResolvedValue({
      status: 'ok',
      user: { userId: 7, id: 7, role: 'member', authType: 'pat', scopes: ['read', 'write'] },
      token: { id: 1, name: 'CI', scopes: ['read', 'write'] },
    });

    const res = await request(app)
      .get('/api/v1/user/api-tokens')
      .set('Authorization', `Bearer pat_${'c'.repeat(43)}`);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(UserApiTokenService.list).not.toHaveBeenCalled();
  });

  test('rejects a personal API token on rotation', async () => {
    UserApiTokenService.isToken.mockReturnValue(true);
    UserApiTokenService.authenticate.mockResolvedValue({
      status: 'ok',
      user: { userId: 7, id: 7, role: 'member', authType: 'pat', scopes: ['read', 'write'] },
      token: { id: 1, name: 'CI', scopes: ['read', 'write'] },
    });

    const res = await request(app)
      .post('/api/v1/user/api-tokens/2/rotate')
      .set('Authorization', `Bearer pat_${'d'.repeat(43)}`)
      .send({});

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(UserApiTokenService.rotate).not.toHaveBeenCalled();
  });
});
