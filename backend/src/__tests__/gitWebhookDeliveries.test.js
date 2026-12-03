jest.mock('../db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../utils/crypto', () => ({
  decrypt: jest.fn(value => String(value).replace(/^enc:/, '')),
  encrypt: jest.fn(value => `enc:${value}`),
}));
jest.mock('../utils/logger', () => ({
  warn: jest.fn(), info: jest.fn(), error: jest.fn(),
}));
jest.mock('../services/FixDispatchService', () => ({ assertCanCreate: jest.fn() }));
jest.mock('../services/FixRequestService', () => ({ createOrEnsureWithClient: jest.fn() }));
jest.mock('../services/NotificationService', () => ({ createForGitEvent: jest.fn() }));

const { pool } = require('../db');
const { GitWebhookService } = require('../services/GitWebhookService');

const RECEIVED = '2026-12-02T10:00:01.120Z';
const EVENT_AT = '2026-12-02T10:00:00.000Z';

function deliveryRow(overrides = {}) {
  return {
    id: '12',
    delivery_id: 'delivery-2',
    event: 'pull_request',
    action: 'opened',
    outcome: 'applied',
    ticket_id: '42',
    review_number: null,
    error_code: null,
    event_at: new Date(EVENT_AT),
    received_at: new Date(RECEIVED),
    processed_at: new Date('2026-12-02T10:00:01.240Z'),
    ...overrides,
  };
}

let service;

beforeEach(() => {
  jest.clearAllMocks();
  service = new GitWebhookService();
  pool.query.mockResolvedValue({ rows: [] });
});

describe('fg-65 webhook delivery audit', () => {
  it('FR1: lists the active repository deliveries newest first with string ids', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({
        rows: [
          deliveryRow(),
          deliveryRow({
            id: '11',
            delivery_id: 'delivery-1',
            event: 'pull_request_review',
            action: 'submitted',
            outcome: 'ignored',
            ticket_id: null,
            review_number: 7,
            error_code: 'fix_loop_off',
            event_at: null,
            processed_at: null,
          }),
        ],
      });

    const result = await service.listDeliveries('1', 'forgejo');

    expect(result).toEqual({
      provider: 'forgejo',
      hasMore: false,
      deliveries: [
        {
          id: '12',
          deliveryId: 'delivery-2',
          event: 'pull_request',
          action: 'opened',
          outcome: 'applied',
          ticketId: '42',
          reviewNumber: null,
          errorCode: null,
          eventAt: new Date(EVENT_AT),
          receivedAt: new Date(RECEIVED),
          processedAt: new Date('2026-12-02T10:00:01.240Z'),
        },
        {
          id: '11',
          deliveryId: 'delivery-1',
          event: 'pull_request_review',
          action: 'submitted',
          outcome: 'ignored',
          ticketId: null,
          reviewNumber: 7,
          errorCode: 'fix_loop_off',
          eventAt: null,
          receivedAt: new Date(RECEIVED),
          processedAt: null,
        },
      ],
    });

    const [repoSql, repoParams] = pool.query.mock.calls[0];
    expect(repoSql).toContain('FROM project_repos');
    expect(repoSql).toContain('is_active = TRUE');
    expect(repoParams).toEqual(['1', 'forgejo']);
  });

  it('NFR1/NFR3: selects audit fields only and reads limit + 1 newest rows', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [] });

    await service.listDeliveries('1', 'github', { limit: 5 });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toContain('ORDER BY id DESC');
    expect(sql).toContain('project_id = $1 AND repo_id = $2');
    expect(sql).not.toContain('payload_sha256');
    expect(params).toEqual(['1', '9', 6]);
  });

  it('NFR1: the mapped row carries exactly the audit fields', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [deliveryRow()] });

    const result = await service.listDeliveries('1', 'forgejo');

    expect(Object.keys(result.deliveries[0]).sort()).toEqual([
      'action', 'deliveryId', 'errorCode', 'event', 'eventAt', 'id',
      'outcome', 'processedAt', 'receivedAt', 'reviewNumber', 'ticketId',
    ]);
    expect(result.deliveries[0]).not.toHaveProperty('payloadSha256');
    expect(result.deliveries[0]).not.toHaveProperty('payload_sha256');
  });

  it('FR2: caps the page size and reports hasMore from the extra row', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({
        rows: [
          deliveryRow({ id: '13' }),
          deliveryRow({ id: '12' }),
          deliveryRow({ id: '11' }),
        ],
      });

    const result = await service.listDeliveries('1', 'forgejo', { limit: 2 });

    const [, params] = pool.query.mock.calls[1];
    expect(params).toEqual(['1', '9', 3]);
    expect(result.deliveries.map(row => row.id)).toEqual(['13', '12']);
    expect(result.hasMore).toBe(true);
  });

  it('FR2: passes an exclusive before cursor and keeps the probe limit', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [deliveryRow({ id: '10' })] });

    const result = await service.listDeliveries('1', 'forgejo', { limit: 20, before: '11' });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toContain('id < $3::bigint');
    expect(params).toEqual(['1', '9', '11', 21]);
    expect(result.deliveries.map(row => row.id)).toEqual(['10']);
    expect(result.hasMore).toBe(false);
  });

  it('FR2: caps a defensive over-limit at 100 and rejects a malformed cursor', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [] });

    await service.listDeliveries('1', 'forgejo', { limit: 500 });
    expect(pool.query.mock.calls[1][1]).toEqual(['1', '9', 101]);
    expect(pool.query.mock.calls[1][0]).not.toContain('id <');

    await expect(service.listDeliveries('1', 'forgejo', { before: 'abc' }))
      .rejects.toMatchObject({ statusCode: 400, message: 'before must be a positive delivery id' });
    await expect(service.listDeliveries('1', 'forgejo', { before: '0' }))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it('FR2: accepts the maximum bigint cursor and rejects an out-of-range one', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [] });

    await service.listDeliveries('1', 'forgejo', { before: '9223372036854775807' });
    expect(pool.query.mock.calls[1][1]).toEqual(['1', '9', '9223372036854775807', 21]);

    for (const before of ['9223372036854775808', '9999999999999999999']) {
      await expect(service.listDeliveries('1', 'forgejo', { before }))
        .rejects.toMatchObject({
          statusCode: 400,
          message: 'before must be a positive delivery id',
        });
    }
  });

  it('FR3: rejects an unsupported provider before reading the repository', async () => {
    await expect(service.listDeliveries('1', 'local'))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(service.listDeliveries('1', 'unknown'))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('FR3: reports a missing active repository as 404', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });

    await expect(service.listDeliveries('1', 'forgejo'))
      .rejects.toMatchObject({
        statusCode: 404,
        message: 'No active forgejo repository connected to this project',
      });
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  it('FR3: normalizes a case-insensitive provider before the query', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await service.listDeliveries('1', 'Forgejo');

    expect(result.provider).toBe('forgejo');
    expect(pool.query.mock.calls[0][1]).toEqual(['1', 'forgejo']);
  });
});

describe('fg-70 webhook delivery filters', () => {
  it('FR1: ANDs outcome, event and ticket filters as bind parameters', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [deliveryRow({ outcome: 'ignored' })] });

    const result = await service.listDeliveries('1', 'forgejo', {
      outcome: 'ignored',
      event: 'pull_request_review',
      ticketId: '42',
    });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toContain('project_id = $1 AND repo_id = $2');
    expect(sql).toContain('outcome = $3');
    expect(sql).toContain('event = $4');
    expect(sql).toContain('ticket_id = $5::bigint');
    expect(params).toEqual(['1', '9', 'ignored', 'pull_request_review', '42', 21]);
    expect(result.deliveries[0].outcome).toBe('ignored');
  });

  it('FR1: keeps each filter independent and orders the cursor after them', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [] });

    await service.listDeliveries('1', 'forgejo', { outcome: 'failed', before: '11' });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toContain('outcome = $3');
    expect(sql).not.toContain('event =');
    expect(sql).not.toContain('ticket_id =');
    expect(sql).toContain('id < $4::bigint');
    expect(params).toEqual(['1', '9', 'failed', '11', 21]);
  });

  it('NFR2: filter values stay bound and never enter the SQL text', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [] });

    const hostile = "pull_request' OR 1=1 --";
    await service.listDeliveries('1', 'forgejo', { event: hostile });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).not.toContain('OR 1=1');
    expect(sql).toContain('event = $3');
    expect(params).toEqual(['1', '9', hostile, 21]);
  });

  it('NFR1: filtered reads still select audit fields only', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [deliveryRow()] });

    await service.listDeliveries('1', 'forgejo', { outcome: 'applied' });

    const [sql] = pool.query.mock.calls[1];
    expect(sql).not.toContain('payload_sha256');
    expect(sql).not.toContain('payload_body');
  });

  it('FR1: empty filters add no predicate', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: '9' }] })
      .mockResolvedValueOnce({ rows: [] });

    await service.listDeliveries('1', 'forgejo', { outcome: null, event: '', ticketId: null });

    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).not.toContain('outcome =');
    expect(sql).not.toContain('event =');
    expect(sql).not.toContain('ticket_id =');
    expect(params).toEqual(['1', '9', 21]);
  });
});
