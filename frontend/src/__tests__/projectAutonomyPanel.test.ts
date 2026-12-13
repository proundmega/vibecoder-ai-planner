import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchProjectAutonomyPolicy: vi.fn(),
  updateProjectAutonomyPolicy: vi.fn(),
  fetchGlobalAutonomyControl: vi.fn(),
  updateGlobalAutonomyControl: vi.fn(),
}))

vi.mock('@/api/autonomy', () => api)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: () => true,
    isSuperAdmin: () => false,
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
    api.fetchProjectAutonomyPolicy.mockResolvedValue(policy())
    api.updateProjectAutonomyPolicy.mockResolvedValue(policy({ mode: 'shadow' }))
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
})
