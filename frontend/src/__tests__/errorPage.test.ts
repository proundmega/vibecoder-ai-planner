import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ErrorPage from '@/views/ErrorPage.vue'

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }))

vi.mock('vue-router', () => ({
  useRoute: vi.fn(),
  useRouter: vi.fn(() => ({ push: pushMock })),
}))

import { useRoute } from 'vue-router'

describe('ErrorPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders 404 title by default', () => {
    vi.mocked(useRoute).mockReturnValue({ query: { error: '404' } } as unknown as ReturnType<typeof useRoute>)
    const wrapper = mount(ErrorPage)
    expect(wrapper.text()).toContain('Page Not Found')
  })

  it('renders 500 title when ?error=500', () => {
    vi.mocked(useRoute).mockReturnValue({ query: { error: '500' } } as unknown as ReturnType<typeof useRoute>)
    const wrapper = mount(ErrorPage)
    expect(wrapper.text()).toContain('Internal Server Error')
  })

  it('renders 404 title with no error query param', () => {
    vi.mocked(useRoute).mockReturnValue({ query: {} } as unknown as ReturnType<typeof useRoute>)
    const wrapper = mount(ErrorPage)
    expect(wrapper.text()).toContain('Page Not Found')
  })

  it('has a styled Go to Dashboard button that navigates on click', async () => {
    vi.mocked(useRoute).mockReturnValue({ query: {} } as unknown as ReturnType<typeof useRoute>)
    const wrapper = mount(ErrorPage)
    const button = wrapper.find('button')
    expect(button.text()).toBe('Go to Dashboard')
    expect(button.classes()).toContain('v-btn')

    await button.trigger('click')
    expect(pushMock).toHaveBeenCalledWith('/dashboard')
  })
})
