jest.mock('../db', () => ({ pool: { query: jest.fn().mockResolvedValue({ rows: [] }) } }));
jest.mock('../services/TicketService', () => ({ create: jest.fn() }));
jest.mock('../services/ProjectService', () => ({}));
jest.mock('../models/user', () => ({ find: jest.fn() }));

const TicketService = require('../services/TicketService');
const { createProjectTicket } = require('../controllers/projectController');
const { createProjectTicketSchema } = require('../validators/tickets');

function request(body) {
  return { params: { id: '7' }, user: { userId: 5 }, body };
}

describe('project-scoped ticket creation (fg-170 FR1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    TicketService.create.mockResolvedValue({ id: 1, title: 'T', isBugFix: true });
  });

  function successResponse() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn() };
  }

  test.each([
    [{ isBugFix: true }, { isBugFix: true }],
    [{ is_bug_fix: false }, { isBugFix: false }],
    [{ bug_fix: null }, { isBugFix: null }],
  ])('forwards camelCase, snake_case and null bug-fix signals', async (extra, expected) => {
    const res = successResponse();
    const next = jest.fn();
    await createProjectTicket(request({ title: 'T', description: 'D', priority: 'high', ...extra }), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(TicketService.create).toHaveBeenCalledWith(
      '7', 'T', 'D', 'high', 5, expected);
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test('omits isBugFix when the signal is absent and propagates invalid values', async () => {
    const res = successResponse();
    const next = jest.fn();
    await createProjectTicket(request({ title: 'T' }), res, next);
    expect(TicketService.create.mock.calls[0][5]).toEqual({});
    expect(next).not.toHaveBeenCalled();

    await createProjectTicket(request({ title: 'T', isBugFix: 'not-a-boolean' }), res, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  });

  test('project ticket schema validates bug-fix aliases and requires title', () => {
    expect(createProjectTicketSchema.validate({ title: 'T', is_bug_fix: false }).error).toBeUndefined();
    expect(createProjectTicketSchema.validate({ title: 'T', isBugFix: null }).error).toBeUndefined();
    expect(createProjectTicketSchema.validate({ description: 'missing title' }).error).toBeDefined();
    expect(createProjectTicketSchema.validate({ title: 'T', isBugFix: 'yes' }).error).toBeDefined();
  });
});
