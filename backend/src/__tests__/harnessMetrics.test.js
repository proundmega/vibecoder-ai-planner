const HarnessMetrics = require('../services/HarnessMetrics');

const summary = {
  reaped: 2,
  reconciled: 1,
  released: 1,
  adopted: 1,
  needsOperator: 1,
  fixRecovered: 3,
  fixRecoverySkipped: 2,
};

describe('HarnessMetrics', () => {
  beforeEach(() => {
    Object.values(HarnessMetrics.counters).forEach((counter) => counter.reset());
    Object.values(HarnessMetrics.histograms).forEach((histogram) => histogram.reset());
    HarnessMetrics.lastSuccess.reset();
  });

  it('records counters and advances the success timestamp for a complete sweep', async () => {
    HarnessMetrics.recordSweep(summary);

    expect((await HarnessMetrics.lastSuccess.get()).values[0].value).toBeGreaterThan(0);
    expect((await HarnessMetrics.counters.reaped.get()).values[0].value).toBe(2);
    expect((await HarnessMetrics.counters.reconciled.get()).values[0].value).toBe(1);
    expect((await HarnessMetrics.counters.released.get()).values[0].value).toBe(1);
    expect((await HarnessMetrics.counters.adopted.get()).values[0].value).toBe(1);
    expect((await HarnessMetrics.counters.needsOperator.get()).values[0].value).toBe(1);
    expect((await HarnessMetrics.counters.fixRecovered.get()).values[0].value).toBe(3);
    expect((await HarnessMetrics.counters.fixRecoverySkipped.get()).values[0].value).toBe(2);
    expect(HarnessMetrics.counters.fixRecovered.name)
      .toBe('harness_fix_recoveries_total');
    expect(HarnessMetrics.counters.fixRecoverySkipped.name)
      .toBe('harness_fix_recovery_skips_total');
    expect((await HarnessMetrics.counters.sweepFailures.get()).values[0].value).toBe(0);
  });

  it('records merge, rollback and verification outcomes', async () => {
    HarnessMetrics.recordMerge({
      outcome: 'merged',
      provider: 'github',
      durationSeconds: 1.5,
    });
    HarnessMetrics.recordMerge({ outcome: 'failed', provider: 'GitLab' });
    HarnessMetrics.recordMerge({ outcome: 'mystery', provider: 'bitbucket' });
    HarnessMetrics.recordQueueOutcome({ outcome: 'retry', provider: 'github' });
    HarnessMetrics.recordQueueOutcome({ outcome: 'bogus', provider: 'bitbucket' });
    HarnessMetrics.recordRollback({ outcome: 'requested', provider: 'github' });
    HarnessMetrics.recordVerification({ outcome: 'passed', provider: 'github' });

    const merge = (await HarnessMetrics.counters.mergeOutcomes.get()).values;
    expect(merge.find((row) => row.labels.outcome === 'merged'
      && row.labels.provider === 'github').value).toBe(1);
    expect(merge.find((row) => row.labels.outcome === 'failed'
      && row.labels.provider === 'gitlab').value).toBe(1);
    expect(merge.find((row) => row.labels.outcome === 'unknown'
      && row.labels.provider === 'unknown').value).toBe(1);
    const queue = (await HarnessMetrics.counters.queueOutcomes.get()).values;
    expect(queue.find((row) => row.labels.outcome === 'retry').value).toBe(1);
    expect(queue.find((row) => row.labels.outcome === 'unknown'
      && row.labels.provider === 'unknown').value).toBe(1);
    const rollback = (await HarnessMetrics.counters.rollbackOutcomes.get()).values;
    expect(rollback.find((row) => row.labels.outcome === 'requested').value).toBe(1);
    const verification = (await HarnessMetrics.counters.verificationOutcomes.get()).values;
    expect(verification.find((row) => row.labels.outcome === 'passed').value).toBe(1);
    const duration = await HarnessMetrics.histograms.mergeDuration.get();
    expect(duration.values.length).toBeGreaterThan(0);
  });

  it('does not mark an incomplete sweep healthy', async () => {
    HarnessMetrics.recordSweep(summary, { complete: false });

    expect((await HarnessMetrics.lastSuccess.get()).values[0].value).toBe(0);
    expect((await HarnessMetrics.counters.sweepFailures.get()).values[0].value).toBe(1);
  });

  it('counts a sweep that threw before completing', async () => {
    HarnessMetrics.recordSweepFailure();
    expect((await HarnessMetrics.counters.sweepFailures.get()).values[0].value).toBe(1);
  });
});
