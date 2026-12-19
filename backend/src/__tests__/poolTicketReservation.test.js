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

const { pool } = require('../db');
const Project = require('../models/project');
const Ticket = require('../models/ticket');
const TicketService = require('../services/TicketService');
const { ConflictError } = require('../errors/HttpError');

function client(poolLeaseRows, updateRows) {
  return {
    query: jest.fn(async (sql) => {
      if (String(sql).includes('SELECT * FROM tickets')) {
        return {
          rows: [{
            id: '42',
            project_id: '5',
            owner_id: '100',
            status: 'backlog',
            assigned_runtime_id: null,
          }],
        };
      }
      if (String(sql).includes('FROM pool_leases')) return { rows: poolLeaseRows };
      if (String(sql).includes('UPDATE tickets')) return { rows: updateRows };
      return { rows: [] };
    }),
    release: jest.fn(),
  };
}

describe('fg-155 pool lease ticket exclusion', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Project.findById.mockResolvedValue({ id: '5', ownerId: '100' });
  });

  test('FR1 fixed runtime cannot pick up a ticket reserved by an active pool lease', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ owner_id: '100', role: 'member' }] })
      .mockResolvedValueOnce({
        rows: [{ id: '42', project_id: '5', owner_id: '100', status: 'backlog' }],
      });
    const tx = client([{ runtime_id: '71' }], [{ id: '42' }]);
    pool.connect.mockResolvedValue(tx);

    await expect(TicketService.pickUpTicket('42', {
      runtimeId: '9',
      operatorId: '100',
      role: 'member',
    })).rejects.toBeInstanceOf(ConflictError);
    expect(tx.query.mock.calls.some(([sql]) => String(sql).includes('UPDATE tickets')))
      .toBe(false);
    expect(tx.query).toHaveBeenCalledWith('ROLLBACK');
  });

  test('FR1 the lease own ephemeral runtime may pick up its assigned ticket', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ owner_id: '100', role: 'member' }] })
      .mockResolvedValueOnce({
        rows: [{ id: '42', project_id: '5', owner_id: '100', status: 'backlog' }],
      });
    const tx = client([{ runtime_id: '71' }], [{ id: '42', status: 'in_progress' }]);
    pool.connect.mockResolvedValue(tx);

    const result = await TicketService.pickUpTicket('42', {
      runtimeId: '71',
      operatorId: '100',
      role: 'member',
    });
    expect(result.id).toBe('42');
    expect(tx.query).toHaveBeenCalledWith('COMMIT');
  });
});
