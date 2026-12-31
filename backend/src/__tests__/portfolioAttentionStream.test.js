const { EventEmitter } = require('events');
const streamService = require('../services/PortfolioAttentionStreamService');
const { RateLimitError, ValidationError } = require('../errors/HttpError');

const OWNER = { userId: 7, role: 'member' };
const OTHER = { userId: 8, role: 'member' };

class FakeRequest extends EventEmitter {}

function makeRes() {
  const res = new EventEmitter();
  res.statusCode = 0;
  res.headers = {};
  res.writes = [];
  res.writableEnded = false;
  res.destroyed = false;
  res.writableLength = 0;
  res.status = jest.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.setHeader = jest.fn((name, value) => {
    res.headers[name.toLowerCase()] = value;
  });
  res.flushHeaders = jest.fn();
  res.write = jest.fn((chunk) => {
    res.writes.push(String(chunk));
    return true;
  });
  res.end = jest.fn(() => {
    if (res.writableEnded) return;
    res.writableEnded = true;
    res.emit('close');
  });
  return res;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function streamItem(overrides = {}) {
  return {
    id: 'approval:10',
    type: 'approval_pending',
    projectId: 1,
    projectName: 'Alpha',
    ticketId: 42,
    approvalId: 10,
    severity: 'high',
    title: 'Approval requested',
    summary: 'Alpha · Ticket #42',
    createdAt: '2026-12-10T10:00:00.000Z',
    link: '/projects/1/tickets/42',
    action: { type: 'approval', actions: ['approve', 'reject'] },
    state: 'unread',
    stateUpdatedAt: null,
    ...overrides,
  };
}

function eventFrames(writes, name) {
  return writes
    .filter(chunk => chunk.includes(`event: ${name}\n`))
    .map((chunk) => {
      const dataLine = chunk.split('\n').find(line => line.startsWith('data: '));
      return JSON.parse(dataLine.slice('data: '.length));
    });
}

describe('PortfolioAttentionStreamService fg-181 D1', () => {
  beforeEach(() => {
    streamService.resetForTests();
  });

  afterEach(() => {
    streamService.resetForTests();
    jest.useRealTimers();
  });

  test('FR1 emits an authenticated SSE snapshot with headers and sanitized items', () => {
    const req = new FakeRequest();
    const res = makeRes();
    const handle = streamService.subscribe({
      user: OWNER,
      req,
      res,
      initialItems: [
        streamItem({ apiToken: 'ghp_SENTINELSECRET', password: 'hidden' }),
      ],
      options: { heartbeatMs: 5000, pollIntervalMs: 5000 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-cache, no-transform');
    expect(res.headers['x-accel-buffering']).toBe('no');
    expect(res.flushHeaders).toHaveBeenCalled();

    const writes = res.writes.join('');
    expect(writes).toContain('retry: 5000\n\n');
    expect(writes).toContain('event: snapshot\n');
    const [snapshot] = eventFrames(res.writes, 'snapshot');
    expect(snapshot.items).toEqual([streamItem()]);
    expect(writes).not.toContain('SENTINELSECRET');
    expect(streamService.activeCount()).toBe(1);
    expect(streamService.userCount(7)).toBe(1);

    handle.close();
    expect(streamService.activeCount()).toBe(0);
    expect(res.writableEnded).toBe(true);
  });

  test('FR1 heartbeat comments keep the connection alive without leaking data', async () => {
    const req = new FakeRequest();
    const res = makeRes();
    const handle = streamService.subscribe({
      user: OWNER,
      req,
      res,
      initialItems: [streamItem()],
      options: { heartbeatMs: 10, pollIntervalMs: 1000 },
    });
    await sleep(35);
    handle.close();
    const writes = res.writes.join('');
    expect(writes).toContain(': heartbeat\n\n');
    expect(writes).not.toContain('Authorization');
  });

  test('FR1 polls the loader and emits attention only when items change', async () => {
    const req = new FakeRequest();
    const res = makeRes();
    let calls = 0;
    const loader = jest.fn(async () => {
      calls += 1;
      if (calls === 1) return { items: [streamItem()] };
      return {
        items: [streamItem({ id: 'ticket_blocked:43', type: 'ticket_blocked', title: 'New' })],
      };
    });
    const handle = streamService.subscribe({
      user: OWNER,
      req,
      res,
      initialItems: [streamItem()],
      loader,
      filters: { projectId: 1 },
      options: { heartbeatMs: 5000, pollIntervalMs: 10 },
    });
    await sleep(55);
    handle.close();

    expect(loader).toHaveBeenCalled();
    expect(loader.mock.calls[0][0]).toEqual(OWNER);
    expect(loader.mock.calls[0][1]).toEqual({ projectId: 1 });
    const updates = eventFrames(res.writes, 'attention');
    expect(updates).toHaveLength(1);
    expect(updates[0].items[0].id).toBe('ticket_blocked:43');
  });

  test('FR1 refresh errors emit a bounded error code once and keep the stream open', async () => {
    const req = new FakeRequest();
    const res = makeRes();
    const loader = jest.fn()
      .mockRejectedValue(new Error('ghp_SENTINELSECRET failed'))
      .mockRejectedValue(new Error('ghp_SENTINELSECRET failed'));
    const handle = streamService.subscribe({
      user: OWNER,
      req,
      res,
      initialItems: [streamItem()],
      loader,
      options: { heartbeatMs: 5000, pollIntervalMs: 10 },
    });
    await sleep(45);
    expect(streamService.activeCount()).toBe(1);

    loader.mockResolvedValue({
      items: [streamItem({ id: 'ticket_blocked:43', type: 'ticket_blocked' })],
    });
    await sleep(35);
    handle.close();

    const errors = eventFrames(res.writes, 'stream_error');
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors[0]).toEqual({ code: 'ATTENTION_REFRESH_FAILED' });
    const writes = res.writes.join('');
    expect(writes).not.toContain('SENTINELSECRET');
    expect(eventFrames(res.writes, 'attention')).toHaveLength(1);
  });

  test('FR2 cleans up listeners and timers on client disconnect', async () => {
    const req = new FakeRequest();
    const res = makeRes();
    const loader = jest.fn().mockResolvedValue({ items: [streamItem()] });
    streamService.subscribe({
      user: OWNER,
      req,
      res,
      initialItems: [streamItem()],
      loader,
      options: { heartbeatMs: 10, pollIntervalMs: 10 },
    });
    expect(streamService.activeCount()).toBe(1);
    const before = res.writes.length;

    req.emit('close');
    expect(streamService.activeCount()).toBe(0);
    expect(streamService.userCount(7)).toBe(0);
    expect(req.listenerCount('close')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);

    await sleep(35);
    expect(res.writes.length).toBe(before);
    expect(loader).not.toHaveBeenCalled();
  });

  test('FR2 cleans up when the response closes or errors', () => {
    const req1 = new FakeRequest();
    const res1 = makeRes();
    streamService.subscribe({
      user: OWNER, req: req1, res: res1, initialItems: [],
      options: { heartbeatMs: 5000, pollIntervalMs: 5000 },
    });
    res1.emit('close');
    expect(streamService.activeCount()).toBe(0);

    const req2 = new FakeRequest();
    const res2 = makeRes();
    streamService.subscribe({
      user: OWNER, req: req2, res: res2, initialItems: [],
      options: { heartbeatMs: 5000, pollIntervalMs: 5000 },
    });
    res2.emit('error', new Error('socket'));
    expect(streamService.activeCount()).toBe(0);
  });

  test('NFR1 enforces per-user and global connection limits before writing headers', () => {
    const firstReq = new FakeRequest();
    const firstRes = makeRes();
    streamService.subscribe({
      user: OWNER,
      req: firstReq,
      res: firstRes,
      initialItems: [streamItem()],
      options: { maxPerUser: 1, maxTotal: 2, heartbeatMs: 5000, pollIntervalMs: 5000 },
    });

    const secondReq = new FakeRequest();
    const secondRes = makeRes();
    expect(() => streamService.subscribe({
      user: OWNER,
      req: secondReq,
      res: secondRes,
      initialItems: [streamItem()],
      options: { maxPerUser: 1, maxTotal: 2, heartbeatMs: 5000, pollIntervalMs: 5000 },
    })).toThrow(RateLimitError);
    expect(secondRes.write).not.toHaveBeenCalled();
    expect(secondRes.flushHeaders).not.toHaveBeenCalled();

    const otherRes = makeRes();
    streamService.subscribe({
      user: OTHER,
      req: new FakeRequest(),
      res: otherRes,
      initialItems: [],
      options: { maxPerUser: 1, maxTotal: 2, heartbeatMs: 5000, pollIntervalMs: 5000 },
    });
    expect(streamService.activeCount()).toBe(2);

    const thirdRes = makeRes();
    expect(() => streamService.subscribe({
      user: { userId: 9, role: 'member' },
      req: new FakeRequest(),
      res: thirdRes,
      initialItems: [],
      options: { maxPerUser: 1, maxTotal: 2, heartbeatMs: 5000, pollIntervalMs: 5000 },
    })).toThrow(RateLimitError);
    expect(thirdRes.write).not.toHaveBeenCalled();
  });

  test('NFR1 closes a slow or backed-up client, drains write(false), and rejects oversized events', async () => {
    const slowRes = makeRes();
    slowRes.writableLength = 4096;
    const slowHandle = streamService.subscribe({
      user: OWNER,
      req: new FakeRequest(),
      res: slowRes,
      initialItems: [streamItem()],
      options: {
        heartbeatMs: 5000,
        pollIntervalMs: 5000,
        maxBufferBytes: 64,
      },
    });
    expect(slowHandle.isClosed()).toBe(true);
    expect(slowRes.write).not.toHaveBeenCalled();
    expect(streamService.activeCount()).toBe(0);

    const falseRes = makeRes();
    falseRes.write = jest.fn((chunk) => {
      falseRes.writes.push(String(chunk));
      return false;
    });
    const falseHandle = streamService.subscribe({
      user: OWNER,
      req: new FakeRequest(),
      res: falseRes,
      initialItems: [streamItem()],
      options: { heartbeatMs: 5000, pollIntervalMs: 5000, drainTimeoutMs: 5000 },
    });
    expect(falseHandle.isClosed()).toBe(false);
    expect(falseRes.end).not.toHaveBeenCalled();
    expect(streamService.userCount(7)).toBe(1);
    falseRes.emit('drain');
    falseHandle.close();

    const bigItems = Array.from({ length: 100 }, (_, index) => (
      streamItem({ id: `approval:${index}`, summary: 'x'.repeat(900) })
    ));
    const bigRes = makeRes();
    let bigCalls = 0;
    bigRes.write = jest.fn((chunk) => {
      bigRes.writes.push(String(chunk));
      bigCalls += 1;
      // Second write is the large snapshot frame; Node returns false at its
      // 64 KiB high-water mark without the stream being dead.
      return bigCalls !== 2;
    });
    const bigHandle = streamService.subscribe({
      user: OWNER,
      req: new FakeRequest(),
      res: bigRes,
      initialItems: bigItems,
      options: { heartbeatMs: 5000, pollIntervalMs: 5000, drainTimeoutMs: 5000 },
    });
    const snapshotBytes = Buffer.byteLength(
      bigRes.writes.find((chunk) => chunk.includes('event: snapshot\n')) || '', 'utf8');
    expect(snapshotBytes).toBeGreaterThan(65536);
    expect(snapshotBytes).toBeLessThanOrEqual(262144);
    expect(bigHandle.isClosed()).toBe(false);
    expect(streamService.userCount(7)).toBe(1);
    bigRes.emit('drain');
    bigHandle.close();

    const stuckRes = makeRes();
    stuckRes.write = jest.fn(() => false);
    streamService.subscribe({
      user: OWNER,
      req: new FakeRequest(),
      res: stuckRes,
      initialItems: [streamItem()],
      options: { heartbeatMs: 5000, pollIntervalMs: 5000, drainTimeoutMs: 20 },
    });
    await sleep(40);
    expect(streamService.userCount(7)).toBe(0);
    expect(stuckRes.end).toHaveBeenCalled();

    const oversizedRes = makeRes();
    streamService.subscribe({
      user: OWNER,
      req: new FakeRequest(),
      res: oversizedRes,
      initialItems: [streamItem({ summary: 'x'.repeat(5000) })],
      options: { heartbeatMs: 5000, pollIntervalMs: 5000, maxEventBytes: 1024 },
    });
    expect(oversizedRes.writes.join('')).not.toContain('x'.repeat(2000));
    expect(streamService.userCount(7)).toBe(0);
  });

  test('NFR1 rejects agent/non-human users and missing responses', () => {
    expect(() => streamService.subscribe({
      user: { agent: true, userId: 7 },
      req: new FakeRequest(),
      res: makeRes(),
      initialItems: [],
    })).toThrow(ValidationError);
    expect(() => streamService.subscribe({
      user: { userId: 'agent-1' },
      req: new FakeRequest(),
      res: makeRes(),
      initialItems: [],
    })).toThrow(ValidationError);
    expect(() => streamService.subscribe({
      user: OWNER,
      req: new FakeRequest(),
      res: null,
      initialItems: [],
    })).toThrow(ValidationError);
  });

  test('NFR2 clamps stream configuration bounds', () => {
    const config = streamService.parseEnvConfig({
      PORTFOLIO_STREAM_MAX_PER_USER: '999',
      PORTFOLIO_STREAM_MAX_TOTAL: '0',
      PORTFOLIO_STREAM_POLL_MS: '5',
      PORTFOLIO_STREAM_HEARTBEAT_MS: '999999',
      PORTFOLIO_STREAM_MAX_BUFFER_BYTES: '1',
      PORTFOLIO_STREAM_MAX_EVENT_BYTES: '999999999',
      PORTFOLIO_STREAM_RETRY_MS: '1',
    });
    expect(config).toEqual({
      maxPerUser: 20,
      maxTotal: 1,
      pollIntervalMs: 1000,
      heartbeatMs: 120000,
      maxBufferBytes: 1024,
      maxEventBytes: 2097152,
      retryMs: 500,
    });
  });
});
