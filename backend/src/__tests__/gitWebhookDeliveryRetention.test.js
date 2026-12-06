jest.mock('../db', () => ({ pool: { query: jest.fn() } }));

const { pool } = require('../db');
const ServiceModule = require('../services/GitWebhookDeliveryRetentionService');
const Metrics = require('../services/GitWebhookDeliveryMetrics');
const logger = require('../utils/logger');

const service = new ServiceModule.GitWebhookDeliveryRetentionService();
const NOW = new Date('2026-12-02T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function inventory(overrides = {}) {
  return {
    rows: [{
      received: 0,
      applied: 0,
      ignored: 0,
      failed: 0,
      oldest: null,
      ...overrides,
    }],
  };
}

async function counterTotal(counter) {
  const snapshot = await counter.get();
  return (snapshot.values || []).reduce((sum, value) => sum + value.value, 0);
}

async function gaugeMap(gauge) {
  const snapshot = await gauge.get();
  return Object.fromEntries(
    (snapshot.values || []).map((value) => [value.labels.outcome, value.value])
  );
}

async function gaugeValue(gauge) {
  const snapshot = await gauge.get();
  const first = (snapshot.values || [])[0];
  return first ? first.value : 0;
}

async function reasonGauge(gauge) {
  const snapshot = await gauge.get();
  return Object.fromEntries(
    (snapshot.values || []).map((value) => [value.labels.reason, value.value])
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
  pool.query.mockReset();
  for (const counter of Object.values(Metrics.counters)) counter.reset();
  for (const gauge of Object.values(Metrics.gauges)) gauge.reset();
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD;
});

afterEach(() => {
  jest.useRealTimers();
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES;
  delete process.env.GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD;
});

describe('GitWebhookDeliveryRetentionService (fg-66)', () => {
  it('FR1: defaults to a 90-day window and deletes only older rows', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce(inventory({
        applied: 2,
        oldest: new Date('2026-11-01T00:00:00.000Z'),
      }));

    const result = await service.purgeExpired({ now: NOW });

    expect(result.disabled).toBe(false);
    expect(result.retentionDays).toBe(90);
    expect(result.deleted).toBe(2);
    const [deleteSql, params] = pool.query.mock.calls[0];
    expect(deleteSql).toContain('received_at < $1');
    expect(deleteSql).toContain('ORDER BY received_at, id');
    expect(params).toEqual([new Date(NOW.getTime() - 90 * DAY_MS), 1000]);
    expect(await counterTotal(Metrics.counters.purged)).toBe(2);
  });

  it('FR1: honors the env window and 0 disables deletion but refreshes metrics', async () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '30';
    pool.query
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce(inventory({ applied: 1 }));
    await service.purgeExpired({ now: NOW });
    expect(pool.query.mock.calls[0][1][0]).toEqual(new Date(NOW.getTime() - 30 * DAY_MS));
    expect(await counterTotal(Metrics.counters.purged)).toBe(1);

    pool.query.mockReset();
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '0';
    pool.query.mockResolvedValueOnce(inventory({ applied: 1 }));
    const disabled = await service.purgeExpired({ now: NOW });

    expect(disabled).toMatchObject({
      disabled: true,
      retentionDays: 0,
      cutoff: null,
      deleted: 0,
      batches: 0,
    });
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect((await gaugeMap(Metrics.gauges.rows)).applied).toBe(1);
  });

  it('FR1: falls back to 90 days for a negative window', async () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '-5';
    pool.query
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce(inventory());

    const result = await service.purgeExpired({ now: NOW });

    expect(result.retentionDays).toBe(90);
  });

  it('FR2: deletes in batches until a partial batch', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 1000 })
      .mockResolvedValueOnce({ rowCount: 3 })
      .mockResolvedValueOnce(inventory({ applied: 3 }));

    const result = await service.purgeExpired({
      now: NOW,
      batchSize: 1000,
      maxBatches: 20,
    });

    expect(result).toMatchObject({ deleted: 1003, batches: 2, capped: false });
    expect(pool.query).toHaveBeenCalledTimes(3);
    expect(pool.query.mock.calls[1][1]).toEqual([
      new Date(NOW.getTime() - 90 * DAY_MS),
      1000,
    ]);
    expect(await counterTotal(Metrics.counters.purged)).toBe(1003);
  });

  it('FR2/NFR3: stops at the batch cap and reports the remainder', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 1000 })
      .mockResolvedValueOnce({ rowCount: 1000 })
      .mockResolvedValueOnce(inventory({ applied: 1 }));

    const result = await service.purgeExpired({
      now: NOW,
      batchSize: 1000,
      maxBatches: 2,
    });

    expect(result).toMatchObject({ deleted: 2000, batches: 2, capped: true });
    expect(pool.query).toHaveBeenCalledTimes(3);
  });

  it('FR3: sets all outcome gauges, oldest, success and purged', async () => {
    const oldest = new Date('2026-10-01T00:00:00.000Z');
    pool.query
      .mockResolvedValueOnce({ rowCount: 4 })
      .mockResolvedValueOnce(inventory({
        received: 1,
        applied: 2,
        ignored: 3,
        failed: 4,
        oldest,
      }));

    await service.purgeExpired({ now: NOW });

    expect(await gaugeMap(Metrics.gauges.rows)).toEqual({
      received: 1,
      applied: 2,
      ignored: 3,
      failed: 4,
    });
    expect(await gaugeValue(Metrics.gauges.oldest))
      .toBe(Math.floor(oldest.getTime() / 1000));
    expect(await gaugeValue(Metrics.gauges.lastSuccess))
      .toBe(Math.floor(NOW.getTime() / 1000));
    expect(await counterTotal(Metrics.counters.purged)).toBe(4);
  });

  it('FR3: resets every outcome gauge to 0 when the table is empty', async () => {
    pool.query.mockResolvedValueOnce(inventory());

    const result = await service.purgeExpired({ now: NOW, retentionDays: 0 });

    expect(result.disabled).toBe(true);
    expect(await gaugeMap(Metrics.gauges.rows)).toEqual({
      received: 0,
      applied: 0,
      ignored: 0,
      failed: 0,
    });
    expect(await gaugeValue(Metrics.gauges.oldest)).toBe(0);
  });

  it('NFR1: reads only receipt and outcome columns', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce(inventory());

    await service.purgeExpired({ now: NOW });

    const sql = pool.query.mock.calls.map(([text]) => text).join('\n').toLowerCase();
    for (const forbidden of ['payload_sha256', 'body', 'signature', 'secret']) {
      expect(sql).not.toContain(forbidden);
    }
  });

  it('NFR2: a failed statement increments failures and rejects', async () => {
    pool.query.mockRejectedValueOnce(new Error('db down'));

    await expect(service.purgeExpired({ now: NOW })).rejects.toThrow('db down');

    expect(await counterTotal(Metrics.counters.failures)).toBe(1);
    expect(await gaugeValue(Metrics.gauges.lastSuccess)).toBe(0);
  });

  it('NFR2: a later batch failure keeps earlier deletions counted', async () => {
    pool.query
      .mockResolvedValueOnce({ rowCount: 1000 })
      .mockRejectedValueOnce(new Error('db down'));

    await expect(service.purgeExpired({ now: NOW, batchSize: 1000 }))
      .rejects.toThrow('db down');

    expect(await counterTotal(Metrics.counters.purged)).toBe(1000);
    expect(await counterTotal(Metrics.counters.failures)).toBe(1);
  });

  it('FR4/NFR4: starts immediately, ticks, stops and logs rejections', async () => {
    jest.useFakeTimers();
    const purgeExpired = jest.fn().mockResolvedValue({});
    const log = { error: jest.fn(), info: jest.fn() };

    const stop = ServiceModule.start({
      intervalMs: 1000,
      service: { purgeExpired },
      log,
    });

    expect(jest.getTimerCount()).toBe(1);
    expect(purgeExpired).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(3000);
    expect(purgeExpired).toHaveBeenCalledTimes(4);

    stop();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(3000);
    expect(purgeExpired).toHaveBeenCalledTimes(4);
  });

  it('FR4: logs a rejected pass without throwing', async () => {
    jest.useFakeTimers();
    const purgeExpired = jest.fn().mockRejectedValue(new Error('boom'));
    const log = { error: jest.fn(), info: jest.fn() };

    const stop = ServiceModule.start({
      intervalMs: 1000,
      service: { purgeExpired },
      log,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(log.error).toHaveBeenCalledWith(
      'Git webhook delivery retention failed:',
      'boom'
    );
    stop();
  });

  it('FR4/NFR2: a rejected pass does not stop the next scheduled pass', async () => {
    jest.useFakeTimers();
    const purgeExpired = jest.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({});
    const log = { error: jest.fn(), info: jest.fn() };

    const stop = ServiceModule.start({
      intervalMs: 1000,
      service: { purgeExpired },
      log,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(purgeExpired).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalled();

    jest.advanceTimersByTime(1000);
    expect(purgeExpired).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    stop();
  });
});

describe('fg-74 retention tuning', () => {
  const KEYS = [
    'GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS',
    'GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE',
    'GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES',
  ];

  afterEach(() => {
    for (const key of KEYS) delete process.env[key];
  });

  it('FR1: defaults the interval, batch size and cap', () => {
    expect(ServiceModule.resolveRetentionIntervalMs()).toBe(6 * 60 * 60 * 1000);
    expect(ServiceModule.resolveBatchSize()).toBe(1000);
    expect(ServiceModule.resolveMaxBatches()).toBe(20);
  });

  it('FR1: reads and clamps the env values', () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '600';
    expect(ServiceModule.resolveRetentionIntervalMs()).toBe(600 * 1000);
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '0';
    expect(ServiceModule.resolveRetentionIntervalMs()).toBe(60 * 1000);
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '9999999';
    expect(ServiceModule.resolveRetentionIntervalMs()).toBe(7 * 24 * 60 * 60 * 1000);

    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '250';
    expect(ServiceModule.resolveBatchSize()).toBe(250);
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '0';
    expect(ServiceModule.resolveBatchSize()).toBe(1);
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '5000';
    expect(ServiceModule.resolveBatchSize()).toBe(1000);

    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '3';
    expect(ServiceModule.resolveMaxBatches()).toBe(3);
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '0';
    expect(ServiceModule.resolveMaxBatches()).toBe(1);
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '999';
    expect(ServiceModule.resolveMaxBatches()).toBe(20);
  });

  it('FR1/NFR1: invalid env values fall back to the defaults', () => {
    for (const key of KEYS) process.env[key] = 'not-a-number';
    expect(ServiceModule.resolveRetentionIntervalMs()).toBe(6 * 60 * 60 * 1000);
    expect(ServiceModule.resolveBatchSize()).toBe(1000);
    expect(ServiceModule.resolveMaxBatches()).toBe(20);
  });

  it('FR1/NFR1: whitespace-only env values fall back to the defaults', () => {
    for (const key of KEYS) process.env[key] = '   ';
    expect(ServiceModule.resolveRetentionIntervalMs()).toBe(6 * 60 * 60 * 1000);
    expect(ServiceModule.resolveBatchSize()).toBe(1000);
    expect(ServiceModule.resolveMaxBatches()).toBe(20);
  });

  it('FR1: purgeExpired applies the env batch size and cap', async () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '250';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '1';
    pool.query
      .mockResolvedValueOnce({ rowCount: 250 })
      .mockResolvedValueOnce(inventory({ applied: 250 }));

    const result = await service.purgeExpired({ now: NOW });

    expect(pool.query.mock.calls[0][1]).toEqual([
      new Date(NOW.getTime() - 90 * DAY_MS),
      250,
    ]);
    expect(result).toMatchObject({ deleted: 250, batches: 1, capped: true });
  });

  it('NFR1: explicit arguments still win over the env values', async () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '250';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '1';
    pool.query
      .mockResolvedValueOnce({ rowCount: 3 })
      .mockResolvedValueOnce(inventory({ applied: 3 }));

    const result = await service.purgeExpired({ now: NOW, batchSize: 5, maxBatches: 2 });

    expect(pool.query.mock.calls[0][1]).toEqual([
      new Date(NOW.getTime() - 90 * DAY_MS),
      5,
    ]);
    expect(result).toMatchObject({ deleted: 3, batches: 1, capped: false });
  });

  it('NFR1: explicit maxBatches wins over the env cap with full batches', async () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '1';
    pool.query
      .mockResolvedValueOnce({ rowCount: 5 })
      .mockResolvedValueOnce({ rowCount: 5 })
      .mockResolvedValueOnce(inventory({ applied: 10 }));

    const result = await service.purgeExpired({ now: NOW, batchSize: 5, maxBatches: 2 });

    expect(pool.query.mock.calls[0][1]).toEqual([
      new Date(NOW.getTime() - 90 * DAY_MS),
      5,
    ]);
    expect(result).toMatchObject({ deleted: 10, batches: 2, capped: true });
  });

  it('FR1: start uses the env interval unless an explicit one is passed', () => {
    jest.useFakeTimers();
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '600';
    const purgeExpired = jest.fn().mockResolvedValue({});

    const stop = ServiceModule.start({ service: { purgeExpired } });
    expect(purgeExpired).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(600 * 1000);
    expect(purgeExpired).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(600 * 1000);
    expect(purgeExpired).toHaveBeenCalledTimes(3);

    stop();
    jest.advanceTimersByTime(600 * 1000);
    expect(purgeExpired).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });

  it('NFR1: an explicit intervalMs wins over the env interval', () => {
    jest.useFakeTimers();
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '600';
    const purgeExpired = jest.fn().mockResolvedValue({});

    const stop = ServiceModule.start({ intervalMs: 5000, service: { purgeExpired } });
    jest.advanceTimersByTime(5000);
    expect(purgeExpired).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(5000);
    expect(purgeExpired).toHaveBeenCalledTimes(3);

    stop();
    jest.useRealTimers();
  });
});

describe('fg-75 retention cadence visibility', () => {
  it('FR2: start logs the effective cadence once', () => {
    jest.useFakeTimers();
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '600';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '250';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '5';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '30';
    const log = { info: jest.fn(), error: jest.fn() };

    const stop = ServiceModule.start({
      service: { purgeExpired: jest.fn().mockResolvedValue({}) },
      log,
    });

    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      'Git webhook delivery retention scheduled: '
      + 'interval=600s batch=250 maxBatches=5 retentionDays=30 threshold=3',
      { intervalSeconds: 600, batch: 250, maxBatches: 5, retentionDays: 30, threshold: 3 }
    );
    stop();
    jest.useRealTimers();
  });

  it('FR2: start logs the clamped values actually used', () => {
    jest.useFakeTimers();
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '1';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '999999';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '0';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '-3';
    const log = { info: jest.fn(), error: jest.fn() };

    const stop = ServiceModule.start({
      service: { purgeExpired: jest.fn().mockResolvedValue({}) },
      log,
    });

    expect(log.info).toHaveBeenCalledWith(
      'Git webhook delivery retention scheduled: '
      + 'interval=60s batch=1000 maxBatches=1 retentionDays=90 threshold=3',
      { intervalSeconds: 60, batch: 1000, maxBatches: 1, retentionDays: 90, threshold: 3 }
    );
    stop();
    jest.useRealTimers();
  });

  it('FR2: start logs a sub-second explicit interval without rounding it', () => {
    jest.useFakeTimers();
    const log = { info: jest.fn(), error: jest.fn() };

    const stop = ServiceModule.start({
      intervalMs: 500,
      service: { purgeExpired: jest.fn().mockResolvedValue({}) },
      log,
    });

    expect(log.info).toHaveBeenCalledWith(
      'Git webhook delivery retention scheduled: '
      + 'interval=0.5s batch=1000 maxBatches=20 retentionDays=90 threshold=3',
      { intervalSeconds: 0.5, batch: 1000, maxBatches: 20, retentionDays: 90, threshold: 3 }
    );
    stop();
    jest.useRealTimers();
  });
});

describe('fg-99 effective alert threshold in the startup log', () => {
  const THRESHOLD = 'GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD';
  const PREFIX = 'Git webhook delivery retention scheduled: ';

  it('FR1: logs the default, explicit and clamped thresholds actually used', () => {
    jest.useFakeTimers();
    const log = { info: jest.fn(), error: jest.fn() };
    const serviceStub = { purgeExpired: jest.fn().mockResolvedValue({}) };

    let stop = ServiceModule.start({ service: serviceStub, log });
    expect(log.info).toHaveBeenCalledWith(
      PREFIX + 'interval=21600s batch=1000 maxBatches=20 retentionDays=90 threshold=3',
      { intervalSeconds: 21600, batch: 1000, maxBatches: 20, retentionDays: 90, threshold: 3 }
    );
    stop();

    log.info.mockClear();
    stop = ServiceModule.start({ failureAlertThreshold: 7, service: serviceStub, log });
    expect(log.info).toHaveBeenCalledWith(
      PREFIX + 'interval=21600s batch=1000 maxBatches=20 retentionDays=90 threshold=7',
      { intervalSeconds: 21600, batch: 1000, maxBatches: 20, retentionDays: 90, threshold: 7 }
    );
    stop();

    log.info.mockClear();
    process.env[THRESHOLD] = '500';
    stop = ServiceModule.start({ service: serviceStub, log });
    expect(log.info).toHaveBeenCalledWith(
      PREFIX + 'interval=21600s batch=1000 maxBatches=20 retentionDays=90 threshold=100',
      { intervalSeconds: 21600, batch: 1000, maxBatches: 20, retentionDays: 90, threshold: 100 }
    );
    stop();

    log.info.mockClear();
    process.env[THRESHOLD] = '0';
    stop = ServiceModule.start({ service: serviceStub, log });
    expect(log.info).toHaveBeenCalledWith(
      PREFIX + 'interval=21600s batch=1000 maxBatches=20 retentionDays=90 threshold=1',
      { intervalSeconds: 21600, batch: 1000, maxBatches: 20, retentionDays: 90, threshold: 1 }
    );
    stop();

    delete process.env[THRESHOLD];
    jest.useRealTimers();
  });
});

describe('fg-103 structured cadence log fields', () => {
  it('FR1: passes the effective cadence as logger metadata', () => {
    jest.useFakeTimers();
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '600';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '250';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '5';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '30';
    const log = { info: jest.fn(), error: jest.fn() };

    const stop = ServiceModule.start({
      failureAlertThreshold: 7,
      service: { purgeExpired: jest.fn().mockResolvedValue({}) },
      log,
    });

    expect(log.info).toHaveBeenCalledWith(
      'Git webhook delivery retention scheduled: '
      + 'interval=600s batch=250 maxBatches=5 retentionDays=30 threshold=7',
      { intervalSeconds: 600, batch: 250, maxBatches: 5, retentionDays: 30, threshold: 7 }
    );
    stop();
    jest.useRealTimers();
  });
});

describe('fg-76 retention health alerts', () => {
  const KEY = 'GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD';
  const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  const messages = (log) => log.error.mock.calls.map(([message]) => String(message));
  const alerts = (log, reason) => messages(log)
    .filter((message) => message.includes(`alert (${reason})`));

  function startLoop(purgeExpired, { threshold = 2, intervalMs = 60 * 1000 } = {}) {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-03T00:00:00.000Z'));
    const log = { error: jest.fn(), info: jest.fn() };
    const recordHealth = jest.fn();
    const options = {
      intervalMs,
      service: { purgeExpired, metrics: { recordHealth } },
      log,
    };
    if (threshold !== null) options.failureAlertThreshold = threshold;
    const stop = ServiceModule.start(options);
    return { log, recordHealth, stop };
  }

  afterEach(() => {
    delete process.env[KEY];
    jest.useRealTimers();
  });

  it('NFR1: threshold defaults, clamps and falls back on invalid input', () => {
    expect(ServiceModule.resolveFailureAlertThreshold()).toBe(3);
    process.env[KEY] = '5';
    expect(ServiceModule.resolveFailureAlertThreshold()).toBe(5);
    process.env[KEY] = '0';
    expect(ServiceModule.resolveFailureAlertThreshold()).toBe(1);
    process.env[KEY] = '999';
    expect(ServiceModule.resolveFailureAlertThreshold()).toBe(100);
    process.env[KEY] = 'not-a-number';
    expect(ServiceModule.resolveFailureAlertThreshold()).toBe(3);
  });

  it('FR1: alerts once when the failure streak reaches the threshold', async () => {
    const purgeExpired = jest.fn().mockRejectedValue(new Error('db down'));
    const { log, recordHealth, stop } = startLoop(purgeExpired);

    await flush();
    expect(recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 1,
      reasons: [],
    });
    expect(alerts(log, 'failures')).toHaveLength(0);

    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 2,
      reasons: ['failures'],
    });
    expect(alerts(log, 'failures')).toHaveLength(1);
    expect(alerts(log, 'failures')[0]).toContain('2 consecutive pass(es) failed');

    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(alerts(log, 'failures')).toHaveLength(1);
    stop();
  });

  it('FR2: alerts stale when no pass succeeds for two intervals', async () => {
    const purgeExpired = jest.fn()
      .mockResolvedValueOnce({})
      .mockRejectedValue(new Error('db down'));
    const { log, recordHealth, stop } = startLoop(purgeExpired, { threshold: 99 });

    await flush();
    expect(recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 0,
      reasons: [],
    });

    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(recordHealth.mock.calls.at(-1)[0].reasons).toEqual([]);

    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 2,
      reasons: ['stale'],
    });
    expect(alerts(log, 'stale')).toHaveLength(1);
    expect(alerts(log, 'stale')[0]).toContain('120s');
    stop();
  });

  it('FR2: a loop that never succeeded reports failures, not stale', async () => {
    const purgeExpired = jest.fn().mockRejectedValue(new Error('db down'));
    const { log, recordHealth, stop } = startLoop(purgeExpired);

    await flush();
    jest.advanceTimersByTime(60 * 1000);
    await flush();
    jest.advanceTimersByTime(60 * 1000);
    await flush();

    expect(recordHealth.mock.calls.at(-1)[0].reasons).toEqual(['failures']);
    expect(alerts(log, 'stale')).toHaveLength(0);
    expect(alerts(log, 'failures')).toHaveLength(1);
    stop();
  });

  it('FR3: a success clears the streak and alerts and logs one recovery', async () => {
    const purgeExpired = jest.fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({})
      .mockRejectedValue(new Error('db down'));
    const { log, recordHealth, stop } = startLoop(purgeExpired);
    const recoveryLogs = () => log.info.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes('recovered'));

    await flush();
    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(recordHealth.mock.calls.at(-1)[0].reasons).toEqual(['failures']);
    expect(alerts(log, 'failures')).toHaveLength(1);

    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 0,
      reasons: [],
    });
    expect(recoveryLogs()).toHaveLength(1);
    expect(recoveryLogs()[0]).toContain('recovered (failures)');

    // First failure after recovery: the streak restarts below the threshold.
    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(recoveryLogs()).toHaveLength(1);
    expect(alerts(log, 'failures')).toHaveLength(1);

    // A later streak must alert again, not stay suppressed by the recovery.
    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(alerts(log, 'failures')).toHaveLength(2);
    const health = recordHealth.mock.calls.at(-1)[0];
    expect(health.consecutiveFailures).toBe(2);
    expect(health.reasons).toContain('failures');
    stop();
  });

  it('FR3: publishes the failure streak and active alert reasons as gauges', async () => {
    Metrics.recordHealth({ consecutiveFailures: 4, reasons: ['failures'] });
    expect(await gaugeValue(Metrics.gauges.consecutiveFailures)).toBe(4);
    expect(await reasonGauge(Metrics.gauges.alert)).toEqual({ failures: 1, stale: 0 });

    Metrics.recordHealth({ consecutiveFailures: 0, reasons: ['stale'] });
    expect(await gaugeValue(Metrics.gauges.consecutiveFailures)).toBe(0);
    expect(await reasonGauge(Metrics.gauges.alert)).toEqual({ failures: 0, stale: 1 });

    Metrics.recordHealth();
    expect(await reasonGauge(Metrics.gauges.alert)).toEqual({ failures: 0, stale: 0 });
  });

  it('NFR1: start reads the threshold from env unless an explicit one is passed', async () => {
    process.env[KEY] = '1';
    const purgeExpired = jest.fn().mockRejectedValue(new Error('db down'));

    const fromEnv = startLoop(purgeExpired, { threshold: null });
    await flush();
    expect(fromEnv.recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 1,
      reasons: ['failures'],
    });
    fromEnv.stop();

    const explicit = startLoop(purgeExpired, { threshold: 5 });
    await flush();
    expect(explicit.recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 1,
      reasons: [],
    });
    explicit.stop();
  });

  it('NFR2: a synchronous throw is caught and the next tick still runs', async () => {
    const purgeExpired = jest.fn()
      .mockImplementationOnce(() => { throw new Error('sync boom'); })
      .mockResolvedValue({});
    const { log, recordHealth, stop } = startLoop(purgeExpired);

    expect(purgeExpired).toHaveBeenCalledTimes(1);
    expect(recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 1,
      reasons: [],
    });
    expect(log.error).toHaveBeenCalledWith(
      'Git webhook delivery retention failed:',
      'sync boom'
    );

    jest.advanceTimersByTime(60 * 1000);
    await flush();
    expect(purgeExpired).toHaveBeenCalledTimes(2);
    expect(recordHealth).toHaveBeenLastCalledWith({
      consecutiveFailures: 0,
      reasons: [],
    });
    stop();
  });
});

describe('fg-110 retention health', () => {
  it('FG-110 FR2: returns the config, fresh inventory and runtime state', async () => {
    Metrics.recordSuccess(NOW);
    Metrics.recordHealth({ consecutiveFailures: 0, reasons: [] });
    pool.query.mockResolvedValueOnce(inventory({
      received: 1,
      applied: 2,
      ignored: 3,
      failed: 4,
      oldest: new Date('2026-11-01T00:00:00.000Z'),
    }));

    const health = await service.health({ now: NOW });

    expect(health.status).toBe('healthy');
    expect(health.retention).toEqual({
      days: 90,
      intervalSeconds: 21600,
      batchSize: 1000,
      maxBatches: 20,
      failureAlertThreshold: 3,
      staleAfterSeconds: 43200,
    });
    expect(health.inventory).toEqual({
      rows: { received: 1, applied: 2, ignored: 3, failed: 4 },
      total: 10,
      oldestReceivedAt: new Date('2026-11-01T00:00:00.000Z'),
    });
    expect(health.inventoryAvailable).toBe(true);
    expect(health.runtime).toEqual({
      lastSuccessAt: NOW,
      consecutiveFailures: 0,
      activeAlerts: [],
    });
    expect(health.checkedAt).toEqual(NOW);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM git_webhook_deliveries')
    );
  });

  it('FG-110 FR2: reports the effective config read from env', async () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_INTERVAL_SECONDS = '120';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_BATCH_SIZE = '25';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_MAX_BATCHES = '4';
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_FAILURE_ALERT_THRESHOLD = '7';
    Metrics.recordSuccess(NOW);
    pool.query.mockResolvedValueOnce(inventory());

    const health = await service.health({ now: NOW });

    expect(health.retention).toEqual({
      days: 90,
      intervalSeconds: 120,
      batchSize: 25,
      maxBatches: 4,
      failureAlertThreshold: 7,
      staleAfterSeconds: 240,
    });
  });

  it('FG-110 FR3: alerting when the metrics report active reasons', async () => {
    Metrics.recordSuccess(NOW);
    Metrics.recordHealth({ consecutiveFailures: 3, reasons: ['failures', 'stale'] });
    pool.query.mockResolvedValueOnce(inventory());

    const health = await service.health({ now: NOW });

    expect(health.status).toBe('alerting');
    expect(health.runtime.consecutiveFailures).toBe(3);
    expect(health.runtime.activeAlerts).toEqual(['failures', 'stale']);
  });

  it('FG-110 FR3: unknown before the first successful pass', async () => {
    pool.query.mockResolvedValueOnce(inventory());

    const health = await service.health({ now: NOW });

    expect(health.status).toBe('unknown');
    expect(health.runtime.lastSuccessAt).toBeNull();
    expect(health.runtime.consecutiveFailures).toBe(0);
  });

  it('FG-110 FR3: disabled when retention days is zero', async () => {
    process.env.GIT_WEBHOOK_DELIVERY_RETENTION_DAYS = '0';
    Metrics.recordSuccess(NOW);
    pool.query.mockResolvedValueOnce(inventory({ received: 2 }));

    const health = await service.health({ now: NOW });

    expect(health.status).toBe('disabled');
    expect(health.retention.days).toBe(0);
    expect(health.inventory.total).toBe(2);
  });

  it('FG-110 FR3: degraded without leaking the inventory error', async () => {
    Metrics.recordSuccess(NOW);
    pool.query.mockRejectedValueOnce(new Error('db down'));

    const health = await service.health({ now: NOW });

    expect(health.status).toBe('degraded');
    expect(health.inventory).toBeNull();
    expect(health.inventoryAvailable).toBe(false);
    expect(health.runtime.lastSuccessAt).toEqual(NOW);
    expect(logger.warn).toHaveBeenCalledWith(
      'Git webhook delivery retention health inventory failed:',
      'db down'
    );
    expect(JSON.stringify(health)).not.toContain('db down');
  });

  it('FG-110 FR2: logs a failed gauge snapshot and keeps the inventory view', async () => {
    const failing = new ServiceModule.GitWebhookDeliveryRetentionService({
      db: { query: jest.fn().mockResolvedValue(inventory()) },
      deliveryMetrics: { snapshot: jest.fn().mockRejectedValue(new Error('gauge boom')) },
    });

    const health = await failing.health({ now: NOW });

    expect(health.status).toBe('unknown');
    expect(health.inventory.total).toBe(0);
    expect(health.runtime).toEqual({
      lastSuccessAt: null,
      consecutiveFailures: 0,
      activeAlerts: [],
    });
    expect(logger.warn).toHaveBeenCalledWith(
      'Git webhook delivery retention health snapshot failed:',
      'gauge boom'
    );
    expect(JSON.stringify(health)).not.toContain('gauge boom');
  });

  it('FG-110 FR2/FR3: rejects an invalid clock before querying', async () => {
    await expect(service.health({ now: new Date('nope') }))
      .rejects.toBeInstanceOf(TypeError);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('FG-110 FR2: Metrics.snapshot reflects the runtime gauges', async () => {
    Metrics.recordSuccess(NOW);
    Metrics.recordHealth({ consecutiveFailures: 2, reasons: ['stale'] });

    const snapshot = await Metrics.snapshot();

    expect(snapshot).toEqual({
      lastSuccessAt: NOW,
      consecutiveFailures: 2,
      activeAlerts: ['stale'],
    });
  });
});
