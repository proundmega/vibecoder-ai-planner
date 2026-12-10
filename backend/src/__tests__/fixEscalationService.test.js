jest.mock('../db', () => ({
  pool: { query: jest.fn() },
  transaction: jest.fn(),
}));

const { pool, transaction } = require('../db');
const { FixEscalationService } = require('../services/FixEscalationService');
const RequirementTraceService = require('../services/RequirementTraceService');
const { NotFoundError, ConflictError, TraceabilityGateError } = require('../errors/HttpError');

const TICKET_ID = 42;
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
const ACTIVE_ID = '33333333-3333-4333-8333-333333333333';
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

function ticketRow(overrides = {}) {
  return {
    id: TICKET_ID,
    phase: 'review',
    status: 'review',
    reviewed_sha: SHA,
    ...overrides,
  };
}

function requestRow(overrides = {}) {
  return {
    id: REQUEST_ID,
    ticket_id: TICKET_ID,
    state: 'queued',
    claimed_by: null,
    lease_expires_at: null,
    next_attempt_at: null,
    ...overrides,
  };
}

function fakeClient({
  ticket = ticketRow(),
  request = null,
  activeRequest = null,
  traceRows = [],
} = {}) {
  const calls = [];
  const client = {
    query: jest.fn(async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes('FROM ticket_requirement_trace')) {
        return { rows: traceRows };
      }
      if (sql.includes('FROM ticket_review_attempts')) {
        return { rows: [] };
      }
      if (sql.includes('FROM ticket_fix_requests') && sql.includes('WHERE id =')) {
        return { rows: request ? [request] : [] };
      }
      if (sql.includes('FROM ticket_fix_requests')) {
        return { rows: activeRequest ? [activeRequest] : [] };
      }
      if (sql.includes('FROM tickets')) {
        return { rows: ticket ? [ticket] : [] };
      }
      if (sql.includes('UPDATE') || sql.includes('INSERT')) {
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

function history(calls) {
  return calls.filter((call) => call.sql.includes('INSERT INTO ticket_phases'));
}

describe('FixEscalationService (fg-32d1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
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

    expect(result).toMatchObject({
      ticketId: TICKET_ID,
      requestId: null,
      escalated: true,
      noOp: false,
    });
    const rows = history(calls);
    expect(rows).toHaveLength(1);
    expect(rows[0].params.slice(0, 3)).toEqual([TICKET_ID, 'review', 'human_approval']);
    expect(JSON.parse(rows[0].params[5])).toEqual({ reason: 'rounds exhausted' });
    const cache = calls.find((call) =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'"));
    expect(cache.params).toEqual([TICKET_ID]);
  });

  it('does in_progress -> review -> human_approval in one transaction', async () => {
    const { client, calls } = fakeClient({
      ticket: ticketRow({ phase: 'in_progress', status: 'in_progress' }),
      request: requestRow({ state: 'claimed' }),
    });
    useClient(client);
    const service = new FixEscalationService();

    const result = await service.escalate(TICKET_ID, {
      reason: 'attempts exhausted',
      requestId: REQUEST_ID,
      details: { attempts: 3 },
    });

    expect(result.escalated).toBe(true);
    const rows = history(calls);
    expect(rows.map((call) => [call.params[1], call.params[2]])).toEqual([
      ['in_progress', 'review'],
      ['review', 'human_approval'],
    ]);
    expect(JSON.parse(rows[0].params[5])).toEqual({
      reason: 'attempts exhausted',
      requestId: REQUEST_ID,
      attempts: 3,
    });
    const requestUpdate = calls.find((call) =>
      call.sql.includes('UPDATE ticket_fix_requests'));
    expect(requestUpdate.params).toEqual([REQUEST_ID]);
  });

  it('locks the request before the ticket', async () => {
    const { client, calls } = fakeClient({
      request: requestRow({ state: 'claimed' }),
      ticket: ticketRow({ phase: 'in_progress' }),
    });
    useClient(client);

    await new FixEscalationService().escalate(TICKET_ID, {
      requestId: REQUEST_ID,
    });

    const requestLock = calls.findIndex((call) =>
      call.sql.includes('FROM ticket_fix_requests') && call.sql.includes('FOR UPDATE'));
    const ticketLock = calls.findIndex((call) =>
      call.sql.includes('FROM tickets') && call.sql.includes('FOR UPDATE'));
    expect(requestLock).toBeGreaterThanOrEqual(0);
    expect(ticketLock).toBeGreaterThan(requestLock);
  });

  it('resolves and escalates the active request without a request id', async () => {
    const { client, calls } = fakeClient({
      ticket: ticketRow({ phase: 'in_progress', status: 'in_progress' }),
      activeRequest: requestRow({ state: 'fixing' }),
    });
    useClient(client);

    const result = await new FixEscalationService().escalate(TICKET_ID, {
      reason: 'no progress',
    });

    expect(result).toMatchObject({
      requestId: REQUEST_ID,
      escalated: true,
    });
    const lookup = calls.find((call) =>
      call.sql.includes('FROM ticket_fix_requests') && call.sql.includes('state = ANY'));
    expect(lookup).toBeDefined();
    const update = calls.find((call) =>
      call.sql.includes('UPDATE ticket_fix_requests') && call.sql.includes("state = 'escalated'"));
    expect(update.params).toEqual([REQUEST_ID]);
    expect(history(calls).map((call) => call.params.slice(1, 3)))
      .toEqual([['in_progress', 'review'], ['review', 'human_approval']]);
  });

  it('ignores a stale request id but still stops the active request', async () => {
    const { client, calls } = fakeClient({
      ticket: ticketRow({ phase: 'in_progress', status: 'in_progress' }),
      request: requestRow({ state: 'completed' }),
      activeRequest: requestRow({ id: ACTIVE_ID, state: 'queued' }),
    });
    useClient(client);

    const result = await new FixEscalationService().escalate(TICKET_ID, {
      requestId: REQUEST_ID,
    });

    expect(result).toMatchObject({
      escalated: true,
      requestId: ACTIVE_ID,
    });
    const updates = calls.filter((call) =>
      call.sql.includes('UPDATE ticket_fix_requests'));
    expect(updates).toHaveLength(1);
    expect(updates[0].params).toEqual([ACTIVE_ID]);
  });

  it('leaves a stale request id untouched when the ticket has no active fix', async () => {
    const { client, calls } = fakeClient({
      request: requestRow({ state: 'failed' }),
    });
    useClient(client);

    const result = await new FixEscalationService().escalate(TICKET_ID, {
      requestId: REQUEST_ID,
    });

    expect(result).toMatchObject({ escalated: true, requestId: null });
    expect(calls.some((call) =>
      call.sql.includes('UPDATE ticket_fix_requests'))).toBe(false);
  });

  it('refuses to escalate when the locked ticket no longer matches', async () => {
    const movedPhase = fakeClient({
      ticket: ticketRow({ phase: 'in_progress', status: 'in_progress' }),
    });
    useClient(movedPhase.client);
    await expect(new FixEscalationService().escalate(TICKET_ID, {
      expect: { phase: 'review' },
    })).rejects.toThrow(ConflictError);
    expect(history(movedPhase.calls)).toHaveLength(0);
  });

  it('refuses a moved reviewed SHA but allows a legacy null cache', async () => {
    const moved = fakeClient({ ticket: ticketRow({ reviewed_sha: OTHER_SHA }) });
    useClient(moved.client);
    await expect(new FixEscalationService().escalate(TICKET_ID, {
      expect: { phase: 'review', reviewedSha: SHA },
    })).rejects.toThrow(ConflictError);
    expect(history(moved.calls)).toHaveLength(0);

    const legacy = fakeClient({ ticket: ticketRow({ reviewed_sha: null }) });
    useClient(legacy.client);
    const result = await new FixEscalationService().escalate(TICKET_ID, {
      expect: { phase: 'review', reviewedSha: SHA },
    });
    expect(result.escalated).toBe(true);
  });

  it('escalates when the locked ticket still matches the expectation', async () => {
    const { client } = fakeClient();
    useClient(client);

    const result = await new FixEscalationService().escalate(TICKET_ID, {
      expect: { phase: 'review' },
    });

    expect(result).toMatchObject({ escalated: true, noOp: false });
  });

  it('is a no-op on the phase in human_approval', async () => {
    const { client, calls } = fakeClient({
      ticket: ticketRow({ phase: 'human_approval', status: 'review' }),
    });
    useClient(client);
    const service = new FixEscalationService();

    const result = await service.escalate(TICKET_ID, { reason: 'repeat' });

    expect(result).toMatchObject({ escalated: false, noOp: true });
    expect(history(calls)).toHaveLength(0);
    expect(calls.some((call) =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'")))
      .toBe(true);
  });

  it('enforce blocks escalation at human_approval and leaves the phase unchanged', async () => {
    const { client, calls } = fakeClient();
    useClient(client);
    const blocked = new TraceabilityGateError('gaps', { gaps: 1 });
    const spy = jest.spyOn(RequirementTraceService, 'assertGate').mockRejectedValueOnce(blocked);

    await expect(new FixEscalationService().escalate(TICKET_ID, {
      reason: 'rounds exhausted',
      actorType: 'agent',
      actorId: '3',
    })).rejects.toBe(blocked);

    expect(spy).toHaveBeenCalledWith(TICKET_ID, expect.objectContaining({
      sha: SHA,
      actor: expect.objectContaining({ type: 'agent', agentId: '3' }),
    }));
    expect(history(calls)).toHaveLength(0);
    expect(calls.some((call) => call.sql.includes('UPDATE tickets SET phase'))).toBe(false);
    expect(calls.some((call) =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'")))
      .toBe(false);
  });

  it('warn records a durable gate_blocked event and still escalates', async () => {
    const original = process.env.TRACEABILITY_GATE_MODE;
    process.env.TRACEABILITY_GATE_MODE = 'warn';
    const traceRows = [{
      requirement_id: 'FR1',
      status: 'partial',
      code_refs: ['a.js'],
      test_refs: [],
      verification_refs: [],
      evidence_sha: SHA,
      computed_at: '2026-12-10T00:00:00Z',
      waiver_reason: null,
      waiver_expires_at: null,
      waiver_by: null,
    }];
    const { client } = fakeClient({ traceRows });
    useClient(client);
    let result;
    try {
      result = await new FixEscalationService().escalate(TICKET_ID, {
        reason: 'rounds exhausted',
        actorType: 'agent',
        actorId: '3',
      });
    } finally {
      if (original === undefined) delete process.env.TRACEABILITY_GATE_MODE;
      else process.env.TRACEABILITY_GATE_MODE = original;
    }

    expect(result).toMatchObject({ escalated: true });
    const event = pool.query.mock.calls.find((call) =>
      call[1] && call[1][1] === 'gate_blocked');
    expect(event).toBeTruthy();
    expect(event[0]).toContain('INSERT INTO ticket_requirement_trace_events');
  });

  it('fails closed before writing from an unexpected phase', async () => {
    const { client, calls } = fakeClient({ ticket: ticketRow({ phase: 'blocked' }) });
    useClient(client);

    await expect(new FixEscalationService().escalate(TICKET_ID))
      .rejects.toThrow(ConflictError);
    expect(history(calls)).toHaveLength(0);
    expect(calls.some((call) =>
      call.sql.includes('UPDATE tickets') && call.sql.includes("review_state = 'escalated'")))
      .toBe(false);
  });

  it('reports a missing ticket or a foreign request', async () => {
    const missing = fakeClient({ ticket: null });
    useClient(missing.client);
    await expect(new FixEscalationService().escalate(TICKET_ID))
      .rejects.toThrow(NotFoundError);

    const foreign = fakeClient({
      request: requestRow({ ticket_id: 99 }),
    });
    useClient(foreign.client);
    await expect(new FixEscalationService().escalate(TICKET_ID, {
      requestId: REQUEST_ID,
    })).rejects.toThrow(NotFoundError);
  });
});
