import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

const api = vi.hoisted(() => ({
  fetchProjectAutonomyMetrics: vi.fn(),
}))

vi.mock('@/api/autonomy', () => api)

import AutonomyCalibrationDashboard from '@/components/AutonomyCalibrationDashboard.vue'

enableAutoUnmount(afterEach)

function metricsPayload(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 1,
    range: { from: '2026-11-01T00:00:00.000Z', to: '2026-11-30T23:59:59.999Z' },
    decisions: {
      total: 12,
      autoApproved: 4,
      allowed: 2,
      autoMerged: 3,
      wouldMerge: 1,
      downgraded: 1,
      human: 1,
      vetoed: 0,
      byMode: { shadow: 5, auto_merge_low_risk: 4, auto_approve: 3 },
      byDecision: { merged: 3, allow: 2 },
      byTier: { low: 8, medium: 3, high: 1 },
      byTemplate: { standard: 7, high_throughput: 5 },
      byModel: { claude: 9, gpt: 3 },
    },
    coverage: { lowRiskTotal: 8, lowRiskAuto: 5, autoCoverageOfLowRisk: 0.625 },
    samples: {
      total: 10,
      pending: 3,
      confirmed: 5,
      vetoed: 1,
      expired: 1,
      resolved: 6,
      confirmRate: 0.8333,
      vetoRate: 0.1667,
    },
    merge: {
      merged: 4,
      verificationTotal: 5,
      verificationFailed: 1,
      verificationFailureRate: 0.2,
      incidents: 1,
      rollbacks: 0,
      queueFailed: 1,
      postMergeCiFailures: 1,
      usageCostUsd: 8,
      costPerMergedTicketUsd: 2,
      avgTimeToApprovalSeconds: 60,
    },
    rates: {},
    calibration: {
      sampleVetoRate: 0.05,
      verificationFailureRate: 0.1,
      rollbackRate: 0.2,
      postMergeCiFailureRate: 0.3,
      queueFailureRate: 0.4,
      autoCoverageOfLowRisk: 0.55,
    },
    ...overrides,
  }
}

describe('AutonomyCalibrationDashboard (fg-164)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchProjectAutonomyMetrics.mockResolvedValue(metricsPayload())
  })

  it('FR1 applies bounded date, tier, template and model filters and resets them', async () => {
    const wrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await flushPromises()
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenCalledWith('1', {})

    const longModel = `  claude-${'x'.repeat(140)}  `
    await wrapper.find('[data-testid="metrics-from"]').setValue('2026-11-01')
    await wrapper.find('[data-testid="metrics-to"]').setValue('2026-11-30')
    await wrapper.find('[data-testid="metrics-tier"]').setValue('low')
    await wrapper.find('[data-testid="metrics-template"]').setValue('high_throughput')
    await wrapper.find('[data-testid="metrics-model"]').setValue(longModel)
    await wrapper.find('[data-testid="metrics-filters"]').trigger('submit')
    await flushPromises()

    const expectedModel = `claude-${'x'.repeat(140)}`.slice(0, 120)
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenLastCalledWith('1', {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T23:59:59.999Z',
      tier: 'low',
      template: 'high_throughput',
      model: expectedModel,
    })
    expect(expectedModel).toHaveLength(120)

    await wrapper.find('[data-testid="metrics-refresh"]').trigger('click')
    await flushPromises()
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenCalledTimes(3)
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenLastCalledWith('1', expect.objectContaining({
      tier: 'low',
      template: 'high_throughput',
    }))

    await wrapper.find('[data-testid="metrics-reset"]').trigger('click')
    await flushPromises()
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenLastCalledWith('1', {})
    expect((wrapper.find('[data-testid="metrics-model"]').element as HTMLInputElement).value).toBe('')
  })

  it('FR1 rejects invalid or oversized date ranges before calling the API', async () => {
    const wrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await flushPromises()
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenCalledTimes(1)

    await wrapper.find('[data-testid="metrics-from"]').setValue('2026-12-01')
    await wrapper.find('[data-testid="metrics-to"]').setValue('2026-11-01')
    await wrapper.find('[data-testid="metrics-filters"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="metrics-error"]').text())
      .toContain('from must not be after to')
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenCalledTimes(1)

    await wrapper.find('[data-testid="metrics-from"]').setValue('2024-01-01')
    await wrapper.find('[data-testid="metrics-to"]').setValue('2026-01-02')
    await wrapper.find('[data-testid="metrics-filters"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="metrics-error"]').text())
      .toContain('date range must not exceed 366 days')
    expect(wrapper.find('[data-testid="metrics-error"]').attributes('role')).toBe('alert')
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenCalledTimes(1)

    await wrapper.find('[data-testid="metrics-to"]').setValue('')
    await wrapper.find('[data-testid="metrics-from"]').setValue('2020-01-01')
    await wrapper.find('[data-testid="metrics-filters"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="metrics-error"]').text())
      .toContain('date range must not exceed 366 days')
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenCalledTimes(1)

    await wrapper.find('[data-testid="metrics-from"]').setValue('2999-01-01')
    await wrapper.find('[data-testid="metrics-filters"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="metrics-error"]').text())
      .toContain('from must not be after to')
    expect(api.fetchProjectAutonomyMetrics).toHaveBeenCalledTimes(1)
  })

  it('FR2 renders calibration rates and pending audit sample summary', async () => {
    const wrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await flushPromises()

    expect(wrapper.find('[data-testid="metric-sampleVetoRate"]').text()).toBe('5%')
    expect(wrapper.find('[data-testid="metric-verificationFailureRate"]').text()).toBe('10%')
    expect(wrapper.find('[data-testid="metric-rollbackRate"]').text()).toBe('20%')
    expect(wrapper.find('[data-testid="metric-postMergeCiFailureRate"]').text()).toBe('30%')
    expect(wrapper.find('[data-testid="metric-queueFailureRate"]').text()).toBe('40%')
    expect(wrapper.find('[data-testid="metric-autoCoverageOfLowRisk"]').text()).toBe('55%')
    expect(wrapper.find('[data-testid="metrics-pending-samples"]').text()).toBe('3')
    expect(wrapper.find('[data-testid="metrics-values"]').text()).toContain('6 / 10')
  })

  it('FR2 renders bounded sorted breakdowns by tier, template, model and mode', async () => {
    const byModel: Record<string, number> = {}
    for (let index = 1; index <= 10; index += 1) {
      byModel[`model-${String(index)}`] = 11 - index
    }
    api.fetchProjectAutonomyMetrics.mockResolvedValueOnce(metricsPayload({
      decisions: {
        ...metricsPayload().decisions,
        byModel,
      },
    }))
    const wrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await flushPromises()

    expect(wrapper.find('[data-testid="metrics-breakdown-tier"]').text())
      .toContain('low')
    expect(wrapper.find('[data-testid="metrics-breakdown-tier"]').text())
      .toContain('8')
    expect(wrapper.find('[data-testid="metrics-breakdown-template"]').text())
      .toContain('standard')
    expect(wrapper.find('[data-testid="metrics-breakdown-mode"]').text())
      .toContain('shadow')

    const modelItems = wrapper.findAll('[data-testid="metrics-breakdown-model"] li')
    expect(modelItems).toHaveLength(8)
    expect(modelItems[0].text()).toContain('model-1')
    expect(modelItems[0].text()).toContain('10')
    expect(modelItems[7].text()).toContain('model-8')
    expect(wrapper.find('[data-testid="metrics-breakdown-model"]').text())
      .not.toContain('model-9')
  })

  it('FR3 shows loading, empty, and API error states explicitly', async () => {
    let resolveMetrics: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => { resolveMetrics = resolve })
    api.fetchProjectAutonomyMetrics.mockReturnValueOnce(pending)
    const loadingWrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await nextTick()
    expect(loadingWrapper.find('[data-testid="metrics-loading"]').exists()).toBe(true)
    resolveMetrics(metricsPayload())
    await flushPromises()
    expect(loadingWrapper.find('[data-testid="metrics-loading"]').exists()).toBe(false)
    expect(loadingWrapper.find('[data-testid="metrics-values"]').exists()).toBe(true)

    api.fetchProjectAutonomyMetrics.mockResolvedValueOnce(metricsPayload({
      decisions: {
        ...metricsPayload().decisions,
        total: 0,
      },
    }))
    const emptyWrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await flushPromises()
    expect(emptyWrapper.find('[data-testid="metrics-empty"]').text())
      .toContain('No autonomy decisions')

    api.fetchProjectAutonomyMetrics.mockRejectedValueOnce(new Error('metrics unavailable'))
    const errorWrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await flushPromises()
    expect(errorWrapper.find('[data-testid="metrics-error"]').text())
      .toContain('metrics unavailable')
  })

  it('NFR1 redacts token-like breakdown labels and never dumps raw payload JSON', async () => {
    const sentinel = 'ghp_SENTINELTOKEN1234567890SENTINEL'
    api.fetchProjectAutonomyMetrics.mockResolvedValueOnce(metricsPayload({
      extra: sentinel,
      decisions: {
        ...metricsPayload().decisions,
        byModel: {
          [sentinel]: 2,
          [sentinel.toLowerCase()]: 1,
        },
      },
    }))
    const wrapper = mount(AutonomyCalibrationDashboard, { props: { projectId: '1' } })
    await flushPromises()

    expect(wrapper.text()).not.toContain('SENTINELTOKEN')
    expect(wrapper.html()).not.toContain('SENTINELTOKEN')
    const modelItems = wrapper.findAll('[data-testid="metrics-breakdown-model"] li')
    expect(modelItems).toHaveLength(1)
    expect(modelItems[0].text()).toContain('[redacted]')
    expect(modelItems[0].text()).toContain('3')
  })
})
