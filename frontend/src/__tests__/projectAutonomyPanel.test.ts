import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchProjectAutonomyPolicy: vi.fn(),
  updateProjectAutonomyPolicy: vi.fn(),
  fetchGlobalAutonomyControl: vi.fn(),
  updateGlobalAutonomyControl: vi.fn(),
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

describe('ProjectAutonomyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.superAdmin = false
    api.fetchProjectAutonomyPolicy.mockResolvedValue(policy())
    api.updateProjectAutonomyPolicy.mockResolvedValue(policy({ mode: 'shadow' }))
    api.fetchGlobalAutonomyControl.mockResolvedValue({
      killSwitch: false,
      envKillSwitch: true,
    })
    api.updateGlobalAutonomyControl.mockResolvedValue({
      killSwitch: true,
      envKillSwitch: true,
    })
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
