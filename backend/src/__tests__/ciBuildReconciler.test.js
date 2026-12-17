const { CiBuildReconciler, intervalSeconds, DEFAULT_BATCH } = require('../services/CiBuildReconciler');

describe('CiBuildReconciler (fg-140 NFR4/NFR5)', () => {
  const savedFlag = process.env.CI_INTEGRATION_ENABLED;

  beforeEach(() => {
    process.env.CI_INTEGRATION_ENABLED = 'true';
  });

  afterAll(() => {
    if (savedFlag === undefined) delete process.env.CI_INTEGRATION_ENABLED;
    else process.env.CI_INTEGRATION_ENABLED = savedFlag;
  });

  test('sweeps bounded active builds and isolates per-build failures', async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rows: [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }],
      }),
    };
    const ci = {
      reconcileBuild: jest.fn()
        .mockResolvedValueOnce({ id: 'b1', status: 'success' })
        .mockRejectedValueOnce(Object.assign(new Error('Jenkins offline'), { code: 'CI_UNAVAILABLE' }))
        .mockResolvedValueOnce({ id: 'b3', status: 'error' }),
    };
    const log = { warn: jest.fn() };
    const reconciler = new CiBuildReconciler({ db, ci, log });

    const result = await reconciler.sweep({ limit: 500 });

    expect(result).toEqual({ processed: 2, failed: 1, scanned: 3 });
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('FROM ci_builds');
    expect(sql).toContain("status IN ('queued', 'running')");
    expect(sql).toContain('LIMIT $1');
    expect(params).toEqual([100]);
    expect(ci.reconcileBuild).toHaveBeenCalledTimes(3);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('b2'));
  });

  test('clamps interval env and default batch bounds', () => {
    expect(intervalSeconds(undefined)).toBe(30);
    expect(intervalSeconds('5')).toBe(5);
    expect(intervalSeconds('3600')).toBe(3600);
    expect(intervalSeconds('1')).toBe(30);
    expect(intervalSeconds('999999')).toBe(30);
    expect(DEFAULT_BATCH).toBe(20);
  });

  test('feature flag off makes sweep and start no-ops', async () => {
    process.env.CI_INTEGRATION_ENABLED = 'false';
    const db = { query: jest.fn() };
    const ci = { reconcileBuild: jest.fn() };
    const reconciler = new CiBuildReconciler({ db, ci });
    await expect(reconciler.sweep()).resolves.toEqual({
      processed: 0,
      failed: 0,
      scanned: 0,
      skipped: 'CI integration disabled',
    });
    expect(db.query).not.toHaveBeenCalled();
    expect(ci.reconcileBuild).not.toHaveBeenCalled();

    const stop = reconciler.start();
    expect(typeof stop).toBe('function');
    stop();
    expect(reconciler.timer).toBeNull();
  });
});
