const { MergeQueueService } = require('../services/MergeQueueService');

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const PROJECT_ID = 28;
const TICKET_ID = 28;
const ENTRY_ID = '11111111-1111-4111-8111-111111111111';

function entry(overrides = {}) {
  return {
    id: ENTRY_ID,
    project_id: PROJECT_ID,
    ticket_id: TICKET_ID,
    pr_number: 28,
    head_sha: HEAD,
    base_sha: BASE,
    provider: 'github',
    method: 'squash',
    priority: 0,
    status: 'queued',
    attempts: 0,
    requested_by: 7,
    ...overrides,
  };
}

function setup({ config = {}, mergeOverrides = {} } = {}) {
  const pool = { query: jest.fn() };
  const merge = {
    resolveMethod: jest.fn(method => method || 'squash'),
    inspect: jest.fn().mockResolvedValue({
      ticket: { id: TICKET_ID, project_id: PROJECT_ID },
      review: { number: 28, baseSha: BASE, provider: 'github' },
      headSha: HEAD,
    }),
    merge: jest.fn().mockResolvedValue({ mergeCommitSha: MERGED }),
    ...mergeOverrides,
  };
  const log = { warn: jest.fn() };
  const service = new MergeQueueService({
    pool,
    merge,
    config: {
      MERGE_QUEUE_ENABLED: 'false',
      ...config,
    },
    log,
  });
  return { service, pool, merge, log };
}

describe('MergeQueueService (fg-36c2)', () => {
  it('parses the queue configuration with safe bounds', () => {
    const { service } = setup({
      config: {
        MERGE_QUEUE_ENABLED: 'true',
        MERGE_QUEUE_INTERVAL_SECONDS: '5',
        MERGE_QUEUE_RETRY_SECONDS: '10',
        MERGE_QUEUE_MAX_ATTEMPTS: '2',
        MERGE_QUEUE_STALE_SECONDS: '120',
      },
    });

    expect(service.enabled()).toBe(true);
    expect(service.intervalMs()).toBe(5000);
    expect(service.retrySeconds()).toBe(10);
    expect(service.maxAttempts()).toBe(2);
    expect(service.staleSeconds()).toBe(120);
  });

  it('defaults the queue to disabled', () => {
    const { service } = setup();
    expect(service.enabled()).toBe(false);
    expect(service.intervalMs()).toBe(30000);
    expect(service.maxAttempts()).toBe(10);
  });

  it('treats a zero interval as a disabled queue', () => {
    const { service } = setup({
      config: {
        MERGE_QUEUE_ENABLED: 'true',
        MERGE_QUEUE_INTERVAL_SECONDS: '0',
      },
    });
    expect(service.enabled()).toBe(false);
  });

  it('enqueues a preflighted entry with the pinned head', async () => {
    const { service, pool, merge } = setup();
    pool.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [entry()] });

    const result = await service.enqueue(PROJECT_ID, TICKET_ID, {
      method: 'rebase',
      expectedHeadSha: HEAD,
      provider: 'github',
      actorId: '7',
      priority: 3,
    });

    expect(merge.inspect).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, {
      provider: 'github',
      expectedHeadSha: HEAD,
    });
    expect(result).toMatchObject({ created: true, entry: expect.objectContaining({ id: ENTRY_ID }) });
    const insert = pool.query.mock.calls.find(([sql]) => /INSERT INTO merge_queue/.test(sql));
    expect(insert[1]).toEqual([
      PROJECT_ID, TICKET_ID, 28, HEAD, BASE, 'github', 'rebase', 3, 7,
    ]);
  });

  it('returns the existing active entry for a repeated enqueue', async () => {
    const { service, pool } = setup();
    pool.query.mockResolvedValueOnce({ rows: [entry()] });

    const result = await service.enqueue(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({ created: false, entry: expect.objectContaining({ id: ENTRY_ID }) });
    expect(pool.query.mock.calls.some(([sql]) => /INSERT INTO merge_queue/.test(sql))).toBe(false);
  });

  it('supersedes a queued entry when the approved head moved', async () => {
    const { service, pool } = setup();
    const old = entry({ head_sha: 'd'.repeat(40) });
    pool.query
      .mockResolvedValueOnce({ rows: [old] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rows: [entry()] });

    const result = await service.enqueue(PROJECT_ID, TICKET_ID);

    expect(result.created).toBe(true);
    const supersede = pool.query.mock.calls[1];
    expect(supersede[0]).toContain("status = 'failed'");
    expect(supersede[0]).toContain('superseded by a newer approval');
    expect(supersede[1]).toEqual([old.id]);
    expect(pool.query.mock.calls[2][0]).toContain('INSERT INTO merge_queue');
  });

  it('claims the highest-priority due entry and merges it', async () => {
    const { service, pool, merge } = setup();
    const claimed = entry({ priority: 5 });
    pool.query
      .mockResolvedValueOnce({ rowCount: 0 }) // reap
      .mockResolvedValueOnce({ rows: [claimed] }) // claim
      .mockResolvedValueOnce({ rowCount: 1 }); // merged update

    const result = await service.processNext();

    expect(result.processed).toBe(true);
    expect(merge.merge).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, {
      method: 'squash',
      expectedHeadSha: HEAD,
      provider: 'github',
      actorId: '7',
      queueEntryId: ENTRY_ID,
    });
    const claimSql = pool.query.mock.calls[1][0];
    expect(claimSql).toContain('priority DESC');
    expect(claimSql).toContain('FOR UPDATE SKIP LOCKED');
    const update = pool.query.mock.calls[2];
    expect(update[0]).toContain("status = 'merged'");
    expect(update[1]).toEqual([ENTRY_ID, MERGED]);
  });

  it('requeues a failed attempt with the error and backoff', async () => {
    const { service, pool, merge } = setup({ config: { MERGE_QUEUE_MAX_ATTEMPTS: '3' } });
    pool.query
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rows: [entry({ attempts: 0 })] })
      .mockResolvedValueOnce({ rowCount: 1 });
    merge.merge.mockRejectedValueOnce(new Error('checks are pending'));

    const result = await service.processNext();

    expect(result.processed).toBe(true);
    expect(result.error).toBeTruthy();
    const update = pool.query.mock.calls[2];
    expect(update[0]).toContain('next_attempt_at = NOW()');
    expect(update[1].slice(0, 4)).toEqual([ENTRY_ID, 'queued', 1, 'checks are pending']);
  });

  it('marks the entry failed at the attempt limit', async () => {
    const { service, pool, merge } = setup({ config: { MERGE_QUEUE_MAX_ATTEMPTS: '2' } });
    pool.query
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rows: [entry({ attempts: 1 })] })
      .mockResolvedValueOnce({ rowCount: 1 });
    merge.merge.mockRejectedValueOnce(new Error('head moved'));

    await service.processNext();

    const update = pool.query.mock.calls[2];
    expect(update[1].slice(0, 3)).toEqual([ENTRY_ID, 'failed', 2]);
  });

  it('returns no work when the queue is empty', async () => {
    const { service, pool, merge } = setup();
    pool.query
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rows: [] });

    const result = await service.processNext();

    expect(result).toEqual({ processed: false, entry: null });
    expect(merge.merge).not.toHaveBeenCalled();
  });

  it('reclaims a stale merging claim before selecting work', async () => {
    const { service, pool } = setup({ config: { MERGE_QUEUE_STALE_SECONDS: '90' } });
    pool.query
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rows: [] });

    await service.processNext();

    const reap = pool.query.mock.calls[0];
    expect(reap[0]).toContain("status = 'merging'");
    expect(reap[0]).toContain('started_at IS NOT NULL');
    expect(reap[1]).toEqual([90]);
  });

  it('returns the latest queue entry for a ticket', async () => {
    const { service, pool } = setup();
    pool.query.mockResolvedValueOnce({ rows: [entry({ status: 'merged' })] });

    const result = await service.latest(TICKET_ID);

    expect(result).toMatchObject({ id: ENTRY_ID, status: 'merged' });
    expect(pool.query.mock.calls[0][1]).toEqual([TICKET_ID]);
  });

  it('returns null when a ticket was never queued', async () => {
    const { service, pool } = setup();
    pool.query.mockResolvedValueOnce({ rows: [] });

    await expect(service.latest(TICKET_ID)).resolves.toBeNull();
  });
});
