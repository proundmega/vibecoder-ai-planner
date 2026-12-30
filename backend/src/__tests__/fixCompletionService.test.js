jest.mock('../db', () => ({
  pool: { query: jest.fn() },
  transaction: jest.fn(),
}));

const { pool, transaction } = require('../db');
const { FixCompletionService } = require('../services/FixCompletionService');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  ForbiddenError,
} = require('../errors/HttpError');

const TICKET_ID = 42;
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_RUN = '55555555-5555-4555-8555-555555555555';
const RUNTIME_ID = 3;
const SHA = 'a'.repeat(40);

function requestRow(overrides = {}) {
  return {
    id: REQUEST_ID,
    ticket_id: TICKET_ID,
    state: 'fixing',
    claimed_by: RUNTIME_ID,
    lease_expires_at: '2026-11-28T10:00:00Z',
    ...overrides,
  };
}

function ticketRow(overrides = {}) {
  return {
    id: TICKET_ID,
    phase: 'in_progress',
    status: 'in_progress',
    reviewed_sha: null,
    ...overrides,
  };
}

function fakeClient({
  request = requestRow(),
  ticket = ticketRow(),
  updated,
  runHead = null,
  runHeads = null,
  runId = RUN_ID,
} = {}) {
  const calls = [];
  const client = {
    query: jest.fn(async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes('FROM ticket_fix_requests')) {
        return { rows: request ? [request] : [] };
      }
      if (sql.includes('FROM harness_runs')) {
        const heads = runHeads || (runHead == null ? [] : [runHead]);
        return { rows: heads.map(head => ({ id: runId, head_sha: head })) };
      }
      if (sql.includes('FROM tickets')) {
        return { rows: ticket ? [ticket] : [] };
      }
      if (sql.includes('UPDATE ticket_fix_requests')) {
        return { rows: updated ? [updated] : (request ? [request] : []) };
      }
      if (sql.includes('UPDATE tickets') || sql.includes('INSERT INTO ticket_phases')) {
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

describe('FixCompletionService (fg-32d2a)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('completes the request and hands the ticket back to review', async () => {
    const completed = requestRow({ state: 'completed', lease_expires_at: null });
    const { client, calls } = fakeClient({ updated: completed });
    useClient(client);
    const service = new FixCompletionService();
    const QaVerificationService = require('../services/QaVerificationService');
    const enqueue = jest.spyOn(QaVerificationService, 'enqueueForTicket')
      .mockResolvedValue(null);

    const result = await service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
      summary: 'filter fixed',
    });

    expect(enqueue).toHaveBeenCalledWith(TICKET_ID);
    enqueue.mockRestore();

    expect(result).toMatchObject({
      completed: true,
      alreadyCompleted: false,
      headSha: SHA,
      fromPhase: 'in_progress',
      toPhase: 'review',
      status: 'review',
    });
    const requestUpdate = calls.find(call =>
      call.sql.includes('UPDATE ticket_fix_requests')
      && call.sql.includes("state = 'completed'"));
    expect(requestUpdate).toBeDefined();
    const ticketUpdate = calls.find(call =>
      call.sql.includes("review_state = 'awaiting_review'"));
    expect(ticketUpdate.params).toEqual([TICKET_ID, SHA]);
    const history = calls.find(call => call.sql.includes('INSERT INTO ticket_phases'));
    expect(history.params.slice(0, 3)).toEqual([TICKET_ID, 'in_progress', 'review']);
    expect(JSON.parse(history.params[5])).toMatchObject({
      reason: 'fix_completed',
      requestId: REQUEST_ID,
      headSha: SHA,
      summary: 'filter fixed',
    });
  });

  it('preserves the new fix head across the review phase transition', async () => {
    const oldSha = 'a'.repeat(40);
    const newSha = 'b'.repeat(40);
    const completed = requestRow({ state: 'completed', lease_expires_at: null });
    const { client, calls } = fakeClient({
      ticket: ticketRow({ reviewed_sha: oldSha }),
      updated: completed,
    });
    useClient(client);
    const service = new FixCompletionService();

    const result = await service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: newSha,
      requestId: REQUEST_ID,
    });

    expect(result.completed).toBe(true);
    const fixUpdate = calls.find(call =>
      call.sql.includes("review_state = 'awaiting_review'"));
    expect(fixUpdate.params).toEqual([TICKET_ID, newSha]);
    const phaseUpdate = calls.find(call =>
      call.sql.includes('UPDATE tickets SET phase'));
    expect(phaseUpdate).toBeDefined();
    expect(phaseUpdate.sql).not.toContain('reviewed_sha');
    expect(phaseUpdate.params).toEqual(['review', 'review', TICKET_ID]);
  });

  it('is idempotent when the request is already completed', async () => {
    const { client, calls } = fakeClient({
      request: requestRow({ state: 'completed', claimed_by: RUNTIME_ID }),
      ticket: ticketRow({ phase: 'review', reviewed_sha: SHA }),
    });
    useClient(client);
    const service = new FixCompletionService();

    const result = await service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    });

    expect(result.alreadyCompleted).toBe(true);
    expect(result.headSha).toBe(SHA);
    expect(calls.some(call => call.sql.includes('UPDATE tickets'))).toBe(false);
    expect(calls.some(call => call.sql.includes('INSERT INTO ticket_phases'))).toBe(false);
  });

  it('refuses a retry with a different head SHA', async () => {
    const { client } = fakeClient({
      request: requestRow({ state: 'completed', claimed_by: RUNTIME_ID }),
      ticket: ticketRow({ phase: 'review', reviewed_sha: 'b'.repeat(40) }),
    });
    useClient(client);
    const service = new FixCompletionService();

    await expect(service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    })).rejects.toThrow(ConflictError);
  });

  it('refuses a head SHA that contradicts the latest run evidence', async () => {
    const { client } = fakeClient({ runHeads: ['b'.repeat(40)] });
    useClient(client);
    const service = new FixCompletionService();

    await expect(service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    })).rejects.toThrow(ConflictError);
  });

  it('accepts a recovery completion pinned to the latest run', async () => {
    const { client } = fakeClient({ runHead: SHA, runId: RUN_ID });
    useClient(client);
    const service = new FixCompletionService();

    const result = await service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
      expectedRunId: RUN_ID,
    });

    expect(result.completed).toBe(true);
  });

  it('refuses a recovery completion when the latest run changed', async () => {
    const { client, calls } = fakeClient({ runHead: SHA, runId: OTHER_RUN });
    useClient(client);
    const service = new FixCompletionService();

    await expect(service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
      expectedRunId: RUN_ID,
    })).rejects.toThrow(ConflictError);

    expect(calls.some(call => call.sql.includes("state = 'completed'"))).toBe(false);
  });

  it('refuses a recovery completion when the pinned run has no head', async () => {
    const { client } = fakeClient({ runHead: null, runId: RUN_ID });
    useClient(client);
    const service = new FixCompletionService();

    await expect(service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
      expectedRunId: RUN_ID,
    })).rejects.toThrow(ConflictError);
  });

  it('ignores an older run head when the latest run has no head', async () => {
    // The D9 path: the current run's recordHarnessPublish failed, so the
    // latest run has a null head while an older attempt has a different one.
    // The first row is what the ordered query returns: latest run, null head;
    // the older run's head must not be used.
    const { client, calls } = fakeClient({ runHeads: [null, 'b'.repeat(40)] });
    useClient(client);
    const service = new FixCompletionService();

    const result = await service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    });

    expect(result.completed).toBe(true);
    const evidence = calls.find(call => call.sql.includes('FROM harness_runs'));
    expect(evidence.sql).not.toContain('head_sha IS NOT NULL');
    expect(evidence.sql).toContain('ORDER BY started_at DESC, attempt DESC');
  });

  it('accepts a matching run head and no evidence at all', async () => {
    const matching = fakeClient({ runHead: SHA.toUpperCase() });
    useClient(matching.client);
    const service = new FixCompletionService();

    const result = await service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    });
    expect(result.completed).toBe(true);

    const missing = fakeClient();
    useClient(missing.client);
    const second = await new FixCompletionService().complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    });
    expect(second.completed).toBe(true);
  });

  it('rejects a completion from another runtime without writing', async () => {
    const { client, calls } = fakeClient({
      request: requestRow({ claimed_by: 99 }),
    });
    useClient(client);
    const service = new FixCompletionService();

    await expect(service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    })).rejects.toThrow(ForbiddenError);

    expect(calls.some(call => call.sql.includes('UPDATE ticket_fix_requests'))).toBe(false);
    expect(calls.some(call => call.sql.includes('INSERT INTO ticket_phases'))).toBe(false);
  });

  it('refuses to complete a ticket that is not in progress', async () => {
    const { client } = fakeClient({ ticket: ticketRow({ phase: 'review' }) });
    useClient(client);
    const service = new FixCompletionService();

    await expect(service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    })).rejects.toThrow(ConflictError);
  });

  it('reports a missing request', async () => {
    const { client } = fakeClient({ request: null });
    useClient(client);
    const service = new FixCompletionService();

    await expect(service.complete(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
    })).rejects.toThrow(NotFoundError);
  });

  it('falls back to the newest active request without a request id', async () => {
    const { client, calls } = fakeClient();
    useClient(client);
    const service = new FixCompletionService();

    await service.complete(TICKET_ID, { runtimeId: RUNTIME_ID, headSha: SHA });

    const lookup = calls.find(call => call.sql.includes('FROM ticket_fix_requests'));
    expect(lookup.sql).toContain("state IN ('claimed', 'fixing')");
    expect(lookup.sql).not.toContain("'completed'");
    expect(lookup.params).toEqual([TICKET_ID]);
  });

  it('validates the head sha, request id and summary', async () => {
    const service = new FixCompletionService();
    const base = { runtimeId: RUNTIME_ID, headSha: SHA };

    await expect(service.complete(TICKET_ID, { ...base, headSha: 'abc' }))
      .rejects.toThrow(ValidationError);
    await expect(service.complete(TICKET_ID, { ...base, requestId: 'req-1' }))
      .rejects.toThrow(ValidationError);
    await expect(service.complete(TICKET_ID, { ...base, summary: 'x'.repeat(8193) }))
      .rejects.toThrow(ValidationError);
    await expect(service.complete(0, base)).rejects.toThrow(ValidationError);
    await expect(service.complete(TICKET_ID, { runtimeId: 'x', headSha: SHA }))
      .rejects.toThrow(ValidationError);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('recovers a published active fix after a restart', async () => {
    pool.query.mockResolvedValue({
      rows: [{
        request_id: REQUEST_ID,
        ticket_id: TICKET_ID,
        claimed_by: RUNTIME_ID,
        run_id: RUN_ID,
        head_sha: SHA,
      }],
    });
    const service = new FixCompletionService();
    const complete = jest.spyOn(service, 'complete')
      .mockResolvedValue({ completed: true, alreadyCompleted: false });

    const summary = await service.recoverPublished();

    expect(summary).toEqual({ scanned: 1, recovered: 1, skipped: [] });
    expect(complete).toHaveBeenCalledWith(TICKET_ID, {
      runtimeId: RUNTIME_ID,
      headSha: SHA,
      requestId: REQUEST_ID,
      expectedRunId: RUN_ID,
      summary: 'recovered after restart',
    });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('JOIN LATERAL');
    expect(sql).toContain("purpose = 'fix'");
    expect(sql).toContain('finished_at IS NOT NULL');
    expect(sql).toContain("t.phase = 'in_progress'");
    expect(sql).toContain("t.status <> 'done'");
    expect(sql).not.toContain("t.status = 'in_progress'");
    expect(params).toEqual([20, 120]);
  });

  it('skips an already completed recovery and reports errors', async () => {
    pool.query.mockResolvedValue({
      rows: [
        { request_id: REQUEST_ID, ticket_id: TICKET_ID, claimed_by: RUNTIME_ID, head_sha: SHA },
        { request_id: '33333333-3333-4333-8333-333333333333', ticket_id: 43,
          claimed_by: RUNTIME_ID, head_sha: SHA },
      ],
    });
    const service = new FixCompletionService();
    jest.spyOn(service, 'complete')
      .mockResolvedValueOnce({ completed: true, alreadyCompleted: true })
      .mockRejectedValueOnce(new ConflictError('ticket moved'));

    const summary = await service.recoverPublished({ limit: 2 });

    expect(summary.scanned).toBe(2);
    expect(summary.recovered).toBe(0);
    expect(summary.skipped).toEqual([
      { requestId: REQUEST_ID, reason: 'already_completed' },
      expect.objectContaining({ requestId: '33333333-3333-4333-8333-333333333333' }),
    ]);
    const touch = pool.query.mock.calls.find(
      ([sql]) => sql.includes('last_error = $2')
    );
    expect(touch).toBeDefined();
    expect(touch[1]).toEqual([
      '33333333-3333-4333-8333-333333333333',
      'ticket moved',
    ]);
  });

  it('is a no-op when no published active fix exists', async () => {
    pool.query.mockResolvedValue({ rows: [] });
    const service = new FixCompletionService();
    const complete = jest.spyOn(service, 'complete');

    const summary = await service.recoverPublished();

    expect(summary).toEqual({ scanned: 0, recovered: 0, skipped: [] });
    expect(complete).not.toHaveBeenCalled();
  });

  it('validates the recovery limit', async () => {
    const service = new FixCompletionService();

    await expect(service.recoverPublished({ limit: 0 }))
      .rejects.toThrow(ValidationError);
    await expect(service.recoverPublished({ limit: 101 }))
      .rejects.toThrow(ValidationError);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
