jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));
jest.mock('../services/UserApiTokenService', () => ({
  isToken: jest.fn(),
  authenticate: jest.fn(),
}));
jest.mock('../services/AgentNodeService', () => ({}));
jest.mock('../services/PoolLeaseService', () => ({}));
jest.mock('../services/AgentEnrollmentMetrics', () => ({
  authFailureCounter: { inc: jest.fn() },
}));
jest.mock('../services/IpWhitelistService', () => ({}));
jest.mock('../utils/redis', () => ({
  getRedis: jest.fn(),
  isRedisAvailable: jest.fn(() => false),
  set: jest.fn(),
  get: jest.fn(),
  del: jest.fn(),
  evalScript: jest.fn(),
}));
jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const UserApiTokenService = require('../services/UserApiTokenService');
const { verifyToken, requireJwtSession } = require('../middleware/auth');

function mockRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

describe('personal access token authentication middleware (AUTH-2)', () => {
  const next = jest.fn();
  const pat = 'pat_' + 'b'.repeat(43);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('authenticates a PAT and attaches the scoped user identity', async () => {
    const req = { method: 'GET', headers: { authorization: `Bearer ${pat}` } };
    const res = mockRes();
    UserApiTokenService.isToken.mockReturnValue(true);
    UserApiTokenService.authenticate.mockResolvedValue({
      status: 'ok',
      user: { userId: 7, id: 7, role: 'member', authType: 'pat', scopes: ['read'] },
      token: { id: 4, name: 'CI', scopes: ['read'] },
    });

    await verifyToken(req, res, next);

    expect(UserApiTokenService.authenticate).toHaveBeenCalledWith(pat, { method: 'GET' });
    expect(req.user).toMatchObject({ userId: 7, authType: 'pat', scopes: ['read'] });
    expect(req.apiToken).toEqual({ id: 4, name: 'CI', scopes: ['read'] });
    expect(next).toHaveBeenCalled();
    expect(jwt.verify).not.toHaveBeenCalled();
  });

  test('maps a token scope denial to 403', async () => {
    const req = { method: 'POST', headers: { authorization: `Bearer ${pat}` } };
    const res = mockRes();
    UserApiTokenService.isToken.mockReturnValue(true);
    UserApiTokenService.authenticate.mockResolvedValue({
      status: 'scope_denied',
      requiredScope: 'write',
      scopes: ['read'],
    });

    await verifyToken(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'INSUFFICIENT_SCOPE',
        message: "API token requires the 'write' scope",
      },
    });
    expect(next).not.toHaveBeenCalled();
  });

  test.each(['invalid', 'revoked', 'expired'])('maps a %s token to 401', async (status) => {
    const req = { method: 'GET', headers: { authorization: `Bearer ${pat}` } };
    const res = mockRes();
    UserApiTokenService.isToken.mockReturnValue(true);
    UserApiTokenService.authenticate.mockResolvedValue({ status });

    await verifyToken(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid authentication token' });
    expect(next).not.toHaveBeenCalled();
  });

  test('keeps JWT authentication unchanged', async () => {
    const req = { method: 'GET', headers: { authorization: 'Bearer jwt-token' } };
    const res = mockRes();
    UserApiTokenService.isToken.mockReturnValue(false);
    jwt.verify.mockReturnValue({ userId: 5, email: 'jwt@example.test', role: 'member' });

    await verifyToken(req, res, next);

    expect(jwt.verify).toHaveBeenCalledWith('jwt-token', expect.any(String));
    expect(req.user).toEqual({ userId: 5, email: 'jwt@example.test', role: 'member' });
    expect(next).toHaveBeenCalled();
  });

  test('rejects PATs on token-management (JWT-only) middleware', () => {
    const req = { user: { authType: 'pat' } };
    const res = mockRes();

    requireJwtSession(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Personal API tokens cannot manage API tokens',
      },
    });
    expect(next).not.toHaveBeenCalled();
  });

  test('allows JWT sessions through requireJwtSession', () => {
    const req = { user: { userId: 5, role: 'member' } };
    const res = mockRes();

    requireJwtSession(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});
