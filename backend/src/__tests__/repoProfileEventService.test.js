jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

const ServiceModule = require('../services/RepoProfileEventService');
const logger = require('../utils/logger');
const { pool } = require('../db');

const {
  RepoProfileEventService,
  normalizeMetadata,
  resolveRetentionDays,
  resolveRetentionIntervalMs,
  resolveBatchSize,
  resolveMaxBatches,
} = ServiceModule;
const service = new RepoProfileEventService();

function clientWith(responses) {
  const client = { query: jest.fn(), release: jest.fn() };
  for (const response of responses) {
    if (response instanceof Error) client.query.mockRejectedValueOnce(response);
    else client.query.mockResolvedValueOnce(response);
  }
  pool.connect.mockResolvedValueOnce(client);
  return client;
}

describe('RepoProfileEventService (fg-169)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.REPO_PROFILE_EVENT_RETENTION_DAYS;
    delete process.env.REPO_PROFILE_EVENT_RETENTION_INTERVAL_SECONDS;
    delete process.env.REPO_PROFILE_EVENT_RETENTION_BATCH_SIZE;
    delete process.env.REPO_PROFILE_EVENT_RETENTION_MAX_BATCHES;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('record', () => {
    it('NFR1/FR1: inserts an audit event through the caller transaction with bounded redacted metadata', async () => {
      const client = { query: jest.fn().mockResolvedValue({}) };
      const metadata = {
        changed_fields: ['verify'],
        token: 'ghp_123456789012345678901234567890123456',
        long: 'x'.repeat(1000),
        nested: { api_key: 'secret-value', safe: 'ok' },
      };

      await service.record(client, {
        projectId: 1,
        profileId: '11111111-1111-4111-8111-111111111111',
        version: 2,
        actorId: 7,
        action: 'updated',
        fromStatus: 'draft',
        toStatus: 'draft',
        metadata,
      });

      expect(client.query).toHaveBeenCalledTimes(1);
      const [sql, params] = client.query.mock.calls[0];
      expect(sql).toContain('INSERT INTO repo_profile_events');
      expect(params.slice(0, 7)).toEqual([
        1,
        '11111111-1111-4111-8111-111111111111',
        2,
        7,
        'updated',
        'draft',
        'draft',
      ]);
      const stored = JSON.parse(params[7]);
      expect(stored.changed_fields).toEqual(['verify']);
      expect(stored.token).toBe('[REDACTED]');
      expect(stored.long).toHaveLength(500);
      expect(stored.nested).toEqual({ api_key: '[REDACTED]', safe: 'ok' });
    });

    it('NFR1/FR1: rejects missing transaction clients and invalid event fields before writing', async () => {
      await expect(service.record(null, { projectId: 1, action: 'created' }))
        .rejects.toThrow(/transaction client/);

      const client = { query: jest.fn() };
      const invalid = [
        { projectId: 0, action: 'created' },
        { projectId: 1, action: 'deleted' },
        { projectId: 1, action: 'created', version: 0 },
        { projectId: 1, action: 'created', version: 1000001 },
        { projectId: 1, action: 'created', actorId: -1 },
        { projectId: 1, action: 'created', fromStatus: 'bogus' },
        { projectId: 1, action: 'created', metadata: [] },
      ];
      for (const event of invalid) {
        await expect(service.record(client, event)).rejects.toThrow();
      }
      expect(client.query).not.toHaveBeenCalled();
    });

    it('NFR1: rejects metadata that still exceeds the 16 KiB database bound', () => {
      expect(() => normalizeMetadata({
        items: Array.from({ length: 64 }, () => 'y'.repeat(500)),
      })).toThrow(/16 KiB/);
    });

    it('NFR1: bounds deep metadata and drops non-finite numbers', () => {
      const metadata = normalizeMetadata({
        depth: { a: { b: { c: { d: { e: 'too deep' } } } } },
        values: [1, Number.NaN, Number.POSITIVE_INFINITY, true, null],
      });
      expect(metadata.depth).toEqual({ a: { b: { c: null } } });
      expect(metadata.values).toEqual([1, null, null, true, null]);
    });
  });

  describe('purgeExpired', () => {
    it('FR3/NFR2: deletes only rows past the cutoff in bounded batches and opts in to the trigger guard', async () => {
      const now = new Date('2026-12-30T00:00:00.000Z');
      const client = clientWith([
        {}, // BEGIN
        {}, // SET LOCAL
        { rowCount: 2 }, // batch 1 full
        { rowCount: 1 }, // batch 2 partial
        {}, // COMMIT
      ]);
      jest.spyOn(logger, 'info').mockImplementation(() => {});

      const result = await service.purgeExpired({
        now,
        retentionDays: 30,
        batchSize: 2,
        maxBatches: 5,
      });

      expect(result).toMatchObject({
        disabled: false,
        retentionDays: 30,
        deleted: 3,
        batches: 2,
        capped: false,
      });
      expect(result.cutoff.toISOString()).toBe('2026-11-30T00:00:00.000Z');
      expect(client.query.mock.calls[0][0]).toBe('BEGIN');
      expect(client.query.mock.calls[1][0]).toContain("repo_profile.allow_event_purge = 'on'");
      const deletes = client.query.mock.calls.filter(([sql]) => sql.includes('DELETE FROM'));
      expect(deletes).toHaveLength(2);
      expect(deletes[0][0]).toContain('WHERE created_at < $1');
      expect(deletes[0][1]).toEqual([result.cutoff, 2]);
      expect(client.query.mock.calls.at(-1)[0]).toBe('COMMIT');
      expect(client.release).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Repo profile event retention purged deleted=3 batches=2'),
        expect.objectContaining({ deleted: 3, batches: 2, retentionDays: 30 })
      );
    });

    it('FR3: stops at max batches and reports a capped pass', async () => {
      const client = clientWith([
        {}, // BEGIN
        {}, // SET LOCAL
        { rowCount: 2 },
        { rowCount: 2 },
        {}, // COMMIT
      ]);
      jest.spyOn(logger, 'info').mockImplementation(() => {});

      const result = await service.purgeExpired({
        now: new Date('2026-12-30T00:00:00.000Z'),
        retentionDays: 30,
        batchSize: 2,
        maxBatches: 2,
      });

      expect(result).toMatchObject({ deleted: 4, batches: 2, capped: true });
      expect(client.query.mock.calls.filter(([sql]) => sql.includes('DELETE FROM')))
        .toHaveLength(2);
    });

    it('FR3: disables deletion with retentionDays 0 without opening a connection', async () => {
      const result = await service.purgeExpired({
        now: new Date('2026-12-30T00:00:00.000Z'),
        retentionDays: 0,
      });
      expect(result).toEqual({
        disabled: true,
        retentionDays: 0,
        cutoff: null,
        deleted: 0,
        batches: 0,
        capped: false,
      });
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it('FR3: rolls back a partial batch failure and logs the failure without committing', async () => {
      const client = clientWith([
        {}, // BEGIN
        {}, // SET LOCAL
        { rowCount: 1 }, // first bounded batch
        new Error('db down'), // second batch fails
        {}, // ROLLBACK
      ]);
      jest.spyOn(logger, 'error').mockImplementation(() => {});

      await expect(service.purgeExpired({
        now: new Date('2026-12-30T00:00:00.000Z'),
        retentionDays: 30,
        batchSize: 1,
        maxBatches: 3,
      })).rejects.toThrow('db down');

      expect(client.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false);
      expect(client.query.mock.calls.at(-1)[0]).toBe('ROLLBACK');
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('failed after 1 batch(es): db down')
      );
      expect(client.release).toHaveBeenCalled();
    });

    it('FR3/NFR3: rejects invalid retention bounds before opening a connection', async () => {
      await expect(service.purgeExpired({ retentionDays: -1 }))
        .rejects.toThrow(/retentionDays/);
      await expect(service.purgeExpired({ retentionDays: 3651 }))
        .rejects.toThrow(/retentionDays/);
      await expect(service.purgeExpired({ batchSize: 0 }))
        .rejects.toThrow(/batchSize/);
      await expect(service.purgeExpired({ maxBatches: 21 }))
        .rejects.toThrow(/maxBatches/);
      await expect(service.purgeExpired({ now: new Date('nope') }))
        .rejects.toThrow(/valid date/);
      expect(pool.connect).not.toHaveBeenCalled();
    });
  });

  describe('configuration and start loop', () => {
    it('NFR3: uses a safe default and clamps or falls back for invalid env values', () => {
      expect(resolveRetentionDays()).toBe(365);
      expect(resolveRetentionIntervalMs()).toBe(6 * 60 * 60 * 1000);
      expect(resolveBatchSize()).toBe(1000);
      expect(resolveMaxBatches()).toBe(20);

      process.env.REPO_PROFILE_EVENT_RETENTION_DAYS = '-5';
      expect(resolveRetentionDays()).toBe(365);
      process.env.REPO_PROFILE_EVENT_RETENTION_DAYS = 'nope';
      expect(resolveRetentionDays()).toBe(365);
      process.env.REPO_PROFILE_EVENT_RETENTION_DAYS = '0';
      expect(resolveRetentionDays()).toBe(0);
      process.env.REPO_PROFILE_EVENT_RETENTION_DAYS = '30';
      expect(resolveRetentionDays()).toBe(30);

      process.env.REPO_PROFILE_EVENT_RETENTION_INTERVAL_SECONDS = '1';
      expect(resolveRetentionIntervalMs()).toBe(60 * 1000);
      process.env.REPO_PROFILE_EVENT_RETENTION_INTERVAL_SECONDS = '99999999';
      expect(resolveRetentionIntervalMs()).toBe(7 * 24 * 60 * 60 * 1000);
      process.env.REPO_PROFILE_EVENT_RETENTION_BATCH_SIZE = '0';
      expect(resolveBatchSize()).toBe(1);
      process.env.REPO_PROFILE_EVENT_RETENTION_MAX_BATCHES = '99';
      expect(resolveMaxBatches()).toBe(20);
    });

    it('FR3/NFR3: runs once at startup, repeats on the interval and can be stopped', async () => {
      jest.useFakeTimers();
      const fakeService = { purgeExpired: jest.fn().mockResolvedValue({ deleted: 0 }) };
      const log = { info: jest.fn(), error: jest.fn() };

      const stop = service.start({ intervalMs: 5000, service: fakeService, log });
      expect(fakeService.purgeExpired).toHaveBeenCalledTimes(1);
      expect(log.info).toHaveBeenCalledWith(
        expect.stringContaining('Repo profile event retention scheduled'),
        expect.objectContaining({ intervalSeconds: 5 })
      );

      await Promise.resolve();
      jest.advanceTimersByTime(10000);
      expect(fakeService.purgeExpired).toHaveBeenCalledTimes(3);

      stop();
      jest.advanceTimersByTime(10000);
      expect(fakeService.purgeExpired).toHaveBeenCalledTimes(3);
    });

    it('FR3/NFR3: logs a failed pass and keeps the loop alive', async () => {
      jest.useFakeTimers();
      const fakeService = {
        purgeExpired: jest.fn()
          .mockRejectedValueOnce(new Error('db down'))
          .mockResolvedValue({ deleted: 0 }),
      };
      const log = { info: jest.fn(), error: jest.fn() };

      const stop = service.start({ intervalMs: 1000, service: fakeService, log });
      await Promise.resolve();
      await Promise.resolve();
      expect(log.error).toHaveBeenCalledWith(
        'Repo profile event retention failed:',
        'db down'
      );

      jest.advanceTimersByTime(1000);
      expect(fakeService.purgeExpired).toHaveBeenCalledTimes(2);
      stop();
    });
  });
});
