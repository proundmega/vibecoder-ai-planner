jest.mock('../db', () => ({
  pool: { query: jest.fn() },
  transaction: jest.fn(),
}));

const { transaction } = require('../db');
const { FixEscalationService } = require('../services/FixEscalationService');
const { NotFoundError, ConflictError } = require('../errors/HttpError');

const TICKET_ID = 42;
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';

function ticket(overrides = {}) {
  return { id: TICKET_ID, phase: 'review', status: 'review', ...overrides };
}

function fakeClient({ ticket: row = ticket(), request = { id: REQUEST_ID, ticket_id: TICKET_ID } } = {}) {
  const calls = [];
  const client = {
    query: jest.fn(async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes('FROM tickets')) {
        return { rows: row ? [row] : [] };
      }
      if (sql.includes('FROM ticket_fix_requests')) {
        return { rows: request ? [request] : [] };
      }
      if (sql.includes('UPDATE tickets') || sql.includes('UPDATE ticket_fix_requests')
          || sql.includes('INSERT INTO ticket_phases')) {
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }),
  };
  return { client, calls };
}

function useClient(client) {
  transaction.mockImplementation(async (fn) => fn(client));
}

describe('FixEscalationService (fg-32d1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('escalates review -> human_approval and writes the history row', async () => {
    const { client, calls } = fakeClient();
    useClient(client);
    const service = new FixEscalationService();

    const result = await service.escalate(TICKET_ID, {
      reason: 'rounds exhausted',
      actorType: 'agent',
      actorId: '3',
    });

    expect(result).toMatchObject({ ticketId: TICKET_ID, escalated: true, noOp: false });
    const history = calls.filter(call => call.sql.includes('INSERT INTO ticket_phases'));
    expect(history).toHaveLength(1);
    expect(history[0].params.slice(0, 3)).toEqual([TICKET_ID, 'review', 'human_approval']);
    expect(JSON.parse(history[0].params[5])).toEqual({ reason: 'rounds exhausted' });
    const cache = calls.find(call =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'"));
    expect(cache.params).toEqual([TICKET_ID]);
  });

  it('does in_progress -> review -> human_approval in one transaction', async () => {
    const { client, calls } = fakeClient({ ticket: ticket({ phase: 'in_progress', status: 'in_progress' }) });
    useClient(client);
    const service = new FixEscalationService();

    const result = await service.escalate(TICKET_ID, {
      reason: 'attempts exhausted',
      requestId: REQUEST_ID,
      details: { attempts: 3 },
    });

    expect(result.escalated).toBe(true);
    const history = calls.filter(call => call.sql.includes('INSERT INTO ticket_phases'));
    expect(history.map(call => [call.params[1], call.params[2]])).toEqual([
      ['in_progress', 'review'],
      ['review', 'human_approval'],
    ]);
    expect(JSON.parse(history[0].params[5])).toEqual({
      reason: 'attempts exhausted',
      requestId: REQUEST_ID,
      attempts: 3,
    });
    const requestUpdate = calls.find(call =>
      call.sql.includes('UPDATE ticket_fix_requests'));
    expect(requestUpdate.params).toEqual([REQUEST_ID]);
  });

  it('is a no-op on the phase in human_approval', async () => {
    const { client, calls } = fakeClient({
      ticket: ticket({ phase: 'human_approval', status: 'review' }),
    });
    useClient(client);
    const service = new FixEscalationService();

    const result = await service.escalate(TICKET_ID, { reason: 'repeat' });

    expect(result).toMatchObject({ escalated: false, noOp: true });
    expect(calls.some(call => call.sql.includes('INSERT INTO ticket_phases'))).toBe(false);
    expect(calls.some(call =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'")))
      .toBe(true);
  });

  it('fails closed before writing from an unexpected phase', async () => {
    const { client, calls } = fakeClient({ ticket: ticket({ phase: 'blocked' }) });
    useClient(client);

    await expect(new FixEscalationService().escalate(TICKET_ID))
      .rejects.toThrow(ConflictError);
    expect(calls.some(call => call.sql.includes('INSERT INTO ticket_phases'))).toBe(false);
    expect(calls.some(call =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'")))
      .toBe(false);
  });

  it('reports a missing ticket or a foreign request', async () => {
    const missing = fakeClient({ ticket: null });
    useClient(missing.client);
    await expect(new FixEscalationService().escalate(TICKET_ID))
      .rejects.toThrow(NotFoundError);

    const foreign = fakeClient({
      request: { id: REQUEST_ID, ticket_id: 99 },
    });
    useClient(foreign.client);
    await expect(new FixEscalationService().escalate(TICKET_ID, {
      requestId: REQUEST_ID,
    })).rejects.toThrow(NotFoundError);
  });
});
