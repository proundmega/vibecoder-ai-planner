jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
  },
}));

jest.mock('../models/project', () => ({
  findById: jest.fn(),
}));

jest.mock('../models/ticket', () => ({
  findByProject: jest.fn(),
  findArchivedByProject: jest.fn(),
  findByStatus: jest.fn(),
  findByStatusForScheduler: jest.fn(),
  findByProjectForDependencyGraph: jest.fn(),
  findById: jest.fn(),
}));

jest.mock('../models/user', () => ({
  find: jest.fn(),
}));

jest.mock('../services/TicketPlanningService', () => ({
  getPlanningForTicket: jest.fn().mockResolvedValue(null),
}));

jest.mock('../services/TicketAttachmentService', () => ({
  list: jest.fn().mockResolvedValue([]),
}));

jest.mock('../services/DependencyService', () => ({
  enrich: jest.fn(async tickets => tickets),
  assertReady: jest.fn(),
}));

jest.mock('../services/TicketReadinessService', () => ({
  gateMode: jest.fn(() => 'warn'),
  filterReadyForExecution: jest.fn(),
  isReadyForExecution: jest.fn(),
  assertReadyForExecution: jest.fn(),
  emitBlocked: jest.fn(),
  refreshReadyState: jest.fn(),
}));

const { pool } = require('../db');
const Project = require('../models/project');
const Ticket = require('../models/ticket');
const ProjectService = require('../services/ProjectService');
const TicketService = require('../services/TicketService');
const { NotFoundError, ForbiddenError } = require('../errors/HttpError');

describe('fg-175 FR1 project read authorization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
    pool.query.mockResolvedValue({ rows: [] });
  });

  describe('ProjectService.getOne', () => {
    test('allows the project owner without a membership query', async () => {
      Project.findById.mockResolvedValue({ id: 10, ownerId: 7 });

      const project = await ProjectService.getOne(10, 7, 'member');

      expect(project).toEqual({ id: 10, ownerId: 7 });
      expect(pool.query).not.toHaveBeenCalled();
    });

    test('allows an active project member', async () => {
      Project.findById.mockResolvedValue({ id: 10, ownerId: 9 });
      pool.query.mockResolvedValueOnce({ rows: [{ ok: 1 }] });

      const project = await ProjectService.getOne(10, 7, 'project_admin');

      expect(project.id).toBe(10);
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('project_memberships'),
        [10, 7]
      );
    });

    test('rejects an outsider with 403 without returning the project', async () => {
      Project.findById.mockResolvedValue({ id: 10, ownerId: 9 });
      pool.query.mockResolvedValueOnce({ rows: [] });

      await expect(ProjectService.getOne(10, 7, 'member'))
        .rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
      await expect(ProjectService.getOne(10, 7, 'project_admin'))
        .rejects.toBeInstanceOf(ForbiddenError);
    });

    test('allows super_admin without a membership query', async () => {
      Project.findById.mockResolvedValue({ id: 10, ownerId: 9 });

      const project = await ProjectService.getOne(10, 7, 'super_admin');

      expect(project.id).toBe(10);
      expect(pool.query).not.toHaveBeenCalled();
    });

    test('returns 404 for a missing project', async () => {
      Project.findById.mockResolvedValue(null);

      await expect(ProjectService.getOne(10, 7, 'member'))
        .rejects.toBeInstanceOf(NotFoundError);
      expect(pool.query).not.toHaveBeenCalled();
    });
  });

  describe('TicketService project ticket reads', () => {
    const project = { id: '10', ownerId: '900' };

    beforeEach(() => {
      Project.findById.mockResolvedValue(project);
      Ticket.findByProject.mockResolvedValue([{ id: 't1', projectId: '10' }]);
      Ticket.findArchivedByProject.mockResolvedValue([{ id: 't2', projectId: '10' }]);
    });

    test('findByProject allows owner, member and super_admin', async () => {
      await expect(TicketService.findByProject('10', '900', 'member'))
        .resolves.toHaveLength(1);
      expect(Ticket.findByProject).toHaveBeenCalledWith('10', '900', 'member');

      pool.query.mockResolvedValueOnce({ rows: [{ ok: 1 }] });
      await expect(TicketService.findByProject('10', '300', 'member'))
        .resolves.toHaveLength(1);
      expect(Ticket.findByProject).toHaveBeenLastCalledWith('10', '300', 'member');

      await expect(TicketService.findByProject('10', '400', 'super_admin'))
        .resolves.toHaveLength(1);
      expect(Ticket.findByProject).toHaveBeenLastCalledWith('10', '400', 'super_admin');
    });

    test('findByProject rejects a non-member before querying tickets', async () => {
      pool.query.mockResolvedValueOnce({ rows: [] });

      await expect(TicketService.findByProject('10', '400', 'member'))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(Ticket.findByProject).not.toHaveBeenCalled();
    });

    test('findArchivedByProject applies the same authorization', async () => {
      pool.query.mockResolvedValueOnce({ rows: [] });

      await expect(TicketService.findArchivedByProject('10', '400', 'member'))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(Ticket.findArchivedByProject).not.toHaveBeenCalled();

      await expect(TicketService.findArchivedByProject('10', '900', 'member'))
        .resolves.toHaveLength(1);
      expect(Ticket.findArchivedByProject).toHaveBeenCalledWith('10', '900', 'member');
    });

    test('findByStatus requires an authorized human actor', async () => {
      Ticket.findByStatus.mockResolvedValue([{ id: 't1' }]);

      await expect(TicketService.findByStatus(
        '10', 'review', 'review', { userId: '900', role: 'member' }))
        .resolves.toHaveLength(1);
      expect(Ticket.findByStatus).toHaveBeenCalledWith(
        '10', 'review', 'review', '900', 'member');
      Ticket.findByStatus.mockClear();

      pool.query.mockResolvedValueOnce({ rows: [] });
      await expect(TicketService.findByStatus(
        '10', 'review', null, { userId: '400', role: 'member' }))
        .rejects.toBeInstanceOf(ForbiddenError);
      await expect(TicketService.findByStatus('10', 'review'))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(Ticket.findByStatus).not.toHaveBeenCalled();
    });

    test('findBacklog rejects an outsider actor when supplied', async () => {
      pool.query.mockResolvedValueOnce({ rows: [] });

      await expect(TicketService.findBacklog('10', { userId: '400', role: 'member' }))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(Ticket.findByStatus).not.toHaveBeenCalled();
      expect(Ticket.findByStatusForScheduler).not.toHaveBeenCalled();
    });

    test('findBacklog passes an authorized actor to the scoped status query', async () => {
      pool.query.mockResolvedValueOnce({ rows: [{ ok: 1 }] });
      Ticket.findByStatus.mockResolvedValue([{ id: 't1', ready: true }]);

      const tickets = await TicketService.findBacklog('10', { userId: '300', role: 'member' });

      expect(tickets).toHaveLength(1);
      expect(Ticket.findByStatus).toHaveBeenCalledWith('10', 'backlog', null, '300', 'member');
      expect(Ticket.findByStatusForScheduler).not.toHaveBeenCalled();
    });

    test('getMemberships enforces authorization when called directly', async () => {
      Project.findById.mockResolvedValue(project);
      pool.query.mockResolvedValueOnce({ rows: [] });
      await expect(ProjectService.getMemberships('10', '400', 'project_admin'))
        .rejects.toBeInstanceOf(ForbiddenError);
      await expect(ProjectService.getMemberships('10'))
        .rejects.toBeInstanceOf(ForbiddenError);

      pool.query.mockResolvedValueOnce({ rows: [{ user_id: '1' }] });
      await expect(ProjectService.getMemberships('10', '900', 'member'))
        .resolves.toEqual([{ user_id: '1' }]);
    });

    test('getOne allows the ticket owner without project membership', async () => {
      Ticket.findById.mockResolvedValue({ id: 't1', projectId: '10', ownerId: '400' });
      pool.query.mockReset();

      await expect(TicketService.getOne('t1', '400', 'member'))
        .resolves.toMatchObject({ id: 't1', planning: null });
      expect(pool.query).not.toHaveBeenCalled();
    });

    test('getOne write mode preserves the project_admin write bypass', async () => {
      Ticket.findById.mockResolvedValue({ id: 't1', projectId: '10', ownerId: '400' });
      Project.findById.mockResolvedValue(project);
      pool.query.mockResolvedValue({ rows: [] });

      await expect(TicketService.getOne('t1', '500', 'project_admin'))
        .rejects.toBeInstanceOf(ForbiddenError);
      await expect(TicketService.getOne('t1', '500', 'project_admin', { forWrite: true }))
        .resolves.toMatchObject({ id: 't1', planning: null });
    });

    test('getOne still rejects non-owner non-members and enforces project membership', async () => {
      Ticket.findById.mockResolvedValue({ id: 't1', projectId: '10', ownerId: '400' });
      pool.query.mockResolvedValueOnce({ rows: [] });

      await expect(TicketService.getOne('t1', '999', 'member'))
        .rejects.toBeInstanceOf(ForbiddenError);

      await expect(TicketService.getOne('t1', '900', 'member'))
        .resolves.toMatchObject({ id: 't1', planning: null });
    });

    test('fg-175 NFR2 fails closed when the caller identity is missing', async () => {
      await expect(TicketService.findByProject('10', null, 'member'))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(Ticket.findByProject).not.toHaveBeenCalled();

      await expect(ProjectService.getOne('10', undefined, 'member'))
        .rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});
