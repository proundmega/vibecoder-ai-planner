// fg-173 FR4 NFR1: project work view route/states and links.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'

const api = vi.hoisted(() => ({
  fetchProjectWorkPlans: vi.fn(),
  fetchProjectWorkStatus: vi.fn(),
}))

const routeState = vi.hoisted(() => ({ params: { id: '10' } }))
const authState = vi.hoisted(() => ({
  permissions: ['PROJECT_READ'],
  superAdmin: false,
}))

vi.mock('@/api/work', () => api)
vi.mock('vue-router', () => ({
  useRoute: () => routeState,
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasAnyPermission: (perms: string[]) => perms.some((perm) => authState.permissions.includes(perm)),
    isSuperAdmin: () => authState.superAdmin,
    user: ref({ id: '7', role: 'project_admin' }),
  }),
}))

import ProjectWork from '@/views/ProjectWork.vue'

enableAutoUnmount(afterEach)

function plan(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    projectId: '10',
    ticketId: '42',
    version: 1,
    status: 'completed',
    checksum: 'a'.repeat(64),
    baseBranch: 'main',
    integrationBranch: 'vibecode/ticket-42/integration',
    rejectionReason: null,
    errorCode: null,
    errorMessage: null,
    approvedBy: '7',
    approvedAt: null,
    rejectedBy: null,
    rejectedAt: null,
    createdBy: '7',
    createdAt: '2026-12-30T09:00:00Z',
    updatedAt: '2026-12-30T10:00:00Z',
    integration: {
      headSha: 'b'.repeat(40),
      branch: 'vibecode/ticket-42/integration',
      prUrl: 'https://github.com/acme/app/pull/9',
      diffPaths: ['backend/src/a.js'],
      verification: { passed: true, checks: [] },
      integratedAt: '2026-12-30T10:00:00Z',
      actorType: 'human',
      reviewRequestError: null,
    },
    ...overrides,
  }
}

function mountView() {
  return mount(ProjectWork, {
    global: { stubs: { 'router-link': { template: '<a class="router-link-stub"><slot /></a>' } } },
  })
}

describe('ProjectWork view (fg-173)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    routeState.params = { id: '10' }
    authState.permissions = ['PROJECT_READ']
    authState.superAdmin = false
    api.fetchProjectWorkStatus.mockResolvedValue({
      enabled: true,
      plan: plan(),
      tasks: [],
      summary: { total: 2, completed: 2, failed: 0, running: 0, pending: 0, cancelled: 0 },
      pendingApproval: null,
    })
    api.fetchProjectWorkPlans.mockResolvedValue([plan()])
  })

  it('lists project plans with ticket links, integration status/head/PR and summary', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(api.fetchProjectWorkStatus).toHaveBeenCalledWith('10')
    expect(api.fetchProjectWorkPlans).toHaveBeenCalledWith('10', { limit: 50 })
    const text = wrapper.text()
    expect(text).toContain('Multi-Agent Operations')
    expect(text).toContain('Ticket #42')
    expect(text).toContain('v1')
    expect(text).toContain('completed')
    expect(text).toContain('verified')
    expect(text).toContain('Total 2')
    expect(wrapper.find('[data-testid="project-work-ticket-link"]').exists()).toBe(true)
    const pr = wrapper.get('[data-testid="project-work-pr-link"]')
    expect(pr.attributes('href')).toBe('https://github.com/acme/app/pull/9')
    expect(pr.attributes('rel')).toContain('noopener')
  })

  it('shows default-off, empty, error and permission states', async () => {
    api.fetchProjectWorkStatus.mockResolvedValueOnce({
      enabled: false, plan: null, tasks: [], summary: { total: 0, completed: 0, failed: 0, running: 0, pending: 0, cancelled: 0 }, pendingApproval: null,
    })
    api.fetchProjectWorkPlans.mockResolvedValueOnce([])
    const disabled = mountView()
    await flushPromises()
    expect(disabled.get('[data-testid="project-work-disabled"]').text()).toContain('WORK_ORCHESTRATION_ENABLED=false')
    expect(disabled.find('[data-testid="project-work-empty"]').exists()).toBe(true)

    api.fetchProjectWorkStatus.mockRejectedValueOnce(new Error('project work unavailable'))
    const failed = mountView()
    await flushPromises()
    expect(failed.get('[data-testid="project-work-error"]').text()).toContain('project work unavailable')

    authState.permissions = []
    const denied = mountView()
    await flushPromises()
    expect(denied.find('[data-testid="project-work-permission"]').exists()).toBe(true)
    expect(api.fetchProjectWorkStatus).toHaveBeenCalledTimes(2)
  })

  it('shows a truncation note when the plan list hits the bound', async () => {
    api.fetchProjectWorkPlans.mockResolvedValue(Array.from({ length: 50 }, (_, index) => plan({ id: `plan-${index}`, ticketId: String(index + 1) })))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="project-work-truncated"]').text()).toContain('Showing the newest 50 plans')
    expect(wrapper.findAll('[data-testid="project-work-plan-row"]')).toHaveLength(50)
  })
})
