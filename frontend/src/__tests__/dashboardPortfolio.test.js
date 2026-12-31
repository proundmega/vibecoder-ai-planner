import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

const portfolioApi = vi.hoisted(() => ({
  fetchPortfolioOverview: vi.fn(),
  fetchPortfolioAttention: vi.fn(),
  fetchPortfolioViews: vi.fn(),
  savePortfolioView: vi.fn(),
  deletePortfolioView: vi.fn(),
  setPortfolioAttentionState: vi.fn(),
  openPortfolioAttentionStream: vi.fn(),
}))

const approvalsApi = vi.hoisted(() => ({
  approveRequest: vi.fn(),
  rejectRequest: vi.fn(),
}))

const questionsApi = vi.hoisted(() => ({
  answerQuestion: vi.fn(),
}))

const projectsApi = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
}))

const agentNodesApi = vi.hoisted(() => ({
  listAgentNodes: vi.fn(),
}))

const usageApi = vi.hoisted(() => ({
  getUserUsage: vi.fn(),
  getModelPricing: vi.fn(),
  getProjectUsage: vi.fn(),
}))

const autonomyApi = vi.hoisted(() => ({
  respondAutonomySample: vi.fn(),
  fetchProjectAutonomyMetrics: vi.fn(),
  fetchProjectAutonomyTemplate: vi.fn(),
  fetchProjectAutonomyPolicy: vi.fn(),
  updateProjectAutonomyPolicy: vi.fn(),
  fetchProjectCanaryState: vi.fn(),
  fetchGlobalAutonomyControl: vi.fn(),
  updateGlobalAutonomyControl: vi.fn(),
  updateGlobalRolloutStage: vi.fn(),
  fetchPlatformCanaryEvidence: vi.fn(),
  updateCanaryProject: vi.fn(),
}))

vi.mock('@/api/portfolio', () => portfolioApi)
vi.mock('@/api/approvals', () => approvalsApi)
vi.mock('@/api/questions', () => questionsApi)
vi.mock('@/api/projects', () => projectsApi)
vi.mock('@/api/agentNodes', () => agentNodesApi)
vi.mock('@/api/usage', () => usageApi)
vi.mock('@/api/autonomy', () => autonomyApi)
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { value: { name: 'Ada' } },
    hasPermission: () => true,
  }),
}))

import Dashboard from '@/views/Dashboard.vue'

enableAutoUnmount(afterEach)

const RouterLinkStub = {
  props: ['to'],
  template: `<a :data-to="typeof to === 'string' ? to : JSON.stringify(to)"><slot /></a>`,
}

const PAGE = { limit: 50, hasMore: false, nextCursor: null }

function projectOverview(overrides = {}) {
  return {
    id: 1,
    name: 'Alpha',
    description: 'Alpha project',
    lastActivityAt: '2026-12-10T10:00:00.000Z',
    ticketCounts: {
      total: 2,
      backlog: 1,
      inProgress: 1,
      review: 0,
      done: 0,
      blocked: 0,
      humanApproval: 0,
    },
    runs: { active: 1, stale: 0 },
    pendingActions: { approvals: 1, questions: 0 },
    mergeQueue: { active: 0, failed: 0 },
    ci: { recentFailures: 0, lastFailureAt: null },
    budget: { spendUsd: 1, capUsd: 20, utilization: 0.05 },
    autonomy: {
      mode: 'off',
      rolloutStage: 'off',
      canaryReady: false,
      killSwitch: false,
    },
    repo: { connected: true, provider: 'github', ciConfigured: true },
    pool: { active: 1, queued: 1, cleanup: 0, recentFailed: 0 },
    ...overrides,
  }
}

function approvalItem(overrides = {}) {
  return {
    id: 'approval:10',
    type: 'approval_pending',
    projectId: 1,
    projectName: 'Alpha',
    ticketId: 42,
    runId: null,
    questionId: null,
    approvalId: 10,
    severity: 'high',
    title: 'Approval requested',
    summary: 'Alpha · Ticket #42: Add filtering',
    createdAt: '2026-12-10T10:00:00.000Z',
    link: '/projects/1/tickets/42',
    action: { type: 'approval', actions: ['approve', 'reject'] },
    ...overrides,
  }
}

function mountDashboard(props = {}) {
  return mount(Dashboard, {
    props: { pollIntervalMs: 0, ...props },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('Dashboard portfolio Mission Control fg-153', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    portfolioApi.fetchPortfolioOverview.mockResolvedValue({
      projects: [projectOverview()],
      page: PAGE,
    })
    portfolioApi.fetchPortfolioAttention.mockResolvedValue({
      items: [approvalItem()],
      page: PAGE,
    })
    portfolioApi.fetchPortfolioViews.mockResolvedValue({ views: [] })
    portfolioApi.savePortfolioView.mockResolvedValue({ view: { id: 'v1' } })
    portfolioApi.deletePortfolioView.mockResolvedValue({ deleted: true })
    portfolioApi.setPortfolioAttentionState.mockResolvedValue({ state: {} })
    portfolioApi.openPortfolioAttentionStream.mockReturnValue({ close: vi.fn() })
    approvalsApi.approveRequest.mockResolvedValue({ id: '10', status: 'approved' })
    approvalsApi.rejectRequest.mockResolvedValue({ id: '10', status: 'rejected' })
    questionsApi.answerQuestion.mockResolvedValue({ id: '7', status: 'answered' })
    projectsApi.fetchProjects.mockResolvedValue([])
    agentNodesApi.listAgentNodes.mockResolvedValue([])
    usageApi.getUserUsage.mockResolvedValue({})
    usageApi.getModelPricing.mockResolvedValue({ models: [] })
    usageApi.getProjectUsage.mockResolvedValue({ data: null })
  })

  afterEach(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    vi.useRealTimers()
  })

  it('FR3/NFR3 loads Mission Control by default and keeps the Projects tab working', async () => {
    projectsApi.fetchProjects.mockResolvedValue([
      { id: '9', name: 'Legacy Project', description: 'Existing list', createdAt: '2026-12-01T00:00:00Z' },
    ])
    const wrapper = mountDashboard()
    await flushPromises()

    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledWith({ limit: 50 })
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledWith({ limit: 50, state: 'all' })
    expect(wrapper.find('[data-testid="portfolio-mission-control"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Mission Control')
    expect(wrapper.text()).toContain('Alpha')
    expect(wrapper.text()).toContain('Approval requested')

    const projectsTab = wrapper.findAll('button').find(button => button.text() === 'Projects')
    await projectsTab.trigger('click')
    expect(wrapper.text()).toContain('Your Projects')
    expect(wrapper.text()).toContain('Legacy Project')
  })

  it('FR3 shows loading, empty and initial error states', async () => {
    const overviewDeferred = deferred()
    const attentionDeferred = deferred()
    portfolioApi.fetchPortfolioOverview.mockReturnValueOnce(overviewDeferred.promise)
    portfolioApi.fetchPortfolioAttention.mockReturnValueOnce(attentionDeferred.promise)

    const loadingWrapper = mountDashboard()
    await flushPromises()
    expect(loadingWrapper.find('[data-testid="portfolio-loading"]').exists()).toBe(true)
    overviewDeferred.resolve({ projects: [], page: PAGE })
    attentionDeferred.resolve({ items: [], page: PAGE })
    await flushPromises()
    expect(loadingWrapper.find('[data-testid="portfolio-loading"]').exists()).toBe(false)
    expect(loadingWrapper.find('[data-testid="portfolio-empty"]').exists()).toBe(true)
    expect(loadingWrapper.find('[data-testid="portfolio-attention-empty"]').exists()).toBe(true)

    portfolioApi.fetchPortfolioOverview.mockRejectedValueOnce(new Error('portfolio down'))
    portfolioApi.fetchPortfolioAttention.mockRejectedValueOnce(new Error('portfolio down'))
    const errorWrapper = mountDashboard()
    await flushPromises()
    expect(errorWrapper.find('[data-testid="portfolio-error"]').text()).toContain('portfolio down')
  })

  it('FR3 manual refresh keeps existing data and shows an inline error when refresh fails', async () => {
    const wrapper = mountDashboard()
    await flushPromises()
    expect(wrapper.text()).toContain('Alpha')

    portfolioApi.fetchPortfolioOverview.mockRejectedValueOnce(new Error('refresh failed'))
    portfolioApi.fetchPortfolioAttention.mockRejectedValueOnce(new Error('refresh failed'))
    await wrapper.find('[data-testid="portfolio-refresh"]').trigger('click')
    await flushPromises()

    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="portfolio-inline-error"]').text()).toContain('refresh failed')
    expect(wrapper.text()).toContain('Alpha')
    expect(wrapper.text()).toContain('Approval requested')
  })

  it('FR3 quick action refreshes overview and attention after success', async () => {
    const wrapper = mountDashboard()
    await flushPromises()
    const approve = wrapper.findAll('button').find(button => button.text() === 'Approve')
    await approve.trigger('click')
    await flushPromises()

    expect(approvalsApi.approveRequest).toHaveBeenCalledWith('10')
    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledTimes(2)
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledTimes(2)
  })

  it('NFR2 polling pauses when hidden, avoids overlapping refreshes and stops on unmount', async () => {
    vi.useFakeTimers()
    const wrapper = mountDashboard({ pollIntervalMs: 1000 })
    await flushPromises()
    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledTimes(1)
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    await vi.advanceTimersByTimeAsync(2500)
    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    const overviewDeferred = deferred()
    const attentionDeferred = deferred()
    portfolioApi.fetchPortfolioOverview.mockReturnValueOnce(overviewDeferred.promise)
    portfolioApi.fetchPortfolioAttention.mockReturnValueOnce(attentionDeferred.promise)

    await vi.advanceTimersByTimeAsync(1000)
    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledTimes(2)
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(3000)
    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledTimes(2)
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledTimes(2)

    overviewDeferred.resolve({ projects: [projectOverview()], page: PAGE })
    attentionDeferred.resolve({ items: [approvalItem()], page: PAGE })
    await flushPromises()

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(5000)
    expect(portfolioApi.fetchPortfolioOverview).toHaveBeenCalledTimes(2)
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledTimes(2)
  })

  it('FR1 consumes SSE snapshot and attention events and closes on unmount', async () => {
    let handlers
    const handle = { close: vi.fn() }
    portfolioApi.openPortfolioAttentionStream.mockImplementation((filters, nextHandlers) => {
      handlers = nextHandlers
      return handle
    })
    const wrapper = mountDashboard()
    await flushPromises()
    expect(portfolioApi.openPortfolioAttentionStream).toHaveBeenCalledWith(
      { limit: 50, state: 'all' },
      expect.objectContaining({
        onOpen: expect.any(Function),
        onEvent: expect.any(Function),
        onError: expect.any(Function),
      }),
    )
    handlers.onOpen()
    await flushPromises()
    expect(wrapper.find('[data-testid="portfolio-stream-status"]').text()).toBe('Live updates')

    handlers.onEvent({
      event: 'attention',
      data: {
        items: [approvalItem({ id: 'ticket_blocked:43', type: 'ticket_blocked', title: 'Streamed alert' })],
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('Streamed alert')
    expect(wrapper.find('[data-testid="portfolio-stream-status"]').text()).toBe('Live updates')

    wrapper.unmount()
    expect(handle.close).toHaveBeenCalled()
  })

  it('FR2 reconnects with exponential backoff and falls back to polling on stream errors', async () => {
    vi.useFakeTimers()
    const handlersList = []
    const handles = []
    portfolioApi.openPortfolioAttentionStream.mockImplementation((_filters, handlers) => {
      handlersList.push(handlers)
      const handle = { close: vi.fn() }
      handles.push(handle)
      return handle
    })
    const wrapper = mountDashboard({ pollIntervalMs: 1000 })
    await flushPromises()
    expect(handlersList).toHaveLength(1)
    const pollCountBefore = portfolioApi.fetchPortfolioOverview.mock.calls.length

    handlersList[0].onError(new Error('stream down'))
    await flushPromises()
    expect(handles[0].close).toHaveBeenCalled()
    expect(wrapper.find('[data-testid="portfolio-stream-status"]').text()).toBe('Polling fallback')

    await vi.advanceTimersByTimeAsync(1999)
    expect(handlersList).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(handlersList).toHaveLength(2)
    expect(portfolioApi.fetchPortfolioOverview.mock.calls.length)
      .toBeGreaterThan(pollCountBefore)

    handlersList[1].onError(new Error('still down'))
    await vi.advanceTimersByTimeAsync(3999)
    expect(handlersList).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(handlersList).toHaveLength(3)

    wrapper.unmount()
    handlersList[2].onError(new Error('after unmount'))
    await vi.advanceTimersByTimeAsync(60000)
    expect(handlersList).toHaveLength(3)
  })

  it('FR2 falls back to existing polling when SSE is unavailable', async () => {
    vi.useFakeTimers()
    portfolioApi.openPortfolioAttentionStream.mockImplementation(() => {
      throw new Error('SSE unavailable')
    })
    const wrapper = mountDashboard({ pollIntervalMs: 1000 })
    await flushPromises()
    expect(wrapper.find('[data-testid="portfolio-stream-status"]').text()).toBe('Polling fallback')
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledWith({ limit: 50, state: 'all' })

    await vi.advanceTimersByTimeAsync(1000)
    expect(portfolioApi.fetchPortfolioAttention).toHaveBeenCalledTimes(2)
    expect(portfolioApi.openPortfolioAttentionStream).toHaveBeenCalledTimes(1)
  })
})
