// FR1 (fg-170)
const TicketService = require('../services/TicketService');
const Ticket = require('../models/ticket');
const Project = require('../models/project');
const User = require('../models/user');
const PermissionService = require('../services/PermissionService');

jest.mock('../models/ticket');
jest.mock('../models/project');
jest.mock('../models/user');
jest.mock('../services/PermissionService');
jest.mock('../services/TicketPlanningService');
jest.mock('../services/TicketAttachmentService');
jest.mock('../services/TicketReadinessService', () => ({
  assertReadyForExecution: jest.fn().mockResolvedValue({ ready: true }),
  emitBlocked: jest.fn().mockResolvedValue(undefined),
  refreshReadyState: jest.fn().mockResolvedValue(undefined),
}));

describe('fg-170 D4 TicketService bug-fix signal roundtrip', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
    User.find.mockResolvedValue({ role: 'project_admin' });
    PermissionService.hasPermission.mockResolvedValue(true);
  });

  test('create forwards isBugFix from camelCase and snake_case create options', async () => {
    Ticket.create.mockResolvedValue({ id: 10, title: 'T', isBugFix: true });
    await TicketService.create(1, 'T', '', 'medium', 5, {
      is_bug_fix: true,
      role: 'project_admin',
    });
    expect(Ticket.create).toHaveBeenCalledWith(
      1, 'T', '', 'medium', 5, expect.anything(), { isBugFix: true });

    Ticket.create.mockClear();
    Ticket.create.mockResolvedValue({ id: 11, title: 'T2', isBugFix: false });
    await TicketService.create(1, 'T2', '', 'medium', 5, {
      isBugFix: false,
      role: 'project_admin',
    });
    expect(Ticket.create).toHaveBeenCalledWith(
      1, 'T2', '', 'medium', 5, expect.anything(), { isBugFix: false });
  });

  test('update forwards true/false/null and resolves aliases', async () => {
    Ticket.findById.mockResolvedValue({
      id: 1, projectId: 1, ownerId: 100, status: 'backlog', assigneeId: null,
    });
    Ticket.update.mockResolvedValue({ id: 1, isBugFix: false });
    await TicketService.update(1, { is_bug_fix: false }, 100, 'project_admin');
    expect(Ticket.update).toHaveBeenCalledWith(
      1, expect.objectContaining({ isBugFix: false }));

    Ticket.update.mockClear();
    await TicketService.update(1, { bug_fix: null }, 100, 'project_admin');
    expect(Ticket.update).toHaveBeenCalledWith(
      1, expect.objectContaining({ isBugFix: null }));
  });
});
