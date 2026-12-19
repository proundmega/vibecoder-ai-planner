jest.mock('../db', () => ({
  pool: { query: jest.fn() },
  transaction: jest.fn(),
}));

const { pool, transaction } = require('../db');
const AutonomyPolicyService = require('../services/AutonomyPolicyService');
const ReviewGateService = require('../services/ReviewGateService');
const AutonomySamplingService = require('../services/AutonomySamplingService');
const MergeQueueModule = require('../services/MergeQueueService');
const { MergeQueueService } = MergeQueueModule;
const {
  ConflictError,
  MergeBlockedError,
  MergeHeadMovedError,
  MergeQueueBusyError,
  MergeError,
  NotFoundError,
} = require('../errors/HttpError');

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

function review(overrides = {}) {
  return {
    ticketId: 42,
    reviewNumber: 7,
    provider: 'github',
    state: 'clean',
    headSha: HEAD,
    baseBranch: 'main',
    baseSha: OTHER,
    ...overrides,
  };
}

function entryRow(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    project_id: 1,
    ticket_id: 42,
    pr_number: 7,
    provider: 'github',
    head_sha: HEAD,
    base_branch: 'main',
    base_sha: OTHER,
    merge_method: 'squash',
    priority: 0,
    status: 'queued',
    checks: null,
    merge_commit_sha: null,
    attempts: 0,
    next_attempt_at: null,
    error_code: null,
    error: null,
    enqueued_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    merged_at: null,
    ...overrides,
  };
}

function settings(overrides = {}) {
  return {
    merge_method: 'squash',
    merge_require_checks: true,
    merge_checks_required: [],
    ...overrides,
  };
}

function fakeService({
  mergeability = {},
  merge = {},
  git = {},
  verification = {},
  events = { emit: jest.fn() },
  metrics = { recordMerge: jest.fn(), recordQueueOutcome: jest.fn() },
  db = { pool, transaction },
} = {}) {
  return new MergeQueueService({
    mergeability: { check: jest.fn(), ...mergeability },
    merge: {
      merge: jest.fn(),
      ...merge,
    },
    git: {
      getReviewRequestByNumber: jest.fn(),
      ...git,
    },
    verification: {
      start: jest.fn().mockResolvedValue({ status: 'skipped', reason: 'disabled' }),
      ...verification,
    },
    events,
    metrics,
    db,
  });
}

function mockPool({
  projectSettings = settings(),
  merged = null,
  active = null,
  inserted = null,
  updated = null,
  staleRows = [],
  queuedProjectRows = [],
  ticketPhase = 'human_approval',
  autonomyDecision = null,
} = {}) {
  pool.query.mockImplementation(async (sql) => {
    if (sql.includes('WITH stale AS')) {
      return { rows: staleRows };
    }
    if (sql.includes('GROUP BY project_id')) {
      return { rows: queuedProjectRows };
    }
    if (sql.includes('SELECT phase FROM tickets')) {
      return { rows: ticketPhase ? [{ phase: ticketPhase }] : [] };
    }
    if (sql.includes('SELECT merge_method')) {
      return { rows: [projectSettings] };
    }
    if (sql.includes('FROM autonomy_decisions')) {
      return { rows: autonomyDecision ? [autonomyDecision] : [] };
    }
    if (sql.includes("SELECT * FROM merge_queue")
        && sql.includes("status = 'merged'")) {
      return { rows: merged ? [merged] : [] };
    }
    if (sql.includes("SELECT * FROM merge_queue")
        && sql.includes("status IN ('queued', 'merging')")) {
      return { rows: active ? [active] : [] };
    }
    if (sql.includes('INSERT INTO merge_queue')) {
      return { rows: inserted ? [inserted] : [] };
    }
    if (sql.includes('UPDATE merge_queue')) {
      return { rows: updated ? [updated] : [] };
    }
    if (sql.includes('SELECT * FROM merge_queue')) {
      return { rows: active ? [active] : [] };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
}

function mockClaim({
  busy = null,
  next = null,
  claimed = null,
} = {}) {
  const client = {
    query: jest.fn(async (sql) => {
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT id FROM merge_queue') && sql.includes("status = 'merging'")) {
        return { rows: busy ? [busy] : [] };
      }
      if (sql.includes('SELECT * FROM merge_queue') && sql.includes("status = 'queued'")) {
        return { rows: next ? [next] : [] };
      }
      if (sql.includes("SET status = 'merging'")) {
        return { rows: claimed ? [claimed] : [] };
      }
      throw new Error(`unexpected claim SQL: ${sql}`);
    }),
  };
  transaction.mockImplementation(async (fn) => fn(client));
  return client;
}

function mockSupersede({
  ticket = { phase: 'human_approval', reviewed_sha: OTHER },
  active = null,
  cancelled = null,
  inserted = null,
  insertError = null,
} = {}) {
  const client = {
    query: jest.fn(async (sql) => {
      if (sql.includes('FROM tickets') && sql.includes('FOR UPDATE')) {
        return { rows: ticket ? [ticket] : [] };
      }
      if (sql.includes('FROM merge_queue')
          && sql.includes("status IN ('queued', 'merging')")) {
        return { rows: active ? [active] : [] };
      }
      if (sql.includes("SET status = 'cancelled'")) {
        return { rows: cancelled ? [cancelled] : [] };
      }
      if (sql.includes('INSERT INTO merge_queue')) {
        if (insertError) throw insertError;
        return { rows: inserted ? [inserted] : [] };
      }
      throw new Error(`unexpected supersede SQL: ${sql}`);
    }),
  };
  transaction.mockImplementation(async (fn) => fn(client));
  return client;
}

describe('MergeQueueService (fg-36c)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('enqueue', () => {
    it('pins the reviewed head and the project merge method', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review());
      mockPool({
        projectSettings: settings({ merge_method: 'rebase' }),
        inserted: entryRow({ merge_method: 'rebase' }),
      });

      const result = await service.enqueue(1, 42);

      expect(result.created).toBe(true);
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO merge_queue'),
        [1, 42, 7, 'github', HEAD, 'main', OTHER, 'rebase', 0, null]
      );
      expect(service.events.emit).not.toHaveBeenCalled();
    });

    it('rejects a caller-pinned head that no longer matches', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));

      await expect(service.enqueue(1, 42, { expectedHeadSha: HEAD }))
        .rejects.toBeInstanceOf(MergeHeadMovedError);
      expect(pool.query).not.toHaveBeenCalled();
    });

    it('returns the active entry for the same head', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review());
      mockPool({ active: entryRow() });

      const result = await service.enqueue(1, 42);

      expect(result.created).toBe(false);
      expect(result.entry.headSha).toBe(HEAD);
      expect(service.events.emit).not.toHaveBeenCalled();
    });

    it('FR2 refuses when the locked re-read finds a merge in progress', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      const client = mockSupersede({
        active: entryRow({ head_sha: HEAD, status: 'merging' }),
      });

      await expect(service.enqueue(1, 42))
        .rejects.toBeInstanceOf(MergeQueueBusyError);
      // The locked path was actually used: the ticket lock and the active-row
      // re-read both ran on the transaction client.
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('FROM tickets'),
        [42]
      );
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining("status IN ('queued', 'merging')"),
        [42]
      );
      expect(client.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'cancelled'"),
        expect.anything()
      );
      expect(client.query).not.toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO merge_queue'),
        expect.anything()
      );
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'cancelled'"),
        expect.anything()
      );
    });

    it('refuses a different head while an entry is merging', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD, status: 'merging' }) });

      await expect(service.enqueue(1, 42))
        .rejects.toBeInstanceOf(MergeQueueBusyError);
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'cancelled'"),
        expect.anything()
      );
      expect(service.events.emit).not.toHaveBeenCalled();
    });

    it('FR1 supersedes a still-queued entry for a newer head', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      const client = mockSupersede({
        active: entryRow({ head_sha: HEAD }),
        cancelled: entryRow({
          head_sha: HEAD,
          status: 'cancelled',
          error_code: 'QUEUE_SUPERSEDED',
          error: `Superseded by a newer approval for head ${OTHER}`,
        }),
        inserted: entryRow({ head_sha: OTHER }),
      });

      const result = await service.enqueue(1, 42);

      expect(result.created).toBe(true);
      expect(result.entry.headSha).toBe(OTHER);
      expect(result.superseded).toMatchObject({
        headSha: HEAD,
        status: 'cancelled',
        errorCode: 'QUEUE_SUPERSEDED',
      });
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('FROM tickets'),
        [42]
      );
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'cancelled'"),
        [entryRow().id, expect.stringContaining(OTHER)]
      );
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO merge_queue'),
        [1, 42, 7, 'github', OTHER, 'main', OTHER, 'squash', 0, null]
      );
    });

    it('FR1/NFR1: emits one supersede event with both rows and the actor', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      mockSupersede({
        active: entryRow({ head_sha: HEAD }),
        cancelled: entryRow({
          head_sha: HEAD,
          status: 'cancelled',
          error_code: 'QUEUE_SUPERSEDED',
        }),
        inserted: entryRow({
          id: '33333333-3333-4333-8333-333333333333',
          head_sha: OTHER,
        }),
      });

      const result = await service.enqueue(1, 42, { actorId: 'user-7' });

      expect(result.superseded).not.toBeNull();
      expect(service.events.emit).toHaveBeenCalledTimes(1);
      expect(service.events.emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'merge_queue.superseded',
        projectId: 1,
        ticketId: 42,
        payload: {
          oldMergeQueueId: entryRow().id,
          newMergeQueueId: '33333333-3333-4333-8333-333333333333',
          oldHeadSha: HEAD,
          newHeadSha: OTHER,
          provider: 'github',
          prNumber: 7,
          actorId: 'user-7',
        },
      }));
      const [event] = service.events.emit.mock.calls[0];
      expect(event.runId).toBeUndefined();
      expect(event.payload).not.toHaveProperty('error');
    });

    it('FR2: a failing supersede event does not change the enqueue result', async () => {
      const service = fakeService({
        events: { emit: jest.fn().mockRejectedValue(new Error('event store down')) },
      });
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      mockSupersede({
        active: entryRow({ head_sha: HEAD }),
        cancelled: entryRow({ head_sha: HEAD, status: 'cancelled' }),
        inserted: entryRow({ head_sha: OTHER }),
      });

      await expect(service.enqueue(1, 42)).resolves.toMatchObject({
        created: true,
        superseded: expect.objectContaining({ status: 'cancelled' }),
      });
      expect(service.events.emit).toHaveBeenCalledTimes(1);
    });

    it('FR1 never supersedes when the new head is not approved', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      const client = mockSupersede({
        ticket: { phase: 'human_approval', reviewed_sha: HEAD },
      });

      await expect(service.enqueue(1, 42))
        .rejects.toBeInstanceOf(ConflictError);
      expect(client.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'cancelled'"),
        expect.anything()
      );
      expect(client.query).not.toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO merge_queue'),
        expect.anything()
      );
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'cancelled'"),
        expect.anything()
      );
    });

    it('FR1 never supersedes outside the human_approval phase', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      const client = mockSupersede({
        ticket: { phase: 'review', reviewed_sha: OTHER },
      });

      await expect(service.enqueue(1, 42))
        .rejects.toBeInstanceOf(ConflictError);
      expect(client.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'cancelled'"),
        expect.anything()
      );
    });

    it('FR1 refuses to supersede a review that is not mergeable', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(
        review({ headSha: OTHER, state: 'draft' })
      );
      mockPool({ active: entryRow({ head_sha: HEAD }) });

      await expect(service.enqueue(1, 42))
        .rejects.toBeInstanceOf(MergeBlockedError);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('NFR1 propagates an insert failure after the cancel attempt', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      const failure = Object.assign(new Error('actor does not exist'), {
        code: '23503',
      });
      mockSupersede({
        active: entryRow({ head_sha: HEAD }),
        cancelled: entryRow({ head_sha: HEAD, status: 'cancelled' }),
        insertError: failure,
      });

      await expect(service.enqueue(1, 42)).rejects.toThrow(
        'actor does not exist'
      );
      expect(service.events.emit).not.toHaveBeenCalled();
    });

    it('returns an already-merged entry for the same head', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review());
      mockPool({ merged: entryRow({ status: 'merged', merge_commit_sha: OTHER }) });

      const result = await service.enqueue(1, 42);

      expect(result.created).toBe(false);
      expect(result.entry.status).toBe('merged');
      expect(result.entry.mergeCommitSha).toBe(OTHER);
      expect(result.entry.externalMerge).toBe(false);
    });

    it('FR4 enqueues a merged review with a moved head despite a stale expected pin', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(
        review({ state: 'merged', merged: true, headSha: OTHER })
      );
      mockPool({ inserted: entryRow({ head_sha: OTHER }) });

      const result = await service.enqueue(1, 42, { expectedHeadSha: HEAD });

      expect(result.created).toBe(true);
      expect(result.entry.headSha).toBe(OTHER);
    });

    it('FR4 supersedes a queued row for an externally merged moved head outside human_approval', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(
        review({ state: 'merged', merged: true, headSha: OTHER })
      );
      mockPool({ active: entryRow({ head_sha: HEAD }) });
      mockSupersede({
        ticket: { phase: 'review', reviewed_sha: HEAD },
        active: entryRow({ head_sha: HEAD }),
        cancelled: entryRow({ head_sha: HEAD, status: 'cancelled' }),
        inserted: entryRow({ head_sha: OTHER }),
      });

      const result = await service.enqueue(1, 42, { expectedHeadSha: HEAD });

      expect(result.created).toBe(true);
      expect(result.superseded).toMatchObject({ status: 'cancelled' });
      expect(result.entry.headSha).toBe(OTHER);
    });

    it('fails closed on a merge method the provider does not support', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ provider: 'gitlab' }));
      mockPool({ projectSettings: settings({ merge_method: 'rebase' }) });

      await expect(service.enqueue(1, 42))
        .rejects.toBeInstanceOf(MergeBlockedError);
    });

    it('fails closed for a provider without merge support', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review({ provider: 'local' }));
      mockPool({ projectSettings: settings() });

      await expect(service.enqueue(1, 42))
        .rejects.toBeInstanceOf(MergeBlockedError);
    });
  });

  describe('claimNext', () => {
    it('returns busy while another entry is merging', async () => {
      const service = fakeService();
      const client = mockClaim({ busy: { id: 'busy-id' } });

      const result = await service.claimNext(1);

      expect(result).toMatchObject({ row: null, reason: 'busy', stale: [] });
      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('pg_advisory_xact_lock'), [1]);
    });

    it('claims the oldest queued entry', async () => {
      const service = fakeService();
      const row = entryRow();
      mockClaim({ next: row, claimed: { ...row, status: 'merging' } });

      const result = await service.claimNext(1);

      expect(result.reason).toBeNull();
      expect(result.row.status).toBe('merging');
    });

    it('FG-118 FR2: claims a specific queued entry when a queue id is given', async () => {
      const service = fakeService();
      const row = entryRow();
      const client = mockClaim({
        next: row,
        claimed: { ...row, status: 'merging' },
      });

      const result = await service.claimNext(1, { queueId: row.id });

      expect(result.row.status).toBe('merging');
      const select = client.query.mock.calls.find(
        ([sql]) => String(sql).includes("status = 'queued'"));
      expect(select[0]).toContain('AND id = $2::uuid');
      expect(select[1]).toEqual([1, row.id]);
    });

    it('FR1 only claims a due entry and records the attempt', async () => {
      const service = fakeService();
      const row = entryRow({ attempts: 0 });
      const client = mockClaim({
        next: row,
        claimed: { ...row, status: 'merging', attempts: 1 },
      });

      const result = await service.claimNext(1);

      expect(result.row.attempts).toBe(1);
      const select = client.query.mock.calls.find(
        ([sql]) => String(sql).includes("status = 'queued'"));
      expect(select[0]).toContain('next_attempt_at');
      const update = client.query.mock.calls.find(
        ([sql]) => String(sql).includes("SET status = 'merging'"));
      expect(update[0]).toContain('attempts = attempts + 1');
      expect(update[0]).toContain('next_attempt_at = NULL');
    });

    it('reports an empty queue', async () => {
      const service = fakeService();
      mockClaim();

      await expect(service.claimNext(1)).resolves.toMatchObject({
        row: null,
        reason: 'empty',
      });
    });
  });

  describe('forceNow (fg-118)', () => {
    it('FG-118 FR1: clears the target backoff and processes that entry', async () => {
      const service = fakeService();
      const row = entryRow({ next_attempt_at: '2026-12-01T11:00:00Z', attempts: 2 });
      pool.query.mockReset();
      pool.query.mockResolvedValueOnce({ rows: [row] });
      service.processNext = jest.fn().mockResolvedValue({
        processed: true,
        entry: { id: row.id, status: 'merged' },
      });

      const result = await service.forceNow(1, row.id, {
        provider: 'github',
        actorId: 'user-7',
      });

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('next_attempt_at = NULL'),
        [row.id, 1]
      );
      expect(pool.query.mock.calls[0][0]).not.toContain('attempts =');
      expect(service.processNext).toHaveBeenCalledWith(1, {
        provider: 'github',
        queueId: row.id,
      });
      expect(result).toMatchObject({ processed: true });
    });

    it('FG-120 FR1: emits one forced event with the queue and actor', async () => {
      const service = fakeService();
      const row = entryRow({ attempts: 2 });
      pool.query.mockReset();
      pool.query.mockResolvedValueOnce({ rows: [row] });
      service.processNext = jest.fn().mockResolvedValue({ processed: true });

      await service.forceNow(1, row.id, { provider: 'github', actorId: 'user-7' });

      expect(service.events.emit).toHaveBeenCalledTimes(1);
      expect(service.events.emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'merge_queue.forced',
        projectId: 1,
        ticketId: 42,
        payload: {
          mergeQueueId: row.id,
          provider: 'github',
          prNumber: 7,
          headSha: HEAD,
          attempts: 2,
          actorId: 'user-7',
        },
      }));
      const [event] = service.events.emit.mock.calls[0];
      expect(event.runId).toBeUndefined();
    });

    it('FG-120 FR2: a failing forced event does not change the force result', async () => {
      const service = fakeService({
        events: { emit: jest.fn().mockRejectedValue(new Error('event store down')) },
      });
      const row = entryRow();
      pool.query.mockReset();
      pool.query.mockResolvedValueOnce({ rows: [row] });
      service.processNext = jest.fn().mockResolvedValue({
        processed: true,
        entry: { id: row.id, status: 'merged' },
      });

      const result = await service.forceNow(1, row.id, { actorId: 'user-7' });

      expect(service.events.emit).toHaveBeenCalledTimes(1);
      expect(service.processNext).toHaveBeenCalledWith(1, {
        provider: null,
        queueId: row.id,
      });
      expect(result).toMatchObject({ processed: true });
    });

    it('FG-118 FR1: rejects an unknown entry', async () => {
      const service = fakeService();
      pool.query.mockReset();
      pool.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await expect(service.forceNow(1, 'missing'))
        .rejects.toBeInstanceOf(NotFoundError);
      expect(service.events.emit).not.toHaveBeenCalled();
    });

    it('FG-118 FR1: rejects an entry that is not queued', async () => {
      const service = fakeService();
      pool.query.mockReset();
      pool.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ status: 'merging' }] });

      await expect(service.forceNow(1, 'active'))
        .rejects.toMatchObject({
          code: 'MERGE_BLOCKED',
          details: { state: 'merging' },
        });
      expect(service.events.emit).not.toHaveBeenCalled();
    });
  });

  describe('processDue', () => {
    it('drains due projects and isolates one project failure', async () => {
      const service = fakeService();
      service.dueProjects = jest.fn().mockResolvedValue([1, 2, 3]);
      service.processNext = jest.fn()
        .mockResolvedValueOnce({
          processed: true,
          merged: true,
          entry: { id: 'e1' },
        })
        .mockResolvedValueOnce({
          processed: true,
          entry: { id: 'e2' },
          error: new MergeError('blocked'),
        })
        .mockRejectedValueOnce(new Error('database unavailable'));

      const result = await service.processDue();

      expect(result).toMatchObject({
        projects: 3,
        processed: 2,
        merged: 1,
        failed: 1,
        errors: 1,
      });
      expect(result.results[1]).toMatchObject({
        projectId: 2,
        error: 'blocked',
      });
      expect(result.results[2]).toMatchObject({
        projectId: 3,
        reason: 'error',
        error: 'database unavailable',
      });
    });

    it('continues with the next project after a thrown one', async () => {
      const service = fakeService();
      service.dueProjects = jest.fn().mockResolvedValue([1, 2]);
      service.processNext = jest.fn()
        .mockRejectedValueOnce(new Error('database unavailable'))
        .mockResolvedValueOnce({
          processed: true,
          merged: true,
          entry: { id: 'e2' },
        });

      const result = await service.processDue();

      expect(result).toMatchObject({
        projects: 2,
        processed: 1,
        merged: 1,
        failed: 0,
        errors: 1,
      });
      expect(result.results[0]).toMatchObject({
        projectId: 1,
        reason: 'error',
        error: 'database unavailable',
      });
      expect(result.results[1]).toMatchObject({
        projectId: 2,
        merged: true,
      });
      expect(service.processNext).toHaveBeenCalledTimes(2);
    });

    it('does not count a confirmed merge with a recording failure as failed', async () => {
      const service = fakeService();
      service.dueProjects = jest.fn().mockResolvedValue([1, 2]);
      service.processNext = jest.fn()
        .mockResolvedValueOnce({
          processed: true,
          merged: true,
          entry: { id: 'e1' },
          error: new MergeError('recording failed'),
        })
        .mockResolvedValueOnce({
          processed: true,
          merged: true,
          entry: { id: 'e2' },
        });

      const result = await service.processDue();

      expect(result).toMatchObject({
        projects: 2,
        processed: 2,
        merged: 2,
        failed: 0,
        errors: 0,
      });
      expect(result.results[0]).toMatchObject({
        projectId: 1,
        merged: true,
        error: 'recording failed',
      });
    });

    it('skips a busy or empty project without counting an attempt', async () => {
      const service = fakeService();
      service.dueProjects = jest.fn().mockResolvedValue([1]);
      service.processNext = jest.fn().mockResolvedValue({
        processed: false,
        reason: 'busy',
      });

      const result = await service.processDue();

      expect(result).toMatchObject({
        projects: 1,
        processed: 0,
        merged: 0,
        failed: 0,
      });
      expect(result.results[0]).toMatchObject({
        projectId: 1,
        reason: 'busy',
      });
    });

    it('NFR1 counts a scheduled retry separately from a failure', async () => {
      const service = fakeService();
      service.dueProjects = jest.fn().mockResolvedValue([1]);
      service.processNext = jest.fn().mockResolvedValue({
        processed: true,
        retryScheduled: true,
        entry: { id: 'e1' },
        error: new MergeError('rate limited', { retryable: true }),
      });

      const result = await service.processDue();

      expect(result).toMatchObject({
        projects: 1,
        retried: 1,
        failed: 0,
      });
      expect(result.results[0]).toMatchObject({
        projectId: 1,
        retryScheduled: true,
      });
    });

    it('bounds and orders due projects by the oldest queued row', async () => {
      const service = fakeService();
      mockPool({
        queuedProjectRows: [{ project_id: 3 }, { project_id: 1 }],
      });

      await expect(service.dueProjects({ limit: 99 }))
        .resolves.toEqual([3, 1]);
      const [sql, params] = pool.query.mock.calls[0];
      expect(sql).toContain("WHERE status = 'queued'");
      expect(sql).toContain('next_attempt_at');
      expect(sql).toContain('GROUP BY project_id');
      expect(sql).toContain('ORDER BY due_at ASC');
      expect(params).toEqual([20]);
    });
  });

  describe('reconcileStale', () => {
    function staleRow(overrides = {}) {
      return entryRow({ status: 'merging', ...overrides });
    }

    function mergedReview(overrides = {}) {
      return {
        reviewNumber: 7,
        provider: 'github',
        state: 'merged',
        merged: true,
        headSha: HEAD,
        mergeCommitSha: OTHER,
        baseSha: OTHER,
        baseBranch: 'main',
        ...overrides,
      };
    }

    it('records a merged attempt and finalizes an awaiting-approval ticket', async () => {
      const mergeResult = {
        mergeCommitSha: OTHER,
        checks: { required: true, state: 'success', names: [] },
      };
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedReview()),
        },
        merge: { merge: jest.fn().mockResolvedValue(mergeResult) },
        verification: {
          start: jest.fn().mockResolvedValue({ status: 'pending' }),
        },
      });
      mockPool({
        staleRows: [staleRow()],
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
        ticketPhase: 'human_approval',
      });

      const result = await service.reconcileStale({ projectId: 1 });

      expect(result).toMatchObject({
        processed: 1,
        merged: 1,
        failed: 0,
        errors: 0,
      });
      expect(service.git.getReviewRequestByNumber).toHaveBeenCalledWith(
        1, 7, { provider: 'github' });
      expect(service.merge.merge).toHaveBeenCalledWith(1, 42, {
        method: 'squash',
        expectedHeadSha: HEAD,
        provider: 'github',
        actorId: null,
        requireChecks: true,
        requiredChecks: [],
        mergeQueueId: entryRow().id,
        internalReconcile: true,
      });
      expect(service.verification.start).toHaveBeenCalledWith(
        expect.objectContaining({
          mergeQueueId: entryRow().id,
          mergeCommitSha: OTHER,
        }));
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('WITH stale AS'),
        [900, 5, 1]);
    });

    it('records a merged attempt without merging an already-done ticket', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedReview()),
        },
      });
      mockPool({
        staleRows: [staleRow()],
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
        ticketPhase: 'done',
      });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({ processed: 1, merged: 1 });
      expect(service.merge.merge).not.toHaveBeenCalled();
      expect(service.verification.start).toHaveBeenCalled();
      expect(service.metrics.recordQueueOutcome).toHaveBeenCalledWith({
        outcome: 'merged',
        provider: 'github',
      });
    });

    it('FR4 reconciles an externally merged moved-head review from a non-approval phase as external', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(
            mergedReview({ headSha: OTHER })),
        },
        merge: {
          merge: jest.fn().mockResolvedValue({
            merged: true,
            alreadyMerged: true,
            externalMerge: true,
            mergeCommitSha: OTHER,
            checks: { required: false, state: 'skipped', checks: [] },
          }),
        },
      });
      mockPool({
        staleRows: [staleRow()],
        updated: entryRow({
          status: 'merged',
          external_merge: true,
          merge_commit_sha: OTHER,
        }),
        ticketPhase: 'review',
      });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({ processed: 1, merged: 1, failed: 0 });
      expect(result.entries[0].warning).toBeNull();
      expect(service.merge.merge).toHaveBeenCalledWith(
        1, 42, expect.objectContaining({
          internalReconcile: false,
          expectedHeadSha: HEAD,
        }));
      expect(result.entries[0].entry.externalMerge).toBe(true);
      const mergedCall = pool.query.mock.calls.find(
        ([sql]) => String(sql).includes("SET status = 'merged'"));
      expect(mergedCall[1][4]).toBe(true);
    });

    it('fails an expired attempt that the provider confirms was not merged', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(
            mergedReview({ state: 'open', merged: false })),
        },
      });
      mockPool({
        staleRows: [staleRow()],
        updated: entryRow({ status: 'failed', error_code: 'MERGE_TIMEOUT' }),
      });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({
        processed: 1,
        merged: 0,
        failed: 1,
        errors: 0,
      });
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        expect.arrayContaining([entryRow().id, 'MERGE_TIMEOUT']));
      expect(service.merge.merge).not.toHaveBeenCalled();
    });

    it('FR4 reconciles an expired attempt whose provider review merged at a moved head as external', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(
            mergedReview({ headSha: OTHER })),
        },
        merge: {
          merge: jest.fn().mockResolvedValue({
            merged: true,
            alreadyMerged: true,
            externalMerge: true,
            mergeCommitSha: OTHER,
            checks: { required: false, state: 'skipped', checks: [] },
          }),
        },
      });
      mockPool({
        staleRows: [staleRow()],
        ticketPhase: 'human_approval',
        updated: entryRow({ status: 'merged', external_merge: true, merge_commit_sha: OTHER }),
      });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({ processed: 1, merged: 1, failed: 0 });
      expect(service.merge.merge).toHaveBeenCalledWith(
        1, 42, expect.objectContaining({
          internalReconcile: false,
          expectedHeadSha: HEAD,
        }));
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"), expect.anything());
    });

    it('leaves the row for a later sweep when the provider cannot be read', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockRejectedValue(
            new Error('provider unavailable')),
        },
      });
      mockPool({ staleRows: [staleRow()] });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({
        processed: 1,
        merged: 0,
        failed: 0,
        errors: 1,
      });
      expect(result.entries[0].error).toContain('provider unavailable');
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"), expect.anything());
    });

    it('FR1/NFR1: emits one project-scoped merged event with no raw error text', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedReview()),
        },
      });
      mockPool({
        staleRows: [staleRow()],
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
      });

      await service.reconcileStale({ projectId: 1 });

      expect(service.events.emit).toHaveBeenCalledTimes(1);
      expect(service.events.emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'merge_queue.reconciled',
        projectId: 1,
        ticketId: 42,
        payload: {
          mergeQueueId: entryRow().id,
          provider: 'github',
          prNumber: 7,
          headSha: HEAD,
          outcome: 'merged',
          errorCode: null,
          warning: false,
        },
      }));
      const [event] = service.events.emit.mock.calls[0];
      expect(event.runId).toBeUndefined();
      expect(event.payload).not.toHaveProperty('error');
    });

    it('FR1/NFR1: emits failed and error outcomes with no raw error text', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn()
            .mockResolvedValueOnce(mergedReview({ state: 'open', merged: false }))
            .mockRejectedValueOnce(new Error('provider unavailable')),
        },
      });
      mockPool({
        staleRows: [
          staleRow(),
          staleRow({
            id: '22222222-2222-4222-8222-222222222222',
            error_code: 'MERGE_TIMEOUT',
          }),
        ],
        updated: entryRow({ status: 'failed', error_code: 'MERGE_TIMEOUT' }),
      });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({ processed: 2, failed: 1, errors: 1 });
      expect(service.events.emit).toHaveBeenCalledTimes(2);
      const [failed, errored] = service.events.emit.mock.calls.map(([event]) => event);
      expect(failed.payload).toEqual(expect.objectContaining({
        outcome: 'failed',
        errorCode: 'MERGE_TIMEOUT',
      }));
      expect(errored.payload).toEqual(expect.objectContaining({
        outcome: 'error',
        errorCode: null,
      }));
      expect(errored.payload).not.toHaveProperty('error');
    });

    it('FR1/NFR1: emits an error event when reconciliation throws', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedReview()),
        },
      });
      mockPool({
        staleRows: [staleRow({ error_code: 'MERGE_TIMEOUT' })],
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
      });
      const base = pool.query.getMockImplementation();
      pool.query.mockImplementation(async (sql, params) => {
        if (sql.includes("SET status = 'merged'")) {
          throw new Error('db write failed');
        }
        return base(sql, params);
      });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({
        processed: 1,
        merged: 0,
        failed: 0,
        errors: 1,
      });
      expect(service.events.emit).toHaveBeenCalledTimes(1);
      const [event] = service.events.emit.mock.calls[0];
      expect(event.payload).toMatchObject({
        outcome: 'error',
        errorCode: null,
      });
    });

    it('FR2: a failing event service does not change the reconciliation result', async () => {
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedReview()),
        },
        events: { emit: jest.fn().mockRejectedValue(new Error('event store down')) },
      });
      mockPool({
        staleRows: [staleRow()],
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
      });

      await expect(service.reconcileStale()).resolves.toMatchObject({
        processed: 1,
        merged: 1,
        failed: 0,
        errors: 0,
      });
      expect(service.events.emit).toHaveBeenCalledTimes(1);
    });

    it('does nothing when no attempt is expired', async () => {
      const service = fakeService();
      mockPool({ staleRows: [] });

      const result = await service.reconcileStale();

      expect(result).toMatchObject({ processed: 0, merged: 0, failed: 0 });
      expect(service.git.getReviewRequestByNumber).not.toHaveBeenCalled();
      expect(service.events.emit).not.toHaveBeenCalled();
    });
    it('fg-156 samples a reconciled queued autonomy merge with snapshot diff and merge evidence', async () => {
      const allow = {
        id: 'decision-allow',
        merge_queue_id: entryRow().id,
        ticket_id: 42,
        assessment_id: null,
        mode: 'auto_merge_low_risk',
        decision: 'allow',
        reasons: [],
        reviewed_sha: HEAD,
        policy_template: 'standard',
        risk_tier: 'low',
        evidence_snapshot: {
          riskTier: 'low',
          template: 'standard',
          reasons: [{ code: 'risk_low', message: 'Assessment risk 10 maps to low' }],
          attestation: { state: 'approved', approved: true, reviewedSha: HEAD },
          diff: { changedFiles: 3, changedLines: 18, testsChanged: true, paths: ['a.js'] },
        },
      };
      const service = fakeService({
        git: {
          getReviewRequestByNumber: jest.fn().mockResolvedValue(mergedReview()),
        },
        verification: {
          start: jest.fn().mockResolvedValue({ id: 'v2', status: 'pending' }),
        },
      });
      mockPool({
        staleRows: [staleRow()],
        autonomyDecision: allow,
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
        ticketPhase: 'done',
      });
      const policySpy = jest.spyOn(AutonomyPolicyService, 'getProjectPolicy').mockResolvedValue({
        mode: 'auto_merge_low_risk',
        policyTemplate: 'standard',
        templateEnabled: true,
      });
      const sampleSpy = jest.spyOn(AutonomySamplingService, 'maybeCreateSampleForDecision')
        .mockResolvedValue({ sampled: true });
      try {
        const result = await service.reconcileStale({ projectId: 1 });
        expect(result).toMatchObject({ processed: 1, merged: 1 });
        expect(sampleSpy).toHaveBeenCalledWith(expect.objectContaining({
          decisionId: 'decision-allow',
          projectId: 1,
          ticketId: 42,
          decision: 'merged',
          evidenceInputs: expect.objectContaining({
            diff: expect.objectContaining({ changedFiles: 3, changedLines: 18 }),
            risk: expect.objectContaining({
              reasons: [{ code: 'risk_low', message: 'Assessment risk 10 maps to low' }],
            }),
            attestation: expect.objectContaining({ approved: true }),
            merge: expect.objectContaining({ mergeCommitSha: OTHER }),
            verification: expect.objectContaining({ id: 'v2', status: 'pending' }),
          }),
        }));
      } finally {
        policySpy.mockRestore();
        sampleSpy.mockRestore();
      }
    });
  });

  describe('processNext', () => {
    it('fails a head that moved after enqueue', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({
          status: 'failed',
          error_code: 'MERGE_HEAD_MOVED',
          error: 'The review head moved after it was queued; enqueue the new head',
        }),
      });
      service.mergeability.check.mockResolvedValue(review({ headSha: OTHER }));

      const result = await service.processNext(1);

      expect(result.entry.status).toBe('failed');
      expect(result.error).toBeInstanceOf(MergeHeadMovedError);
      expect(service.merge.merge).not.toHaveBeenCalled();
    });

    it('refuses a ticket that now links a different review request', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({ status: 'failed', error_code: 'MERGE_BLOCKED' }),
      });
      service.mergeability.check.mockResolvedValue(review({ reviewNumber: 8 }));

      const result = await service.processNext(1);

      expect(result.error).toBeInstanceOf(MergeBlockedError);
      expect(result.error.details).toMatchObject({
        state: 'stale',
        expectedPrNumber: 7,
        reviewNumber: 8,
      });
      expect(service.merge.merge).not.toHaveBeenCalled();
    });

    it('blocks a review whose provider state is not mergeable', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({ status: 'failed', error_code: 'MERGE_BLOCKED' }),
      });
      service.mergeability.check.mockResolvedValue(review({ state: 'conflict' }));

      const result = await service.processNext(1);

      expect(result.error).toBeInstanceOf(MergeBlockedError);
      expect(service.merge.merge).not.toHaveBeenCalled();
    });

    it('NFR6 fails a queued autonomy merge on the kill switch before reading the review', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        autonomyDecision: { id: 'decision-1', merge_queue_id: entryRow().id },
        updated: entryRow({ status: 'failed', error_code: 'KILL_SWITCH' }),
      });
      const killSpy = jest.spyOn(AutonomyPolicyService, 'killSwitchState')
        .mockResolvedValue({ active: true });
      try {
        const result = await service.processNext(1);

        expect(result.error).toMatchObject({ code: 'KILL_SWITCH' });
        expect(service.mergeability.check).not.toHaveBeenCalled();
        expect(service.merge.merge).not.toHaveBeenCalled();
      } finally {
        killSpy.mockRestore();
      }
    });

    it('delegates the merge with the project policy and pinned head', async () => {
      const service = fakeService();
      mockClaim({
        next: entryRow({ merge_method: 'rebase' }),
        claimed: entryRow({
          status: 'merging',
          merge_method: 'rebase',
          actor_id: '9',
        }),
      });
      mockPool({
        projectSettings: settings({
          merge_method: 'rebase',
          merge_checks_required: ['build'],
        }),
        updated: entryRow({
          status: 'merged',
          merge_method: 'rebase',
          merge_commit_sha: OTHER,
        }),
      });
      service.mergeability.check.mockResolvedValue(review());
      const mergeChecks = {
        required: true,
        state: 'success',
        names: ['build'],
        evidence: [{
          name: 'build',
          source: 'check_run',
          state: 'success',
          url: null,
        }],
      };
      service.merge.merge.mockResolvedValue({
        merged: true,
        mergeCommitSha: OTHER,
        checks: mergeChecks,
      });

      const result = await service.processNext(1);

      expect(result.entry.status).toBe('merged');
      expect(service.merge.merge).toHaveBeenCalledWith(1, 42, {
        method: 'rebase',
        expectedHeadSha: HEAD,
        provider: 'github',
        actorId: '9',
        requireChecks: true,
        requiredChecks: ['build'],
        mergeQueueId: entryRow().id,
      });
      const mergedCall = pool.query.mock.calls.find(
        ([sql]) => String(sql).includes("SET status = 'merged'"));
      expect(JSON.parse(mergedCall[1][3])).toEqual(mergeChecks);
    });

    it('starts post-merge verification after a confirmed merge', async () => {
      const verification = {
        start: jest.fn().mockResolvedValue({
          id: 'v1',
          status: 'pending',
          reason: 'check_pending',
        }),
      };
      const service = fakeService({ verification });
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
      });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockResolvedValue({
        merged: true,
        mergeCommitSha: OTHER,
        checks: { required: true, state: 'success', names: [] },
      });

      const result = await service.processNext(1);

      expect(verification.start).toHaveBeenCalledWith({
        projectId: 1,
        ticketId: 42,
        mergeQueueId: entryRow().id,
        provider: 'github',
        mergeCommitSha: OTHER,
        baseBranch: 'main',
        actorId: null,
      });
      expect(result.verification).toMatchObject({ id: 'v1', status: 'pending' });
      expect(result.entry.status).toBe('merged');
    });

    it('fg-156 samples a completed queued autonomy merge with merge SHA and verification', async () => {
      const verification = { start: jest.fn().mockResolvedValue({ id: 'v1', status: 'pending' }) };
      const allow = {
        id: 'decision-allow',
        merge_queue_id: entryRow().id,
        ticket_id: 42,
        assessment_id: null,
        mode: 'auto_merge_low_risk',
        decision: 'allow',
        reasons: [{ code: 'risk_low', detail: 'safe' }],
        reviewed_sha: HEAD,
        policy_template: 'standard',
        risk_tier: 'low',
        evidence_snapshot: {
          riskTier: 'low',
          template: 'standard',
          reasons: [{ code: 'risk_low', message: 'Assessment risk 10 maps to low' }],
          diff: {
            changedFiles: 2,
            changedLines: 12,
            testsChanged: true,
            paths: ['backend/src/services/Foo.js'],
          },
        },
      };
      const service = fakeService({ verification });
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        autonomyDecision: allow,
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
      });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockResolvedValue({
        merged: true,
        mergeCommitSha: OTHER,
        checks: { required: true, state: 'success', names: [] },
      });
      const killSpy = jest.spyOn(AutonomyPolicyService, 'killSwitchState')
        .mockResolvedValue({ active: false });
      const policySpy = jest.spyOn(AutonomyPolicyService, 'getProjectPolicy').mockResolvedValue({
        mode: 'auto_merge_low_risk',
        policyTemplate: 'standard',
        templateEnabled: true,
        sampleRate: 25,
      });
      const gateSpy = jest.spyOn(ReviewGateService, 'evaluate').mockResolvedValue({
        state: 'approved', approved: true, reviewedSha: HEAD, attemptId: 'attempt-1',
      });
      const sampleSpy = jest.spyOn(AutonomySamplingService, 'maybeCreateSampleForDecision')
        .mockResolvedValue({ sampled: true });
      try {
        const result = await service.processNext(1);

        expect(result.merged).toBe(true);
        expect(sampleSpy).toHaveBeenCalledWith(expect.objectContaining({
          decisionId: 'decision-allow',
          projectId: 1,
          ticketId: 42,
          decision: 'merged',
          risk: expect.objectContaining({
            tier: 'low',
            template: 'standard',
            reasons: [{ code: 'risk_low', message: 'Assessment risk 10 maps to low' }],
          }),
          evidenceInputs: expect.objectContaining({
            merge: expect.objectContaining({
              queueId: entryRow().id,
              mergeCommitSha: OTHER,
              reviewedSha: HEAD,
            }),
            verification: expect.objectContaining({ id: 'v1', status: 'pending' }),
            checks: expect.objectContaining({ state: 'success', requiredChecksOk: true }),
            attestation: expect.objectContaining({ approved: true, reviewedSha: HEAD }),
            diff: expect.objectContaining({
              changedFiles: 2,
              changedLines: 12,
              testsChanged: true,
            }),
            risk: expect.objectContaining({
              tier: 'low',
              template: 'standard',
              reasons: [{ code: 'risk_low', message: 'Assessment risk 10 maps to low' }],
            }),
          }),
        }));
      } finally {
        killSpy.mockRestore();
        policySpy.mockRestore();
        gateSpy.mockRestore();
        sampleSpy.mockRestore();
      }
    });

    it('fg-156 request path skips the queue sample hook so AutoMergeService samples once', async () => {
      const service = fakeService();
      service.enqueue = jest.fn().mockResolvedValue({
        created: true,
        entry: entryRow(),
      });
      service.processNext = jest.fn().mockResolvedValue({
        processed: true,
        merged: true,
        entry: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
        merge: { merged: true, mergeCommitSha: OTHER },
      });
      service.reconcileStale = jest.fn().mockResolvedValue({});
      service.linkAutonomyDecision = jest.fn().mockResolvedValue();

      await service.request(1, 42, { autonomyDecisionId: 'decision-1' });

      expect(service.processNext).toHaveBeenCalledWith(1, expect.objectContaining({
        skipAutonomySample: true,
      }));
    });

    it('does not fail a confirmed merge when verification throws', async () => {
      const service = fakeService({
        verification: {
          start: jest.fn().mockRejectedValue(new Error('verifier down')),
        },
      });
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({ status: 'merged', merge_commit_sha: OTHER }),
      });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockResolvedValue({
        merged: true,
        mergeCommitSha: OTHER,
        checks: { required: true, state: 'success', names: [] },
      });

      const result = await service.processNext(1);

      expect(result.merged).toBe(true);
      expect(result.entry.status).toBe('merged');
      expect(result.error).toBeUndefined();
      expect(result.verification).toBeNull();
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        expect.anything()
      );
    });

    it('normalizes an unknown raw error as a non-retryable 502', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({
          status: 'failed',
          error_code: 'MERGE_FAILED',
          retryable: false,
        }),
      });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockRejectedValue(new Error('socket hang up'));

      const result = await service.processNext(1);

      expect(result.error).toMatchObject({
        code: 'MERGE_FAILED',
        details: { retryable: false },
      });
      const failedCall = pool.query.mock.calls.find(
        ([sql]) => String(sql).includes("SET status = 'failed'"));
      expect(failedCall[1][1]).toBe('MERGE_FAILED');
      expect(failedCall[1][4]).toBe(false);
    });

    it('preserves a provider-classified retryable failure at the cap', async () => {
      const service = fakeService();
      mockClaim({
        next: entryRow({ attempts: 3 }),
        claimed: entryRow({ status: 'merging', attempts: 3 }),
      });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({
          status: 'failed',
          error_code: 'MERGE_FAILED',
          retryable: true,
        }),
      });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockRejectedValue(
        new MergeError('rate limited', { retryable: true }));

      const result = await service.processNext(1);

      expect(result.error.details.retryable).toBe(true);
      const failedCall = pool.query.mock.calls.find(
        ([sql]) => String(sql).includes("SET status = 'failed'"));
      expect(failedCall[1][4]).toBe(true);
    });

    it('FR1 requeues a retryable failure with backoff', async () => {
      const service = fakeService();
      mockClaim({
        next: entryRow({ attempts: 1 }),
        claimed: entryRow({ status: 'merging', attempts: 1 }),
      });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({
          status: 'queued',
          attempts: 1,
          retryable: true,
          error_code: 'MERGE_FAILED',
          next_attempt_at: '2026-12-03T22:00:00Z',
        }),
      });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockImplementation(async () => {
        service.metrics.recordMerge({
          outcome: 'failed',
          provider: 'github',
          durationSeconds: 0.1,
        });
        throw new MergeError('rate limited', { retryable: true });
      });

      const result = await service.processNext(1);

      expect(result).toMatchObject({
        retryScheduled: true,
        error: { code: 'MERGE_FAILED' },
      });
      expect(service.metrics.recordMerge).toHaveBeenCalledTimes(1);
      expect(service.metrics.recordQueueOutcome).toHaveBeenCalledWith({
        outcome: 'retry',
        provider: 'github',
      });
      expect(result.entry.status).toBe('queued');
      expect(result.retryDelaySeconds).toBe(60);

      const retryCall = pool.query.mock.calls.find(
        ([sql]) => String(sql).includes('make_interval(secs => $5)'));
      expect(retryCall[1]).toEqual([
        entryRow().id,
        'MERGE_FAILED',
        'rate limited',
        null,
        60,
      ]);
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        expect.anything()
      );
    });

    it('FR1 stops retrying at the configured cap', async () => {
      process.env.MERGE_QUEUE_MAX_ATTEMPTS = '2';
      const service = fakeService();
      mockClaim({
        next: entryRow({ attempts: 2 }),
        claimed: entryRow({ status: 'merging', attempts: 2 }),
      });
      mockPool({
        projectSettings: settings(),
        updated: entryRow({
          status: 'failed',
          attempts: 2,
          retryable: true,
          error_code: 'MERGE_FAILED',
        }),
      });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockImplementation(async () => {
        service.metrics.recordMerge({
          outcome: 'failed',
          provider: 'github',
          durationSeconds: 0.1,
        });
        throw new MergeError('rate limited', { retryable: true });
      });

      try {
        const result = await service.processNext(1);

        expect(result.retryScheduled).toBeUndefined();
        expect(result.entry.status).toBe('failed');
        expect(service.metrics.recordMerge).toHaveBeenCalledTimes(1);
        expect(service.metrics.recordQueueOutcome).toHaveBeenCalledWith({
          outcome: 'failed',
          provider: 'github',
        });
        expect(pool.query).not.toHaveBeenCalledWith(
          expect.stringContaining('make_interval(secs => $5)'),
          expect.anything()
        );
      } finally {
        delete process.env.MERGE_QUEUE_MAX_ATTEMPTS;
      }
    });

    it('FR1 clamps the retry settings', () => {
      try {
        process.env.MERGE_QUEUE_MAX_ATTEMPTS = '0';
        expect(MergeQueueModule.maxAttempts()).toBe(1);
        process.env.MERGE_QUEUE_MAX_ATTEMPTS = '99';
        expect(MergeQueueModule.maxAttempts()).toBe(10);
        process.env.MERGE_QUEUE_MAX_ATTEMPTS = 'abc';
        expect(MergeQueueModule.maxAttempts()).toBe(3);

        process.env.MERGE_QUEUE_RETRY_BASE_SECONDS = '1';
        expect(MergeQueueModule.retryDelaySeconds(1)).toBe(5);
        expect(MergeQueueModule.retryDelaySeconds(3)).toBe(20);
        process.env.MERGE_QUEUE_RETRY_BASE_SECONDS = '99999';
        expect(MergeQueueModule.retryDelaySeconds(2)).toBe(3600);
        process.env.MERGE_QUEUE_RETRY_BASE_SECONDS = 'abc';
        expect(MergeQueueModule.retryDelaySeconds(1)).toBe(60);
      } finally {
        delete process.env.MERGE_QUEUE_MAX_ATTEMPTS;
        delete process.env.MERGE_QUEUE_RETRY_BASE_SECONDS;
      }
    });

    it('persists the check evidence a blocked merge reports', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings({ merge_checks_required: ['build'] }),
        updated: entryRow({ status: 'failed', error_code: 'CONFLICT' }),
      });
      service.mergeability.check.mockResolvedValue(review());
      const blocked = new ConflictError('Required checks are not green (failure)');
      blocked.details = {
        reason: 'check_failed',
        state: 'failure',
        checks: [{ name: 'build', state: 'failure' }],
        missing: [],
      };
      service.merge.merge.mockRejectedValue(blocked);

      const result = await service.processNext(1);

      expect(result.error).toBe(blocked);
      const failedCall = pool.query.mock.calls.find(
        ([sql]) => String(sql).includes("SET status = 'failed'"));
      expect(failedCall[1][1]).toBe('CONFLICT');
      expect(JSON.parse(failedCall[1][3])).toMatchObject({
        checks: [{ name: 'build', state: 'failure' }],
      });
      expect(failedCall[1][4]).toBe(false);
    });

    it('does not mark a confirmed merge failed when recording it fails', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({ projectSettings: settings({ merge_require_checks: false }) });
      service.mergeability.check.mockResolvedValue(review());
      service.merge.merge.mockResolvedValue({
        merged: true,
        mergeCommitSha: OTHER,
        checks: { required: false, state: 'skipped', names: [] },
      });
      service.markMerged = jest.fn().mockRejectedValue(new Error('db down'));

      const result = await service.processNext(1);

      expect(result.merged).toBe(true);
      expect(result.merge.mergeCommitSha).toBe(OTHER);
      expect(result.error).toMatchObject({ code: 'MERGE_FAILED' });
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'failed'"),
        expect.anything()
      );
    });

    it('passes an already-merged review to MergeService for reconciliation', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings({ merge_require_checks: false }),
        updated: entryRow({
          status: 'merged',
          merge_commit_sha: OTHER,
          merged_at: '2026-12-01T10:05:00Z',
        }),
      });
      service.mergeability.check.mockResolvedValue(
        review({ state: 'merged', merged: true }));
      service.merge.merge.mockResolvedValue({
        merged: true,
        alreadyMerged: true,
        mergeCommitSha: OTHER,
        checks: { required: false, state: 'skipped', checks: [] },
      });

      const result = await service.processNext(1);

      // A review merged outside the gate is not "blocked": MergeService owns
      // the approved-head guard and the ticket reconciliation.
      expect(service.merge.merge).toHaveBeenCalledWith(
        1, 42, expect.objectContaining({
          expectedHeadSha: HEAD,
          provider: 'github',
        }));
      expect(result.error).toBeUndefined();
      expect(result.merge).toMatchObject({ merged: true, alreadyMerged: true });
    });

    it('FR4 passes a moved-head already-merged review to MergeService and persists external_merge', async () => {
      const service = fakeService();
      mockClaim({ next: entryRow(), claimed: entryRow({ status: 'merging' }) });
      mockPool({
        projectSettings: settings({ merge_require_checks: false }),
        updated: entryRow({
          status: 'merged',
          external_merge: true,
          merge_commit_sha: OTHER,
          merged_at: '2026-12-01T10:05:00Z',
        }),
      });
      service.mergeability.check.mockResolvedValue(
        review({ state: 'merged', merged: true, headSha: OTHER })
      );
      service.merge.merge.mockResolvedValue({
        merged: true,
        alreadyMerged: true,
        externalMerge: true,
        mergeCommitSha: OTHER,
        checks: { required: false, state: 'skipped', checks: [] },
      });

      const result = await service.processNext(1);

      expect(service.merge.merge).toHaveBeenCalledWith(
        1, 42, expect.objectContaining({
          expectedHeadSha: HEAD,
          provider: 'github',
        }));
      expect(result.processed).toBe(true);
      expect(result.entry.externalMerge).toBe(true);
      const mergedCall = pool.query.mock.calls.find(
        ([sql]) => String(sql).includes("SET status = 'merged'"));
      expect(mergedCall[1][4]).toBe(true);
    });
  });

  describe('failure evidence (fg-36c review)', () => {
    it('keeps the retryable flag on a blocked entry', () => {
      const service = fakeService();
      const error = service.errorFor({
        errorCode: 'MERGE_BLOCKED',
        error: 'The review is unknown and cannot be merged',
        retryable: true,
        checks: null,
      });

      expect(error).toMatchObject({
        code: 'MERGE_BLOCKED',
        details: { retryable: true },
      });
    });

    it('keeps the current row when a failed update loses the merge lease', async () => {
      const service = fakeService();
      pool.query.mockImplementation(async (sql) => {
        if (sql.includes("SET status = 'failed'")) return { rows: [] };
        if (sql.includes('SELECT * FROM merge_queue')) {
          return { rows: [entryRow({ status: 'merged' })] };
        }
        throw new Error(`unexpected SQL: ${sql}`);
      });

      const row = await service.markFailed('queue-1', 'MERGE_BLOCKED', 'x');

      expect(row.status).toBe('merged');
      expect(service.metrics.recordQueueOutcome).not.toHaveBeenCalled();
    });

    it('rehydrates retryable and check evidence for a failed entry', () => {
      const service = fakeService();
      const error = service.errorFor({
        errorCode: 'MERGE_FAILED',
        error: 'socket hang up',
        retryable: true,
        checks: { failing: ['build'] },
      });

      expect(error).toMatchObject({
        code: 'MERGE_FAILED',
        details: { retryable: true, checks: { failing: ['build'] } },
      });
    });
  });

  describe('request', () => {
    it('returns a queued entry when another merge is active', async () => {
      const service = fakeService();
      service.mergeability.check.mockResolvedValue(review());
      mockPool({ active: entryRow() });
      mockClaim({ busy: { id: 'other' } });

      const result = await service.request(1, 42);

      expect(result.queued).toBe(true);
      expect(result.entry.status).toBe('queued');
    });

    it('FR1 propagates superseded from a processed merge', async () => {
      const service = fakeService();
      const superseded = {
        id: 'superseded-1',
        status: 'cancelled',
        headSha: HEAD,
      };
      service.reconcileStale = jest.fn().mockResolvedValue({});
      service.enqueue = jest.fn().mockResolvedValue({
        entry: entryRow({ head_sha: OTHER }),
        created: true,
        superseded,
      });
      service.processNext = jest.fn().mockResolvedValue({
        processed: true,
        merged: true,
        entry: entryRow({ id: entryRow().id, head_sha: OTHER, status: 'merged' }),
      });

      const result = await service.request(1, 42);

      expect(result).toMatchObject({
        queued: false,
        superseded,
      });
      expect(result.entry.status).toBe('merged');
    });

    it('FR1 propagates superseded when the new entry stays queued', async () => {
      const service = fakeService();
      const superseded = {
        id: 'superseded-1',
        status: 'cancelled',
        headSha: HEAD,
      };
      service.reconcileStale = jest.fn().mockResolvedValue({});
      service.enqueue = jest.fn().mockResolvedValue({
        entry: entryRow({ head_sha: OTHER }),
        created: true,
        superseded,
      });
      service.processNext = jest.fn().mockResolvedValue({
        processed: false,
        reason: 'busy',
      });
      service.get = jest.fn().mockResolvedValue({
        status: 'queued',
        headSha: OTHER,
      });

      const result = await service.request(1, 42);

      expect(result).toMatchObject({
        queued: true,
        superseded,
      });
      expect(result.entry.status).toBe('queued');
    });
  });
});
