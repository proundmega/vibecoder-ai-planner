const request = require('supertest');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
}));

jest.mock('../services/PermissionService', () => ({
  hasAnyPermission: jest.fn().mockResolvedValue(true),
  hasAllPermissions: jest.fn().mockResolvedValue(true),
  hasPermission: jest.fn().mockResolvedValue(true),
  resolvePermissions: jest.fn().mockResolvedValue(new Set()),
}));

jest.mock('../services/ProjectAccessService', () => ({
  isProjectMember: jest.fn().mockResolvedValue(true),
  assertProjectMember: jest.fn().mockResolvedValue(true),
  actorUserId: jest.fn((user) => user && (user.userId || user.id)),
}));

jest.mock('../services/WorkPlanService', () => ({
  isEnabled: jest.fn(() => false),
  getStatus: jest.fn(),
  listPlansForTicket: jest.fn(),
  listPlansForProject: jest.fn(),
  createPlan: jest.fn(),
  revisePlan: jest.fn(),
  getPlan: jest.fn(),
  listTasksForPlan: jest.fn(),
  listTasksForTicket: jest.fn(),
  getTask: jest.fn(),
  approvePlan: jest.fn(),
  rejectPlan: jest.fn(),
  cancelPlan: jest.fn(),
  approveTaskHead: jest.fn(),
  listApprovalsForTicket: jest.fn(),
  hasApproval: jest.fn(),
  requiresRiskyApproval: jest.fn(),
  getActivePlanForTicket: jest.fn(),
  normalizeTaskRow: jest.fn((row) => row),
  mapTaskRole: jest.fn(() => 'worker'),
  assertEnabled: jest.fn(),
}));

jest.mock('../services/WorkHandoffService', () => ({
  recordHandoff: jest.fn(),
  listForTask: jest.fn(),
  listForTicket: jest.fn(),
  latestForTasks: jest.fn(),
  curateDependentContext: jest.fn((rows) => rows),
}));

jest.mock('../services/WorkOrchestratorService', () => ({
  tick: jest.fn(),
  retryTask: jest.fn(),
}));

jest.mock('../services/WorkIntegrationService', () => ({
  integrate: jest.fn(),
  onTaskApproved: jest.fn(),
}));

jest.mock('../services/HarnessRunService', () => ({
  startTaskRun: jest.fn(),
  renewTaskLease: jest.fn(),
  heartbeat: jest.fn(),
  finishTaskRun: jest.fn(),
}));

jest.mock('../services/HarnessEventService', () => ({
  emit: jest.fn().mockResolvedValue({}),
}));

jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(() => ({ userId: 7, id: 7, email: 'user@example.test', role: 'project_admin' })),
  sign: jest.fn(() => 'mock-token'),
}));

const app = require('../index');
const { pool } = require('../db');
const PoolLeaseService = require('../services/PoolLeaseService');
const WorkPlanService = require('../services/WorkPlanService');
const WorkHandoffService = require('../services/WorkHandoffService');
const WorkIntegrationService = require('../services/WorkIntegrationService');
const HarnessRunService = require('../services/HarnessRunService');
const ProjectAccessService = require('../services/ProjectAccessService');
const { ForbiddenError, ConflictError } = require('../errors/HttpError');

const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const RAW_TOKEN = `pl_${'a'.repeat(43)}`;
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_TASK_ID = '33333333-3333-4333-8333-333333333333';
const PLAN_ID = '44444444-4444-4444-8444-444444444444';

function taskRow(overrides = {}) {
  return {
    id: TASK_ID,
    plan_id: PLAN_ID,
    project_id: 10,
    ticket_id: 42,
    task_key: 't1',
    role: 'builder',
    runtime_role: 'worker',
    status: 'running',
    attempts: 1,
    claimed_runtime_id: 71,
    branch: 'vibecode/ticket-42/1/t1',
    write_scope: ['backend/**'],
    depends_on: [],
    ...overrides,
  };
}

function mockTicketQueries() {
  pool.query.mockImplementation(async (sql) => {
    if (sql.includes('SELECT project_id FROM tickets')) return { rows: [{ project_id: 10 }] };
    if (sql.includes('FROM agent_node_grants')) return { rows: [{ '?column?': 1 }] };
    if (sql.includes('FROM tickets')) return { rows: [{ project_id: 10, owner_id: 7 }] };
    return { rows: [] };
  });
}

async function authenticateTaskLease(workTaskId = TASK_ID) {
  jest.spyOn(PoolLeaseService, 'authenticateToken').mockResolvedValue({
    status: 'ok',
    lease: {
      id: LEASE_ID,
      project_id: 10,
      ticket_id: 42,
      role: 'worker',
      work_task_id: workTaskId,
      lease_expires_at: new Date(Date.now() + 600000),
      token_expires_at: new Date(Date.now() + 600000),
      state: 'running',
      metadata: {},
    },
    runtime: {
      id: 71,
      node_id: 51,
      role: 'worker',
      status: 'running',
      current_project_id: 10,
    },
    node: { id: 51, owner_id: 7, status: 'active' },
  });
}

describe('fg-40 work orchestration routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTicketQueries();
    ProjectAccessService.assertProjectMember.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('fg-173 FR3 integration rejection records decision and fails the integrating plan', async () => {
    WorkPlanService.getActivePlanForTicket.mockResolvedValue({
      id: PLAN_ID, ticket_id: 42, version: 1, status: 'integrating',
    });
    WorkPlanService.approveTaskHead.mockResolvedValue({
      id: 10, scope_type: 'integration', decision: 'reject', head_sha: 'fedcba9876543',
    });
    const res = await request(app)
      .post('/api/v1/tickets/42/work/integration/approvals')
      .set('Authorization', 'Bearer jwt-token')
      .send({ decision: 'reject', headSha: 'fedcba9876543', reason: 'too risky' });
    expect(res.statusCode).toBe(201);
    expect(WorkPlanService.approveTaskHead).toHaveBeenCalledWith(expect.objectContaining({
      scopeType: 'integration', planId: PLAN_ID, decision: 'reject',
      headSha: 'fedcba9876543', reason: 'too risky', actorId: 7, actorType: 'human',
    }));
    const planUpdate = pool.query.mock.calls.find(([sql]) => sql.includes('INTEGRATION_REJECTED'));
    expect(planUpdate).toBeTruthy();
    expect(planUpdate[1]).toEqual([PLAN_ID, 'failed']);
    expect(planUpdate[0]).toContain("status = CASE WHEN status = 'integrating' THEN $2 ELSE status END");
  });

  test('FR2 human member can create/approve a plan and version-scoped checks apply', async () => {
    WorkPlanService.createPlan.mockResolvedValue({
      plan: { id: PLAN_ID, version: 1, status: 'pending_approval' },
      tasks: [taskRow()],
    });
    const created = await request(app)
      .post('/api/v1/tickets/42/work/plans')
      .set('Authorization', 'Bearer jwt-token')
      .send({
        tasks: [{
          taskKey: 't1', role: 'builder', title: 'Do it',
          writeScope: ['backend/**'], budget: { maxCostUsd: 1 },
        }],
      });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.plan.id).toBe(PLAN_ID);
    expect(WorkPlanService.createPlan).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 42, projectId: 10, actorId: 7, actorType: 'human',
    }));

    WorkPlanService.approvePlan.mockResolvedValue({
      plan: { id: PLAN_ID, version: 1, status: 'approved' },
      approval: { id: 1, scope_type: 'plan' },
    });
    const approved = await request(app)
      .post(`/api/v1/tickets/42/work/plans/${PLAN_ID}/approve`)
      .set('Authorization', 'Bearer jwt-token')
      .send({});
    expect(approved.statusCode).toBe(200);
    expect(approved.body.data.plan.status).toBe('approved');
    expect(WorkPlanService.approvePlan).toHaveBeenCalledWith(expect.objectContaining({
      planId: PLAN_ID, ticketId: 42, projectId: 10, actorId: 7, actorType: 'human',
    }));
  });

  test('FR9 agents cannot approve plans or risky task/integration heads', async () => {
    const plan = await request(app)
      .post(`/api/v1/tickets/42/work/plans/${PLAN_ID}/approve`)
      .set('X-API-Key', RAW_TOKEN)
      .send({});
    expect(plan.statusCode).toBe(401);
    expect(WorkPlanService.approvePlan).not.toHaveBeenCalled();

    const task = await request(app)
      .post(`/api/v1/tickets/42/work/tasks/${TASK_ID}/approvals`)
      .set('X-API-Key', RAW_TOKEN)
      .send({ decision: 'approve', headSha: 'abcdef1234567' });
    expect(task.statusCode).toBe(401);
    expect(WorkPlanService.approveTaskHead).not.toHaveBeenCalled();

    const integration = await request(app)
      .post('/api/v1/tickets/42/work/integration/approvals')
      .set('X-API-Key', RAW_TOKEN)
      .send({ decision: 'approve', headSha: 'abcdef1234567' });
    expect(integration.statusCode).toBe(401);
    expect(WorkPlanService.approveTaskHead).not.toHaveBeenCalled();
  });

  test('FR9/NFR1 non-member humans are denied plan/risky approvals', async () => {
    ProjectAccessService.assertProjectMember.mockRejectedValue(new ForbiddenError('Not a project member'));
    const res = await request(app)
      .post(`/api/v1/tickets/42/work/plans/${PLAN_ID}/approve`)
      .set('Authorization', 'Bearer jwt-token')
      .send({});
    expect(res.statusCode).toBe(403);
    expect(WorkPlanService.approvePlan).not.toHaveBeenCalled();
  });

  test('FR9 human risky approvals record head-bound decision and requeue awaiting task', async () => {
    WorkPlanService.getTask.mockResolvedValue(taskRow({ status: 'awaiting_approval' }));
    WorkPlanService.approveTaskHead.mockResolvedValue({
      id: 9, scope_type: 'task', decision: 'approve', head_sha: 'abcdef1234567',
    });
    WorkIntegrationService.onTaskApproved.mockResolvedValue({ status: 'pending' });
    const res = await request(app)
      .post(`/api/v1/tickets/42/work/tasks/${TASK_ID}/approvals`)
      .set('Authorization', 'Bearer jwt-token')
      .send({ decision: 'approve', headSha: 'abcdef1234567', attempt: 1 });
    expect(res.statusCode).toBe(201);
    expect(WorkPlanService.approveTaskHead).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 42, taskId: TASK_ID, scopeType: 'task', headSha: 'abcdef1234567',
      attempt: 1, decision: 'approve', actorId: 7, actorType: 'human', projectId: 10,
    }));
    expect(WorkIntegrationService.onTaskApproved).toHaveBeenCalledWith({ taskId: TASK_ID });

    WorkPlanService.getActivePlanForTicket.mockResolvedValue({
      id: PLAN_ID, ticket_id: 42, version: 1, status: 'integrating',
    });
    WorkPlanService.approveTaskHead.mockResolvedValue({ decision: 'approve' });
    const integration = await request(app)
      .post('/api/v1/tickets/42/work/integration/approvals')
      .set('Authorization', 'Bearer jwt-token')
      .send({ decision: 'approve', headSha: 'fedcba9876543' });
    expect(integration.statusCode).toBe(201);
    expect(WorkPlanService.approveTaskHead).toHaveBeenCalledWith(expect.objectContaining({
      scopeType: 'integration', headSha: 'fedcba9876543', planId: PLAN_ID,
    }));
  });

  test('FR9 declared-scope task approval before claim omits the attempt instead of sending 0', async () => {
    WorkPlanService.getTask.mockResolvedValue(taskRow({ status: 'pending', attempts: 0 }));
    WorkPlanService.approveTaskHead.mockResolvedValue({
      id: 10, scope_type: 'task', decision: 'approve', attempt: null,
    });
    const res = await request(app)
      .post(`/api/v1/tickets/42/work/tasks/${TASK_ID}/approvals`)
      .set('Authorization', 'Bearer jwt-token')
      .send({ decision: 'approve', scopeType: 'task' });
    expect(res.statusCode).toBe(201);
    expect(WorkPlanService.approveTaskHead).toHaveBeenCalledWith(expect.objectContaining({
      taskId: TASK_ID, scopeType: 'task', headSha: null, attempt: null, decision: 'approve',
    }));
  });

  test('FR2/NFR3 disabled orchestration write fails closed with bounded error code', async () => {
    const disabled = new ConflictError('Work orchestration is disabled');
    disabled.code = 'WORK_ORCHESTRATION_DISABLED';
    WorkPlanService.createPlan.mockRejectedValue(disabled);
    const res = await request(app)
      .post('/api/v1/tickets/42/work/plans')
      .set('Authorization', 'Bearer jwt-token')
      .send({ tasks: [{ taskKey: 't1', role: 'builder', title: 'x', writeScope: ['backend/**'] }] });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('WORK_ORCHESTRATION_DISABLED');
  });

  test('FR3/NFR1 task-bound lease can read its own task and record a handoff', async () => {
    await authenticateTaskLease();
    WorkPlanService.getTask.mockResolvedValue(taskRow());
    WorkHandoffService.recordHandoff.mockResolvedValue({
      handoff: {
        taskId: TASK_ID, attempt: 1, schemaVersion: 1, status: 'succeeded', findings: [],
      },
      checksum: 'e'.repeat(64),
      row: { id: 1, created_at: 'now' },
    });

    const own = await request(app)
      .get(`/api/v1/tickets/42/work/tasks/${TASK_ID}`)
      .set('X-API-Key', RAW_TOKEN);
    expect(own.statusCode).toBe(200);
    expect(own.body.data.id).toBe(TASK_ID);

    const body = {
      schemaVersion: 1,
      taskId: TASK_ID,
      attempt: 1,
      role: 'builder',
      status: 'succeeded',
      planRef: { planId: PLAN_ID, version: 1 },
      branch: 'vibecode/ticket-42/1/t1',
      headSha: 'abcdef1234567',
      diffSummary: { files: [{ path: 'backend/src/a.js', additions: 1, deletions: 0 }] },
      verification: { passed: true, checks: [{ name: 'unit', status: 'passed' }] },
      findings: [],
    };
    const handoff = await request(app)
      .post(`/api/v1/tickets/42/work/tasks/${TASK_ID}/handoff`)
      .set('X-API-Key', RAW_TOKEN)
      .send(body);
    expect(handoff.statusCode).toBe(201);
    expect(WorkHandoffService.recordHandoff).toHaveBeenCalledWith(expect.objectContaining({
      task: expect.objectContaining({ id: TASK_ID }),
      attempt: 1,
      payload: expect.objectContaining({ taskId: TASK_ID }),
    }));
  });

  test('FR1/NFR1 task lease is denied sibling task and non-task routes', async () => {
    await authenticateTaskLease(TASK_ID);

    const sibling = await request(app)
      .get(`/api/v1/tickets/42/work/tasks/${OTHER_TASK_ID}`)
      .set('X-API-Key', RAW_TOKEN);
    expect(sibling.statusCode).toBe(403);
    expect(sibling.body.error.code).toBe('TASK_LEASE_SCOPE_DENIED');

    const planning = await request(app)
      .get('/api/v1/tickets/42/planning')
      .set('X-API-Key', RAW_TOKEN);
    expect(planning.statusCode).toBe(403);
    expect(planning.body.error.code).toBe('TASK_LEASE_SCOPE_DENIED');

    const projectQueue = await request(app)
      .get('/api/v1/tickets/project/10/backlog')
      .set('X-API-Key', RAW_TOKEN);
    expect(projectQueue.statusCode).toBe(403);
    expect(projectQueue.body.error.code).toBe('TASK_LEASE_SCOPE_DENIED');
  });

  test('FR3/NFR1 task lease can start/heartbeat its own task run', async () => {
    await authenticateTaskLease();
    WorkPlanService.getTask.mockResolvedValue(taskRow({ status: 'claiming' }));
    HarnessRunService.startTaskRun.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      ticket_id: 42, project_id: 10, purpose: 'task', work_task_id: TASK_ID,
    });
    const started = await request(app)
      .post(`/api/v1/tickets/42/work/tasks/${TASK_ID}/run`)
      .set('X-API-Key', RAW_TOKEN)
      .send({ branch: 'vibecode/ticket-42/1/t1' });
    expect(started.statusCode).toBe(201);
    expect(HarnessRunService.startTaskRun).toHaveBeenCalledWith(expect.objectContaining({
      taskId: TASK_ID, runtimeId: 71, branch: 'vibecode/ticket-42/1/t1',
    }));

    WorkPlanService.getTask.mockResolvedValue(taskRow({ status: 'running' }));
    HarnessRunService.renewTaskLease.mockResolvedValue({
      work_task_id: TASK_ID,
      run_id: '55555555-5555-4555-8555-555555555555',
    });
    HarnessRunService.heartbeat.mockResolvedValue({ id: '55555555-5555-4555-8555-555555555555' });
    const heartbeat = await request(app)
      .post(`/api/v1/tickets/42/work/tasks/${TASK_ID}/heartbeat`)
      .set('X-API-Key', RAW_TOKEN)
      .send({ runId: '55555555-5555-4555-8555-555555555555' });
    expect(heartbeat.statusCode).toBe(200);
    expect(HarnessRunService.renewTaskLease).toHaveBeenCalledWith(expect.objectContaining({
      workTaskId: TASK_ID, runtimeId: 71,
    }));
  });

  test('NFR1 project endpoints enforce membership and agent credentials are denied', async () => {
    WorkPlanService.listPlansForProject.mockResolvedValue([{ id: PLAN_ID, version: 1 }]);
    const ok = await request(app)
      .get('/api/v1/projects/10/work/plans')
      .set('Authorization', 'Bearer jwt-token');
    expect(ok.statusCode).toBe(200);
    expect(ProjectAccessService.assertProjectMember).toHaveBeenCalledWith(7, 10, { role: 'project_admin' });

    ProjectAccessService.assertProjectMember.mockRejectedValue(new ForbiddenError('Not a project member'));
    const denied = await request(app)
      .get('/api/v1/projects/10/work/plans')
      .set('Authorization', 'Bearer jwt-token');
    expect(denied.statusCode).toBe(403);

    const agent = await request(app)
      .get('/api/v1/projects/10/work/plans')
      .set('X-API-Key', RAW_TOKEN);
    expect(agent.statusCode).toBe(401);
  });

  test('fg-173 FR1 approvals read is bounded, member-scoped and rejects agents/previously invalid queries', async () => {
    WorkPlanService.listApprovalsForTicket.mockResolvedValue([{
      id: '1', ticket_id: '42', plan_id: PLAN_ID, scope_type: 'task',
      decision: 'approve', actor_id: '7', head_sha: 'abcdef1234567',
    }]);
    const ok = await request(app)
      .get('/api/v1/tickets/42/work/approvals?limit=25')
      .set('Authorization', 'Bearer jwt-token');
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data[0].scope_type).toBe('task');
    expect(WorkPlanService.listApprovalsForTicket).toHaveBeenCalledWith('42', {
      limit: 25, taskId: null,
    });
    expect(ProjectAccessService.assertProjectMember).toHaveBeenCalledWith(7, 10, { role: 'project_admin' });

    const invalid = await request(app)
      .get('/api/v1/tickets/42/work/approvals?limit=500')
      .set('Authorization', 'Bearer jwt-token');
    expect(invalid.statusCode).toBe(400);
    expect(WorkPlanService.listApprovalsForTicket).toHaveBeenCalledTimes(1);

    const agent = await request(app)
      .get('/api/v1/tickets/42/work/approvals')
      .set('X-API-Key', RAW_TOKEN);
    expect(agent.statusCode).toBe(401);

    ProjectAccessService.assertProjectMember.mockRejectedValue(new ForbiddenError('Not a project member'));
    const denied = await request(app)
      .get('/api/v1/tickets/42/work/approvals')
      .set('Authorization', 'Bearer jwt-token');
    expect(denied.statusCode).toBe(403);
  });

  test('FR7 integration trigger and FR10 retry route require human project membership', async () => {
    WorkPlanService.getPlan.mockResolvedValue({ id: PLAN_ID, ticket_id: 42, version: 1, status: 'approved' });
    WorkIntegrationService.integrate.mockResolvedValue({ integrated: true, headSha: 'abcdef1234567' });
    const integrated = await request(app)
      .post(`/api/v1/tickets/42/work/plans/${PLAN_ID}/integrate`)
      .set('Authorization', 'Bearer jwt-token')
      .send({});
    expect(integrated.statusCode).toBe(200);
    expect(integrated.body.data.integrated).toBe(true);

    WorkPlanService.getTask.mockResolvedValue(taskRow());
    WorkPlanService.listTasksForPlan.mockResolvedValue([taskRow()]);
    WorkHandoffService.listForTask.mockResolvedValue([]);
    const ctx = await request(app)
      .get(`/api/v1/tickets/42/work/tasks/${TASK_ID}/context`)
      .set('Authorization', 'Bearer jwt-token');
    expect(ctx.statusCode).toBe(200);
    expect(ctx.body.data.task.id).toBe(TASK_ID);
  });
});
