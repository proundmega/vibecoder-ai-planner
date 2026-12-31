import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchQualityTrends: vi.fn(),
  fetchEvalRunReport: vi.fn(),
}))
const projectsApi = vi.hoisted(() => ({
  fetchProjectsStrict: vi.fn(),
}))
const routeState = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  params: {} as Record<string, string>,
  replace: vi.fn(),
}))
const authState = vi.hoisted(() => ({
  dashboardRead: true,
  superAdmin: false,
}))

vi.mock('@/api/qualityTrends', () => api)
vi.mock('@/api/projects', () => projectsApi)
vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ replace: routeState.replace }),
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: (permission: string) => (
      permission === 'DASHBOARD_READ' ? authState.dashboardRead : false
    ),
    isSuperAdmin: () => authState.superAdmin,
  }),
}))

import QualityTrends from '@/views/QualityTrends.vue'

enableAutoUnmount(afterEach)

const PROFILE = '44444444-4444-4444-8444-444444444444'
const RUN_ID = '11111111-1111-4111-8111-111111111111'

function evalPoint(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    runKey: 'run-1',
    kind: 'coding',
    model: 'model-a',
    provider: 'provider-a',
    promptVersion: 'prompt-v1',
    startedAt: '2026-11-20T10:00:00.000Z',
    finishedAt: '2026-11-20T10:05:00.000Z',
    passRate: 0.75,
    verifyPassRate: 0.5,
    avgCostUsd: 0.25,
    avgTokens: 100,
    avgDurationMs: 1000,
    createdAt: '2026-11-20T10:05:01.000Z',
    ...overrides,
  }
}

function payload(overrides: {
  evaluation?: Record<string, unknown>
  calibration?: Record<string, unknown>
  judge?: Record<string, unknown>
  qa?: Record<string, unknown>
  root?: Record<string, unknown>
} = {}) {
  return {
    projectId: 5,
    generatedAt: '2026-12-30T00:00:00.000Z',
    range: {
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-30T00:00:00.000Z',
      days: 29,
    },
    filters: { limit: 50, profileId: null },
    evaluation: {
      instrumented: true,
      tableAvailable: true,
      source: 'eval_runs',
      totalRuns: 3,
      byKind: { coding: 2, adversarial: 1, calibration: 1 },
      averages: { passRate: 0.5, verifyPassRate: 0.4, avgCostUsd: 0.1 },
      latest: evalPoint(),
      runs: [evalPoint()],
      trend: [evalPoint()],
      ...overrides.evaluation,
    },
    calibration: {
      instrumented: true,
      tableAvailable: true,
      source: 'eval_runs(kind=calibration)',
      runCount: 1,
      latest: evalPoint({ id: 'run-cal', runKey: 'cal-1', kind: 'calibration' }),
      latestMetrics: {
        runId: '22222222-2222-4222-8222-222222222222',
        runKey: 'cal-1',
        finishedAt: '2026-11-25T10:05:00.000Z',
        metrics: {
          sampleSize: 10,
          labeledSamples: 8,
          unlabeledSamples: 2,
          verdict: { precision: 0.8, recall: 0.75, f1: 0.7743, accuracy: 0.875 },
          findings: { precision: 1, recall: 0.5, f1: 0.6667, accuracy: null },
        },
      },
      trend: [],
      ...overrides.calibration,
    },
    judge: {
      instrumented: true,
      tableAvailable: true,
      source: 'harness_runs.error',
      observed: 2,
      verdicts: { complete: null, incomplete: 1, failed: 1 },
      score: { samples: 0, average: null, min: null, max: null },
      phases: [{ phase: 'goal-judge', count: 2 }],
      missingReasons: [{ reason: 'add tests for edge case', count: 1 }],
      failureReasons: [{ reason: 'invalid goal verdict', count: 1 }],
      trend: [{ day: '2026-11-20', observed: 2, incomplete: 1, failed: 1 }],
      ...overrides.judge,
    },
    qa: {
      instrumented: true,
      tableAvailable: true,
      source: 'qa_verifications',
      total: 4,
      byStatus: { queued: 0, claimed: 0, completed: 3, failed: 1, cancelled: 0 },
      verdicts: { pass: 2, fail: 0, partial: 1, error: 1 },
      rates: { pass: 0.5, fail: 0, partial: 0.25, error: 0.25 },
      byProfile: [{
        profileId: PROFILE,
        total: 4,
        verdicts: { pass: 2, fail: 0, partial: 1, error: 1 },
        rates: { pass: 0.5, fail: 0, partial: 0.25, error: 0.25 },
      }],
      byTicket: [{
        ticketId: 42,
        total: 4,
        verdicts: { pass: 2, fail: 0, partial: 1, error: 1 },
        rates: { pass: 0.5, fail: 0, partial: 0.25, error: 0.25 },
        statuses: { queued: 0, claimed: 0, completed: 3, failed: 1, cancelled: 0 },
        lastAt: '2026-11-21T10:05:00.000Z',
      }],
      trend: [{ day: '2026-11-20', total: 4, pass: 2, partial: 1, fail: 0, error: 1 }],
      ...overrides.qa,
    },
    ...overrides.root,
  }
}

describe('QualityTrends view (fg-171 FR5/FR6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    routeState.query = { project: '5' }
    routeState.params = {}
    authState.dashboardRead = true
    authState.superAdmin = false
    projectsApi.fetchProjectsStrict.mockResolvedValue([
      { id: '5', name: 'Alpha' },
      { id: '6', name: 'Beta' },
    ])
    api.fetchQualityTrends.mockResolvedValue(payload())
    api.fetchEvalRunReport.mockResolvedValue({
      run: evalPoint(),
      tasks: [{
        taskId: 'task-a', passed: true, guardBlocked: false, verifyPassed: true,
        costUsd: 0.1, tokens: 10, durationMs: 100,
        failureReasons: [], logsPath: 'logs/task-a.log',
      }],
      report: {
        summary: {
          schemaVersion: 1, runId: RUN_ID, projectId: 5, runKey: 'run-1',
          kind: 'coding', allPassed: true, totalTasks: 1, passedTasks: 1,
          passRate: 1, verifyPassRate: 1, avgCostUsd: 0.1, avgTokens: 10,
          avgDurationMs: 100,
        },
        markdown: '# Evaluation Report',
      },
    })
  })

  it('renders evaluation, calibration, judge and QA cards and tables', async () => {
    const wrapper = mount(QualityTrends)
    await flushPromises()

    expect(api.fetchQualityTrends).toHaveBeenCalledWith('5', { days: 30 })
    expect(wrapper.find('[data-testid="quality-evaluation"]').text()).toContain('run-1')
    expect(wrapper.find('[data-testid="eval-cards"]').text()).toContain('75%')
    expect(wrapper.find('[data-testid="eval-cards"]').text()).toContain('$0.2500')

    expect(wrapper.find('[data-testid="calibration-metrics"]').text()).toContain('80%')
    expect(wrapper.find('[data-testid="calibration-metrics"]').text()).toContain('77%')
    expect(wrapper.find('[data-testid="calibration-cards"]').text()).toContain('cal-1')

    const judge = wrapper.find('[data-testid="quality-judge"]').text()
    expect(judge).toContain('add tests for edge case')
    expect(judge).toContain('invalid goal verdict')
    expect(judge).toContain('goal-judge')
    expect(wrapper.find('[data-testid="judge-trend-table"]').text()).toContain('2026-11-20')

    const qa = wrapper.find('[data-testid="quality-qa"]').text()
    expect(qa).toContain('50%')
    expect(qa).toContain(PROFILE)
    expect(qa).toContain('#42')
    expect(wrapper.find('[data-testid="qa-trend-table"]').text()).toContain('2026-11-20')
    expect(wrapper.text()).not.toContain('# Evaluation Report')
  })

  it('shows explicit empty and not-instrumented states for null/missing data', async () => {
    api.fetchQualityTrends.mockResolvedValueOnce(payload({
      evaluation: {
        instrumented: false, tableAvailable: false, totalRuns: 0,
        byKind: { coding: 0, adversarial: 0, calibration: 0 },
        averages: { passRate: null, verifyPassRate: null, avgCostUsd: null },
        latest: null, runs: [], trend: [],
      },
      calibration: {
        instrumented: true, tableAvailable: true, runCount: 0,
        latest: null, latestMetrics: null, trend: [],
      },
      judge: {
        instrumented: false, tableAvailable: false, observed: 0,
        verdicts: { complete: null, incomplete: 0, failed: 0 },
        score: { samples: 0, average: null, min: null, max: null },
        phases: [], missingReasons: [], failureReasons: [], trend: [],
      },
      qa: {
        instrumented: true, tableAvailable: true, total: 0,
        byStatus: { queued: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 },
        verdicts: { pass: 0, fail: 0, partial: 0, error: 0 },
        rates: { pass: null, fail: null, partial: null, error: null },
        byProfile: [], byTicket: [], trend: [],
      },
    }))

    const wrapper = mount(QualityTrends)
    await flushPromises()
    expect(wrapper.find('[data-testid="eval-not-instrumented"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="calibration-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="judge-not-instrumented"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="qa-empty"]').exists()).toBe(true)
  })

  it('shows empty judge outcome state when the table exists but no outcomes match', async () => {
    api.fetchQualityTrends.mockResolvedValueOnce(payload({
      judge: {
        instrumented: false, tableAvailable: true, observed: 0,
        verdicts: { complete: null, incomplete: 0, failed: 0 },
        score: { samples: 0, average: null, min: null, max: null },
        phases: [], missingReasons: [], failureReasons: [], trend: [],
      },
    }))
    const wrapper = mount(QualityTrends)
    await flushPromises()
    expect(wrapper.find('[data-testid="judge-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="judge-cards"]').exists()).toBe(false)
  })

  it('reloads when the window or project filter changes', async () => {
    const wrapper = mount(QualityTrends)
    await flushPromises()

    await wrapper.find('[data-testid="quality-window-select"]').setValue('7')
    await flushPromises()
    expect(api.fetchQualityTrends).toHaveBeenLastCalledWith('5', { days: 7 })

    await wrapper.find('[data-testid="quality-project-select"]').setValue('6')
    await flushPromises()
    expect(api.fetchQualityTrends).toHaveBeenLastCalledWith('6', { days: 7 })
    expect(routeState.replace).toHaveBeenCalledWith({ query: { project: '6' } })
  })

  it('loads, shows error and retries; opens an evaluation report', async () => {
    let rejectFirst: ((error: Error) => void) | null = null
    api.fetchQualityTrends.mockImplementationOnce(() => new Promise((_, reject) => {
      rejectFirst = reject
    }))
    const wrapper = mount(QualityTrends)
    await flushPromises()
    expect(wrapper.find('[data-testid="quality-loading"]').exists()).toBe(true)

    rejectFirst!(new Error('trends unavailable'))
    await flushPromises()
    expect(wrapper.find('[data-testid="quality-error"]').text()).toContain('trends unavailable')

    api.fetchQualityTrends.mockResolvedValueOnce(payload())
    await wrapper.find('[data-testid="quality-error"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="eval-table"]').exists()).toBe(true)

    await wrapper.find('[data-testid="eval-report-button"]').trigger('click')
    await flushPromises()
    expect(api.fetchEvalRunReport).toHaveBeenCalledWith('5', RUN_ID)
    expect(wrapper.find('[data-testid="eval-report"]').text()).toContain('Tasks passed')
    expect(wrapper.find('[data-testid="eval-report-tasks"]').text()).toContain('task-a')
  })

  it('denies visibility without DASHBOARD_READ and does not call APIs', async () => {
    authState.dashboardRead = false
    const wrapper = mount(QualityTrends)
    await flushPromises()
    expect(wrapper.find('[data-testid="quality-forbidden"]').exists()).toBe(true)
    expect(api.fetchQualityTrends).not.toHaveBeenCalled()
    expect(projectsApi.fetchProjectsStrict).not.toHaveBeenCalled()
  })

  it('allows super_admin without DASHBOARD_READ permission', async () => {
    authState.dashboardRead = false
    authState.superAdmin = true
    routeState.query = { project: '99' }
    const wrapper = mount(QualityTrends)
    await flushPromises()
    expect(wrapper.find('[data-testid="quality-forbidden"]').exists()).toBe(false)
    expect(api.fetchQualityTrends).toHaveBeenCalledWith('99', { days: 30 })
  })

  it('sanitizes token-shaped values and never dumps raw unknown JSON', async () => {
    const sentinel = 'ghp_SENTINELTOKEN1234567890SENTINEL'
    api.fetchQualityTrends.mockResolvedValueOnce(payload({
      evaluation: {
        runs: [evalPoint({ runKey: `run-${sentinel}`, model: `model Bearer ${sentinel}` })],
        latest: evalPoint({ runKey: `run-${sentinel}`, model: `model Bearer ${sentinel}` }),
        trend: [],
      },
      judge: {
        observed: 1,
        missingReasons: [{ reason: `add password=${sentinel}`, count: 1 }],
        failureReasons: [{ reason: `failed ${sentinel}`, count: 1 }],
        trend: [],
      },
      root: { extra: { nested: sentinel } },
    }))
    const wrapper = mount(QualityTrends)
    await flushPromises()
    expect(wrapper.html()).not.toContain('SENTINELTOKEN')
    expect(wrapper.html()).not.toContain(sentinel)
    expect(wrapper.text()).toContain('[redacted]')
    expect(wrapper.html()).not.toContain('password=' + sentinel)
  })
})
