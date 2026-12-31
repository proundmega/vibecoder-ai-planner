import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getPrivacy: vi.fn(),
  updatePrivacy: vi.fn(),
}))

const fixtures = vi.hoisted(() => {
  const dashboard = {
    projectId: 5,
    period: { since: '2026-11-01T00:00:00Z', until: '2026-12-30T00:00:00Z' },
    runs: {
      total: 0,
      succeeded: 0,
      failed: 0,
      deadLetter: 0,
      budgetExceeded: 0,
      running: 0,
      successRate: null,
      durationSeconds: { p50: null, p95: null },
    },
    recentRuns: [],
    throughput: [],
    cost: {
      models: [],
      totals: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0, toolCalls: 0 },
    },
    stuckRuns: [],
    review: { reviewRounds: 0, fixRounds: 0 },
    toolCalls: { total: 0, failed: 0 },
    secretScan: { flaggedEvents: 0 },
    budget: {
      dailySpendUsd: 0,
      dailyLimitUsd: 10,
      killSwitch: null,
      routing: {
        policy: 'free_then_paid',
        freeModel: null,
        paidModel: null,
        complexityThreshold: 3,
      },
      limits: {},
    },
    merge: null,
    rollback: null,
    alerts: [],
  }

  const budgetPolicy = {
    projectId: 5,
    source: 'default',
    limits: {
      maxDurationSeconds: 2700,
      maxInputTokens: 1200000,
      maxOutputTokens: 300000,
      maxCostUsd: 5,
      maxToolCalls: 100,
      maxRetries: 2,
      warnRatio: 0.8,
    },
    quotas: {
      dailyCostUsd: 20,
      projectMaxConcurrentRuns: 4,
      agentMaxConcurrentRuns: 1,
    },
    routing: {
      policy: 'free_then_paid',
      freeModel: null,
      paidModel: null,
      complexityThreshold: 3,
    },
    dailySpendUsd: 0,
    killSwitch: null,
  }

  const privacyPolicy = {
    projectId: 5,
    source: 'project',
    maxDataClass: 'confidential',
    allowedProviders: [],
    requireNoTraining: false,
    localOnly: false,
    localEndpoint: null,
    localModel: null,
    dataResidency: null,
    blockOnSecret: false,
    blockOnPii: false,
    redactPii: true,
    eventRetentionDays: 30,
    artifactRetentionDays: 14,
    artifactRetentionEnabled: true,
    policyVersion: 3,
    updatedAt: null,
  }

  return { dashboard, budgetPolicy, privacyPolicy }
})

vi.mock('@/api/harnessObservability', () => ({
  getHarnessDashboard: vi.fn().mockResolvedValue(fixtures.dashboard),
  getHarnessBudgetPolicy: vi.fn().mockResolvedValue(fixtures.budgetPolicy),
  getHarnessPrivacyPolicy: api.getPrivacy,
  getHarnessAudit: vi.fn().mockResolvedValue([]),
  getHarnessKillSwitchAudit: vi.fn().mockResolvedValue([]),
  getHarnessTimeline: vi.fn().mockResolvedValue(null),
  updateHarnessBudgetPolicy: vi.fn(),
  updateHarnessKillSwitch: vi.fn(),
  updateHarnessPrivacyPolicy: api.updatePrivacy,
  deleteHarnessProjectData: vi.fn(),
  exportHarnessProjectData: vi.fn(),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    isSuperAdmin: () => false,
    isProjectAdmin: () => true,
  }),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '5' } }),
}))

import HarnessObservability from '@/views/HarnessObservability.vue'

function privacyForm(wrapper) {
  const section = wrapper
    .findAll('section')
    .find((candidate) => candidate.text().includes('Privacy & data governance'))
  return { section, form: section.find('form') }
}

describe('HarnessObservability artifact retention settings (fg-167 FR4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getPrivacy.mockResolvedValue(fixtures.privacyPolicy)
    api.updatePrivacy.mockImplementation(async (_projectId, payload) => ({
      ...fixtures.privacyPolicy,
      ...payload,
      policyVersion: 4,
    }))
  })

  it('FR4 loads existing retention values and renders bounded controls', async () => {
    const wrapper = mount(HarnessObservability)
    await flushPromises()

    expect(wrapper.vm.privacyForm.artifactRetentionEnabled).toBe(true)
    expect(wrapper.vm.privacyForm.artifactRetentionDays).toBe(14)

    const { section } = privacyForm(wrapper)
    expect(section.text()).toContain('Enable artifact retention cleanup')
    const numberInputs = section.findAll('input[type="number"]')
    const artifactInput = numberInputs.find(
      (input) => input.element.value === '14'
    )
    expect(artifactInput).toBeTruthy()
    expect(artifactInput.attributes('min')).toBe('1')
    expect(artifactInput.attributes('max')).toBe('3650')

    const enableLabel = section
      .findAll('label')
      .find((label) => label.text().includes('Enable artifact retention cleanup'))
    await enableLabel.find('input[type="checkbox"]').setValue(false)
    await flushPromises()
    expect(artifactInput.attributes('disabled')).toBeDefined()
  })

  it('FR4 saves enabled flag and day count through the privacy policy API', async () => {
    const wrapper = mount(HarnessObservability)
    await flushPromises()

    const { form } = privacyForm(wrapper)
    wrapper.vm.privacyForm.artifactRetentionEnabled = true
    wrapper.vm.privacyForm.artifactRetentionDays = 21
    await form.trigger('submit')
    await flushPromises()

    expect(api.updatePrivacy).toHaveBeenCalledWith(
      '5',
      expect.objectContaining({
        artifactRetentionEnabled: true,
        artifactRetentionDays: 21,
      })
    )
    expect(wrapper.vm.privacyForm.artifactRetentionEnabled).toBe(true)
    expect(wrapper.vm.privacyForm.artifactRetentionDays).toBe(21)
    expect(wrapper.text()).toContain('Saved policy v4.')
  })

  it('FR4 surfaces a validation/API error without silently saving', async () => {
    api.updatePrivacy.mockRejectedValueOnce(
      new Error('artifactRetentionDays must be an integer between 1 and 3650')
    )
    const wrapper = mount(HarnessObservability)
    await flushPromises()

    const { form } = privacyForm(wrapper)
    wrapper.vm.privacyForm.artifactRetentionDays = 0
    await form.trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain(
      'artifactRetentionDays must be an integer between 1 and 3650'
    )
  })
})
