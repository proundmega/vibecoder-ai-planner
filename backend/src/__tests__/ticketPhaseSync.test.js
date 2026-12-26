jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));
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
const Ticket = require('../models/ticket');
const Project = require('../models/project');
const TicketService = require('../services/TicketService');
const { phaseForStatusChange, phaseForStatusSql } = require('../constants/ticketPhases');

function row(overrides = {}) {
  return {
    id: 1,
    project_id: 2,
    title: 'Ticket',
    status: 'backlog',
    phase: 'draft',
    priority: 'medium',
    owner_id: 100,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

describe('FLOW-1 phase/status synchronization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Project.findById.mockResolvedValue({ id: 2, ownerId: 100 });
  });

  test('keeps a detailed phase compatible with the target status', () => {
    expect(phaseForStatusChange('human_approval', 'review')).toBe('human_approval');
    expect(phaseForStatusChange('planning', 'backlog')).toBe('planning');
    expect(phaseForStatusChange('blocked', 'in_progress')).toBe('blocked');
    expect(phaseForStatusChange('deployed', 'done')).toBe('deployed');
  });

  test('moves an incompatible phase to the target status canonical phase', () => {
    expect(phaseForStatusChange('draft', 'in_progress')).toBe('in_progress');
    expect(phaseForStatusChange('in_progress', 'review')).toBe('review');
    expect(phaseForStatusChange('review', 'done')).toBe('done');
    expect(phaseForStatusChange('review', 'backlog')).toBe('draft');
    expect(phaseForStatusChange('deployed', 'in_progress')).toBe('in_progress');
  });

  test('phaseForStatusSql builds the same compatibility rule for raw SQL', () => {
    expect(phaseForStatusSql('backlog')).toBe(
      "CASE WHEN t.phase IN ('draft', 'planning', 'plan_approved') "
      + "THEN t.phase ELSE 'draft' END"
    );
    expect(phaseForStatusSql('review', 'ticket')).toBe(
      "CASE WHEN ticket.phase IN ('review', 'human_approval') "
      + "THEN ticket.phase ELSE 'review' END"
    );
    expect(() => phaseForStatusSql('unknown')).toThrow('Unknown ticket status');
    expect(() => phaseForStatusSql('backlog', 't; DROP TABLE tickets')).toThrow('Invalid SQL alias');
  });

  test('Ticket.update writes the synchronized phase with a status transition', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [row({ status: 'backlog', phase: 'draft' })] })
      .mockResolvedValueOnce({ rows: [row({ status: 'in_progress', phase: 'in_progress' })] });

    const updated = await Ticket.update(1, { status: 'in_progress' });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toContain('status = $1');
    expect(sql).toContain('phase = $2');
    expect(params).toEqual(['in_progress', 'in_progress', 1]);
    expect(updated).toMatchObject({ status: 'in_progress', phase: 'in_progress' });
  });

  test('Ticket.update resolves phase drift even when the status is unchanged', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [row({ status: 'review', phase: 'draft' })] })
      .mockResolvedValueOnce({ rows: [row({ status: 'review', phase: 'review' })] });

    await Ticket.update(1, { status: 'review' });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toContain('phase = $2');
    expect(params).toEqual(['review', 'review', 1]);
  });

  test('Ticket.update leaves a compatible detailed phase untouched', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [row({ status: 'review', phase: 'human_approval' })] })
      .mockResolvedValueOnce({ rows: [row({ status: 'review', phase: 'human_approval' })] });

    await Ticket.update(1, { title: 'Retitled', status: 'review' });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).not.toContain('phase =');
    expect(params).toEqual(['Retitled', 'review', 1]);
  });

  test('Ticket.updateStatus writes the matching phase', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [row({ status: 'review', phase: 'human_approval' })] })
      .mockResolvedValueOnce({ rows: [] });

    await Ticket.updateStatus(1, 'done', 100);

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toBe(
      'UPDATE tickets SET status = $1, phase = $2, updated_at = NOW() WHERE id = $3 AND archived_at IS NULL'
    );
    expect(params).toEqual(['done', 'done', 1]);
  });

  test('Ticket.delete writes phase=done alongside the soft-delete status', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 1 }] });

    const deleted = await Ticket.delete(1);

    expect(deleted).toBe(true);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("status = 'done'");
    expect(sql).toContain("phase = 'done'");
    expect(params).toEqual([1]);
  });

  test('pickup writes phase=in_progress alongside the backlog -> in_progress status', async () => {
    const ticket = row({
      id: '42',
      status: 'backlog',
      phase: 'planning',
      assigned_runtime_id: null,
    });
    pool.query.mockResolvedValueOnce({ rows: [ticket] });
    const client = {
      query: jest.fn(async (sql) => {
        if (String(sql).includes('FROM pool_leases')) return { rows: [] };
        if (String(sql).includes('UPDATE tickets')) {
          return { rows: [{ ...ticket, status: 'in_progress', phase: 'in_progress' }] };
        }
        if (String(sql).includes('SELECT * FROM tickets')) return { rows: [ticket] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValueOnce(client);

    const picked = await TicketService.pickUpTicket('42', {
      runtimeId: '7',
      operatorId: '100',
      role: 'member',
    });

    const updateCall = client.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE tickets'));
    expect(updateCall[0]).toContain('phase = $3');
    expect(updateCall[1]).toEqual(['7', '42', 'in_progress']);
    expect(picked).toMatchObject({ status: 'in_progress', phase: 'in_progress' });
  });

  test('release writes phase=draft alongside in_progress -> backlog', async () => {
    const ticket = row({
      id: '42',
      status: 'in_progress',
      phase: 'in_progress',
      assigned_runtime_id: '7',
    });
    const client = {
      query: jest.fn(async (sql) => {
        if (String(sql).includes('UPDATE tickets')) {
          return { rows: [{ ...ticket, status: 'backlog', phase: 'draft' }] };
        }
        if (String(sql).includes('SELECT * FROM tickets')) return { rows: [ticket] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValueOnce(client);

    const released = await TicketService.releaseTicket('42', { runtimeId: '7' });

    const updateCall = client.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE tickets'));
    expect(updateCall[0]).toContain('phase = $3');
    expect(updateCall[1]).toEqual(['42', '7', 'draft']);
    expect(released).toMatchObject({ status: 'backlog', phase: 'draft' });
  });
});
