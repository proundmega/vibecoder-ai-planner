jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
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
  assertReady: jest.fn().mockResolvedValue({ ready: true }),
}));
jest.mock('../services/TicketReadinessService', () => ({
  assertReadyForExecution: jest.fn().mockResolvedValue({ ready: true }),
  emitBlocked: jest.fn().mockResolvedValue(undefined),
  refreshReadyState: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/TicketCompletionService', () => ({
  assertCanComplete: jest.fn(),
}));

const { pool } = require('../db');
const Ticket = require('../models/ticket');
const PermissionService = require('../services/PermissionService');
const TicketCompletionService = require('../services/TicketCompletionService');
const TicketReadinessService = require('../services/TicketReadinessService');
const TicketService = require('../services/TicketService');
const { CompletionApprovalRequiredError } = require('../errors/HttpError');

describe('FLOW-2 service-layer completion gate', () => {
  const reviewTicket = {
    id: '10',
    status: 'review',
    phase: 'human_approval',
    ownerId: '100',
    projectId: '1',
  };


function mockCompletionClient(ticketRow = reviewTicket) {
  const client = {
    query: jest.fn(async (sql) => {
      if (String(sql).includes('SELECT * FROM tickets')) {
        return { rows: [ticketRow] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  pool.connect.mockResolvedValueOnce(client);
  return client;
}

  beforeEach(() => {
    jest.clearAllMocks();
    PermissionService.hasPermission.mockResolvedValue(true);
    TicketCompletionService.assertCanComplete.mockResolvedValue({ allowed: true });
  });

  test('blocks review -> done through updateStatus without an approval fact', async () => {
    const client = mockCompletionClient();
    TicketCompletionService.assertCanComplete.mockRejectedValueOnce(
      new CompletionApprovalRequiredError({})
    );

    await expect(
      TicketService.updateStatus('10', 'done', '100', 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

    expect(TicketCompletionService.assertCanComplete).toHaveBeenCalledWith('10', { db: client });
    expect(Ticket.updateStatus).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
  });

  test('allows review -> done through updateStatus when the gate passes', async () => {
    const client = mockCompletionClient();
    Ticket.updateStatus.mockResolvedValueOnce(undefined);

    await TicketService.updateStatus('10', 'done', '100', 'project_admin');

    expect(TicketCompletionService.assertCanComplete).toHaveBeenCalledWith('10', { db: client });
    expect(Ticket.updateStatus).toHaveBeenCalledWith('10', 'done', '100', client);
    expect(client.query).toHaveBeenCalledWith('COMMIT');
  });

  test('blocks review -> done through a generic ticket update without an approval fact', async () => {
    Ticket.findById.mockResolvedValueOnce(reviewTicket);
    const client = mockCompletionClient();
    TicketCompletionService.assertCanComplete.mockRejectedValueOnce(
      new CompletionApprovalRequiredError({})
    );

    await expect(
      TicketService.update('10', { status: 'done' }, '100', 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

    expect(TicketCompletionService.assertCanComplete).toHaveBeenCalledWith('10', { db: client });
    expect(Ticket.update).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
  });

  test('allows review -> done through a generic update when the gate passes', async () => {
    Ticket.findById.mockResolvedValueOnce(reviewTicket);
    const client = mockCompletionClient();
    Ticket.update.mockResolvedValueOnce({ ...reviewTicket, status: 'done', phase: 'done' });

    const updated = await TicketService.update('10', { status: 'done' }, '100', 'project_admin');

    expect(TicketCompletionService.assertCanComplete).toHaveBeenCalledWith('10', { db: client });
    expect(Ticket.update).toHaveBeenCalledWith('10', { status: 'done' }, client);
    expect(updated.status).toBe('done');
    expect(client.query).toHaveBeenCalledWith('COMMIT');
  });

  test('applies content before the completion gate and rolls back a failing edit', async () => {
    Ticket.findById.mockResolvedValueOnce(reviewTicket);
    const client = mockCompletionClient();
    Ticket.update.mockResolvedValueOnce({ ...reviewTicket, title: 'x' });
    TicketCompletionService.assertCanComplete.mockRejectedValueOnce(
      new CompletionApprovalRequiredError({})
    );

    await expect(
      TicketService.update('10', { title: 'x', status: 'done' }, '100', 'project_admin')
    ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

    expect(Ticket.update).toHaveBeenCalledWith(
      '10',
      expect.objectContaining({ title: 'x' }),
      client
    );
    expect(TicketReadinessService.refreshReadyState).toHaveBeenCalledWith(
      '10',
      expect.objectContaining({ userId: '100' }),
      { db: client }
    );
    expect(TicketCompletionService.assertCanComplete).toHaveBeenCalledWith('10', { db: client });
    expect(client.query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true);
    expect(client.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false);
  });
});
