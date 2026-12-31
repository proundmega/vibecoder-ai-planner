jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));
jest.mock('../services/HarnessEventService', () => ({
  emit: jest.fn().mockResolvedValue({}),
}));

const HarnessEventService = require('../services/HarnessEventService');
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
  reviewHandoff = null,
  qaVerification = { enqueueForTicket: jest.fn().mockResolvedValue(null) },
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
  const resolvedHandoffs = handoffs || tasks.map((task) => handoff(task));
  const handoffService = {
    latestForTasks: jest.fn().mockResolvedValue(resolvedHandoffs),
  };
  const orchestrator = { failTask: jest.fn().mockResolvedValue(null) };
  const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  const defaultDiffTask = jest.fn(async ({ taskId, headSha }) => {
    const row = resolvedHandoffs.find((item) => String(item.task_id) === String(taskId));
    const payload = row ? row.payload : null;
    const files = payload?.diffSummary?.files || [];
    const paths = Array.isArray(payload?.diffSummary?.paths)
      ? payload.diffSummary.paths
      : files.map((file) => file.path);
    return { headSha: payload?.headSha || headSha, diffPaths: paths };
  });
  const gitDriver = driver === null ? {
    diffTask: defaultDiffTask,
    integrate: jest.fn().mockResolvedValue({
      headSha: 'fedcba9876543210fedcba9876543210fedcba98',
      diffPaths: ['backend/src/a.js'],
      integrationBranch: 'vibecode/ticket-42/integration',
    }),
  } : (typeof driver.diffTask === 'function'
    ? driver
    : { ...driver, diffTask: defaultDiffTask });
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
    reviewHandoff,
    qaVerification,
  });
  return {
    service, db, plan, tasks, planService, handoffService, orchestrator,
    gitDriver, verificationDriver, resolvedHandoffs, defaultDiffTask,
    qaVerification, reviewHandoff,
  };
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
    expect(result.headSha).toBe('fedcba9876543210fedcba9876543210fedcba98');
    expect(result.branch).toBe('vibecode/ticket-42/integration');
    const call = gitDriver.integrate.mock.calls[0][0];
    expect(call.tasks.map((task) => task.taskKey)).toEqual(['a', 'b']);
    expect(verificationDriver.verify).toHaveBeenCalledWith(expect.objectContaining({
      headSha: 'fedcba9876543210fedcba9876543210fedcba98', diffPaths: ['backend/src/a.js'], tasks: ['a', 'b'],
    }));
    const planUpdate = db.query.mock.calls.find(([sql]) => sql.includes("SET status = 'completed'"));
    expect(planUpdate).toBeTruthy();
    expect(planUpdate[1][1]).toContain('"integration"');
    const ticketUpdate = db.query.mock.calls.find(([sql]) => sql.includes('integration_head_sha'));
    expect(ticketUpdate[1]).toEqual([
      42, 'vibecode/ticket-42/integration', 'fedcba9876543210fedcba9876543210fedcba98',
    ]);
    expect(ticketUpdate[0]).toContain('branch_name = $2');
  });

  test('FR6/FR7/NFR1 actual git diff controls scope, overlap and head checks', async () => {
    const tasks = [
      makeTask('t1', 'a', { write_scope: ['backend/**'] }),
      makeTask('t2', 'b', { write_scope: ['backend/**'] }),
    ];
    // Both handoffs claim disjoint, in-scope paths; the actual diff is
    // out-of-scope and overlaps.
    const handoffs = tasks.map((task, index) => handoff(task, {
      diffSummary: { files: [{ path: `backend/src/claimed-${index}.js` }] },
    }));
    const driver = {
      diffTask: jest.fn(async ({ taskKey }) => ({
        headSha: 'abcdef1234567',
        diffPaths: taskKey === 'a'
          ? ['backend/src/shared.js']
          : ['backend/src/shared.js', 'frontend/escape.js'],
      })),
      integrate: jest.fn(),
    };
    const { service, planService } = setup({ tasks, handoffs, driver });
    planService.requiresRiskyApproval.mockResolvedValue({ requiresApproval: false, hits: [] });

    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });

    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('DIFF_OUTSIDE_SCOPE');
    expect(driver.integrate).not.toHaveBeenCalled();
    expect(planService.requiresRiskyApproval).toHaveBeenCalledWith(expect.objectContaining({
      paths: ['backend/src/shared.js'],
    }));
  });

  test('FR6/NFR1 actual diff hidden by the handoff still triggers overlap escalation', async () => {
    const tasks = [
      makeTask('t1', 'a', { write_scope: ['backend/**'] }),
      makeTask('t2', 'b', { write_scope: ['backend/**'] }),
    ];
    const handoffs = tasks.map((task, index) => handoff(task, {
      diffSummary: { files: [{ path: `backend/src/claimed-${index}.js` }] },
    }));
    const driver = {
      diffTask: jest.fn(async () => ({
        headSha: 'abcdef1234567',
        diffPaths: ['backend/src/shared.js'],
      })),
      integrate: jest.fn(),
    };
    const { service, db } = setup({ tasks, handoffs, driver });

    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });

    expect(result.integrated).toBe(false);
    expect(result.reason).toBe('CONFLICT_OVERLAP');
    expect(driver.integrate).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([sql, params]) =>
      sql.includes('UPDATE work_plans') && params?.[1] === 'CONFLICT_OVERLAP')).toBe(true);
  });

  test('FR7/NFR1 driver head mismatch or missing actual diff fails closed', async () => {
    const tasks = [makeTask('t1', 'a')];
    const headMismatch = {
      diffTask: jest.fn(async () => ({
        headSha: '9999999999999',
        diffPaths: ['backend/src/a.js'],
      })),
      integrate: jest.fn(),
    };
    const first = setup({ tasks, driver: headMismatch }).service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    await expect(first).resolves.toMatchObject({
      integrated: false,
      reason: 'HEAD_MISMATCH',
    });
    expect(headMismatch.integrate).not.toHaveBeenCalled();

    const noDiffPaths = {
      diffTask: jest.fn(async () => ({ headSha: 'abcdef1234567' })),
      integrate: jest.fn(),
    };
    const second = await setup({ tasks, driver: noDiffPaths }).service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(second).toMatchObject({
      integrated: false,
      reason: 'INTEGRATION_DIFF_UNAVAILABLE',
    });
    expect(noDiffPaths.integrate).not.toHaveBeenCalled();
  });

  test('FR7/NFR1 merged diff with an unverified or out-of-scope path blocks handoff', async () => {
    const tasks = [makeTask('t1', 'a', { write_scope: ['backend/**'] })];
    const extraPath = {
      diffTask: jest.fn(async () => ({
        headSha: 'abcdef1234567',
        diffPaths: ['backend/src/a.js'],
      })),
      integrate: jest.fn().mockResolvedValue({
        headSha: 'fedcba9876543210fedcba9876543210fedcba98',
        diffPaths: ['backend/src/a.js', 'frontend/escape.js'],
        integrationBranch: 'vibecode/ticket-42/integration',
      }),
    };
    const { service, db, verificationDriver } = setup({ tasks, driver: extraPath });
    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(result).toMatchObject({
      integrated: false,
      reason: 'INTEGRATION_DIFF_MISMATCH',
    });
    expect(verificationDriver.verify).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([sql]) => sql.includes('UPDATE tickets'))).toBe(false);

    const missingMerged = {
      diffTask: jest.fn(async () => ({
        headSha: 'abcdef1234567',
        diffPaths: ['backend/src/a.js'],
      })),
      integrate: jest.fn().mockResolvedValue({
        headSha: 'fedcba9876543210fedcba9876543210fedcba98',
        integrationBranch: 'vibecode/ticket-42/integration',
      }),
    };
    const second = await setup({ tasks, driver: missingMerged }).service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(second).toMatchObject({
      integrated: false,
      reason: 'INTEGRATION_DIFF_UNAVAILABLE',
    });
  });

  test('FR7 integration persists head SHA and PR evidence on the ticket for review', async () => {
    const tasks = [makeTask('t1', 'a')];
    const reviewHandoff = jest.fn().mockResolvedValue({
      url: 'https://github.com/owner/repo/pull/9',
      state: 'open',
    });
    const { service, db } = setup({ tasks, reviewHandoff });
    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(result.integrated).toBe(true);
    expect(reviewHandoff).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 10,
      ticketId: 42,
      headBranch: 'vibecode/ticket-42/integration',
      headSha: 'fedcba9876543210fedcba9876543210fedcba98',
    }));
    const prUpdate = db.query.mock.calls.find(([sql]) => sql.includes('SET pr_url = $2'));
    expect(prUpdate[1]).toEqual([42, 'https://github.com/owner/repo/pull/9']);
    expect(result.evidence.prUrl).toBe('https://github.com/owner/repo/pull/9');
    expect(db.query.mock.calls.some(([sql]) =>
      sql.includes('integration_head_sha') && sql.includes('branch_name = $2'))).toBe(true);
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
        headSha: 'fedcba9876543210fedcba9876543210fedcba98',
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
    expect(pending.headSha).toBe('fedcba9876543210fedcba9876543210fedcba98');
    expect(planService.hasApproval).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 42, headSha: 'fedcba9876543210fedcba9876543210fedcba98', scopeType: 'integration',
    }));
    expect(verificationDriver.verify).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([sql]) => sql.includes("SET status = 'integrating'"))).toBe(true);

    planService.hasApproval.mockResolvedValue(true);
    const done = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(done.integrated).toBe(true);
    expect(verificationDriver.verify).toHaveBeenCalled();
  });

  test('fg-173 FR1 integration approval event emits bounded sanitized hits', async () => {
    const tasks = [makeTask('t1', 'a', { write_scope: ['backend/**'] })];
    const handoffs = [handoff(tasks[0], {
      diffSummary: { files: [{ path: 'backend/src/migrations/099.sql' }] },
    })];
    const hits = Array.from({ length: 60 }, (_, index) => ({
      path: `backend/src/migrations/${index}.sql`,
      category: 'migrations',
      secret: 'SUPER_SECRET',
    }));
    const risky = ({ paths }) => ({
      requiresApproval: Array.isArray(paths) && paths.some((p) => p.includes('migrations')),
      hits: Array.isArray(paths) && paths.some((p) => p.includes('migrations')) ? hits : [],
    });
    const driver = {
      integrate: jest.fn().mockResolvedValue({
        headSha: 'FEDCBA9876543',
        diffPaths: ['backend/src/migrations/099.sql'],
        integrationBranch: 'vibecode/ticket-42/integration',
      }),
    };
    const { service, planService } = setup({
      tasks, handoffs, risky, approved: false, driver,
    });
    planService.hasApproval.mockImplementation(async ({ scopeType }) => scopeType === 'task');

    const pending = await service.integrate({ ticketId: 42, planId: 'plan-1', env: ENV });
    expect(pending).toMatchObject({
      integrated: false,
      reason: 'INTEGRATION_APPROVAL_REQUIRED',
      headSha: 'fedcba9876543',
    });

    const eventCall = HarnessEventService.emit.mock.calls.find(
      ([event]) => event.type === 'work.approval_required'
    );
    expect(eventCall).toBeTruthy();
    const payload = eventCall[0].payload;
    expect(payload).toEqual({
      planId: 'plan-1',
      scopeType: 'integration',
      headSha: 'fedcba9876543',
      hits: expect.any(Array),
    });
    expect(payload.hits).toHaveLength(50);
    expect(payload.hits[0]).toEqual({
      path: 'backend/src/migrations/0.sql',
      category: 'migrations',
    });
    expect(JSON.stringify(payload)).not.toContain('SUPER_SECRET');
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

  test('FR2 enqueues behavioral QA for the integrated head and PR/branch context', async () => {
    const tasks = [makeTask('t1', 'a')];
    const reviewHandoff = jest.fn().mockResolvedValue({
      url: 'https://github.com/owner/repo/pull/9',
      state: 'open',
    });
    const qaVerification = {
      enqueueForTicket: jest.fn().mockResolvedValue({
        id: 'qa-1', status: 'queued', headSha: 'fedcba9876543210fedcba9876543210fedcba98',
      }),
    };
    const HarnessEventService = require('../services/HarnessEventService');
    const { service, db } = setup({ tasks, reviewHandoff, qaVerification });

    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });

    expect(result.integrated).toBe(true);
    expect(qaVerification.enqueueForTicket).toHaveBeenCalledWith(42, {
      headSha: 'fedcba9876543210fedcba9876543210fedcba98',
      prUrl: 'https://github.com/owner/repo/pull/9',
      headRef: 'vibecode/ticket-42/integration',
      baseRef: 'main',
    });
    expect(result.evidence.qa).toEqual({
      status: 'queued', qaId: 'qa-1', headSha: 'fedcba9876543210fedcba9876543210fedcba98',
    });
    const planUpdate = db.query.mock.calls.find(([sql]) =>
      sql.includes("SET status = 'completed'"));
    expect(planUpdate[1][1]).toContain('"qa-1"');
    expect(HarnessEventService.emit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'work.integration_completed',
      payload: expect.objectContaining({
        qa: expect.objectContaining({ qaId: 'qa-1', status: 'queued' }),
      }),
    }));
    const ticketUpdate = db.query.mock.calls.find(([sql]) =>
      sql.includes('integration_head_sha'));
    expect(ticketUpdate).toBeTruthy();
  });

  test('FR2 no-op without PR URL or when the QA profile is disabled', async () => {
    const tasks = [makeTask('t1', 'a')];
    const qaNoPr = { enqueueForTicket: jest.fn() };
    const noPr = setup({ tasks, reviewHandoff: null, qaVerification: qaNoPr });
    const noPrResult = await noPr.service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(noPrResult.integrated).toBe(true);
    expect(noPrResult.evidence.prUrl).toBeNull();
    expect(noPrResult.evidence.qa).toEqual({ status: 'skipped', reason: 'NO_PR_URL' });
    expect(qaNoPr.enqueueForTicket).not.toHaveBeenCalled();

    const qaDisabled = { enqueueForTicket: jest.fn().mockResolvedValue(null) };
    const disabled = setup({
      tasks,
      reviewHandoff: jest.fn().mockResolvedValue({
        url: 'https://github.com/owner/repo/pull/9',
      }),
      qaVerification: qaDisabled,
    });
    const disabledResult = await disabled.service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(disabledResult.integrated).toBe(true);
    expect(qaDisabled.enqueueForTicket).toHaveBeenCalledTimes(1);
    expect(disabledResult.evidence.qa).toEqual({ status: 'not_enqueued' });

    const qaOff = { enqueueForTicket: jest.fn() };
    const qaNull = setup({
      tasks,
      reviewHandoff: jest.fn().mockResolvedValue({
        url: 'https://github.com/owner/repo/pull/9',
      }),
      qaVerification: null,
    });
    const offResult = await qaNull.service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(offResult.integrated).toBe(true);
    expect(offResult.evidence.qa).toEqual({ status: 'skipped', reason: 'DISABLED' });
    expect(qaOff.enqueueForTicket).not.toHaveBeenCalled();
  });

  test('FR2/NFR1 QA enqueue errors are isolated, bounded, redacted and audited', async () => {
    const tasks = [makeTask('t1', 'a')];
    const reviewHandoff = jest.fn().mockResolvedValue({
      url: 'https://github.com/owner/repo/pull/9',
    });
    const qaVerification = {
      enqueueForTicket: jest.fn().mockRejectedValue(
        new Error('QA insert failed for token ghp_abcdefghijklmnopqrstuvwxyz123456 ' + 'x'.repeat(500))
      ),
    };
    const HarnessEventService = require('../services/HarnessEventService');
    const { service, db } = setup({ tasks, reviewHandoff, qaVerification });

    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });

    expect(result.integrated).toBe(true);
    expect(result.evidence.prUrl).toBe('https://github.com/owner/repo/pull/9');
    expect(result.evidence.qa.status).toBe('error');
    expect(result.evidence.qa.error).not.toContain('ghp_');
    expect(result.evidence.qa.error.length).toBeLessThanOrEqual(320);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('SET pr_url = $2')))
      .toBe(true);
    expect(db.query.mock.calls.some(([sql]) =>
      sql.includes("SET status = 'completed'"))).toBe(true);
    expect(HarnessEventService.emit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'work.qa_enqueue_failed',
      payload: expect.objectContaining({ planId: 'plan-1' }),
    }));
  });

  test('FR2 uses a driver-provided PR URL and ignores invalid head shapes safely', async () => {
    const tasks = [makeTask('t1', 'a')];
    const head = '0123456789abcdef0123456789abcdef01234567';
    const qaVerification = {
      enqueueForTicket: jest.fn().mockResolvedValue({
        id: 'qa-driver', status: 'queued', headSha: head,
      }),
    };
    const driver = {
      integrate: jest.fn().mockResolvedValue({
        headSha: head,
        diffPaths: ['backend/src/a.js'],
        integrationBranch: 'vibecode/ticket-42/integration',
        prUrl: 'https://github.com/owner/repo/pull/77',
      }),
    };
    const reviewHandoff = jest.fn();
    const withDriver = setup({ tasks, driver, reviewHandoff, qaVerification });
    const result = await withDriver.service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(result.integrated).toBe(true);
    expect(reviewHandoff).not.toHaveBeenCalled();
    expect(qaVerification.enqueueForTicket).toHaveBeenCalledWith(42, {
      headSha: head,
      prUrl: 'https://github.com/owner/repo/pull/77',
      headRef: 'vibecode/ticket-42/integration',
      baseRef: 'main',
    });
    expect(result.evidence.qa).toEqual({
      status: 'queued', qaId: 'qa-driver', headSha: head,
    });
  });

  test('FR2 skips QA for a short non-contract head SHA without calling the service', async () => {
    const tasks = [makeTask('t1', 'a')];
    const qaVerification = { enqueueForTicket: jest.fn() };
    const driver = {
      integrate: jest.fn().mockResolvedValue({
        headSha: 'abcdef1',
        diffPaths: ['backend/src/a.js'],
        integrationBranch: 'vibecode/ticket-42/integration',
        prUrl: 'https://github.com/owner/repo/pull/78',
      }),
    };
    const { service } = setup({ tasks, driver, qaVerification });
    const result = await service.integrate({
      ticketId: 42, planId: 'plan-1', env: ENV,
    });
    expect(result.integrated).toBe(true);
    expect(qaVerification.enqueueForTicket).not.toHaveBeenCalled();
    expect(result.evidence.qa).toEqual({
      status: 'skipped', reason: 'INVALID_HEAD_SHA',
    });
  });
});
