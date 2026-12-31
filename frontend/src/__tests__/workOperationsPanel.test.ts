// fg-173 FR2 FR3 NFR1: bounded read/approve panel states, payloads and mapping.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  approveWorkPlan: vi.fn(),
  fetchTicketWorkApprovals: vi.fn(),
  fetchTicketWorkHandoffs: vi.fn(),
  fetchTicketWorkPlanDetail: vi.fn(),
  fetchTicketWorkPlans: vi.fn(),
  fetchTicketWorkStatus: vi.fn(),
  rejectWorkPlan: vi.fn(),
  submitWorkIntegrationApproval: vi.fn(),
  submitWorkTaskApproval: vi.fn(),
}))

vi.mock('@/api/work', () => api)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { value: { id: '7', name: 'Ada', email: 'ada@example.com', role: 'project_admin' } },
  }),
}))

import WorkOperationsPanel from '@/components/WorkOperationsPanel.vue'

enableAutoUnmount(afterEach)

const TASK_ID = '22222222-2222-4222-8222-222222222222'
const TASK_2_ID = '33333333-3333-4333-8333-333333333333'
const PLAN_ID = '11111111-1111-4111-8111-111111111111'
const OLD_PLAN_ID = '44444444-4444-4444-8444-444444444444'
const HEAD = 'abcdef1234567'

function plan(overrides: Record<string, unknown> = {}) {
  return {
    id: PLAN_ID,
    projectId: '10',
    ticketId: '42',
    version: 1,
    status: 'pending_approval',
    checksum: 'a'.repeat(64),
    baseBranch: 'main',
    integrationBranch: 'vibecode/ticket-42/integration',
    rejectionReason: null,
    errorCode: null,
    errorMessage: null,
    approvedBy: null,
    approvedAt: null,
    rejectedBy: null,
    rejectedAt: null,
    createdBy: '7',
    createdAt: '2026-12-30T09:00:00Z',
    updatedAt: '2026-12-30T09:00:00Z',
    integration: null,
    ...overrides,
  }
}

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: TASK_ID,
    planId: PLAN_ID,
    projectId: '10',
    ticketId: '42',
    taskKey: 'build',
    position: 0,
    priority: 0,
    role: 'builder',
    runtimeRole: 'worker',
    title: 'Implement the feature',
    dependsOn: ['plan'],
    writeScope: ['backend/src/**'],
    baseBranch: 'main',
    baseSha: null,
    branch: 'vibecode/ticket-42/1/build',
    acceptanceCheckNames: ['npm test'],
    status: 'pending',
    attempts: 0,
    maxRetries: 1,
    errorCode: null,
    startedAt: null,
    finishedAt: null,
    updatedAt: '2026-12-30T09:00:00Z',
    ...overrides,
  }
}

function handoff(overrides: Record<string, unknown> = {}) {
  return {
    id: '9',
    taskId: TASK_ID,
    attempt: 1,
    schemaVersion: 1,
    role: 'builder',
    status: 'succeeded',
    branch: 'vibecode/ticket-42/1/build',
    headSha: HEAD,
    diffSummary: { filesChanged: 1, additions: 10, deletions: 2, paths: ['backend/src/feature.js'] },
    verification: {
      passed: true,
      checks: [{ name: 'npm test', status: 'passed', exitCode: 0, durationMs: 1200 }],
    },
    findings: [{ severity: 'low', message: 'Minor follow-up', path: 'backend/src/feature.js', line: 12 }],
    decisions: ['Keep API additive'],
    residualRisks: ['No live smoke'],
    openQuestions: ['Need docs?'],
    createdAt: '2026-12-30T09:10:00Z',
    ...overrides,
  }
}

function approval(overrides: Record<string, unknown> = {}) {
  return {
    id: '5',
    projectId: '10',
    ticketId: '42',
    planId: PLAN_ID,
    taskId: TASK_ID,
    planVersion: 1,
    attempt: 1,
    headSha: HEAD,
    scopeType: 'task',
    decision: 'approve',
    actorId: '7',
    reason: 'reviewed exact head',
    checksum: 'b'.repeat(64),
    createdAt: '2026-12-30T09:12:00Z',
    ...overrides,
  }
}

function status(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    plan: plan({ status: 'approved' }),
    tasks: [task(), task({ id: TASK_2_ID, taskKey: 'review', role: 'reviewer', runtimeRole: 'reviewer', writeScope: [], dependsOn: ['build'], status: 'ready' })],
    summary: { total: 2, completed: 0, failed: 0, running: 0, pending: 2, cancelled: 0 },
    pendingApproval: null,
    ...overrides,
  }
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(WorkOperationsPanel, {
    props: { ticketId: '42', projectId: '10', canApprove: true, ...props },
    global: { stubs: { 'router-link': { template: '<a class="router-link-stub"><slot /></a>' } } },
  })
}

describe('WorkOperationsPanel (fg-173)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchTicketWorkStatus.mockResolvedValue(status())
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'approved' })])
    api.fetchTicketWorkHandoffs.mockResolvedValue([handoff()])
    api.fetchTicketWorkApprovals.mockResolvedValue([approval()])
    api.approveWorkPlan.mockResolvedValue({})
    api.rejectWorkPlan.mockResolvedValue({})
    api.submitWorkTaskApproval.mockResolvedValue({})
    api.submitWorkIntegrationApproval.mockResolvedValue({})
  })

  it('renders plans, task DAG fields, handoffs/findings/verification, approvals and integration PR evidence', async () => {
    const integrated = plan({
      status: 'completed',
      integration: {
        headSha: 'b'.repeat(40),
        branch: 'vibecode/ticket-42/integration',
        prUrl: 'https://github.com/acme/app/pull/9',
        diffPaths: ['backend/src/feature.js'],
        verification: {
          passed: true,
          checks: [{ name: 'combined tests', status: 'passed' }],
        },
        integratedAt: '2026-12-30T10:00:00Z',
        actorType: 'human',
        reviewRequestError: null,
      },
    })
    api.fetchTicketWorkStatus.mockResolvedValue(status({ plan: integrated }))
    api.fetchTicketWorkPlans.mockResolvedValue([integrated])

    const wrapper = mountPanel()
    await flushPromises()

    expect(api.fetchTicketWorkStatus).toHaveBeenCalledWith('42')
    expect(api.fetchTicketWorkApprovals).toHaveBeenCalledWith('42', { limit: 100 })
    const text = wrapper.text()
    expect(text).toContain('Multi-Agent Work')
    expect(text).toContain('Plan v1')
    expect(text).toContain('build')
    expect(text).toContain('Implement the feature')
    expect(text).toContain('builder → worker')
    expect(text).toContain('Attempts: 0 / retries 1')
    expect(text).toContain('backend/src/**')
    expect(text).toContain('Depends on:')
    expect(text).toContain('plan')
    expect(text).toContain('None (read-only)')
    expect(text).toContain('npm test')
    expect(text).toContain('Verification passed')
    expect(text).toContain('backend/src/feature.js')
    expect(text).toContain('Minor follow-up')
    expect(text).toContain('Keep API additive')
    expect(text).toContain('No live smoke')
    expect(text).toContain('reviewed exact head')
    expect(text).toContain('combined tests')
    expect(text).toContain('Acting as:')
    expect(text).toContain('Ada (project_admin)')

    const pr = wrapper.get('[data-testid="work-integration-pr"]')
    expect(pr.attributes('href')).toBe('https://github.com/acme/app/pull/9')
    expect(pr.attributes('rel')).toContain('noopener')
    expect(wrapper.find('[data-testid="work-project-link"]').exists()).toBe(true)
  })

  it('shows the default-off state and disables approval actions', async () => {
    api.fetchTicketWorkStatus.mockResolvedValue(status({ enabled: false }))
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'pending_approval' })])
    api.fetchTicketWorkHandoffs.mockResolvedValue([])
    api.fetchTicketWorkApprovals.mockResolvedValue([])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.get('[data-testid="work-disabled"]').text()).toContain('WORK_ORCHESTRATION_ENABLED=false')
    expect(wrapper.find('[data-testid="work-enabled"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="approve-plan"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="work-actions-disabled"]').exists()).toBe(true)
  })

  it('shows empty and loading/error states', async () => {
    api.fetchTicketWorkStatus.mockResolvedValueOnce({
      enabled: true,
      plan: null,
      tasks: [],
      summary: { total: 0, completed: 0, failed: 0, running: 0, pending: 0, cancelled: 0 },
      pendingApproval: null,
    })
    api.fetchTicketWorkPlans.mockResolvedValueOnce([])
    api.fetchTicketWorkHandoffs.mockResolvedValueOnce([])
    api.fetchTicketWorkApprovals.mockResolvedValueOnce([])

    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.get('[data-testid="work-empty"]').text()).toContain('No multi-agent work plan')
    expect(wrapper.find('[data-testid="work-handoffs-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="work-approvals-empty"]').exists()).toBe(true)

    api.fetchTicketWorkStatus.mockRejectedValueOnce(new Error('work service unavailable'))
    const failed = mountPanel()
    await flushPromises()
    expect(failed.get('[data-testid="work-error"]').text()).toContain('work service unavailable')
  })

  it('hides approval controls without update permission while keeping status visible', async () => {
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: plan({ status: 'pending_approval' }),
      tasks: [task({ status: 'awaiting_approval', attempts: 1 })],
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'pending_approval' })])

    const wrapper = mountPanel({ canApprove: false })
    await flushPromises()

    expect(wrapper.find('[data-testid="work-no-permission"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="approve-plan"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="approve-task-' + TASK_ID + '"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="task-approval-disabled-' + TASK_ID + '"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Implement the feature')
  })

  it('approves and rejects a pending plan with rationale validation and payloads', async () => {
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: plan({ status: 'pending_approval' }),
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'pending_approval' })])

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.get('[data-testid="reject-plan"]').trigger('click')
    await flushPromises()
    expect(api.rejectWorkPlan).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="work-action-error"]').text()).toContain('rationale is required')

    await wrapper.get('[data-testid="plan-reason"]').setValue('Scopes are too broad')
    await wrapper.get('[data-testid="reject-plan"]').trigger('click')
    await flushPromises()
    expect(api.rejectWorkPlan).toHaveBeenCalledWith('42', PLAN_ID, 'Scopes are too broad')

    await wrapper.get('[data-testid="approve-plan"]').trigger('click')
    await flushPromises()
    expect(api.approveWorkPlan).toHaveBeenCalledWith('42', PLAN_ID)
    expect(api.fetchTicketWorkStatus.mock.calls.length).toBeGreaterThan(1)
  })

  it('records task head-bound approvals with required rationale and reloads', async () => {
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: plan({ status: 'running' }),
      tasks: [task({ status: 'awaiting_approval', attempts: 1, errorCode: 'APPROVAL_REQUIRED' })],
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'running' })])

    const wrapper = mountPanel()
    await flushPromises()

    const approve = wrapper.get(`[data-testid="approve-task-${TASK_ID}"]`)
    await approve.trigger('click')
    await flushPromises()
    expect(api.submitWorkTaskApproval).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="work-action-error"]').text()).toContain('rationale is required')

    await wrapper.get(`[data-testid="task-head-sha-${TASK_ID}"]`).setValue('not-a-sha')
    await wrapper.get(`[data-testid="task-reason-${TASK_ID}"]`).setValue('Reviewed head')
    await approve.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="work-action-error"]').text()).toContain('Head SHA')

    await wrapper.get(`[data-testid="task-head-sha-${TASK_ID}"]`).setValue(HEAD)
    await approve.trigger('click')
    await flushPromises()
    expect(api.submitWorkTaskApproval).toHaveBeenCalledWith('42', TASK_ID, {
      decision: 'approve',
      scopeType: 'task',
      reason: 'Reviewed head',
      headSha: HEAD,
      attempt: 1,
    })
  })

  it('approves an integration head with the pending head SHA and shows migration hits', async () => {
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: plan({ status: 'integrating', errorCode: 'INTEGRATION_APPROVAL_REQUIRED' }),
      tasks: [task({ status: 'completed', attempts: 1 })],
      pendingApproval: {
        scopeType: 'integration',
        headSha: 'fedcba9876543',
        hits: [{ path: 'backend/src/migrations/103.sql', category: 'migrations' }],
      },
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([
      plan({ status: 'integrating', errorCode: 'INTEGRATION_APPROVAL_REQUIRED' }),
    ])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.get('[data-testid="integration-head-sha"]').element).toHaveProperty('value', 'fedcba9876543')
    expect(wrapper.get('[data-testid="integration-approval-required"]').text())
      .toContain('backend/src/migrations/103.sql')

    await wrapper.get('[data-testid="approve-integration"]').trigger('click')
    await flushPromises()
    expect(api.submitWorkIntegrationApproval).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="work-action-error"]').text()).toContain('rationale is required')

    await wrapper.get('[data-testid="integration-reason"]').setValue('Risk accepted with tests')
    await wrapper.get('[data-testid="approve-integration"]').trigger('click')
    await flushPromises()
    expect(api.submitWorkIntegrationApproval).toHaveBeenCalledWith('42', {
      decision: 'approve',
      headSha: 'fedcba9876543',
      planId: PLAN_ID,
      reason: 'Risk accepted with tests',
    })
  })

  it('gates the integration form on event-derived pendingApproval and distinguishes task-head escalation', async () => {
    const integrating = plan({ status: 'integrating', errorCode: 'INTEGRATION_APPROVAL_REQUIRED' })
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: integrating,
      tasks: [task({ status: 'awaiting_approval', attempts: 1, errorCode: 'APPROVAL_REQUIRED' })],
      pendingApproval: null,
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([integrating])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.find('[data-testid="integration-approval-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="integration-approval-required"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="task-head-approval-required"]').text()).toContain('build')
    expect(wrapper.find(`[data-testid="task-approval-${TASK_ID}"]`).exists()).toBe(true)

    await wrapper.get(`[data-testid="task-head-sha-${TASK_ID}"]`).setValue(HEAD)
    await wrapper.get(`[data-testid="task-reason-${TASK_ID}"]`).setValue('Risky task head reviewed')
    await wrapper.get(`[data-testid="approve-task-${TASK_ID}"]`).trigger('click')
    await flushPromises()
    expect(api.submitWorkTaskApproval).toHaveBeenCalledWith('42', TASK_ID, {
      decision: 'approve', scopeType: 'task', reason: 'Risky task head reviewed',
      headSha: HEAD, attempt: 1,
    })
    expect(api.submitWorkIntegrationApproval).not.toHaveBeenCalled()
  })

  it('hides the integration form when no integration approval event exists', async () => {
    const integrating = plan({ status: 'integrating', errorCode: 'INTEGRATION_APPROVAL_REQUIRED' })
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: integrating,
      tasks: [task({ status: 'completed', attempts: 1 })],
      pendingApproval: null,
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([integrating])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.find('[data-testid="integration-approval-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="integration-approval-required"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="task-head-approval-required"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="integration-approval-unavailable"]').exists()).toBe(true)
  })

  it('scopes pending integration approval to the latest plan version and clears stale head SHAs', async () => {
    const latest = plan({ version: 2, status: 'integrating', errorCode: 'INTEGRATION_APPROVAL_REQUIRED' })
    const oldPlan = plan({
      id: OLD_PLAN_ID, version: 1, status: 'integrating', errorCode: 'INTEGRATION_APPROVAL_REQUIRED',
    })
    const pendingStatus = status({
      plan: latest,
      tasks: [task({ status: 'completed', attempts: 1 })],
      pendingApproval: {
        scopeType: 'integration',
        headSha: 'fedcba9876543',
        hits: [],
      },
    })
    api.fetchTicketWorkStatus.mockResolvedValue(pendingStatus)
    api.fetchTicketWorkPlans.mockResolvedValue([latest, oldPlan])
    api.fetchTicketWorkPlanDetail.mockResolvedValue({
      plan: oldPlan,
      tasks: [task({ planId: OLD_PLAN_ID, status: 'completed', attempts: 1 })],
    })

    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.get('[data-testid="integration-head-sha"]').element).toHaveProperty('value', 'fedcba9876543')

    await wrapper.get(`[data-testid="plan-version-${OLD_PLAN_ID}"]`).trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="integration-approval-required"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="integration-approval-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="integration-approval-unavailable"]').exists()).toBe(false)

    await wrapper.get(`[data-testid="plan-version-${PLAN_ID}"]`).trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="integration-head-sha"]').element).toHaveProperty('value', 'fedcba9876543')

    const refresh = wrapper.findAll('button').find((button) => button.text() === 'Refresh')
    expect(refresh).toBeTruthy()
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: latest,
      tasks: [task({ status: 'completed', attempts: 1 })],
      pendingApproval: null,
    }))
    await refresh!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="integration-approval-form"]').exists()).toBe(false)

    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: latest,
      tasks: [task({ status: 'completed', attempts: 1 })],
      pendingApproval: { scopeType: 'integration', headSha: null, hits: [] },
    }))
    await refresh!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="integration-head-sha"]').element).toHaveProperty('value', '')
  })

  it('records integration and task rejections with rationale and head SHAs', async () => {
    const integrating = plan({ status: 'integrating', errorCode: 'INTEGRATION_APPROVAL_REQUIRED' })
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: integrating,
      tasks: [task({ status: 'awaiting_approval', attempts: 1, errorCode: 'APPROVAL_REQUIRED' })],
      pendingApproval: {
        scopeType: 'integration',
        headSha: 'fedcba9876543',
        hits: [],
      },
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([integrating])

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.get('[data-testid="reject-integration"]').trigger('click')
    await flushPromises()
    expect(api.submitWorkIntegrationApproval).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="work-action-error"]').text()).toContain('rationale is required')

    await wrapper.get('[data-testid="integration-reason"]').setValue('Risky migration head')
    await wrapper.get('[data-testid="reject-integration"]').trigger('click')
    await flushPromises()
    expect(api.submitWorkIntegrationApproval).toHaveBeenCalledWith('42', {
      decision: 'reject',
      headSha: 'fedcba9876543',
      planId: PLAN_ID,
      reason: 'Risky migration head',
    })

    await wrapper.get(`[data-testid="task-head-sha-${TASK_ID}"]`).setValue(HEAD)
    await wrapper.get(`[data-testid="task-reason-${TASK_ID}"]`).setValue('Task scope too broad')
    await wrapper.get(`[data-testid="reject-task-${TASK_ID}"]`).trigger('click')
    await flushPromises()
    expect(api.submitWorkTaskApproval).toHaveBeenCalledWith('42', TASK_ID, {
      decision: 'reject',
      scopeType: 'task',
      reason: 'Task scope too broad',
      headSha: HEAD,
      attempt: 1,
    })
  })

  it('surfaces approval API errors without clearing the plan', async () => {
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: plan({ status: 'pending_approval' }),
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'pending_approval' })])
    api.approveWorkPlan.mockRejectedValueOnce(new Error('orchestration disabled on server'))

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.get('[data-testid="approve-plan"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="work-action-error"]').text())
      .toContain('orchestration disabled on server')
    expect(wrapper.find('[data-testid="work-plan"]').exists()).toBe(true)
  })

  it('loads an older plan version detail and flags truncated lists', async () => {
    const oldPlan = plan({ id: OLD_PLAN_ID, version: 1, status: 'rejected', rejectionReason: 'Old version' })
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: plan({ status: 'approved', version: 2 }),
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'approved', version: 2 }), oldPlan])
    api.fetchTicketWorkPlanDetail.mockResolvedValue({
      plan: oldPlan,
      tasks: [task({ taskKey: 'old-task', dependsOn: [] })],
    })
    api.fetchTicketWorkHandoffs.mockResolvedValue(Array.from({ length: 100 }, (_, index) => handoff({ id: String(index + 1) })))
    api.fetchTicketWorkApprovals.mockResolvedValue(Array.from({ length: 100 }, (_, index) => approval({ id: String(index + 1) })))

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.find('[data-testid="work-handoffs-truncated"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="work-approvals-truncated"]').exists()).toBe(true)

    await wrapper.get(`[data-testid="plan-version-${OLD_PLAN_ID}"]`).trigger('click')
    await flushPromises()
    expect(api.fetchTicketWorkPlanDetail).toHaveBeenCalledWith('42', OLD_PLAN_ID)
    expect(wrapper.text()).toContain('Plan v1')
    expect(wrapper.text()).toContain('Old version')
    expect(wrapper.text()).toContain('old-task')
  })

  it('renders plan/integration errors and only links http(s) PR URLs', async () => {
    api.fetchTicketWorkStatus.mockResolvedValue(status({
      plan: plan({
        status: 'failed',
        errorCode: 'MERGE_CONFLICT',
        errorMessage: 'task branches conflict during integration',
        integration: {
          headSha: 'c'.repeat(40),
          branch: 'vibecode/ticket-42/integration',
          prUrl: 'javascript:alert(1)',
          diffPaths: [],
          verification: { passed: false, checks: [] },
          integratedAt: null,
          actorType: 'service',
          reviewRequestError: 'provider rejected review request',
        },
      }),
    }))
    api.fetchTicketWorkPlans.mockResolvedValue([plan({ status: 'failed', errorCode: 'MERGE_CONFLICT' })])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.get('[data-testid="work-plan-error"]').text()).toContain('MERGE_CONFLICT')
    expect(wrapper.get('[data-testid="work-plan-error"]').text()).toContain('task branches conflict')
    expect(wrapper.find('[data-testid="work-integration-pr"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="work-integration-pr-text"]').text()).toContain('javascript:alert(1)')
    expect(wrapper.get('[data-testid="work-review-error"]').text()).toContain('provider rejected')
  })
})
