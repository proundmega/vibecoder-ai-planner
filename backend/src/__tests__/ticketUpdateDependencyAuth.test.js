jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
  },
}));

jest.mock('../models/ticket');
jest.mock('../models/project');
jest.mock('../models/user');
jest.mock('../services/PermissionService');
jest.mock('../services/TicketPlanningService');
jest.mock('../services/TicketAttachmentService');
jest.mock('../services/DependencyService', () => ({
  enrich: jest.fn(async tickets => tickets),
  assertReady: jest.fn(),
}));
jest.mock('../services/TicketReadinessService', () => ({
  gateMode: jest.fn(() => 'warn'),
  isReadyForExecution: jest.fn(),
  filterReadyForExecution: jest.fn(),
  assertReadyForExecution: jest.fn(),
  emitBlocked: jest.fn(),
  refreshReadyState: jest.fn(),
}));

const { pool } = require('../db');
const Ticket = require('../models/ticket');
const Project = require('../models/project');
const PermissionService = require('../services/PermissionService');
const TicketService = require('../services/TicketService');
const { ValidationError } = require('../errors/HttpError');

describe('fg-175 TicketService.update dependency graph authorization', () => {
  const ticket = {
    id: '1',
    projectId: '7',
    ownerId: '100',
    status: 'backlog',
    archivedAt: null,
  };
  const cycleGraph = [
    { id: '1', projectId: '7', dependsOn: [] },
    { id: '2', projectId: '7', dependsOn: ['1'] },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
    pool.query.mockResolvedValue({ rows: [] });
    PermissionService.hasPermission.mockResolvedValue(true);
    Project.findById.mockResolvedValue({ id: '7', ownerId: '900' });
    Ticket.findById.mockResolvedValue(ticket);
    // The read-scoped query intentionally hides rows from permitted
    // non-members; a regression would fall back to this empty result.
    Ticket.findByProject.mockResolvedValue([]);
    Ticket.findByProjectForDependencyGraph.mockResolvedValue(cycleGraph);
  });

  test('detects cycles for a project_admin non-member using the write-policy query', async () => {
    await expect(
      TicketService.update('1', { dependsOn: ['2'] }, '200', 'project_admin')
    ).rejects.toBeInstanceOf(ValidationError);

    expect(Ticket.findByProjectForDependencyGraph).toHaveBeenCalledWith('7', '200', 'project_admin');
    expect(Ticket.findByProject).not.toHaveBeenCalled();
    expect(Project.findById).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('detects cycles for a ticket-owner non-member', async () => {
    await expect(
      TicketService.update('1', { dependsOn: ['2'] }, '100', 'member')
    ).rejects.toBeInstanceOf(ValidationError);

    expect(Ticket.findByProjectForDependencyGraph).toHaveBeenCalledWith('7', '100', 'member');
    expect(Ticket.findByProject).not.toHaveBeenCalled();
    expect(Project.findById).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('still authorizes a project member and detects the cycle', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ ok: 1 }] });

    await expect(
      TicketService.update('1', { dependsOn: ['2'] }, '300', 'member')
    ).rejects.toBeInstanceOf(ValidationError);

    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('project_memberships'),
      ['7', '300']
    );
    expect(Ticket.findByProjectForDependencyGraph).toHaveBeenCalledWith('7', '300', 'member');
    expect(Ticket.findByProject).not.toHaveBeenCalled();
  });

  test('does not run the dependency query when write authorization fails', async () => {
    await expect(
      TicketService.update('1', { dependsOn: ['2'] }, '400', 'member')
    ).rejects.toThrow('Unauthorized: not a member of this ticket\'s project');

    expect(Ticket.findByProjectForDependencyGraph).not.toHaveBeenCalled();
  });
});
