jest.mock('../services/HarnessRunService', () => ({
  reapExpiredLeases: jest.fn(),
  listTerminalRunsForReconcile: jest.fn(),
  reconcileRun: jest.fn(),
  getRun: jest.fn(),
  markArtifactsFinalized: jest.fn(),
}));

jest.mock('../services/HarnessEventService', () => ({
  ensureTerminalEvent: jest.fn(),
}));

jest.mock('../services/HarnessUsageService', () => ({
  flushRunToUsageLogs: jest.fn(),
}));

jest.mock('../services/FixCompletionService', () => ({
  recoverPublished: jest.fn(),
}));

const HarnessReaper = require('../services/HarnessReaper');
const HarnessRunService = require('../services/HarnessRunService');
const HarnessEventService = require('../services/HarnessEventService');
const HarnessUsageService = require('../services/HarnessUsageService');
const FixCompletionService = require('../services/FixCompletionService');

const RUN_A = '11111111-1111-4111-8111-111111111111';
const RUN_B = '22222222-2222-4222-8222-222222222222';

describe('HarnessReaper', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    HarnessRunService.reapExpiredLeases.mockResolvedValue([]);
    HarnessRunService.listTerminalRunsForReconcile.mockResolvedValue([]);
    HarnessRunService.reconcileRun.mockResolvedValue({
      run_id: RUN_A, ticket_id: 1, adopted: false, released: false, marked: true,
    });
    HarnessRunService.getRun.mockResolvedValue({
      id: RUN_A, status: 'failed', error: 'lease expired', head_sha: null, pr_url: null,
    });
    HarnessEventService.ensureTerminalEvent.mockResolvedValue(null);
    HarnessUsageService.flushRunToUsageLogs.mockResolvedValue({ inserted: 0 });
    HarnessRunService.markArtifactsFinalized.mockResolvedValue({ id: RUN_A });
    FixCompletionService.recoverPublished.mockResolvedValue({
      scanned: 0, recovered: 0, skipped: [],
    });
  });

  it('reconciles reaped runs and pending terminal runs', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: true },
    ]);
    HarnessRunService.listTerminalRunsForReconcile.mockResolvedValue([RUN_B]);
    HarnessRunService.reconcileRun
      .mockResolvedValueOnce({
        run_id: RUN_A, ticket_id: 1, adopted: false, released: true, marked: true,
      })
      .mockResolvedValueOnce({
        run_id: RUN_B, ticket_id: 2, adopted: true, released: false, marked: true,
      });

    const summary = await HarnessReaper.runOnce({ limit: 10, orphanAfterSeconds: 60 });

    expect(HarnessRunService.reapExpiredLeases).toHaveBeenCalledWith(10, 60);
    expect(HarnessRunService.listTerminalRunsForReconcile).toHaveBeenCalledWith(10);
    expect(HarnessRunService.reconcileRun).toHaveBeenCalledTimes(2);
    expect(HarnessEventService.ensureTerminalEvent).toHaveBeenCalledTimes(2);
    expect(HarnessUsageService.flushRunToUsageLogs).toHaveBeenCalledTimes(2);
    expect(HarnessRunService.markArtifactsFinalized).toHaveBeenCalledTimes(2);
    expect(summary).toEqual({
      reaped: 1,
      released: 1,
      adopted: 1,
      reconciled: 2,
      needsOperator: 0,
      fixRecovered: 0,
      fixRecoverySkipped: 0,
      skipped: [],
    });
  });

  it('recovers published fix completions during a sweep', async () => {
    FixCompletionService.recoverPublished.mockResolvedValue({
      scanned: 2,
      recovered: 1,
      skipped: [{ requestId: 'req-2', reason: 'already_completed' }],
    });

    const summary = await HarnessReaper.runOnce();

    expect(FixCompletionService.recoverPublished).toHaveBeenCalledTimes(1);
    expect(summary.fixRecovered).toBe(1);
    expect(summary.fixRecoverySkipped).toBe(1);
  });

  it('recovers fix completions before reconciling terminal runs', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: false },
    ]);
    HarnessRunService.listTerminalRunsForReconcile.mockResolvedValue([RUN_B]);

    await HarnessReaper.runOnce();

    const recoveryOrder =
      FixCompletionService.recoverPublished.mock.invocationCallOrder[0];
    const reconcileOrders =
      HarnessRunService.reconcileRun.mock.invocationCallOrder;
    expect(reconcileOrders.length).toBeGreaterThan(0);
    expect(recoveryOrder).toBeLessThan(Math.min(...reconcileOrders));
  });

  it('still marks a fix run reconciled when recovery is the only work', async () => {
    HarnessRunService.listTerminalRunsForReconcile.mockResolvedValue([RUN_A]);
    HarnessRunService.reconcileRun.mockResolvedValue({
      run_id: RUN_A, ticket_id: 1, adopted: false, released: false, marked: true,
    });

    const summary = await HarnessReaper.runOnce();

    expect(summary.adopted).toBe(0);
    expect(summary.released).toBe(0);
    expect(summary.reconciled).toBe(1);
    expect(HarnessRunService.reconcileRun).toHaveBeenCalledWith(RUN_A);
  });

  it('adopts a published run instead of releasing its ticket', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: false },
    ]);
    HarnessRunService.reconcileRun.mockResolvedValue({
      run_id: RUN_A, ticket_id: 1, adopted: true, released: false, marked: true,
    });

    const summary = await HarnessReaper.runOnce();

    expect(summary.released).toBe(0);
    expect(summary.adopted).toBe(1);
    expect(HarnessRunService.reconcileRun).toHaveBeenCalledWith(RUN_A);
  });

  it('does not process the same run twice in one sweep', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: true },
    ]);
    HarnessRunService.listTerminalRunsForReconcile.mockResolvedValue([RUN_A]);

    await HarnessReaper.runOnce();

    expect(HarnessRunService.reconcileRun).toHaveBeenCalledTimes(1);
  });

  it('leaves a failed reconcile for the next sweep', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: true },
    ]);
    HarnessRunService.reconcileRun
      .mockRejectedValueOnce(new Error('db blip'))
      .mockResolvedValueOnce({
        run_id: RUN_A, ticket_id: 1, adopted: false, released: true, marked: true,
      });

    const first = await HarnessReaper.runOnce();
    expect(first.released).toBe(0);
    expect(first.skipped).toEqual([
      { ticketId: 1, runId: RUN_A, reason: 'reconcile_failed' },
    ]);

    HarnessRunService.reapExpiredLeases.mockResolvedValue([]);
    HarnessRunService.listTerminalRunsForReconcile.mockResolvedValue([RUN_A]);

    const second = await HarnessReaper.runOnce();
    expect(second.released).toBe(1);
    expect(second.skipped).toEqual([]);
  });

  it('does not mark artifacts finalized when one backfill step fails', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: true },
    ]);
    HarnessEventService.ensureTerminalEvent.mockRejectedValueOnce(new Error('event store down'));

    await HarnessReaper.runOnce();

    expect(HarnessUsageService.flushRunToUsageLogs).toHaveBeenCalledWith(RUN_A);
    expect(HarnessRunService.markArtifactsFinalized).not.toHaveBeenCalled();
  });

  it('keeps sweeping when pending terminal runs cannot be listed', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: true },
    ]);
    HarnessRunService.reconcileRun.mockResolvedValue({
      run_id: RUN_A, ticket_id: 1, adopted: false, released: true, marked: true,
    });
    HarnessRunService.listTerminalRunsForReconcile.mockRejectedValue(new Error('db blip'));

    const summary = await HarnessReaper.runOnce();

    expect(summary.released).toBe(1);
    expect(summary.reconciled).toBe(1);
  });

  it('counts a latest run that still needs operator handling', async () => {
    HarnessRunService.reapExpiredLeases.mockResolvedValue([
      { ticket_id: 1, run_id: RUN_A, agent_id: 7, run_failed: true },
    ]);
    HarnessRunService.reconcileRun.mockResolvedValue({
      run_id: RUN_A,
      ticket_id: 1,
      adopted: false,
      released: false,
      marked: true,
      needs_operator: true,
    });

    const summary = await HarnessReaper.runOnce();

    expect(summary.needsOperator).toBe(1);
    expect(summary.released).toBe(0);
  });

  it('returns an empty summary when nothing is stale', async () => {
    await expect(HarnessReaper.runOnce()).resolves.toEqual({
      reaped: 0,
      released: 0,
      adopted: 0,
      reconciled: 0,
      needsOperator: 0,
      fixRecovered: 0,
      fixRecoverySkipped: 0,
      skipped: [],
    });
  });
});
