const {
  getTokenExpiryMinutes,
  DEFAULT_TOKEN_EXPIRY_MINUTES,
  MAX_TOKEN_EXPIRY_MINUTES,
} = require('../utils/sessionExpiry');

describe('session JWT expiry configuration (fg-176 FR4)', () => {
  test('defaults to 30 minutes when unset or blank', () => {
    expect(DEFAULT_TOKEN_EXPIRY_MINUTES).toBe(30);
    expect(getTokenExpiryMinutes({})).toBe(30);
    expect(getTokenExpiryMinutes({ TOKEN_EXPIRY_MINUTES: '' })).toBe(30);
    expect(getTokenExpiryMinutes({ TOKEN_EXPIRY_MINUTES: '   ' })).toBe(30);
  });

  test('accepts plain integers within 1..10080 and trims whitespace', () => {
    expect(getTokenExpiryMinutes({ TOKEN_EXPIRY_MINUTES: '1' })).toBe(1);
    expect(getTokenExpiryMinutes({ TOKEN_EXPIRY_MINUTES: ' 45 ' })).toBe(45);
    expect(getTokenExpiryMinutes({ TOKEN_EXPIRY_MINUTES: '010080' })).toBe(MAX_TOKEN_EXPIRY_MINUTES);
  });

  test.each([
    '0', '-1', '+5', '3.5', '30m', '3abc', '10081', '999999999999999999999999',
  ])('fails closed for invalid TOKEN_EXPIRY_MINUTES=%s', (value) => {
    expect(() => getTokenExpiryMinutes({ TOKEN_EXPIRY_MINUTES: value }))
      .toThrow('TOKEN_EXPIRY_MINUTES must be an integer between 1 and 10080');
  });

  test('AuthService signs login and register JWTs with the configured expiry', async () => {
    jest.resetModules();
    const sign = jest.fn(() => 'mock-token');
    jest.doMock('jsonwebtoken', () => ({
      sign,
      verify: jest.fn(),
    }));
    jest.doMock('../db', () => ({
      pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
    }));
    const UserService = {
      authenticate: jest.fn().mockResolvedValue({
        id: 5, email: 'user@example.test', name: 'User', role: 'member',
      }),
      register: jest.fn().mockResolvedValue({
        id: 6, email: 'new@example.test', name: 'New', role: 'member',
      }),
    };
    jest.doMock('../services/UserService', () => UserService);

    process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars';
    process.env.TOKEN_EXPIRY_MINUTES = '45';
    try {
      const AuthService = require('../auth');
      await AuthService.login('user@example.test', 'secret');
      expect(sign).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 5, email: 'user@example.test' }),
        expect.any(String),
        { expiresIn: '45m' }
      );
      await AuthService.register('New', 'new@example.test', 'secret');
      expect(sign).toHaveBeenLastCalledWith(
        expect.objectContaining({ userId: 6, email: 'new@example.test' }),
        expect.any(String),
        { expiresIn: '45m' }
      );
    } finally {
      delete process.env.TOKEN_EXPIRY_MINUTES;
    }
  });

  test('AuthService fails closed when TOKEN_EXPIRY_MINUTES is invalid', async () => {
    jest.resetModules();
    jest.doMock('../db', () => ({
      pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
    }));
    jest.doMock('../services/UserService', () => ({
      authenticate: jest.fn().mockResolvedValue({
        id: 5, email: 'user@example.test', name: 'User', role: 'member',
      }),
    }));

    process.env.JWT_SECRET = 'test-secret-key-at-least-32-chars';
    process.env.TOKEN_EXPIRY_MINUTES = '0';
    try {
      const AuthService = require('../auth');
      await expect(AuthService.login('user@example.test', 'secret'))
        .rejects.toThrow('TOKEN_EXPIRY_MINUTES must be an integer between 1 and 10080');
    } finally {
      delete process.env.TOKEN_EXPIRY_MINUTES;
    }
  });
});
