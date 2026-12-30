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

const authState = vi.hoisted(() => ({ superAdmin: false }))

vi.mock('@/api/autonomy', () => api)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: () => true,
    isSuperAdmin: () => authState.superAdmin,
  }),
}))

import ProjectAutonomyPanel from '@/components/ProjectAutonomyPanel.vue'

enableAutoUnmount(afterEach)

function policy(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 1,
    mode: 'off',
    killSwitch: false,
    additionalDenyPaths: [],
    ...overrides,
  }
}

function canaryState(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 1,
    rolloutStage: 'off',
    allowlisted: false,
    killSwitch: false,
    evidence: {},
    missingEvidence: ['shadow_smoke', 'calibration', 'security_review'],
    keysAllowed: { auto_approve: false, auto_merge_low_risk: false },
    allowed: { auto_approve: false, auto_merge_low_risk: false },
    ...overrides,
  }
}

describe('ProjectAutonomyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.superAdmin = false
    api.fetchProjectAutonomyPolicy.mockResolvedValue(policy())
    api.updateProjectAutonomyPolicy.mockResolvedValue(policy({ mode: 'shadow' }))
    api.fetchProjectAutonomyTemplate.mockResolvedValue({
      projectId: 1,
      policyTemplate: 'conservative',
      templateEnabled: false,
      sampleRate: 100,
      template: {
        name: 'conservative',
        description: 'Low-risk only, small diffs, 100% human audit sampling.',
        maxTier: 'low', maxEffort: 12, maxRisk: 20, minConfidence: 0.9,
        allowedAction: 'shadow', dailyCap: 2, sampleRate: 100,
        maxFiles: 5, maxChangedLines: 150,
        pauseThresholds: {
          sampleVetoRate: 0, rollbackCount: 0,
          verificationFailureRate: 0.05, budgetUtilization: 0.8, errorRate: 0.05,
        },
      },
      tiers: ['low', 'medium', 'high', 'critical'],
      actions: ['off', 'shadow', 'auto_approve', 'auto_merge_low_risk'],
    })
    api.fetchProjectAutonomyMetrics.mockResolvedValue({
      projectId: 1,
      range: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
      decisions: {
        total: 0, autoApproved: 0, allowed: 0, autoMerged: 0,
        wouldMerge: 0, downgraded: 0, human: 0, vetoed: 0,
        byMode: {}, byDecision: {}, byTier: {}, byTemplate: {}, byModel: {},
      },
      coverage: { lowRiskTotal: 0, lowRiskAuto: 0, autoCoverageOfLowRisk: 0 },
      samples: {
        total: 0, pending: 0, confirmed: 0, vetoed: 0, expired: 0,
        resolved: 0, confirmRate: 0, vetoRate: 0,
      },
      merge: {
        merged: 0, verificationTotal: 0, verificationFailed: 0,
        verificationFailureRate: 0, incidents: 0, rollbacks: 0,
        queueFailed: 0, postMergeCiFailures: 0, usageCostUsd: 0,
        costPerMergedTicketUsd: null, avgTimeToApprovalSeconds: null,
      },
      rates: {}, calibration: {},
    })
    api.fetchGlobalAutonomyControl.mockResolvedValue({
      killSwitch: false,
      envKillSwitch: true,
      rolloutStage: 'off',
    })
    api.updateGlobalAutonomyControl.mockResolvedValue({
      killSwitch: true,
      envKillSwitch: true,
      rolloutStage: 'off',
    })
    api.fetchProjectCanaryState.mockResolvedValue(canaryState())
    api.fetchPlatformCanaryEvidence.mockResolvedValue({
      evidence: [],
      gate: { ok: true, missing: [], evidence: {} },
    })
    api.updateGlobalRolloutStage.mockResolvedValue({
      killSwitch: false,
      envKillSwitch: true,
      rolloutStage: 'auto_approve',
    })
    api.updateCanaryProject.mockResolvedValue({ projectId: 1, canary: true })
  })

  it('loads the current policy', async () => {
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect(api.fetchProjectAutonomyPolicy).toHaveBeenCalledWith('1')
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('off')
  })

  it('saves the tier and additive deny paths', async () => {
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()
    await wrapper.find('select').setValue('shadow')
    await wrapper.find('textarea').setValue('frontend/src/views/A.vue\nfrontend/src/views/B.vue')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.updateProjectAutonomyPolicy).toHaveBeenCalledWith('1', {
      mode: 'shadow',
      killSwitch: false,
      additionalDenyPaths: ['frontend/src/views/A.vue', 'frontend/src/views/B.vue'],
    })
    expect(wrapper.text()).toContain('Autonomy policy saved')
  })

  it('shows a save error from the API', async () => {
    api.updateProjectAutonomyPolicy.mockRejectedValueOnce(
      new Error('maxEffort must be an integer between 0 and 100'))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('maxEffort must be an integer between 0 and 100')
    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('FR3 NFR1 loads and saves per-project threshold, gate and quota overrides', async () => {
    api.fetchProjectAutonomyPolicy.mockResolvedValueOnce(policy({
      maxEffort: 25,
      maxRisk: 15,
      minConfidence: 0.85,
      maxReviewRounds: 2,
      maxAutoMergesPerDay: 4,
      requireTests: true,
      maxFiles: 8,
      maxChangedLines: 300,
      additionalRequiredGates: ['lint'],
    }))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const maxEffort = wrapper.find('[data-testid="autonomy-max-effort"]')
    const gates = wrapper.find('[data-testid="autonomy-required-gates"]')
    expect((maxEffort.element as HTMLInputElement).value).toBe('25')
    expect((gates.element as HTMLTextAreaElement).value).toBe('lint')

    await maxEffort.setValue(40)
    await wrapper.find('[data-testid="autonomy-max-risk"]').setValue(18)
    await wrapper.find('[data-testid="autonomy-min-confidence"]').setValue(0.9)
    await wrapper.find('[data-testid="autonomy-max-files"]').setValue(12)
    await wrapper.find('[data-testid="autonomy-max-changed-lines"]').setValue(500)
    await wrapper.find('[data-testid="autonomy-max-review-rounds"]').setValue(3)
    await wrapper.find('[data-testid="autonomy-max-auto-merges"]').setValue(6)
    await wrapper.find('[data-testid="autonomy-require-tests"]').setValue(false)
    await gates.setValue('unit\nlint')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.updateProjectAutonomyPolicy).toHaveBeenCalledWith('1', {
      killSwitch: false,
      additionalDenyPaths: [],
      additionalRequiredGates: ['unit', 'lint'],
      maxEffort: 40,
      maxRisk: 18,
      minConfidence: 0.9,
      maxFiles: 12,
      maxChangedLines: 500,
      maxReviewRounds: 3,
      maxAutoMergesPerDay: 6,
      requireTests: false,
    })
  })

  it('shows the global control for super_admin and toggles it', async () => {
    authState.superAdmin = true
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect(api.fetchGlobalAutonomyControl).toHaveBeenCalled()
    expect(wrapper.text()).toContain('Platform-global kill switch')
    const button = wrapper.findAll('button').find(b => b.text().includes('Enable global kill switch'))
    await button!.trigger('click')
    await flushPromises()

    expect(api.updateGlobalAutonomyControl).toHaveBeenCalledWith(true)
    expect(wrapper.text()).toContain('Global kill switch enabled')
  })

  it('renders canary readiness evidence and disables tiers that are not allowed', async () => {
    api.fetchProjectCanaryState.mockResolvedValueOnce(canaryState({
      rolloutStage: 'auto_approve',
      allowlisted: true,
      evidence: {
        shadow_smoke: {
          id: 'e1',
          projectId: 1,
          kind: 'shadow_smoke',
          status: 'active',
          evidence: {},
          actorType: 'human',
          expiresAt: '2027-01-01T00:00:00Z',
        },
      },
      missingEvidence: ['calibration', 'security_review'],
      keysAllowed: { auto_approve: true, auto_merge_low_risk: false },
      allowed: { auto_approve: true, auto_merge_low_risk: false },
    }))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('Canary rollout')
    expect(text).toContain('auto_approve')
    expect(text).toContain('allowlisted')
    expect(text).toContain('Live shadow smoke')
    expect(text).toContain('Calibration summary')
    expect(text).toContain('Security review')
    expect(text).toContain('current')
    expect(text).toContain('missing')
    expect(text).toContain('Auto-approve')
    expect(text).toContain('Low-risk auto-merge')

    const options = wrapper.find('select').findAll('option')
    const autoApprove = options.find(option => option.element.value === 'auto_approve')
    const lowRisk = options.find(option => option.element.value === 'auto_merge_low_risk')
    expect(autoApprove?.attributes('disabled')).toBeUndefined()
    expect(lowRisk?.attributes('disabled')).toBeDefined()
  })

  it('saves an allowed canary tier', async () => {
    api.fetchProjectCanaryState.mockResolvedValue(canaryState({
      rolloutStage: 'auto_approve',
      allowlisted: true,
      keysAllowed: { auto_approve: true, auto_merge_low_risk: false },
      allowed: { auto_approve: true, auto_merge_low_risk: false },
    }))
    api.updateProjectAutonomyPolicy.mockResolvedValueOnce(policy({ mode: 'auto_approve' }))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()
    await wrapper.find('select').setValue('auto_approve')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.updateProjectAutonomyPolicy).toHaveBeenCalledWith('1', {
      mode: 'auto_approve',
      killSwitch: false,
      additionalDenyPaths: [],
    })
  })

  it('lets a super_admin update the global rollout stage', async () => {
    authState.superAdmin = true
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const stageSelect = wrapper.findAll('select').find(select =>
      select.findAll('option').some(option => option.text() === 'Low risk'))!
    await stageSelect.setValue('auto_approve')
    const button = wrapper.findAll('button').find(b => b.text().includes('Update rollout stage'))
    await button!.trigger('click')
    await flushPromises()

    expect(api.updateGlobalRolloutStage).toHaveBeenCalledWith('auto_approve')
    expect(wrapper.text()).toContain('Rollout stage updated to auto_approve')
    expect(api.fetchProjectCanaryState).toHaveBeenCalledTimes(2)
  })

  it('shows platform-wide evidence readiness and disables stage advance until complete', async () => {
    authState.superAdmin = true
    api.fetchPlatformCanaryEvidence.mockResolvedValueOnce({
      evidence: [],
      gate: {
        ok: false,
        missing: ['shadow_smoke', 'calibration', 'security_review'],
        evidence: {
          shadow_smoke: {
            id: 'p1',
            projectId: null,
            kind: 'shadow_smoke',
            status: 'active',
            evidence: {},
            actorType: 'human',
            expiresAt: '2027-01-01T00:00:00Z',
          },
        },
      },
    })
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect(wrapper.text()).toContain('Platform-wide pre-canary evidence')
    expect(wrapper.text()).toContain('Advancing the global rollout stage')
    const stageSelect = wrapper.findAll('select').find(select =>
      select.findAll('option').some(option => option.text() === 'Low risk'))!
    await stageSelect.setValue('auto_approve')
    const button = wrapper.findAll('button').find(b => b.text().includes('Update rollout stage'))
    expect(button?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain(
      'Platform-wide canary evidence is required before advancing the rollout stage',
    )
  })

  it('omits an unchanged blocked canary tier when saving other policy fields', async () => {
    api.fetchProjectAutonomyPolicy.mockResolvedValueOnce(policy({ mode: 'auto_approve' }))
    api.fetchProjectCanaryState.mockResolvedValueOnce(canaryState({
      rolloutStage: 'off',
      allowlisted: false,
      allowed: { auto_approve: false, auto_merge_low_risk: false },
    }))
    api.updateProjectAutonomyPolicy.mockResolvedValueOnce(
      policy({ mode: 'auto_approve', killSwitch: true }),
    )
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('auto_approve')
    await wrapper.find('[data-testid="autonomy-kill-switch"]').setValue(true)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.updateProjectAutonomyPolicy).toHaveBeenCalledWith('1', {
      killSwitch: true,
      additionalDenyPaths: [],
    })
    const payload = api.updateProjectAutonomyPolicy.mock.calls[0][1]
    expect(payload).not.toHaveProperty('mode')
  })

  it('keeps the loaded canary state when the allowlist action fails', async () => {
    authState.superAdmin = true
    api.updateCanaryProject.mockRejectedValueOnce(new Error('evidence expired'))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const button = wrapper.findAll('button').find(b => b.text().includes('Add to canary allowlist'))
    await button!.trigger('click')
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('evidence expired')
    expect(text).toContain('Canary rollout')
    expect(text).toContain('Rollout stage')
    expect(text).toContain('Pre-canary evidence')
    expect(wrapper.findAll('button').some(b => b.text().includes('Add to canary allowlist'))).toBe(true)
  })

  it('keeps the global controls when saving the rollout stage fails', async () => {
    authState.superAdmin = true
    api.updateGlobalRolloutStage.mockRejectedValueOnce(new Error('stage update rejected'))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const stageSelect = wrapper.findAll('select').find(select =>
      select.findAll('option').some(option => option.text() === 'Low risk'))!
    await stageSelect.setValue('auto_approve')
    const button = wrapper.findAll('button').find(b => b.text().includes('Update rollout stage'))
    await button!.trigger('click')
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('stage update rejected')
    expect(text).toContain('Enable global kill switch')
    const stageSelectAfter = wrapper.findAll('select').find(select =>
      select.findAll('option').some(option => option.text() === 'Low risk'))
    expect(stageSelectAfter).toBeTruthy()
    expect((stageSelectAfter!.element as HTMLSelectElement).value).toBe('auto_approve')
    expect(wrapper.findAll('button').some(b => b.text().includes('Update rollout stage'))).toBe(true)
  })

  it('lets a super_admin add the project to the canary allowlist', async () => {
    authState.superAdmin = true
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    const button = wrapper.findAll('button').find(b => b.text().includes('Add to canary allowlist'))
    await button!.trigger('click')
    await flushPromises()

    expect(api.updateCanaryProject).toHaveBeenCalledWith('1', true)
    expect(wrapper.text()).toContain('Project added to the canary allowlist')
    expect(api.fetchProjectCanaryState).toHaveBeenCalledTimes(2)
  })

  it('shows canary evidence errors without hiding the policy form', async () => {
    api.fetchProjectCanaryState.mockRejectedValueOnce(new Error('canary unavailable'))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect(wrapper.text()).toContain('canary unavailable')
    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('keeps the project form usable when the global control fails', async () => {
    authState.superAdmin = true
    api.fetchGlobalAutonomyControl.mockRejectedValueOnce(new Error('global unavailable'))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect(wrapper.text()).toContain('global unavailable')
    expect(wrapper.find('form').exists()).toBe(true)
    expect(wrapper.text()).toContain('Human only (off)')
    expect(wrapper.text()).not.toContain('Enable global kill switch')
    expect(wrapper.text()).not.toContain('Disable global kill switch')
  })
})
