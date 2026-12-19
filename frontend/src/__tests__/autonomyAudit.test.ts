import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchProjectAutonomyPolicy: vi.fn(),
  updateProjectAutonomyPolicy: vi.fn(),
  fetchProjectAutonomyTemplate: vi.fn(),
  fetchProjectAutonomyMetrics: vi.fn(),
  fetchGlobalAutonomyControl: vi.fn(),
  updateGlobalAutonomyControl: vi.fn(),
  fetchProjectCanaryState: vi.fn(),
  fetchPlatformCanaryEvidence: vi.fn(),
  updateGlobalRolloutStage: vi.fn(),
  updateCanaryProject: vi.fn(),
}))

const authState = vi.hoisted(() => ({ superAdmin: false, projectUpdate: true }))

vi.mock('@/api/autonomy', () => api)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: (permission: string) => (
      permission === 'PROJECT_UPDATE' ? authState.projectUpdate : true
    ),
    isSuperAdmin: () => authState.superAdmin,
  }),
}))

import ProjectAutonomyPanel from '@/components/ProjectAutonomyPanel.vue'

enableAutoUnmount(afterEach)

const metricsPayload = (overrides: Record<string, unknown> = {}) => ({
  projectId: 1,
  range: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
  decisions: {
    total: 12, autoApproved: 4, allowed: 2, autoMerged: 3,
    wouldMerge: 1, downgraded: 1, human: 1, vetoed: 0,
    byMode: {}, byDecision: {}, byTier: {}, byTemplate: {}, byModel: {},
  },
  coverage: { lowRiskTotal: 8, lowRiskAuto: 5, autoCoverageOfLowRisk: 0.625 },
  samples: {
    total: 4, pending: 1, confirmed: 2, vetoed: 1, expired: 0,
    resolved: 3, confirmRate: 0.6667, vetoRate: 0.3333,
  },
  merge: {
    merged: 3, verificationTotal: 4, verificationFailed: 1,
    verificationFailureRate: 0.25, incidents: 1, rollbacks: 1,
    queueFailed: 0, postMergeCiFailures: 0, usageCostUsd: 6,
    costPerMergedTicketUsd: 2, avgTimeToApprovalSeconds: 60,
  },
  rates: {},
  calibration: {},
  ...overrides,
})

function templatePayload() {
  return {
    projectId: 1,
    policyTemplate: 'standard',
    templateEnabled: false,
    sampleRate: 25,
    template: {
      name: 'standard',
      description: 'Low-risk auto-approval, bounded diffs, 25% human audit sampling.',
      maxTier: 'low', maxEffort: 20, maxRisk: 35, minConfidence: 0.85,
      allowedAction: 'auto_approve', dailyCap: 5, sampleRate: 25,
      maxFiles: 10, maxChangedLines: 400,
      pauseThresholds: {
        sampleVetoRate: 0.05, rollbackCount: 1,
        verificationFailureRate: 0.10, budgetUtilization: 0.90, errorRate: 0.10,
      },
    },
    tiers: ['low', 'medium', 'high', 'critical'],
    actions: ['off', 'shadow', 'auto_approve', 'auto_merge_low_risk'],
  }
}

function canaryState(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 1,
    rolloutStage: 'off',
    allowlisted: false,
    killSwitch: false,
    evidence: {},
    missingEvidence: [],
    keysAllowed: { auto_approve: false, auto_merge_low_risk: false },
    allowed: { auto_approve: false, auto_merge_low_risk: false },
    ...overrides,
  }
}

describe('ProjectAutonomyPanel audit and metrics UI (fg-156 FR4/NFR2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.superAdmin = false
    authState.projectUpdate = true
    api.fetchProjectAutonomyPolicy.mockResolvedValue({
      projectId: 1,
      mode: 'off',
      killSwitch: false,
      additionalDenyPaths: [],
      policyTemplate: 'conservative',
      templateEnabled: false,
      sampleRate: null,
    })
    api.updateProjectAutonomyPolicy.mockResolvedValue({
      projectId: 1, mode: 'off', killSwitch: false, additionalDenyPaths: [],
    })
    api.fetchProjectAutonomyTemplate.mockResolvedValue(templatePayload())
    api.fetchProjectAutonomyMetrics.mockResolvedValue(metricsPayload())
    api.fetchProjectCanaryState.mockResolvedValue(canaryState())
    api.fetchGlobalAutonomyControl.mockResolvedValue({
      killSwitch: false, envKillSwitch: true, rolloutStage: 'off',
    })
    api.fetchPlatformCanaryEvidence.mockResolvedValue({
      evidence: [], gate: { ok: true, missing: [], evidence: {} },
    })
  })

  it('renders bounded outcome tiles and calibration rates', async () => {
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const values = wrapper.find('[data-testid="metrics-values"]')
    expect(values.exists()).toBe(true)
    expect(values.text()).toContain('Decisions')
    expect(values.text()).toContain('12')
    expect(values.text()).toContain('63%')
    expect(values.text()).toContain('33%')
    expect(values.text()).toContain('25%')
    expect(values.text()).toContain('1 / 1')
    expect(values.text()).toContain('$2.00')
    expect(wrapper.find('[data-testid="metrics-empty"]').exists()).toBe(false)
  })

  it('shows an explicit empty state when no decisions exist', async () => {
    api.fetchProjectAutonomyMetrics.mockResolvedValueOnce(metricsPayload({
      decisions: {
        total: 0, autoApproved: 0, allowed: 0, autoMerged: 0,
        wouldMerge: 0, downgraded: 0, human: 0, vetoed: 0,
        byMode: {}, byDecision: {}, byTier: {}, byTemplate: {}, byModel: {},
      },
    }))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()
    expect(wrapper.find('[data-testid="metrics-empty"]').text())
      .toContain('No autonomy decisions')
  })

  it('keeps metrics failures visible without hiding the policy form', async () => {
    api.fetchProjectAutonomyMetrics.mockRejectedValueOnce(new Error('metrics unavailable'))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()
    expect(wrapper.text()).toContain('metrics unavailable')
    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('renders the risk template explanation and saves opt-in/sample-rate changes', async () => {
    api.fetchProjectAutonomyTemplate.mockResolvedValueOnce({
      ...templatePayload(),
      policyTemplate: 'high_throughput',
    })
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const explanation = wrapper.find('[data-testid="template-explanation"]').text()
    expect(explanation).toContain(templatePayload().template.description)
    expect(explanation).toContain('Max tier low')
    expect(explanation).toContain('Action auto_approve')
    expect(explanation).toContain('Sample 25%')

    await wrapper.find('[data-testid="autonomy-template-select"]').setValue('standard')
    await wrapper.find('[data-testid="autonomy-template-enabled"]').setValue(true)
    await wrapper.find('[data-testid="autonomy-sample-rate"]').setValue('40')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.updateProjectAutonomyPolicy).toHaveBeenCalledWith('1', expect.objectContaining({
      policyTemplate: 'standard',
      templateEnabled: true,
      sampleRate: 40,
    }))
  })

  it('shows paused rollout reasons and cohort context', async () => {
    api.fetchProjectCanaryState.mockResolvedValueOnce(canaryState({
      rolloutStage: 'low_risk',
      allowlisted: true,
      paused: true,
      cohort: {
        id: 'c1', name: 'wave-1', stage: 'low_risk',
        percentage: 50, rolloutEpoch: 1, position: 0, active: true, projectIds: [1],
      },
      pauseReasons: [{ source: 'pause', reason: 'post-merge incident under review' }],
      allowed: { auto_approve: false, auto_merge_low_risk: false },
    }))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const paused = wrapper.find('[data-testid="rollout-paused"]')
    expect(paused.exists()).toBe(true)
    expect(paused.text()).toContain('Rollout paused')
    expect(paused.text()).toContain('wave-1')
    expect(paused.text()).toContain('post-merge incident under review')
  })

  it('does not render token-like metrics payload content in the DOM', async () => {
    const sentinel = 'ghp_SENTINELTOKEN1234567890SENTINEL'
    api.fetchProjectAutonomyMetrics.mockResolvedValueOnce(metricsPayload({
      extra: sentinel,
      merge: {
        ...metricsPayload().merge,
        costPerMergedTicketUsd: 2,
      },
    }))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()
    expect(wrapper.text()).not.toContain(sentinel)
    expect(wrapper.html()).not.toContain('SENTINELTOKEN')
  })
})
