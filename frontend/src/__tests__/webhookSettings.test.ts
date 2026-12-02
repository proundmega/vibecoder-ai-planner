import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getWebhookInfo: vi.fn(),
}))

vi.mock('@/api/git', () => api)

import WebhookSettingsCard from '@/components/WebhookSettingsCard.vue'

const URL = 'https://ci.example.test/api/v1/git/webhooks/42/forgejo'
const CREATED = '2026-12-02T10:30:00.000Z'

function mountCard(props: Record<string, string> = {}) {
  return mount(WebhookSettingsCard, {
    props: {
      projectId: '42',
      provider: 'forgejo',
      providerLabel: 'Forgejo',
      ...props,
    },
  })
}

function configured() {
  return {
    provider: 'forgejo',
    configured: true,
    webhookUrl: URL,
    createdAt: CREATED,
  }
}

function notConfigured() {
  return {
    provider: 'forgejo',
    configured: false,
    webhookUrl: URL,
    createdAt: null,
  }
}

describe('WebhookSettingsCard (fg-64)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getWebhookInfo.mockResolvedValue(notConfigured())
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // FR1
  it('renders the configured state, receiver URL and creation time', async () => {
    api.getWebhookInfo.mockResolvedValue(configured())
    const wrapper = mountCard()
    await flushPromises()

    expect(api.getWebhookInfo).toHaveBeenCalledWith('42', 'forgejo')
    expect(wrapper.get('[data-testid="webhook-status"]').text()).toBe('Configured')
    expect(wrapper.get('[data-testid="webhook-url"]').text()).toBe(URL)
    expect(wrapper.get('[data-testid="webhook-created"]').text()).toBe('2026-12-02 10:30 UTC')
  })

  it('renders the not-configured state without a creation time', async () => {
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-status"]').text()).toBe('Not configured')
    expect(wrapper.find('[data-testid="webhook-url"]').text()).toBe(URL)
    expect(wrapper.find('[data-testid="webhook-created"]').exists()).toBe(false)
  })

  it('explains when the deployment has no receiver URL', async () => {
    api.getWebhookInfo.mockResolvedValue({
      provider: 'forgejo',
      configured: false,
      webhookUrl: null,
      createdAt: null,
    })
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-url-missing"]').text())
      .toBe('Not configured by this deployment')
    expect(wrapper.find('[data-testid="webhook-url"]').exists()).toBe(false)
  })

  // FR2
  it('shows a read failure inline and hides the state body', async () => {
    api.getWebhookInfo.mockRejectedValue(
      new Error('No active forgejo repository connected to this project'),
    )
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-error"]').text())
      .toBe('No active forgejo repository connected to this project')
    expect(wrapper.find('[data-testid="webhook-url"]').exists()).toBe(false)
  })

  it('treats an empty read response as an error instead of a blank card', async () => {
    api.getWebhookInfo.mockResolvedValue(null)
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-error"]').text())
      .toBe('Could not load webhook settings')
    expect(wrapper.find('[data-testid="webhook-status"]').exists()).toBe(false)
  })

  it('ignores a slow read for the previous provider', async () => {
    let resolveFirst: (value: unknown) => void = () => {}
    api.getWebhookInfo.mockImplementationOnce(
      () => new Promise((resolve) => { resolveFirst = resolve }),
    )
    const wrapper = mountCard()
    await flushPromises()

    api.getWebhookInfo.mockResolvedValue({
      provider: 'github',
      configured: true,
      webhookUrl: 'https://ci.example.test/api/v1/git/webhooks/42/github',
      createdAt: null,
    })
    await wrapper.setProps({ provider: 'github', providerLabel: 'GitHub' })
    await flushPromises()

    resolveFirst(notConfigured())
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-url"]').text())
      .toBe('https://ci.example.test/api/v1/git/webhooks/42/github')
    expect(wrapper.get('[data-testid="webhook-status"]').text()).toBe('Configured')
  })
})
