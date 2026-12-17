import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getHarnessBudgetPolicy: vi.fn(),
}))

vi.mock('@/api/harnessObservability', () => ({
  getHarnessDashboard: vi.fn().mockResolvedValue(null),
  getHarnessBudgetPolicy: api.getHarnessBudgetPolicy,
  getHarnessPrivacyPolicy: vi.fn().mockRejectedValue(new Error('403 Forbidden')),
  getHarnessAudit: vi.fn().mockResolvedValue([]),
  getHarnessKillSwitchAudit: vi.fn().mockResolvedValue([]),
  getHarnessTimeline: vi.fn().mockResolvedValue(null),
  updateHarnessBudgetPolicy: vi.fn(),
  updateHarnessKillSwitch: vi.fn(),
  updateHarnessPrivacyPolicy: vi.fn(),
  deleteHarnessProjectData: vi.fn(),
  exportHarnessProjectData: vi.fn(),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    isSuperAdmin: () => false,
    isProjectAdmin: () => false,
  }),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '5' } }),
}))

import HarnessObservability from '@/views/HarnessObservability.vue'

describe('HarnessObservability policy form defaults', () => {
  it('does not prefill a retired gateway free model before policy loads', async () => {
    api.getHarnessBudgetPolicy.mockReturnValue(new Promise(() => {}))

    const wrapper = mount(HarnessObservability)
    await flushPromises()

    expect(wrapper.vm.policyForm.freeModel).toBe('')
  })
})
