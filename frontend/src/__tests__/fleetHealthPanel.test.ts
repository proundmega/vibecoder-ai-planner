import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getFleetHealth: vi.fn(),
}))

vi.mock('@/api/fleetHealth', () => api)

import FleetHealthPanel from '@/components/FleetHealthPanel.vue'

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.useRealTimers()
})

const mountOptions = {
  global: {
    stubs: {
      RouterLink: { template: '<a :href="to"><slot /></a>', props: ['to'] },
    },
  },
}

function fixture(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: '2026-12-30T12:00:00.000Z',
    scope: { projectId: null, global: false },
    thresholds: { nodeDownMinutes: 10, crashLoopThreshold: 3, crashLoopWindowMinutes: 60 },
    summary: {
      status: 'critical',
      nodesTotal: 2,
      nodesDown: 1,
      runtimesTotal: 1,
      runtimesCrashLoop: 1,
      modelsUnverified: 1,
      alertsTotal: 3,
      alertsCritical: 2,
      alertsWarning: 1,
      alertsTruncated: false,
      truncated: false,
    },
    nodes: [
      {
        id: 1, ownerId: 7, name: 'node-stale', hostname: 'box-1', status: 'active',
        lastSeenAt: '2026-12-30T11:30:00.000Z', createdAt: '2026-12-01T00:00:00.000Z',
        down: false, staleMinutes: 1, runtimeCount: 1,
      },
      {
        id: 2, ownerId: 7, name: 'node-never', hostname: 'box-2', status: 'active',
        lastSeenAt: null, createdAt: '2026-12-01T00:00:00.000Z',
        down: true, staleMinutes: null, runtimeCount: 0,
      },
    ],
    runtimes: [
      {
        id: 11, nodeId: 1, nodeName: 'node-stale', name: 'worker-1', role: 'worker',
        status: 'running', modelId: 21, model: 'gpt-x', modelStatus: 'verified',
        credentialName: 'acme', providerType: 'openai', currentProjectId: null,
        lastSeenAt: null, createdAt: null, failedRuns: 4, crashLoop: true,
        lastFailureAt: '2026-12-30T11:50:00.000Z', lastError: 'boom',
      },
    ],
    models: [
      {
        id: 21, credentialId: 31, credentialName: 'acme', providerType: 'openai',
        projectId: null, model: 'gpt-x', status: 'unverified',
        lastVerifiedAt: null, lastVerifyError: '401 invalid key',
        updatedAt: '2026-12-30T11:55:00.000Z', usedByActiveRuntime: true,
        runtimeIds: [11], nodeIds: [1],
      },
    ],
    alerts: [
      {
        id: 'node_down:2',
        kind: 'node_down',
        severity: 'warning',
        nodeId: 2,
        runtimeId: null,
        modelId: null,
        message: 'Node node-never has never reported a heartbeat',
        value: null,
        threshold: 10,
        lastSeenAt: null,
      },
      {
        id: 'runtime_crash_loop:11',
        kind: 'runtime_crash_loop',
        severity: 'critical',
        nodeId: 1,
        runtimeId: 11,
        modelId: 21,
        message: 'Runtime worker-1 has 4 failed runs in the last 60 minutes',
        value: 4,
        threshold: 3,
        lastFailureAt: '2026-12-30T11:50:00.000Z',
      },
      {
        id: 'model_verification_failure:21',
        kind: 'model_verification_failure',
        severity: 'critical',
        nodeId: 1,
        runtimeId: 11,
        modelId: 21,
        message: 'Model gpt-x (acme) failed verification: 401 invalid key',
        value: null,
        threshold: null,
        updatedAt: '2026-12-30T11:55:00.000Z',
      },
    ],
    filters: { severity: null, kind: null, nodeId: null, runtimeId: null, limit: 200 },
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('FleetHealthPanel (fg-179 FR2, NFR1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getFleetHealth.mockResolvedValue(fixture())
  })

  it('shows severity, summary counts, alert rows and agent/runtime drilldown links', async () => {
    const wrapper = mount(FleetHealthPanel, mountOptions)
    await flushPromises()

    expect(wrapper.text()).toContain('Fleet Health')
    expect(wrapper.find('.fh-status-badge').text()).toBe('critical')
    expect(wrapper.text()).toContain('2 nodes')
    expect(wrapper.text()).toContain('1 crash loops')
    expect(wrapper.text()).toContain('1 model failures')
    expect(wrapper.text()).toContain('Node node-never has never reported a heartbeat')
    expect(wrapper.text()).toContain('Runtime crash loop')
    expect(wrapper.text()).toContain('Model verification failure')
    expect(wrapper.findAll('.fh-alert-row')).toHaveLength(3)

    const links = wrapper.findAll('a')
    expect(links.some((link) => link.attributes('href') === '/agents/11')).toBe(true)
    expect(links.some((link) => link.attributes('href') === '/agents/1')).toBe(true)
    expect(links.some((link) => link.attributes('href') === '/agents/2')).toBe(true)
  })

  it('filters alerts by severity, kind, node and runtime and clears filters', async () => {
    const wrapper = mount(FleetHealthPanel, mountOptions)
    await flushPromises()

    await wrapper.find('[data-testid="fh-severity-filter"]').setValue('warning')
    expect(wrapper.findAll('.fh-alert-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('Node down')

    await wrapper.find('[data-testid="fh-clear-filters"]').trigger('click')
    await wrapper.find('[data-testid="fh-kind-filter"]').setValue('runtime_crash_loop')
    expect(wrapper.findAll('.fh-alert-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('worker-1')

    await wrapper.find('[data-testid="fh-clear-filters"]').trigger('click')
    await wrapper.find('[data-testid="fh-node-filter"]').setValue('1')
    expect(wrapper.findAll('.fh-alert-row')).toHaveLength(2)

    await wrapper.find('[data-testid="fh-clear-filters"]').trigger('click')
    await wrapper.find('[data-testid="fh-runtime-filter"]').setValue('11')
    expect(wrapper.findAll('.fh-alert-row')).toHaveLength(2)

    await wrapper.find('[data-testid="fh-severity-filter"]').setValue('warning')
    expect(wrapper.text()).toContain('No alerts match the selected filters.')
  })

  it('renders empty states for no nodes and no alerts', async () => {
    api.getFleetHealth.mockResolvedValueOnce(fixture({
      summary: {
        ...fixture().summary,
        status: 'healthy',
        nodesTotal: 0,
        nodesDown: 0,
        runtimesTotal: 0,
        runtimesCrashLoop: 0,
        modelsUnverified: 0,
        alertsTotal: 0,
        alertsCritical: 0,
        alertsWarning: 0,
      },
      nodes: [],
      runtimes: [],
      models: [],
      alerts: [],
    }))
    const emptyNodes = mount(FleetHealthPanel, mountOptions)
    await flushPromises()
    expect(emptyNodes.text()).toContain('No agent nodes reported for this scope.')

    api.getFleetHealth.mockResolvedValueOnce(fixture({
      summary: { ...fixture().summary, status: 'healthy', alertsTotal: 0, alertsCritical: 0, alertsWarning: 0 },
      alerts: [],
    }))
    const noAlerts = mount(FleetHealthPanel, mountOptions)
    await flushPromises()
    expect(noAlerts.text()).toContain('No active fleet health alerts.')
  })

  it('shows an error state with retry and recovers', async () => {
    api.getFleetHealth
      .mockRejectedValueOnce(new Error('fleet health unavailable'))
      .mockResolvedValueOnce(fixture())
    const wrapper = mount(FleetHealthPanel, mountOptions)
    await flushPromises()

    expect(wrapper.find('.fh-error').text()).toContain('fleet health unavailable')
    await wrapper.findAll('button').find((button) => button.text() === 'Retry')!.trigger('click')
    await flushPromises()

    expect(api.getFleetHealth).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.fh-status-badge').text()).toBe('critical')
  })

  it('polls on a bounded interval, skips overlapping reads and stops on unmount', async () => {
    vi.useFakeTimers()
    const first = deferred<ReturnType<typeof fixture>>()
    api.getFleetHealth
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(fixture())
    const wrapper = mount(FleetHealthPanel, mountOptions)
    expect(api.getFleetHealth).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(30000)
    expect(api.getFleetHealth).toHaveBeenCalledTimes(1)

    first.resolve(fixture())
    await flushPromises()
    await vi.advanceTimersByTimeAsync(30000)
    expect(api.getFleetHealth).toHaveBeenCalledTimes(2)

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(90000)
    expect(api.getFleetHealth).toHaveBeenCalledTimes(2)
  })

  it('supports manual refresh without overlapping requests', async () => {
    const pending = deferred<ReturnType<typeof fixture>>()
    api.getFleetHealth
      .mockResolvedValueOnce(fixture())
      .mockReturnValueOnce(pending.promise)
    const wrapper = mount(FleetHealthPanel, mountOptions)
    await flushPromises()

    const refresh = wrapper.findAll('button').find((button) => button.text() === 'Refresh')!
    await refresh.trigger('click')
    await refresh.trigger('click')
    expect(api.getFleetHealth).toHaveBeenCalledTimes(2)

    pending.resolve(fixture())
    await flushPromises()
    expect(wrapper.find('.fh-status-badge').text()).toBe('critical')
  })
})
