jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));
jest.mock('../services/HarnessEventService', () => ({
  emit: jest.fn().mockResolvedValue({}),
  ensureTerminalEvent: jest.fn().mockResolvedValue({}),
}));

const { pool } = require('../db');
const HarnessBudgetService = require('../services/HarnessBudgetService');
const HarnessRunService = require('../services/HarnessRunService');

function mockBudgetClient({
  task = { budget: { maxCostUsd: 1.5, maxRetries: 1 }, attempts: 1, max_retries: 1, project_id: 10, ticket_id: 42 },
  taskSpent = 0,
  dailySpend = 0,
  reserved = 0,
  projectRuns = 0,
  agentRuns = 0,
  activeRunRows = [],
  policyRows = [],
  killSwitch = null,
} = {}) {
  const calls = [];
  const impl = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.includes('FROM harness_budget_policies')) return { rows: policyRows };
    if (sql.includes('FROM model_prices')) return { rows: [] };
    if (sql.includes('FROM harness_usage') && sql.includes('SUM(cost_usd)') && sql.includes('work_task_id')) {
      return { rows: [{ spent: taskSpent }] };
    }
    if (sql.includes('FROM harness_usage') && sql.includes('SUM(cost_usd)')) {
      return { rows: [{ cost: dailySpend }] };
    }
    if (sql.includes('FROM harness_kill_switches')) return { rows: killSwitch ? [killSwitch] : [] };
    if (sql.includes('FROM work_tasks')) return { rows: task ? [task] : [] };
    if (sql.includes('FROM harness_runs') && sql.includes('LIMIT 1') && sql.includes("status = 'running'")) {
      return { rows: activeRunRows };
    }
    if (sql.includes('SUM(r.budget_reserved_usd)')) return { rows: [{ reserved }] };
    if (sql.includes('JOIN tickets') && sql.includes('COUNT(*)')) return { rows: [{ count: projectRuns }] };
    if (sql.includes('FROM harness_runs') && sql.includes('runtime_id') && sql.includes('COUNT(*)')) {
      return { rows: [{ count: agentRuns }] };
    }
    return { rows: [] };
  };
  const client = { query: jest.fn(impl), release: jest.fn() };
  pool.connect.mockResolvedValue(client);
  pool.query.mockImplementation(impl);
  return { client, calls };
}

describe('fg-40 task budget and failure isolation', () => {
  beforeEach(() => jest.clearAllMocks());

  test('FR8 task cap is propagated into reservation as min(task remaining, project cap)', async () => {
    const { calls } = mockBudgetClient({ taskSpent: 1.0 });
    const policy = await HarnessBudgetService.assertCanStart({
      projectId: 10,
      ticketId: 42,
      runtimeId: 71,
      attempt: 1,
      model: 'gpt-4o',
      workTaskId: '11111111-1111-4111-8111-111111111111',
    });
    expect(policy.reservedCostUsd).toBeCloseTo(0.5, 6);
    expect(policy.taskBudget).toEqual({ maxCostUsd: 1.5, spentUsd: 1, remainingUsd: 0.5 });
    expect(calls.some(({ sql }) => sql.includes('FROM work_tasks'))).toBe(true);
    expect(calls.some(({ sql }) => sql.includes('FROM harness_usage') && sql.includes('work_task_id'))).toBe(true);
  });

  test('FR8 task budget breach is detected before starting another task run', async () => {
    mockBudgetClient({ taskSpent: 1.5 });
    await expect(HarnessBudgetService.assertCanStart({
      projectId: 10,
      ticketId: 42,
      runtimeId: 71,
      attempt: 1,
      model: 'gpt-4o',
      workTaskId: '11111111-1111-4111-8111-111111111111',
    })).rejects.toThrow(/Task budget exhausted/);
  });

  test('FR8 project daily availability still caps the task reservation', async () => {
    mockBudgetClient({
      taskSpent: 0,
      dailySpend: 1.7,
      policyRows: [{
        project_id: 10, scope: 'project', scope_id: null,
        max_cost_usd: 5, daily_cost_usd: 2, project_max_concurrent_runs: 4,
        agent_max_concurrent_runs: 1, max_retries: 2,
      }],
    });
    const policy = await HarnessBudgetService.assertCanStart({
      projectId: 10,
      ticketId: 42,
      runtimeId: 71,
      attempt: 1,
      model: 'gpt-4o',
      workTaskId: '11111111-1111-4111-8111-111111111111',
    });
    expect(policy.reservedCostUsd).toBeCloseTo(0.3, 6);
    expect(policy.taskBudget.remainingUsd).toBeCloseTo(1.5, 6);
  });

  test('FR8 bounded task retry limit is enforced independently of policy cap', async () => {
    mockBudgetClient({
      task: {
        budget: { maxCostUsd: 5, maxRetries: 0 },
        attempts: 2,
        max_retries: 0,
        project_id: 10,
        ticket_id: 42,
      },
    });
    await expect(HarnessBudgetService.assertCanStart({
      projectId: 10,
      ticketId: 42,
      runtimeId: 71,
      attempt: 2,
      model: 'gpt-4o',
      workTaskId: '11111111-1111-4111-8111-111111111111',
    })).rejects.toThrow(/Task retry limit reached/);
  });

  test('FR3 task-thread active-run exclusion allows sibling tasks but excludes ticket runs', async () => {
    const { calls } = mockBudgetClient({ activeRunRows: [] });
    await HarnessBudgetService.assertCanStart({
      projectId: 10,
      ticketId: 42,
      runtimeId: 71,
      attempt: 1,
      workTaskId: '11111111-1111-4111-8111-111111111111',
    });
    const activeCall = calls.find(({ sql }) => sql.includes('FROM harness_runs') && sql.includes('LIMIT 1'));
    expect(activeCall.sql).toContain('(work_task_id IS NULL OR work_task_id = $2)');
    expect(activeCall.params).toEqual([42, '11111111-1111-4111-8111-111111111111']);
  });

  test('FR3/NFR3 taskless assertCanStart keeps the original active-ticket query', async () => {
    const { calls } = mockBudgetClient({ activeRunRows: [] });
    await HarnessBudgetService.assertCanStart({
      projectId: 10,
      ticketId: 42,
      runtimeId: 71,
      attempt: 1,
    });
    const activeCall = calls.find(({ sql }) => sql.includes('FROM harness_runs') && sql.includes('LIMIT 1'));
    expect(activeCall.sql).not.toContain('work_task_id');
    expect(activeCall.params).toEqual([42]);
    expect(calls.some(({ sql }) => sql.includes('FROM work_tasks'))).toBe(false);
  });

  test('FR8/F R10 budget breach finishes the task run without publish evidence or ticket re-plan side effects', async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rows: [{
          id: '55555555-5555-4555-8555-555555555555',
          purpose: 'task',
          status: 'budget_exceeded',
          work_task_id: '11111111-1111-4111-8111-111111111111',
          ticket_id: 42,
          project_id: 10,
          runtime_id: 71,
        }],
      }),
    };
    const run = await HarnessRunService.finishTaskRun(
      '55555555-5555-4555-8555-555555555555',
      { status: 'budget_exceeded', error: 'task budget exceeded', db }
    );
    expect(run.status).toBe('budget_exceeded');
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('DELETE FROM harness_task_leases');
    expect(sql).toContain('BUDGET_EXCEEDED');
    expect(sql).toContain("purpose = 'task'");
    expect(sql).not.toContain('UPDATE tickets');
    expect(sql).not.toContain('INSERT INTO notifications');
    expect(sql).not.toContain('DELETE FROM harness_leases');
    expect(params[0]).toBe('55555555-5555-4555-8555-555555555555');
  });

  test('FR3/FR10 deadLetterTaskRun cleans task lease and does not touch ticket leases', async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rows: [{ id: '55555555-5555-4555-8555-555555555555', purpose: 'task', status: 'dead_letter' }],
      }),
    };
    const run = await HarnessRunService.deadLetterTaskRun(
      '55555555-5555-4555-8555-555555555555',
      { error: 'operator stop', db }
    );
    expect(run.status).toBe('dead_letter');
    const [sql] = db.query.mock.calls[0];
    expect(sql).toContain('DELETE FROM harness_task_leases');
    expect(sql).not.toContain('DELETE FROM harness_leases');
    expect(sql).not.toContain('UPDATE tickets');
  });
});
