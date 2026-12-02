import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getUnreadCount: vi.fn(),
  listNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
}))

vi.mock('@/api/notifications', () => api)

import NotificationBell from '@/components/NotificationBell.vue'
import { useAuthStore } from '@/stores/auth'

const RouterLinkStub = {
  props: ['to'],
  template: '<a :href="typeof to === \'string\' ? to : \'/questions\'"><slot /></a>',
}

function mountBell() {
  return mount(NotificationBell, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

describe('NotificationBell (fg-55)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore().setToken('test-token')
    api.getUnreadCount.mockResolvedValue(3)
    api.listNotifications.mockResolvedValue([
      {
        id: '1',
        user_id: '9',
        type: 'question',
        payload: { preview: 'Which helper?' },
        read_at: null,
      },
    ])
    api.markNotificationRead.mockResolvedValue({ id: '1' })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not call the API without a token', async () => {
    useAuthStore().setToken('')
    const wrapper = mountBell()
    await flushPromises()

    expect(api.getUnreadCount).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="notification-badge"]').exists()).toBe(false)
  })

  it('renders the unread badge from the count endpoint', async () => {
    const wrapper = mountBell()
    await flushPromises()

    expect(api.getUnreadCount).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="notification-badge"]').text()).toBe('3')
  })

  it('polls the unread count every 30 seconds', async () => {
    vi.useFakeTimers()
    mountBell()
    await flushPromises()

    expect(api.getUnreadCount).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.getUnreadCount).toHaveBeenCalledTimes(2)
  })

  it('pauses polling while the tab is hidden', async () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    mountBell()
    await flushPromises()

    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.getUnreadCount).toHaveBeenCalledTimes(1)
    visibility.mockRestore()
  })

  it('marks a notification read when opened', async () => {
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()
    expect(api.listNotifications).toHaveBeenCalledWith({ limit: 10 })
    expect(wrapper.text()).toContain('Which helper?')

    await wrapper.find('.bell-item-button').trigger('click')
    await flushPromises()
    expect(api.markNotificationRead).toHaveBeenCalledWith('1')
  })

  it('renders a merge verification failure with its reason', async () => {
    api.listNotifications.mockResolvedValue([
      {
        id: '2',
        user_id: '9',
        type: 'merge_verification_failed',
        payload: {
          reason: 'VERIFY_FAILED: Post-merge verification failed: check_failed',
          incidentId: 'i1',
        },
        read_at: null,
      },
    ])
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Post-merge verification failed')
    expect(wrapper.text()).toContain('VERIFY_FAILED')
  })

  it('renders a merge rollback request with its revert link', async () => {
    api.listNotifications.mockResolvedValue([
      {
        id: '3',
        user_id: '9',
        type: 'merge_rollback_requested',
        payload: {
          reason: 'VERIFY_FAILED',
          rollbackUrl: 'https://github.com/acme/gtd/pull/9',
        },
        read_at: null,
      },
    ])
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Merge rollback requested')
    expect(wrapper.text()).toContain('https://github.com/acme/gtd/pull/9')
  })

  it('labels a changes-requested git review, shows the reason and opens the review', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const reviewUrl = 'https://git.example.test/team/app/pulls/5'
    api.listNotifications.mockResolvedValue([
      {
        id: '3',
        user_id: '9',
        type: 'git_review',
        payload: {
          provider: 'forgejo',
          reviewUrl,
          state: 'changes_requested',
          action: 'ignored',
          reason: 'fix_loop_off',
        },
        read_at: null,
      },
    ])
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Changes requested on a review')
    expect(wrapper.text()).toContain('fix_loop_off')
    expect(wrapper.text()).toContain(reviewUrl)

    await wrapper.find('.bell-item-button').trigger('click')
    await flushPromises()
    expect(api.markNotificationRead).toHaveBeenCalledWith('3')
    expect(open).toHaveBeenCalledWith(reviewUrl, '_blank', 'noopener,noreferrer')
  })

  it('opens the review before the deferred mark-read resolves', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const reviewUrl = 'https://git.example.test/team/app/pulls/5'
    let resolveRead: ((value: unknown) => void) | undefined
    api.markNotificationRead.mockImplementation(
      () => new Promise((resolve) => {
        resolveRead = resolve
      }),
    )
    api.listNotifications.mockResolvedValue([
      {
        id: '7',
        user_id: '9',
        type: 'git_review',
        payload: { state: 'changes_requested', reviewUrl },
        read_at: null,
      },
    ])
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()
    await wrapper.find('.bell-item-button').trigger('click')

    // The click must open the review before the mark-read promise settles;
    // otherwise the transient activation is gone and a popup blocker may drop
    // the tab.
    expect(api.markNotificationRead).toHaveBeenCalledWith('7')
    expect(open).toHaveBeenCalledWith(reviewUrl, '_blank', 'noopener,noreferrer')
    if (!resolveRead) throw new Error('mark-read was not deferred')
    resolveRead({ id: '7' })
    await flushPromises()
  })

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '/team/app/pulls/5',
    'team/app/pulls/5',
  ])('never opens a non-http(s) review URL (%s)', async (reviewUrl) => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    api.listNotifications.mockResolvedValue([
      {
        id: '6',
        user_id: '9',
        type: 'git_review',
        payload: { state: 'changes_requested', reviewUrl },
        read_at: null,
      },
    ])
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()
    await wrapper.find('.bell-item-button').trigger('click')
    await flushPromises()

    expect(api.markNotificationRead).toHaveBeenCalledWith('6')
    expect(open).not.toHaveBeenCalled()
  })

  it('labels merged and closed git reviews', async () => {
    api.listNotifications.mockResolvedValue([
      {
        id: '4',
        user_id: '9',
        type: 'git_review',
        payload: { state: 'merged', reviewUrl: 'https://git.example.test/team/app/pulls/5' },
        read_at: null,
      },
      {
        id: '5',
        user_id: '9',
        type: 'git_review',
        payload: { state: 'closed', reviewUrl: 'https://git.example.test/team/app/pulls/6' },
        read_at: null,
      },
    ])
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Review merged')
    expect(wrapper.text()).toContain('Review closed')
    expect(wrapper.text()).toContain('merged')
    expect(wrapper.text()).toContain('closed')
  })

  it('shows an error without breaking the bell', async () => {
    api.getUnreadCount.mockRejectedValue(new Error('offline'))
    const wrapper = mountBell()
    await flushPromises()

    await wrapper.find('[data-testid="notification-bell"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="notification-dropdown"]').text()).toContain('offline')
  })
})
