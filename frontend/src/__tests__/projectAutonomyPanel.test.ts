import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchProjectAutonomyPolicy: vi.fn(),
  updateProjectAutonomyPolicy: vi.fn(),
  fetchGlobalAutonomyControl: vi.fn(),
  updateGlobalAutonomyControl: vi.fn(),
  fetchProjectCanaryState: vi.fn(),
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
      new Error('maxEffort is deferred to D10'))
    const wrapper = mount(ProjectAutonomyPanel, { props: { projectId: '1' } })
    await flushPromises()
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('maxEffort is deferred to D10')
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
