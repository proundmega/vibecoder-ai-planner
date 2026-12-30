jest.mock('../db', () => ({
  pool: { query: jest.fn(), connect: jest.fn() },
}));
jest.mock('../services/HarnessEventService', () => ({
  emit: jest.fn().mockResolvedValue({}),
}));

const { WorkOrchestratorService } = require('../services/WorkOrchestratorService');

function task(id, key, overrides = {}) {
  return {
    id,
    task_key: key,
    taskKey: key,
    plan_id: 'plan-1',
    project_id: 10,
    ticket_id: 42,
    role: 'builder',
    runtime_role: 'worker',
    write_scope: ['backend/src/**'],
    depends_on: [],
    priority: 0,
    position: 0,
    status: 'pending',
    attempts: 0,
    max_retries: 1,
    ...overrides,
  };
}

function makeService({ plans = [], tasksByPlan = {}, claims = null } = {}) {
  const planService = {
    listActivePlans: jest.fn().mockResolvedValue(plans),
    listTasksForPlan: jest.fn(async (planId) => tasksByPlan[planId] || []),
    requiresRiskyApproval: jest.fn().mockResolvedValue({ requiresApproval: false, hits: [] }),
    hasApproval: jest.fn().mockResolvedValue(false),
  };
  const scheduler = {
    getConfig: jest.fn(() => ({ enabled: true, workOrchestrationEnabled: true })),
    claimTaskLease: jest.fn(),
  };
  if (claims) scheduler.claimTaskLease.mockImplementation(claims);
  const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  const service = new WorkOrchestratorService({
    planService,
    poolScheduler: scheduler,
    db,
  });
  return { service, planService, scheduler, db };
}

describe('fg-40 WorkOrchestratorService', () => {
  beforeEach(() => jest.clearAllMocks());

  test('FR5 default-off flag skips claims with no side effects', async () => {
    const { service, planService, scheduler } = makeService();
    const result = await service.tick({ env: {} });
    expect(result.skipped).toBe('disabled');
    expect(result.claimed).toBe(0);
    expect(planService.listActivePlans).not.toHaveBeenCalled();
    expect(scheduler.claimTaskLease).not.toHaveBeenCalled();
  });

  test('FR5 pool-disable and config-disable fail closed', async () => {
    const { service } = makeService();
    const disabledPool = await service.tick({
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
      config: { enabled: false, workOrchestrationEnabled: true },
    });
    expect(disabledPool.skipped).toBe('pool_disabled');
    const disabledWork = await service.tick({
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
      config: { enabled: true, workOrchestrationEnabled: false },
    });
    expect(disabledWork.skipped).toBe('disabled');
  });

  test('FR5 executes ready tasks in deterministic topological priority order', async () => {
    const tasks = [
      task('t1', 'plan', { role: 'architect', runtime_role: 'planner', write_scope: [], priority: 5, position: 0 }),
      task('t2', 'b', { depends_on: ['plan'], priority: 1, position: 1, write_scope: ['backend/src/b/**'] }),
      task('t3', 'a', { depends_on: ['plan'], priority: 0, position: 2, write_scope: ['backend/src/a/**'] }),
      task('t4', 'c', { depends_on: ['a'], priority: 0, position: 0, write_scope: ['backend/src/c/**'] }),
    ];
    let current = tasks.map((item) => ({ ...item }));
    const claimed = new Set();
    const { service, planService, scheduler } = makeService({
      plans: [{ id: 'plan-1', project_id: 10, ticket_id: 42, version: 1, status: 'approved' }],
      tasksByPlan: { 'plan-1': current },
      claims: async ({ taskId }) => {
        if (claimed.has(taskId)) return null;
        const target = current.find((item) => item.id === taskId);
        if (!['pending', 'ready'].includes(target.status)) return null;
        claimed.add(taskId);
        target.status = 'claiming';
        return { id: `lease-${taskId}` };
      },
    });
    planService.listTasksForPlan.mockImplementation(async () => current);

    const first = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });
    expect(first.claimed).toBe(1);
    expect(first.tasks[0].taskKey).toBe('plan');
    expect(scheduler.claimTaskLease).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 't1', runtimeRole: 'planner',
    }));

    // Complete plan task; the next tick claims only the first ready dependent
    // in deterministic priority order and never the blocked descendant.
    current = current.map((item) => item.id === 't1' ? { ...item, status: 'completed' } : item);
    const second = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });
    expect(second.claimed).toBe(2);
    expect(second.tasks.map((item) => item.taskKey)).toEqual(['a', 'b']);

    // Duplicate tick with the same durable state cannot double-claim.
    const duplicate = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });
    expect(duplicate.claimed).toBe(0);
  });

  test('FR6 overlapping write scopes serialize ready tasks', async () => {
    const tasks = [
      task('t1', 'a', { status: 'running', write_scope: ['backend/src/shared.js'] }),
      task('t2', 'b', { write_scope: ['backend/src/shared.js'] }),
      task('t3', 'c', { write_scope: ['frontend/src/**'] }),
    ];
    const { service, scheduler } = makeService({
      plans: [{ id: 'plan-1', project_id: 10, ticket_id: 42, version: 1, status: 'running' }],
      tasksByPlan: { 'plan-1': tasks },
      claims: async ({ taskId }) => ({ id: `lease-${taskId}` }),
    });
    const result = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });
    expect(result.claimed).toBe(1);
    expect(result.tasks[0].taskKey).toBe('c');
    expect(result.skippedTasks.map((item) => item.reason)).toContain('scope_conflict');
  });

  test('FR8/FR9 baseline-risky declared scope waits for human task approval', async () => {
    const tasks = [task('t1', 'a', { write_scope: ['backend/src/migrations/**'] })];
    const { service, planService, scheduler } = makeService({
      plans: [{ id: 'plan-1', project_id: 10, ticket_id: 42, version: 1, status: 'approved' }],
      tasksByPlan: { 'plan-1': tasks },
      claims: async () => ({ id: 'lease-t1' }),
    });
    planService.requiresRiskyApproval.mockResolvedValue({ requiresApproval: true, hits: [{ path: 'backend/src/migrations/x', category: 'migrations' }] });
    const blocked = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });
    expect(blocked.claimed).toBe(0);
    expect(blocked.skippedTasks[0].reason).toBe('baseline_approval_required');
    expect(scheduler.claimTaskLease).not.toHaveBeenCalled();

    planService.hasApproval.mockResolvedValue(true);
    const allowed = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });
    expect(allowed.claimed).toBe(1);
    expect(planService.hasApproval).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 't1', scopeType: 'task', planVersion: 1,
    }));
  });

  test('FR5/NFR2 bounded retries skip exhausted tasks', async () => {
    const tasks = [task('t1', 'a', { attempts: 3, max_retries: 1 })];
    const { service, scheduler } = makeService({
      plans: [{ id: 'plan-1', project_id: 10, ticket_id: 42, version: 1, status: 'approved' }],
      tasksByPlan: { 'plan-1': tasks },
      claims: async () => ({ id: 'lease-t1' }),
    });
    const result = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });
    expect(result.claimed).toBe(0);
    expect(result.skippedTasks[0].reason).toBe('retry_limit');
    expect(scheduler.claimTaskLease).not.toHaveBeenCalled();
  });

  test('FR10/NFR2 tick runs crash recovery before selecting ready tasks', async () => {
    const { service, db } = makeService({
      plans: [{ id: 'plan-1', project_id: 10, ticket_id: 42, version: 1, status: 'approved' }],
      tasksByPlan: { 'plan-1': [] },
    });
    const recoverSpy = jest.spyOn(service, 'recover').mockResolvedValue({
      requeued: 1, deadLettered: 0, blocked: 0,
    });

    const result = await service.tick({ env: { WORK_ORCHESTRATION_ENABLED: 'true' } });

    expect(result.recovery).toEqual({ requeued: 1, deadLettered: 0, blocked: 0 });
    expect(recoverSpy).toHaveBeenCalledWith({ db });
  });

  test('FR10/NFR2 recovery requeues or dead-letters crashed tasks and blocks dependents', async () => {
    const queries = [];
    const db = {
      query: jest.fn(async (sql, params) => {
        queries.push({ sql, params });
        if (sql.includes('SELECT t.id, t.plan_id')) {
          return {
            rows: [
              { id: 't1', plan_id: 'plan-1', project_id: 10, ticket_id: 42, attempts: 1, max_retries: 1 },
              { id: 't2', plan_id: 'plan-1', project_id: 10, ticket_id: 42, attempts: 3, max_retries: 1 },
            ],
          };
        }
        if (sql.includes('UPDATE work_tasks') && sql.includes('RETURNING id')) {
          if (sql.includes('status = $2')) return { rows: [{ id: params[0] }] };
        }
        if (sql.includes('SELECT DISTINCT plan_id')) return { rows: [{ plan_id: 'plan-1' }] };
        if (sql.includes('FROM work_tasks WHERE plan_id')) {
          return {
            rows: [
              { id: 't1', plan_id: 'plan-1', task_key: 'a', depends_on: [], priority: 0, position: 0, status: 'failed' },
              { id: 't2', plan_id: 'plan-1', task_key: 'b', depends_on: ['a'], priority: 0, position: 1, status: 'pending' },
            ],
          };
        }
        if (sql.includes("SET status = 'blocked'")) return { rows: [{ id: 't2' }] };
        return { rows: [] };
      }),
    };
    const { service } = makeService();
    const result = await service.recover({ db });
    expect(result.requeued).toBe(1);
    expect(result.deadLettered).toBe(1);
    expect(result.blocked).toBe(1);
    const requeueSql = queries.find((item) => item.sql.includes('status = $2'));
    expect(requeueSql.params).toEqual(['t1', 'pending']);
    expect(queries.some((item) => item.sql.includes('status = $2') && item.params[1] === 'dead_letter')).toBe(true);
  });

  test('FR10/NFR2 human retry resets a failed task; agents are denied', async () => {
    const db = {
      query: jest.fn(async (sql) => {
        if (sql.includes('SELECT * FROM work_tasks')) {
          return { rows: [{ id: 't1', plan_id: 'plan-1', project_id: 10, ticket_id: 42, status: 'failed', attempts: 3 }] };
        }
        if (sql.includes('UPDATE work_tasks')) {
          return { rows: [{ id: 't1', status: 'pending', attempts: 0, task_key: 'a', taskKey: 'a', depends_on: [], write_scope: [] }] };
        }
        return { rows: [] };
      }),
    };
    const { service } = makeService();
    const env = { WORK_ORCHESTRATION_ENABLED: 'true' };
    await expect(service.retryTask({
      taskId: 't1', actorId: 1, actorType: 'agent', db, env,
    })).rejects.toThrow(/human/);
    const retried = await service.retryTask({
      taskId: 't1', actorId: 1, actorType: 'human', db, env,
    });
    expect(retried.status).toBe('pending');
    expect(db.query.mock.calls.some(([sql]) => sql.includes('UPDATE work_plans'))).toBe(true);
  });

  test('FR10 failure marks dependents blocked without corrupting siblings', async () => {
    const db = {
      query: jest.fn(async (sql, params) => {
        if (sql.includes('UPDATE work_tasks') && sql.includes('RETURNING *')) {
          return { rows: [{ id: 't1', plan_id: 'plan-1', project_id: 10, ticket_id: 42, status: 'failed', error_code: params[2] }] };
        }
        if (sql.includes('SELECT DISTINCT plan_id')) return { rows: [{ plan_id: 'plan-1' }] };
        if (sql.includes('FROM work_tasks WHERE plan_id')) {
          return {
            rows: [
              { id: 't1', plan_id: 'plan-1', task_key: 'a', depends_on: [], priority: 0, position: 0, status: 'failed' },
              { id: 't2', plan_id: 'plan-1', task_key: 'b', depends_on: ['a'], priority: 0, position: 1, status: 'pending' },
              { id: 't3', plan_id: 'plan-1', task_key: 'c', depends_on: [], priority: 0, position: 2, status: 'pending' },
            ],
          };
        }
        if (sql.includes("SET status = 'blocked'")) return { rows: [{ id: params[1] }] };
        return { rows: [] };
      }),
    };
    const { service } = makeService();
    const failed = await service.failTask({ taskId: 't1', errorCode: 'TASK_FAILED', db });
    expect(failed.status).toBe('failed');
    const blockedCalls = db.query.mock.calls.filter(([sql]) => sql.includes("SET status = 'blocked'"));
    expect(blockedCalls.map(([, params]) => params[1])).toEqual(['b']);
  });
});
