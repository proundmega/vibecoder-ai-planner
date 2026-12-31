jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));
jest.mock('../services/HarnessEventService', () => ({
  emit: jest.fn().mockResolvedValue({}),
}));

const { pool } = require('../db');
const WorkPlanService = require('../services/WorkPlanService');
const { normalizePlanInput, mapTaskRole, canonicalChecksum, isEnabled } = WorkPlanService;

function task(overrides = {}) {
  return {
    taskKey: 't1',
    role: 'builder',
    title: 'Implement feature',
    dependsOn: [],
    writeScope: ['backend/src/**'],
    acceptanceChecks: ['npm test'],
    budget: { maxCostUsd: 2, maxRetries: 1 },
    ...overrides,
  };
}

describe('fg-40 WorkPlanService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
    pool.connect.mockResolvedValue({
      query: jest.fn().mockResolvedValue({ rows: [] }),
      release: jest.fn(),
    });
  });

  test('FR1 maps task roles to closed runtime roles only', () => {
    expect(mapTaskRole('architect')).toBe('planner');
    expect(mapTaskRole('builder')).toBe('worker');
    expect(mapTaskRole('fixer')).toBe('worker');
    expect(mapTaskRole('reviewer')).toBe('reviewer');
    expect(() => mapTaskRole('merger')).toThrow();
    expect(() => mapTaskRole('integrator')).toThrow();
  });

  test('FR2/FR5 is disabled by default and supports opt-in env', () => {
    expect(isEnabled({})).toBe(false);
    expect(isEnabled({ WORK_ORCHESTRATION_ENABLED: 'false' })).toBe(false);
    expect(isEnabled({ WORK_ORCHESTRATION_ENABLED: 'true' })).toBe(true);
  });

  test('FR2 validates plan shapes, roles, scopes, budgets and deterministic branch names', () => {
    const plan = normalizePlanInput({
      tasks: [
        task({ taskKey: 'plan', role: 'architect', writeScope: [] }),
        task({ taskKey: 'build', dependsOn: ['plan'] }),
      ],
      baseBranch: 'main',
      baseSha: 'abcdef1234567',
    }, { ticketId: 42, version: 2 });
    expect(plan.ticketId).toBe(42);
    expect(plan.version).toBe(2);
    expect(plan.integrationBranch).toBe('vibecode/ticket-42/integration');
    expect(plan.graph.tasks[1].branch).toBe('vibecode/ticket-42/2/build');
    expect(plan.graph.tasks[0].runtimeRole).toBe('planner');
    expect(plan.checksum).toMatch(/^[0-9a-f]{64}$/);

    expect(() => normalizePlanInput({ tasks: [task({ role: 'architect', writeScope: ['backend/**'] })] }, { ticketId: 42 }))
      .toThrow(/read-only/);
    expect(() => normalizePlanInput({ tasks: [task({ writeScope: [] })] }, { ticketId: 42 }))
      .toThrow(/writeScope/);
    expect(() => normalizePlanInput({ tasks: [task({ writeScope: ['../escape'] })] }, { ticketId: 42 }))
      .toThrow();
    expect(() => normalizePlanInput({ tasks: [] }, { ticketId: 42 })).toThrow(/at least one task/);
    expect(() => normalizePlanInput({ tasks: [task({ role: 'merger' })] }, { ticketId: 42 })).toThrow();
    expect(() => normalizePlanInput({ tasks: [task({ role: 'worker' })] }, { ticketId: 42 })).toThrow();
    expect(() => normalizePlanInput({ tasks: [task({ dependsOn: ['missing'] })] }, { ticketId: 42 })).toThrow(/missing/);
    expect(() => normalizePlanInput({ tasks: [task({ taskKey: 'a', dependsOn: ['b'] }), task({ taskKey: 'b', dependsOn: ['a'] })] }, { ticketId: 42 })).toThrow(/cycle/);
    expect(() => normalizePlanInput({ tasks: [task({ taskKey: 'A BAD KEY' })] }, { ticketId: 42 })).toThrow();
    expect(() => normalizePlanInput({ tasks: [task({ budget: { maxCostUsd: -1 } })] }, { ticketId: 42 })).toThrow();
    expect(() => normalizePlanInput({ tasks: [task({ budget: { maxRetries: 11 } })] }, { ticketId: 42 })).toThrow();
    expect(() => normalizePlanInput({ tasks: [task(), task()] }, { ticketId: 42 })).toThrow(/duplicate/);
  });

  test('FR2 checksum changes across versions and graphs', () => {
    const t = task();
    const v1 = normalizePlanInput({ tasks: [task()], baseBranch: 'main' }, { ticketId: 42, version: 1 });
    const v2 = normalizePlanInput({ tasks: [task()], baseBranch: 'main' }, { ticketId: 42, version: 2 });
    const changed = normalizePlanInput({ tasks: [t, task({
      taskKey: 't2', dependsOn: ['t1'], writeScope: ['frontend/**'],
    })], baseBranch: 'main' }, { ticketId: 42, version: 1 });
    expect(v1.checksum).not.toBe(v2.checksum);
    expect(v1.checksum).not.toBe(changed.checksum);
    expect(canonicalChecksum({ b: 1, a: 2 })).toBe(canonicalChecksum({ a: 2, b: 1 }));
  });

  test('FR2 createPlan blocks when disabled and validates ticket scope', async () => {
    await expect(WorkPlanService.createPlan({
      ticketId: 42, plan: { tasks: [task()] }, env: {},
    })).rejects.toThrow(/disabled/);

    const client = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM tickets')) return { rows: [{ id: 42, project_id: 10, status: 'backlog' }] };
        if (sql.includes('FROM work_plans WHERE ticket_id')) return { rows: [] };
        if (sql.includes('MAX(version)')) return { rows: [{ max_version: 0 }] };
        if (sql.includes('INSERT INTO work_plans')) {
          return { rows: [{ id: 'plan-1', project_id: 10, ticket_id: 42, version: 1, status: 'pending_approval', graph: {}, checksum: 'c'.repeat(64) }] };
        }
        if (sql.includes('INSERT INTO work_tasks')) return { rows: [{ id: 'task-1', task_key: 't1' }] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValueOnce(client);
    const created = await WorkPlanService.createPlan({
      ticketId: 42,
      projectId: 10,
      actorId: 7,
      plan: { tasks: [task()] },
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    });
    expect(created.plan.id).toBe('plan-1');
    expect(created.tasks).toHaveLength(1);

    pool.connect.mockResolvedValueOnce({
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM tickets')) return { rows: [{ id: 42, project_id: 99, status: 'backlog' }] };
        return { rows: [] };
      }),
      release: jest.fn(),
    });
    await expect(WorkPlanService.createPlan({
      ticketId: 42, projectId: 10, plan: { tasks: [task()] },
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    })).rejects.toThrow(/does not belong/);
  });

  test('FR2/FR9 plan approval locks version/checksum and requires human actor', async () => {
    const normalized = normalizePlanInput({ tasks: [task()], baseBranch: 'main' }, {
      ticketId: 42, version: 1,
    });
    const graphPayload = {
      tasks: normalized.graph.tasks,
      baseBranch: normalized.baseBranch,
      baseSha: normalized.baseSha,
      integrationBranch: normalized.integrationBranch,
    };
    const row = {
      id: 'plan-1', project_id: 10, ticket_id: 42, version: 1,
      status: 'pending_approval', graph: graphPayload,
      checksum: normalized.checksum,
    };
    await expect(WorkPlanService.approvePlan({
      planId: 'plan-1', actorId: 7, actorType: 'agent',
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    })).rejects.toThrow(/human/);

    const client = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM work_plans WHERE id')) return { rows: [{ ...row }] };
        if (sql.includes('UPDATE work_plans')) return { rows: [{ ...row, status: 'approved' }] };
        if (sql.includes('INSERT INTO work_task_approvals')) return { rows: [{ id: 1, scope_type: 'plan' }] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValueOnce(client);
    const approved = await WorkPlanService.approvePlan({
      planId: 'plan-1', ticketId: 42, projectId: 10, actorId: 7, actorType: 'human',
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    });
    expect(approved.plan.status).toBe('approved');
    expect(approved.approval.scope_type).toBe('plan');
    const approvalCall = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO work_task_approvals'));
    expect(approvalCall[1][3]).toBe(1);
    expect(approvalCall[1][5]).toBe(normalized.checksum);

    const badClient = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM work_plans WHERE id')) return { rows: [{ ...row, checksum: 'd'.repeat(64) }] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValueOnce(badClient);
    await expect(WorkPlanService.approvePlan({
      planId: 'plan-1', actorId: 7, actorType: 'human',
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    })).rejects.toThrow(/checksum/);
  });

  test('FR10 cancelPlan stops active task runs, leases and tasks atomically', async () => {
    const queries = [];
    const planRow = {
      id: 'plan-1', project_id: 10, ticket_id: 42, version: 1,
      status: 'cancelled', graph: { tasks: [] },
    };
    const db = {
      query: jest.fn(async (sql, params) => {
        queries.push({ sql, params });
        if (sql.includes('UPDATE work_plans')) return { rows: [planRow] };
        if (sql.includes('SELECT id FROM work_tasks')) return { rows: [{ id: 'task-1' }] };
        if (sql.includes('UPDATE work_tasks')) return { rows: [{ id: 'task-1' }] };
        if (sql.includes('UPDATE pool_leases')) {
          return { rows: [{ id: 'lease-1', project_id: 10, ticket_id: 42 }] };
        }
        if (sql.includes('UPDATE harness_runs')) return { rows: [{ id: 'run-1' }] };
        return { rows: [] };
      }),
    };

    const cancelled = await WorkPlanService.cancelPlan({
      planId: 'plan-1', actorId: 7, actorType: 'human',
      ticketId: 42, projectId: 10, db,
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    });

    expect(cancelled.status).toBe('cancelled');
    const sqls = queries.map((item) => item.sql);
    expect(sqls.some((sql) => sql.includes("SET status = 'cancelled'")
      && sql.includes('PLAN_CANCELLED'))).toBe(true);
    const leaseUpdate = queries.find((item) => item.sql.includes('UPDATE pool_leases'));
    expect(leaseUpdate.sql).toContain("state = 'cleanup'");
    expect(leaseUpdate.sql).toContain("'terminal_state', 'cancelled'");
    expect(leaseUpdate.params[0]).toEqual(['task-1']);
    expect(queries.some((item) => item.sql.includes('INSERT INTO pool_lease_events')
      && item.sql.includes("'lease.cancelled'"))).toBe(true);
    const runUpdate = queries.find((item) => item.sql.includes('UPDATE harness_runs'));
    expect(runUpdate.sql).toContain("status = 'failed'");
    expect(runUpdate.sql).toContain("purpose = 'task'");
    expect(queries.some((item) => item.sql.includes('DELETE FROM harness_task_leases'))).toBe(true);
  });

  test('FR2 revisions create a new version without mutating approved graph history', async () => {
    const existingGraph = { tasks: [task({ taskKey: 'old' })], baseBranch: 'main' };
    const service = new WorkPlanService.WorkPlanService();
    service.getPlan = jest.fn().mockResolvedValue({
      id: 'plan-1', project_id: 10, ticket_id: 42, version: 1,
      status: 'approved', graph: existingGraph, integration_branch: 'vibecode/ticket-42/integration',
    });
    service.createPlan = jest.fn().mockResolvedValue({ plan: { id: 'plan-2', version: 2 }, tasks: [] });
    const result = await service.revisePlan({
      planId: 'plan-1', ticketId: 42, projectId: 10, actorId: 7,
      plan: { tasks: [task({ taskKey: 'new' })] },
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    });
    expect(result.plan.version).toBe(2);
    expect(result.previousPlanId).toBe('plan-1');
    expect(service.createPlan).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 42, projectId: 10, replaceExisting: true,
    }));
  });

  test('FR9 task/integration head approval is bound to head SHA/attempt/plan version', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 1, task_id: 'task-1', scope_type: 'integration', head_sha: 'abcdef1234567', decision: 'approve' }] });
    const approval = await WorkPlanService.approveTaskHead({
      ticketId: 42, planId: 'plan-1', scopeType: 'integration', headSha: 'abcdef1234567',
      decision: 'approve', actorId: 7, actorType: 'human', projectId: 10,
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    });
    expect(approval.scope_type).toBe('integration');
    await expect(WorkPlanService.approveTaskHead({
      ticketId: 42, scopeType: 'integration', headSha: 'abcdef1234567',
      decision: 'approve', actorId: 7, actorType: 'agent', projectId: 10,
      env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    })).rejects.toThrow(/human/);
    await expect(WorkPlanService.approveTaskHead({
      ticketId: 42, scopeType: 'integration', decision: 'approve', actorId: 7,
      actorType: 'human', projectId: 10, env: { WORK_ORCHESTRATION_ENABLED: 'true' },
    })).rejects.toThrow(/headSha/);

    pool.query.mockResolvedValueOnce({ rows: [{ decision: 'approve' }] });
    const ok = await WorkPlanService.hasApproval({
      taskId: 'task-1', headSha: 'abcdef1234567', attempt: 1, planVersion: 1, scopeType: 'task',
    });
    expect(ok).toBe(true);
    const [sql, params] = pool.query.mock.calls[pool.query.mock.calls.length - 1];
    expect(sql).toContain('head_sha = $');
    expect(params).toEqual(expect.arrayContaining(['task', 'task-1', 'abcdef1234567', 1, 1]));
  });

  test('FR9 risky approvals classify baseline and project deny paths', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ additional_deny_paths: ['docs/**'] }] });
    const result = await WorkPlanService.requiresRiskyApproval({
      projectId: 10,
      paths: ['backend/src/migrations/001.sql', 'docs/guide.md'],
      scopes: ['backend/src/migrations/**'],
    });
    expect(result.requiresApproval).toBe(true);
    expect(result.hits.length).toBeGreaterThanOrEqual(2);
    pool.query.mockResolvedValueOnce({ rows: [] });
    const safe = await WorkPlanService.requiresRiskyApproval({
      projectId: 10, paths: ['frontend/src/App.vue'], scopes: ['frontend/src/**'],
    });
    expect(safe.requiresApproval).toBe(false);
  });

  test('fg-173 FR1 lists bounded approval rows for a ticket and rejects invalid task filters', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ id: '9', ticket_id: '42', scope_type: 'plan', decision: 'approve' }],
    });
    const rows = await WorkPlanService.listApprovalsForTicket(42, { limit: 500 });
    expect(rows).toHaveLength(1);
    const [sql, params] = pool.query.mock.calls[pool.query.mock.calls.length - 1];
    expect(sql).toContain('FROM work_task_approvals');
    expect(sql).toContain('ORDER BY created_at DESC, id DESC');
    expect(sql).not.toContain('SELECT *');
    expect(params).toEqual([42, 200]);

    await expect(WorkPlanService.listApprovalsForTicket(42, { taskId: 'not-a-uuid' }))
      .rejects.toThrow(/UUID/);
  });

  test('fg-173 FR1 status exposes bounded pending integration-approval head and hits', async () => {
    const plan = {
      id: 'plan-1', project_id: 10, ticket_id: 42, version: 1,
      status: 'integrating', error_code: 'INTEGRATION_APPROVAL_REQUIRED',
      graph: { tasks: [] },
    };
    const service = new WorkPlanService.WorkPlanService();
    service.listPlansForTicket = jest.fn().mockResolvedValue([plan]);
    service.listTasksForPlan = jest.fn().mockResolvedValue([]);
    pool.query.mockResolvedValueOnce({
      rows: [{
        payload: {
          planId: 'plan-1',
          scopeType: 'integration',
          headSha: 'ABCDEF1234567',
          hits: [{ path: 'backend/src/migrations/001.sql', category: 'migrations' }, { bad: true }],
        },
      }],
    });
    const status = await service.getStatus({ ticketId: 42 });
    expect(status.pendingApproval).toEqual({
      scopeType: 'integration',
      headSha: 'abcdef1234567',
      hits: [
        { path: 'backend/src/migrations/001.sql', category: 'migrations' },
        { path: null, category: null },
      ],
    });
    const [sql, params] = pool.query.mock.calls[pool.query.mock.calls.length - 1];
    expect(sql).toContain("type = 'work.approval_required'");
    expect(params).toEqual([42, 'plan-1']);
  });

  test('fg-173 FR1 task-head escalation without an integration approval event yields no pendingApproval', async () => {
    const plan = {
      id: 'plan-1', project_id: 10, ticket_id: 42, version: 1,
      status: 'integrating', error_code: 'INTEGRATION_APPROVAL_REQUIRED',
      graph: { tasks: [] },
    };
    const service = new WorkPlanService.WorkPlanService();
    service.listPlansForTicket = jest.fn().mockResolvedValue([plan]);
    service.listTasksForPlan = jest.fn().mockResolvedValue([
      { id: 'task-1', task_key: 'a', status: 'awaiting_approval', error_code: 'APPROVAL_REQUIRED' },
    ]);
    pool.query.mockResolvedValueOnce({ rows: [] });
    const status = await service.getStatus({ ticketId: 42 });
    expect(status.pendingApproval).toBeNull();
    expect(status.tasks[0].status).toBe('awaiting_approval');
  });
});
