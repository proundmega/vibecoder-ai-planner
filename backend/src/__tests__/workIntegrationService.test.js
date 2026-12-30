jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));
jest.mock('../services/HarnessEventService', () => ({
  emit: jest.fn().mockResolvedValue({}),
}));

const { WorkIntegrationService } = require('../services/WorkIntegrationService');

function makeTask(id, key, overrides = {}) {
  return {
    id,
    plan_id: 'plan-1',
    project_id: 10,
    ticket_id: 42,
    task_key: key,
    role: 'builder',
    runtime_role: 'worker',
    write_scope: ['backend/src/**'],
    depends_on: [],
    acceptance_checks: ['npm test'],
    attempts: 1,
    status: 'completed',
    priority: 0,
    position: 0,
    ...overrides,
  };
}

function handoff(task, overrides = {}) {
  return {
    task_id: task.id,
    payload: {
      schemaVersion: 1,
      taskId: task.id,
      attempt: 1,
      role: task.role,
      status: 'succeeded',
      planRef: { planId: 'plan-1', version: 1 },
      branch: `vibecode/ticket-42/1/${task.task_key}`,
      headSha: 'abcdef1234567',
      diffSummary: {
        files: [{ path: 'backend/src/a.js', additions: 1, deletions: 0 }],
        filesChanged: 1,
        additions: 1,
        deletions: 0,
      },
      verification: {
        passed: true,
        checks: [{ name: 'unit', status: 'passed' }],
      },
      findings: [],
      decisions: [],
      residualRisks: [],
      openQuestions: [],
      ...overrides,
    },
  };
}

function setup({
  tasks = [
    makeTask('t1', 'a'),
    makeTask('t2', 'b', { depends_on: ['a'] }),
  ],
  handoffs = null,
  risky = null,
  approved = true,
  driver = null,
  verifier = null,
  planStatus = 'approved',
} = {}) {
  const plan = {
    id: 'plan-1',
    project_id: 10,
    ticket_id: 42,
    version: 1,
    status: planStatus,
    graph: {
      integrationBranch: 'vibecode/ticket-42/integration',
      baseBranch: 'main',
      tasks,
    },
    integration_branch: 'vibecode/ticket-42/integration',
    base_branch: 'main',
  };
  const planService = {
    getPlan: jest.fn().mockResolvedValue(plan),
    getActivePlanForTicket: jest.fn().mockResolvedValue(plan),
    listTasksForPlan: jest.fn().mockResolvedValue(tasks),
    requiresRiskyApproval: jest.fn(async ({ paths, scopes } = {}) => {
      if (typeof risky === 'function') return risky({ paths, scopes });
      return risky || { requiresApproval: false, hits: [] };
    }),
    hasApproval: jest.fn().mockResolvedValue(approved),
  };
  const handoffService = {
    latestForTasks: jest.fn().mockResolvedValue(handoffs || tasks.map((task) => handoff(task))),
  };
  const orchestrator = { failTask: jest.fn().mockResolvedValue(null) };
  const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  const gitDriver = driver === null ? {
    integrate: jest.fn().mockResolvedValue({
      headSha: 'fedcba9876543',
      diffPaths: ['backend/src/a.js'],
      integrationBranch: 'vibecode/ticket-42/integration',
    }),
  } : driver;
  const verificationDriver = verifier === null ? {
    verify: jest.fn().mockResolvedValue({
      passed: true,
      checks: [{ name: 'combined', status: 'passed' }],
    }),
  } : verifier;
  const service = new WorkIntegrationService({
    db,
    planService,
    handoffService,
    orchestrator,
    gitDriver,
    verificationDriver,
  });
  return { service, db, plan, tasks, planService, handoffService, orchestrator, gitDriver, verificationDriver };
}

const ENV = { WORK_ORCHESTRATION_ENABLED: 'true' };

describe('fg-40 WorkIntegrationService', () => {
  beforeEach(() => jest.clearAllMocks());

  test('FR7 integrates completed tasks in dependency order, verifies combined, records evidence', async () => {
    const { service, db, gitDriver, verificationDriver } = setup();
    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', actorId: 7, actorType: 'human', env: ENV,
    });
    expect(result.integrated).toBe(true);
    expect(result.headSha).toBe('fedcba9876543');
    expect(result.branch).toBe('vibecode/ticket-42/integration');
    const call = gitDriver.integrate.mock.calls[0][0];
    expect(call.tasks.map((task) => task.taskKey)).toEqual(['a', 'b']);
    expect(verificationDriver.verify).toHaveBeenCalledWith(expect.objectContaining({
      headSha: 'fedcba9876543', diffPaths: ['backend/src/a.js'], tasks: ['a', 'b'],
    }));
    const planUpdate = db.query.mock.calls.find(([sql]) => sql.includes("SET status = 'completed'"));
    expect(planUpdate).toBeTruthy();
    expect(planUpdate[1][1]).toContain('"integration"');
    const ticketUpdate = db.query.mock.calls.find(([sql]) => sql.includes('UPDATE tickets'));
    expect(ticketUpdate[1]).toEqual([42, 'vibecode/ticket-42/integration']);
  });

  test('FR7 task verification failure blocks integration and never merges', async () => {
    const tasks = [makeTask('t1', 'a'), makeTask('t2', 'b', { depends_on: ['a'] })];
    const handoffs = tasks.map((task) => handoff(task));
    handoffs[0].payload.verification = {
      passed: false, checks: [{ name: 'unit', status: 'failed' }],
    };
    const { service, gitDriver, verificationDriver, orchestrator } = setup({ tasks, handoffs });
    const result = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('TASK_VERIFICATION_FAILED');
    expect(gitDriver.integrate).not.toHaveBeenCalled();
    expect(verificationDriver.verify).not.toHaveBeenCalled();
    expect(orchestrator.failTask).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 't1', errorCode: 'TASK_VERIFICATION_FAILED',
    }));
  });

  test('FR7 worker diff outside declared scope blocks integration', async () => {
    const tasks = [makeTask('t1', 'a')];
    const handoffs = [handoff(tasks[0], {
      diffSummary: { files: [{ path: 'frontend/src/escape.js', additions: 1, deletions: 0 }] },
    })];
    const { service, gitDriver } = setup({ tasks, handoffs });
    const result = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('DIFF_OUTSIDE_SCOPE');
    expect(gitDriver.integrate).not.toHaveBeenCalled();
  });

  test('FR10 incomplete/failed tasks block integration while siblings remain completed', async () => {
    const tasks = [
      makeTask('t1', 'a', { status: 'failed' }),
      makeTask('t2', 'b', { depends_on: ['a'], status: 'blocked' }),
      makeTask('t3', 'c', { status: 'completed' }),
    ];
    const { service, gitDriver } = setup({ tasks });
    const result = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('TASKS_INCOMPLETE');
    expect(result.incomplete.sort()).toEqual(['a', 'b']);
    expect(gitDriver.integrate).not.toHaveBeenCalled();
  });

  test('FR6 actual diff overlap between independent tasks escalates without merging', async () => {
    const tasks = [
      makeTask('t1', 'a', { write_scope: ['backend/**'] }),
      makeTask('t2', 'b', { write_scope: ['backend/**'] }),
    ];
    const handoffs = tasks.map((task) => handoff(task, {
      diffSummary: { files: [{ path: 'backend/src/shared.js' }] },
    }));
    const { service, db, gitDriver, planService } = setup({ tasks, handoffs });
    planService.requiresRiskyApproval.mockResolvedValue({ requiresApproval: false, hits: [] });
    const result = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('CONFLICT_OVERLAP');
    expect(result.escalated).toBe(true);
    expect(result.paths).toEqual(['backend/src/shared.js']);
    expect(gitDriver.integrate).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([sql, params]) => sql.includes('UPDATE work_plans') && params && params[1] === 'CONFLICT_OVERLAP')).toBe(true);
  });

  test('FR9 baseline/risky task head requires human approval bound to task head SHA', async () => {
    const tasks = [makeTask('t1', 'a', { write_scope: ['backend/src/migrations/**'] })];
    const handoffs = [handoff(tasks[0], {
      diffSummary: { files: [{ path: 'backend/src/migrations/099.sql' }] },
    })];
    const { service, db, gitDriver, planService } = setup({
      tasks, handoffs, risky: null, approved: false,
    });
    planService.requiresRiskyApproval.mockResolvedValue({
      requiresApproval: true,
      hits: [{ path: 'backend/src/migrations/099.sql', category: 'migrations' }],
    });
    const result = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('HEAD_APPROVAL_REQUIRED');
    expect(gitDriver.integrate).not.toHaveBeenCalled();
    expect(planService.hasApproval).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 't1', headSha: 'abcdef1234567', attempt: 1, scopeType: 'task', planVersion: 1,
    }));
    expect(db.query.mock.calls.some(([sql]) => sql.includes("SET status = 'awaiting_approval'"))).toBe(true);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('INTEGRATION_APPROVAL_REQUIRED'))).toBe(true);
  });

  test('FR9 integration head baseline/risky paths require approval bound to integration head SHA', async () => {
    const tasks = [makeTask('t1', 'a', { write_scope: ['backend/**'] })];
    const handoffs = [handoff(tasks[0], {
      diffSummary: { files: [{ path: 'backend/src/migrations/099.sql' }] },
    })];
    const risky = ({ paths }) => ({
      requiresApproval: Array.isArray(paths) && paths.some((p) => p.includes('migrations')),
      hits: [{ path: 'backend/src/migrations/099.sql', category: 'migrations' }],
    });
    const driver = {
      integrate: jest.fn().mockResolvedValue({
        headSha: 'fedcba9876543',
        diffPaths: ['backend/src/migrations/099.sql'],
        integrationBranch: 'vibecode/ticket-42/integration',
      }),
    };
    const { service, db, planService, verificationDriver } = setup({
      tasks, handoffs, risky, approved: false, driver,
    });
    planService.hasApproval.mockImplementation(async ({ scopeType }) => scopeType === 'task');
    const pending = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(pending.integrated).toBe(false);
    expect(pending.reason).toBe('INTEGRATION_APPROVAL_REQUIRED');
    expect(pending.headSha).toBe('fedcba9876543');
    expect(planService.hasApproval).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 42, headSha: 'fedcba9876543', scopeType: 'integration',
    }));
    expect(verificationDriver.verify).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([sql]) => sql.includes("SET status = 'integrating'"))).toBe(true);

    planService.hasApproval.mockResolvedValue(true);
    const done = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(done.integrated).toBe(true);
    expect(verificationDriver.verify).toHaveBeenCalled();
  });

  test('FR6 merge conflict from git driver escalates', async () => {
    const driver = {
      integrate: jest.fn().mockRejectedValue(Object.assign(new Error('conflict'), { code: 'MERGE_CONFLICT' })),
    };
    const { service, db } = setup({ driver });
    const result = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('MERGE_CONFLICT');
    expect(result.escalated).toBe(true);
    expect(db.query.mock.calls.some(([sql, params]) => sql.includes('UPDATE work_plans') && params && params[1] === 'MERGE_CONFLICT')).toBe(true);
  });

  test('FR7 combined verification failure blocks handoff to review path', async () => {
    const verifier = {
      verify: jest.fn().mockResolvedValue({
        passed: false,
        checks: [{ name: 'combined', status: 'failed' }],
      }),
    };
    const { service, db } = setup({ verifier });
    const result = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('COMBINED_VERIFICATION_FAILED');
    expect(db.query.mock.calls.some(([sql]) => sql.includes('UPDATE tickets'))).toBe(false);
    expect(db.query.mock.calls.some(([sql, params]) => sql.includes('UPDATE work_plans') && params && params[1] === 'COMBINED_VERIFICATION_FAILED')).toBe(true);
  });

  test('FR7 missing driver fails closed with bounded error', async () => {
    const service = new WorkIntegrationService({
      db: { query: jest.fn().mockResolvedValue({ rows: [] }) },
      planService: {
        getPlan: jest.fn().mockResolvedValue({
          id: 'plan-1', project_id: 10, ticket_id: 42, version: 1, status: 'approved',
          graph: { integrationBranch: 'vibecode/ticket-42/integration', tasks: [makeTask('t1', 'a')] },
        }),
        listTasksForPlan: jest.fn().mockResolvedValue([makeTask('t1', 'a')]),
        requiresRiskyApproval: jest.fn().mockResolvedValue({ requiresApproval: false, hits: [] }),
        hasApproval: jest.fn().mockResolvedValue(true),
      },
      handoffService: {
        latestForTasks: jest.fn().mockResolvedValue([handoff(makeTask('t1', 'a'))]),
      },
      orchestrator: { failTask: jest.fn() },
    });
    await expect(service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    })).rejects.toThrow(/driver is not configured/);
  });

  test('NFR3 integration is disabled by default', async () => {
    const { service } = setup();
    await expect(service.integrate({ ticketId: 42, planId: 'plan-1', env: {} }))
      .rejects.toThrow(/disabled/);
  });
});
