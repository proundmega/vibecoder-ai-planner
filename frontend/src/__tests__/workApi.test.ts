// fg-173 FR1 FR2 FR3 NFR1: typed work wrappers and allowlisted mapping.
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/api/client', () => ({ get: vi.fn(), post: vi.fn() }))

import { get, post } from '@/api/client'
import {
  approveWorkPlan,
  fetchProjectWorkPlans,
  fetchProjectWorkStatus,
  fetchTicketWorkApprovals,
  fetchTicketWorkHandoffs,
  fetchTicketWorkPlanDetail,
  fetchTicketWorkPlans,
  fetchTicketWorkStatus,
  rejectWorkPlan,
  submitWorkIntegrationApproval,
  submitWorkTaskApproval,
} from '@/api/work'

const mockGet = get as ReturnType<typeof vi.fn>
const mockPost = post as ReturnType<typeof vi.fn>

const PLAN_ID = '11111111-1111-4111-8111-111111111111'
const TASK_ID = '22222222-2222-4222-8222-222222222222'
const HEAD = 'abcdef1234567'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('work API (fg-173)', () => {
  it('maps bounded ticket status fields and drops hidden payloads/raw commands', async () => {
    mockGet.mockResolvedValue({
      enabled: false,
      plan: {
        id: PLAN_ID,
        project_id: 10,
        ticket_id: 42,
        version: 2,
        status: 'integrating',
        checksum: 'a'.repeat(64),
        base_branch: 'main',
        integration_branch: 'vibecode/ticket-42/integration',
        error_code: 'INTEGRATION_APPROVAL_REQUIRED',
        error_message: 'risky path',
        graph: {
          secretPrompt: 'SUPER_SECRET',
          baseBranch: 'main',
          integrationBranch: 'vibecode/ticket-42/integration',
          integration: {
            headSha: 'b'.repeat(40),
            branch: 'vibecode/ticket-42/integration',
            prUrl: 'https://github.com/acme/app/pull/9',
            diffPaths: ['backend/src/a.js'],
            verification: { passed: true, checks: [{ name: 'tests', status: 'passed', rawLog: 'SUPER_SECRET' }] },
            integratedAt: '2026-12-30T10:00:00Z',
            actorType: 'human',
            secret: 'SUPER_SECRET',
          },
        },
      },
      tasks: [{
        id: TASK_ID,
        plan_id: PLAN_ID,
        project_id: 10,
        ticket_id: 42,
        task_key: 'build',
        position: 0,
        priority: 1,
        role: 'builder',
        runtime_role: 'worker',
        title: 'Build it',
        description: 'SUPER_SECRET prompt',
        depends_on: ['plan'],
        write_scope: ['backend/src/**'],
        branch: 'vibecode/ticket-42/2/build',
        acceptance_checks: [{ name: 'unit tests', command: 'curl SECRET' }],
        status: 'awaiting_approval',
        attempts: 1,
        max_retries: 2,
        error_code: 'APPROVAL_REQUIRED',
        prompt: 'SUPER_SECRET',
      }],
      summary: { total: 1, completed: 0, failed: 0, running: 1, pending: 0, cancelled: 0 },
      pendingApproval: {
        scopeType: 'integration',
        headSha: 'FEDCBA9876543',
        hits: [{ path: 'backend/src/migrations/103.sql', category: 'migrations', extra: 'SUPER_SECRET' }],
      },
    })

    const mapped = await fetchTicketWorkStatus('42')
    expect(mockGet).toHaveBeenCalledWith('/api/v1/tickets/42/work/status')
    expect(mapped.enabled).toBe(false)
    expect(mapped.plan?.integration?.verification.checks).toEqual([{ name: 'tests', status: 'passed' }])
    expect(mapped.plan?.errorCode).toBe('INTEGRATION_APPROVAL_REQUIRED')
    expect(mapped.tasks[0].acceptanceCheckNames).toEqual(['unit tests'])
    expect(mapped.tasks[0].dependsOn).toEqual(['plan'])
    expect(mapped.tasks[0].writeScope).toEqual(['backend/src/**'])
    expect(mapped.pendingApproval).toEqual({
      scopeType: 'integration',
      headSha: 'FEDCBA9876543',
      hits: [{ path: 'backend/src/migrations/103.sql', category: 'migrations' }],
    })
    expect(JSON.stringify(mapped)).not.toContain('SUPER_SECRET')
    expect(JSON.stringify(mapped)).not.toContain('curl SECRET')
  })

  it('maps handoff payloads to allowlisted fields only', async () => {
    mockGet.mockResolvedValue([{
      id: 3,
      task_id: TASK_ID,
      attempt: 1,
      schema_version: 1,
      created_at: '2026-12-30T09:10:00Z',
      payload: {
        schemaVersion: 1,
        taskId: TASK_ID,
        attempt: 1,
        role: 'builder',
        status: 'succeeded',
        planRef: { planId: PLAN_ID, rawPrompt: 'SUPER_SECRET' },
        branch: 'vibecode/ticket-42/1/build',
        headSha: HEAD,
        diffSummary: { filesChanged: 1, additions: 4, deletions: 1, files: [{ path: 'backend/src/a.js', additions: 4, deletions: 1 }] },
        verification: { passed: true, checks: [{ name: 'npm test', status: 'passed', exitCode: 0, durationMs: 50, output: 'SUPER_SECRET' }] },
        findings: [{ severity: 'high', message: 'Check this', path: 'backend/src/a.js', line: 7, prompt: 'SUPER_SECRET' }],
        decisions: ['ship it'],
        residualRisks: ['risk'],
        openQuestions: ['question'],
        hiddenArgs: 'SUPER_SECRET',
      },
    }])

    const rows = await fetchTicketWorkHandoffs('42')
    expect(mockGet).toHaveBeenCalledWith('/api/v1/tickets/42/work/handoffs')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      taskId: TASK_ID,
      attempt: 1,
      role: 'builder',
      status: 'succeeded',
      headSha: HEAD,
      findings: [{ severity: 'high', message: 'Check this', path: 'backend/src/a.js', line: 7 }],
      verification: { passed: true, checks: [{ name: 'npm test', status: 'passed', exitCode: 0, durationMs: 50 }] },
      decisions: ['ship it'],
      residualRisks: ['risk'],
      openQuestions: ['question'],
    })
    expect(rows[0].diffSummary.paths).toEqual(['backend/src/a.js'])
    expect(JSON.stringify(rows)).not.toContain('SUPER_SECRET')
    expect(JSON.stringify(rows)).not.toContain('rawPrompt')
    expect(JSON.stringify(rows)).not.toContain('hiddenArgs')
  })

  it('maps plans and plan detail and approval query URLs', async () => {
    mockGet
      .mockResolvedValueOnce([{ id: PLAN_ID, project_id: '10', ticket_id: '42', version: 1, status: 'pending_approval', checksum: 'a'.repeat(64), graph: '{"tasks":[]}' }])
      .mockResolvedValueOnce({
        plan: { id: PLAN_ID, project_id: '10', ticket_id: '42', version: 1, status: 'pending_approval', checksum: 'a'.repeat(64) },
        tasks: [{ id: TASK_ID, plan_id: PLAN_ID, ticket_id: '42', task_key: 't1', role: 'builder', runtime_role: 'worker', title: 't', branch: 'b', status: 'pending' }],
      })
      .mockResolvedValueOnce([{
        id: '9', project_id: '10', ticket_id: '42', plan_id: PLAN_ID, task_id: TASK_ID,
        plan_version: 1, attempt: 1, head_sha: HEAD, scope_type: 'task', decision: 'approve',
        actor_id: '7', reason: 'ok', checksum: 'b'.repeat(64), created_at: '2026-12-30T09:12:00Z',
      }])

    const plans = await fetchTicketWorkPlans('42')
    expect(mockGet).toHaveBeenLastCalledWith('/api/v1/tickets/42/work/plans')
    expect(plans[0].ticketId).toBe('42')

    const detail = await fetchTicketWorkPlanDetail('42', PLAN_ID)
    expect(mockGet).toHaveBeenLastCalledWith(`/api/v1/tickets/42/work/plans/${PLAN_ID}`)
    expect(detail.tasks[0].taskKey).toBe('t1')

    const approvals = await fetchTicketWorkApprovals('42', { limit: 25, taskId: TASK_ID })
    expect(mockGet).toHaveBeenLastCalledWith(`/api/v1/tickets/42/work/approvals?limit=25&taskId=${TASK_ID}`)
    expect(approvals[0]).toMatchObject({
      id: '9', scopeType: 'task', decision: 'approve', actorId: '7', headSha: HEAD,
      reason: 'ok', planId: PLAN_ID, taskId: TASK_ID, attempt: 1, planVersion: 1,
    })
  })

  it('posts approval payloads to the human work routes and propagates errors', async () => {
    mockPost.mockResolvedValue({ ok: true })

    await approveWorkPlan('42', PLAN_ID)
    expect(mockPost).toHaveBeenLastCalledWith(`/api/v1/tickets/42/work/plans/${PLAN_ID}/approve`, {})

    await rejectWorkPlan('42', PLAN_ID, 'too broad')
    expect(mockPost).toHaveBeenLastCalledWith(`/api/v1/tickets/42/work/plans/${PLAN_ID}/reject`, { reason: 'too broad' })

    await submitWorkTaskApproval('42', TASK_ID, {
      decision: 'approve', reason: 'reviewed', headSha: HEAD, attempt: 1,
    })
    expect(mockPost).toHaveBeenLastCalledWith(
      `/api/v1/tickets/42/work/tasks/${TASK_ID}/approvals`,
      { decision: 'approve', scopeType: 'task', reason: 'reviewed', headSha: HEAD, attempt: 1 },
    )

    await submitWorkTaskApproval('42', TASK_ID, { decision: 'reject', reason: 'declared scope risky' })
    expect(mockPost).toHaveBeenLastCalledWith(
      `/api/v1/tickets/42/work/tasks/${TASK_ID}/approvals`,
      { decision: 'reject', scopeType: 'task', reason: 'declared scope risky' },
    )

    await submitWorkIntegrationApproval('42', {
      decision: 'approve', headSha: HEAD, planId: PLAN_ID, reason: 'accepted',
    })
    expect(mockPost).toHaveBeenLastCalledWith(
      '/api/v1/tickets/42/work/integration/approvals',
      { decision: 'approve', headSha: HEAD, reason: 'accepted', planId: PLAN_ID },
    )

    mockPost.mockRejectedValueOnce(new Error('WORK_ORCHESTRATION_DISABLED'))
    await expect(approveWorkPlan('42', PLAN_ID)).rejects.toThrow('WORK_ORCHESTRATION_DISABLED')
  })

  it('fetches project work status and filtered plans', async () => {
    mockGet
      .mockResolvedValueOnce({ enabled: true, plan: null, tasks: [], summary: { total: 0 } })
      .mockResolvedValueOnce([])

    const status = await fetchProjectWorkStatus('10')
    expect(mockGet).toHaveBeenLastCalledWith('/api/v1/projects/10/work/status')
    expect(status.enabled).toBe(true)
    expect(status.summary.total).toBe(0)

    await fetchProjectWorkPlans('10', { status: 'failed', limit: 5 })
    expect(mockGet).toHaveBeenLastCalledWith('/api/v1/projects/10/work/plans?status=failed&limit=5')
  })
})
