import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getFlowMetrics: vi.fn(),
}))
const projectsApi = vi.hoisted(() => ({
  fetchProjectsStrict: vi.fn(),
}))
const authState = vi.hoisted(() => ({ superAdmin: false }))

vi.mock('@/api/flowMetrics', () => api)
vi.mock('@/api/projects', () => projectsApi)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    isSuperAdmin: () => authState.superAdmin,
    hasPermission: () => true,
  }),
}))
vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router')
  return {
    ...actual,
    useRoute: () => ({ query: {} }),
  }
})

import FlowObservability from '@/views/FlowObservability.vue'

enableAutoUnmount(afterEach)

function stage(name: string, count: number, p50: number | null, p95: number | null, oldestAge?: number) {
  return {
    stage: name,
    count,
    p50AgeSeconds: p50,
    p95AgeSeconds: p95,
    oldest: oldestAge === undefined || count === 0
      ? null
      : {
          ticketId: String(100 + count),
          ageSeconds: oldestAge,
          updatedAt: '2026-12-29T12:00:00.000Z',
        },
  }
}

function flowFixture(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: '2026-12-30T12:00:00.000Z',
    projectId: 5,
    scope: 'project',
    window: '7d',
    truncated: false,
    sampleSize: 12,
    truncatedAt: null,
    ageBasis: 'updated_at',
    ageApproximate: true,
    stages: [
      stage('backlog', 5, 60, 3600, 3600),
      stage('planning', 1, 30, 90, 90),
      stage('ready', 1, 10, 20, 20),
      stage('in_progress', 1, 100, 200, 200),
      stage('review', 3, 1000, 7200, 7200),
      stage('human_approval', 0, null, null),
      stage('done', 2, null, null),
    ],
    stageSubstates: { assigned: 1, fixing: 1, approvalRecorded: 0, merged: 0 },
    wip: 6,
    doneLast7d: 2,
    doneInWindow: 2,
    donePerDay: 0.29,
    doneApproximate: true,
    mergeKnown: true,
    merge: {
      mergedCount: 4,
      avgMergeTimeSeconds: 300,
      conflictCount: 1,
      conflictRate: 0.2,
      stalePrs: 1,
      staleQueued: 0,
      timeToApprovalSeconds: null,
    },
    agents: { busy: 2, idle: 3, starting: 1, capacity: 6 },
    providers: {
      tokens: 1500,
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: 1.25,
      requests: 4,
      latency: null,
      errors: null,
      models: [{
        model: 'model-a', requests: 4, inputTokens: 1000, outputTokens: 500, costUsd: 1.25,
      }],
    },
    review: {
      rounds: 8,
      requestChanges: 2,
      requestChangesRate: 0.25,
      findings: 5,
      findingsBySeverity: { critical: 1, warning: 3, info: 1 },
      fixRounds: 4,
      escalations: 1,
    },
    harness: {
      runs: {
        total: 5,
        succeeded: 4,
        failed: 1,
        running: 0,
        successRate: 0.8,
        durationSeconds: { p50: 120, p95: 300 },
      },
      stepDurationSeconds: {
        claim: null,
        clone: { samples: 4, p50Seconds: 12, p95Seconds: 30 },
        prompt: null,
        verify: null,
        publish: null,
      },
    },
    qa: {
      total: 3,
      pending: 1,
      verdicts: { pass: 1, fail: 1, partial: 0, error: 0 },
    },
    judge: null,
    tasks: {
      total: 5,
      pending: 1,
      ready: 0,
      blocked: 0,
      claiming: 0,
      running: 1,
      awaitingApproval: 1,
      completed: 1,
      failed: 1,
      cancelled: 0,
      deadLetter: 0,
    },
    storage: { diskFreeBytes: 5 * 1024 * 1024 * 1024, inodesFree: 12345 },
    readiness: {
      blocked: 2,
      events: 3,
      topCodes: [{ code: 'DESCRIPTION_TOO_SHORT', count: 2 }],
    },
    ...overrides,
  }
}

describe('FlowObservability view', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.superAdmin = false
    projectsApi.fetchProjectsStrict.mockResolvedValue([
      { id: '5', name: 'Alpha' },
      { id: '6', name: 'Beta' },
    ])
    api.getFlowMetrics.mockResolvedValue(flowFixture())
  })

  it('FR12 renders stage counts/ages and highlights the bottleneck stage', async () => {
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()

    expect(wrapper.text()).toContain('Flow Observability')
    const cards = wrapper.findAll('[data-testid="stage-card"]')
    expect(cards).toHaveLength(7)
    const reviewCard = wrapper.find('[data-testid="stage-card"][data-stage="review"]')
    expect(reviewCard.text()).toContain('3')
    expect(reviewCard.text()).toContain('p50 16m')
    expect(reviewCard.text()).toContain('p95 2h 0m')
    expect(reviewCard.text()).toContain('Oldest #103 · 2h 0m')
    expect(reviewCard.classes()).toContain('bottleneck')
    expect(reviewCard.find('[data-testid="bottleneck-badge"]').text()).toBe('Bottleneck')

    expect(wrapper.find('[data-testid="flow-wip"]').text()).toContain('6')
    expect(wrapper.find('[data-testid="flow-done"]').text()).toContain('2')
    expect(wrapper.text()).toContain('model-a')
    expect(wrapper.text()).toContain('$1.2500')
    expect(wrapper.text()).toContain('DESCRIPTION_TOO_SHORT')
    expect(wrapper.text()).toContain('5.0 GiB')
  })

  it('FR12 renders not-instrumented states for null sections without raw JSON', async () => {
    api.getFlowMetrics.mockResolvedValueOnce(flowFixture({
      mergeKnown: false,
      merge: null,
      storage: null,
      qa: null,
      tasks: null,
      readiness: null,
      harness: null,
      judge: null,
      providers: {
        tokens: null,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        requests: null,
        latency: null,
        errors: null,
        models: null,
      },
      review: {
        rounds: null,
        requestChanges: null,
        requestChangesRate: null,
        findings: null,
        findingsBySeverity: null,
        fixRounds: null,
        escalations: null,
      },
    }))
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()

    expect(wrapper.find('[data-testid="merge-not-instrumented"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="flow-storage"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-qa"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-tasks"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-readiness"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-harness"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-judge"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-providers"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-review"]').text()).toContain('Not instrumented')
    expect(wrapper.find('[data-testid="flow-observability"]').text()).not.toContain('{"')
  })

  it('FR10 shows a truncated warning with sample size and cursor', async () => {
    api.getFlowMetrics.mockResolvedValueOnce(flowFixture({
      truncated: true,
      sampleSize: 50000,
      truncatedAt: '9001',
    }))
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()
    const warning = wrapper.find('[data-testid="flow-truncated"]')
    expect(warning.exists()).toBe(true)
    expect(warning.text()).toContain('50000')
    expect(warning.text()).toContain('9001')
  })

  it('shows API errors without crashing', async () => {
    api.getFlowMetrics.mockRejectedValueOnce(new Error('Forbidden'))
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()
    expect(wrapper.find('[data-testid="flow-error"]').text()).toContain('Forbidden')
    expect(wrapper.find('[data-testid="flow-observability"]').exists()).toBe(true)
  })

  it('shows an empty state when the user has no projects', async () => {
    projectsApi.fetchProjectsStrict.mockResolvedValueOnce([])
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()
    expect(wrapper.find('[data-testid="flow-empty"]').text()).toContain('No projects')
    expect(api.getFlowMetrics).not.toHaveBeenCalled()
  })

  it('FR11/F12 gates the global selector to super_admin and reloads on selection/window change', async () => {
    authState.superAdmin = true
    api.getFlowMetrics
      .mockResolvedValueOnce(flowFixture({ scope: 'global', projectId: null }))
      .mockResolvedValue(flowFixture({ projectId: 6 }))
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()

    const select = wrapper.find('[data-testid="flow-project-select"]')
    expect((select.element as HTMLSelectElement).value).toBe('global')
    expect(select.text()).toContain('All projects (global)')
    expect(api.getFlowMetrics).toHaveBeenNthCalledWith(1, null, '7d')

    await select.setValue('6')
    await wrapper.find('[data-testid="flow-window-select"]').setValue('30d')
    await flushPromises()
    expect(api.getFlowMetrics).toHaveBeenLastCalledWith('6', '30d')
  })

  it('loads a new selection while an earlier request is unresolved and ignores the stale response', async () => {
    authState.superAdmin = true
    const resolvers: {
      initial?: (value: unknown) => void
      project?: (value: unknown) => void
    } = {}
    api.getFlowMetrics
      .mockImplementationOnce(() => new Promise((resolve) => { resolvers.initial = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolvers.project = resolve }))
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()

    expect(api.getFlowMetrics).toHaveBeenCalledTimes(1)
    expect(api.getFlowMetrics).toHaveBeenNthCalledWith(1, null, '7d')

    const select = wrapper.find('[data-testid="flow-project-select"]')
    await select.setValue('6')
    expect(api.getFlowMetrics).toHaveBeenCalledTimes(2)
    expect(api.getFlowMetrics).toHaveBeenNthCalledWith(2, '6', '7d')

    resolvers.project?.(flowFixture({ projectId: 6, wip: 6 }))
    await flushPromises()
    expect(wrapper.find('[data-testid="flow-wip"]').text()).toContain('6')

    resolvers.initial?.(flowFixture({ scope: 'global', projectId: null, wip: 42 }))
    await flushPromises()
    expect(wrapper.find('[data-testid="flow-wip"]').text()).toContain('6')
    expect(wrapper.find('[data-testid="flow-wip"]').text()).not.toContain('42')
    expect(wrapper.find('[data-testid="flow-loading"]').exists()).toBe(false)
  })

  it('FR11 hides the global option from non-super_admin users', async () => {
    const wrapper = mount(FlowObservability, { props: { pollIntervalMs: 0 } })
    await flushPromises()
    const select = wrapper.find('[data-testid="flow-project-select"]')
    expect(select.text()).not.toContain('All projects (global)')
    expect((select.element as HTMLSelectElement).value).toBe('5')
    expect(api.getFlowMetrics).toHaveBeenCalledWith('5', '7d')
  })

  it('FR11 route metadata requires authentication and DASHBOARD_READ', async () => {
    const router = (await import('@/router')).default
    const route = router.getRoutes().find(entry => entry.name === 'FlowObservability')
    expect(route).toBeTruthy()
    expect(route?.meta.requiresAuth).toBe(true)
    expect(route?.meta.requiredPermission).toBe('DASHBOARD_READ')
  })
})
