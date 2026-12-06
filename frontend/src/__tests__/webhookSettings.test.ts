import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getWebhookInfo: vi.fn(),
  rotateWebhookSecret: vi.fn(),
  listWebhookDeliveries: vi.fn(),
}))

vi.mock('@/api/git', () => api)

import WebhookSettingsCard from '@/components/WebhookSettingsCard.vue'

const SECRET = 'a'.repeat(64)
const URL = 'https://ci.example.test/api/v1/git/webhooks/42/forgejo'
const CREATED = '2026-12-02T10:30:00.000Z'

let writeText: ReturnType<typeof vi.fn>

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

function delivery(overrides: Record<string, unknown> = {}) {
  return {
    id: '12',
    deliveryId: 'delivery-2',
    event: 'pull_request',
    action: 'opened',
    outcome: 'applied',
    ticketId: null,
    reviewNumber: null,
    errorCode: null,
    eventAt: null,
    receivedAt: '2026-12-02T10:00:01.120Z',
    processedAt: null,
    ...overrides,
  }
}

function mockDeliveriesRect(wrapper: ReturnType<typeof mountCard>, visible: boolean) {
  const section = wrapper.get('[data-testid="webhook-deliveries"]').element as HTMLElement
  vi.spyOn(section, 'getBoundingClientRect').mockReturnValue({
    top: visible ? 10 : -500,
    bottom: visible ? 200 : -10,
    height: visible ? 190 : 490,
    width: 300,
    left: 0,
    right: 300,
    x: 0,
    y: visible ? 10 : -500,
    toJSON: () => ({}),
  } as DOMRect)
}

describe('WebhookSettingsCard (fg-64)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    api.getWebhookInfo.mockResolvedValue(notConfigured())
    api.rotateWebhookSecret.mockResolvedValue({ ...configured(), secret: SECRET })
    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [],
      hasMore: false,
    })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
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

  // FR2
  it('rotates the secret once and copies it', async () => {
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-rotate"]').trigger('click')
    await flushPromises()

    expect(api.rotateWebhookSecret).toHaveBeenCalledWith('42', 'forgejo')
    expect(wrapper.get('[data-testid="webhook-secret-value"]').text()).toBe(SECRET)
    expect(wrapper.get('[data-testid="webhook-status"]').text()).toBe('Configured')

    await wrapper.get('[data-testid="webhook-copy"]').trigger('click')
    await flushPromises()

    expect(writeText).toHaveBeenCalledWith(SECRET)
    expect(wrapper.get('[data-testid="webhook-copy"]').text()).toBe('Copied')
  })

  it('keeps the secret selectable when the clipboard is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-rotate"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="webhook-copy"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-copy"]').text())
      .toBe('Copy failed — select the secret')
    expect(wrapper.get('[data-testid="webhook-secret-value"]').text()).toBe(SECRET)
  })

  it('clears the one-time secret when the provider changes', async () => {
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-rotate"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="webhook-secret"]').exists()).toBe(true)

    api.getWebhookInfo.mockResolvedValue({
      provider: 'github',
      configured: false,
      webhookUrl: URL,
      createdAt: null,
    })
    await wrapper.setProps({ provider: 'github', providerLabel: 'GitHub' })
    await flushPromises()

    expect(api.getWebhookInfo).toHaveBeenLastCalledWith('42', 'github')
    expect(wrapper.find('[data-testid="webhook-secret"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain(SECRET)
  })

  it('drops the secret from the DOM on unmount', async () => {
    const wrapper = mount(WebhookSettingsCard, {
      props: { projectId: '42', provider: 'forgejo', providerLabel: 'Forgejo' },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.get('[data-testid="webhook-rotate"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain(SECRET)

    wrapper.unmount()

    expect(document.body.textContent).not.toContain(SECRET)
  })

  it('keeps the URL and rotate action after a rotate failure', async () => {
    api.getWebhookInfo.mockResolvedValue(configured())
    api.rotateWebhookSecret.mockRejectedValue(new Error('Webhook secret update failed'))
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-rotate"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-error"]').text()).toBe('Webhook secret update failed')
    expect(wrapper.get('[data-testid="webhook-status"]').text()).toBe('Configured')
    expect(wrapper.get('[data-testid="webhook-url"]').text()).toBe(URL)
    expect(wrapper.get('[data-testid="webhook-created"]').text()).toBe('2026-12-02 10:30 UTC')
    expect(wrapper.get('[data-testid="webhook-rotate"]').text()).toBe('Rotate secret')
    expect(wrapper.find('[data-testid="webhook-secret"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="webhook-retry"]').exists()).toBe(false)
  })

  // NFR1
  it('never persists the rotated secret in storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-rotate"]').trigger('click')
    await flushPromises()

    const storedSecret = setItem.mock.calls
      .some(([, value]) => String(value).includes(SECRET))
    expect(storedSecret).toBe(false)
    expect(wrapper.text()).toContain(SECRET)
  })

  // FR4
  it('lists recent deliveries with the outcome and reason', async () => {
    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [
        {
          id: '12',
          deliveryId: 'delivery-2',
          event: 'pull_request_review',
          action: 'submitted',
          outcome: 'applied',
          ticketId: '42',
          reviewNumber: 7,
          errorCode: null,
          eventAt: null,
          receivedAt: '2026-12-02T10:00:01.120Z',
          processedAt: null,
        },
        {
          id: '11',
          deliveryId: 'delivery-1',
          event: 'pull_request',
          action: 'opened',
          outcome: 'ignored',
          ticketId: null,
          reviewNumber: null,
          errorCode: 'fix_loop_off',
          eventAt: null,
          receivedAt: '2026-12-02T09:00:00.000Z',
          processedAt: null,
        },
      ],
      hasMore: false,
    })

    const wrapper = mountCard()
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: null,
      event: null,
      ticketId: null,
    })
    const rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('pull_request_review')
    expect(rows[0].text()).toContain('applied')
    expect(rows[0].text()).toContain('ticket 42')
    expect(rows[0].text()).toContain('review #7')
    expect(rows[1].get('[data-testid="webhook-delivery-error"]').text()).toBe('fix_loop_off')
    expect(wrapper.find('[data-testid="webhook-deliveries-more"]').exists()).toBe(false)
  })

  it('FR3: shows the previous-secret expiry only when present', async () => {
    api.getWebhookInfo.mockResolvedValue(configured())
    const without = mountCard()
    await flushPromises()
    expect(without.find('[data-testid="webhook-previous-expiry"]').exists()).toBe(false)
    without.unmount()

    api.getWebhookInfo.mockResolvedValue({
      ...configured(),
      previousSecretExpiresAt: '2026-12-03T12:00:00Z',
    })
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-previous-expiry"]').text())
      .toContain('2026-12-03 12:00 UTC')
    wrapper.unmount()
  })

  it('FR1: warns when the stored secret cannot be decrypted', async () => {
    api.getWebhookInfo.mockResolvedValue({
      ...configured(),
      currentSecretUsable: false,
    })
    const wrapper = mountCard()
    await flushPromises()

    const warning = wrapper.get('[data-testid="webhook-secret-unusable"]')
    expect(warning.text()).toContain('cannot be decrypted')
    wrapper.unmount()
  })

  it('FR1: warns when the retained previous secret cannot be decrypted', async () => {
    api.getWebhookInfo.mockResolvedValue({
      ...configured(),
      currentSecretUsable: true,
      previousSecretUsable: false,
    })
    const wrapper = mountCard()
    await flushPromises()

    const warning = wrapper.get('[data-testid="webhook-previous-unusable"]')
    expect(warning.text()).toContain('previous secret cannot be decrypted')
    expect(wrapper.find('[data-testid="webhook-rotate-unusable"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('D1: rotates from the warning and clears it', async () => {
    api.getWebhookInfo.mockResolvedValue({
      ...configured(),
      currentSecretUsable: false,
      previousSecretUsable: true,
    })
    api.rotateWebhookSecret.mockResolvedValue({
      ...configured(),
      currentSecretUsable: true,
      previousSecretUsable: true,
      secret: SECRET,
    })
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-rotate-unusable"]').trigger('click')
    await flushPromises()

    expect(api.rotateWebhookSecret).toHaveBeenCalledWith('42', 'forgejo')
    expect(wrapper.find('[data-testid="webhook-secret-unusable"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="webhook-secret-value"]').text()).toBe(SECRET)
    wrapper.unmount()
  })

  it('FR1: shows no warning when the secret is usable or unknown', async () => {
    api.getWebhookInfo.mockResolvedValue({
      ...configured(),
      currentSecretUsable: true,
    })
    const usable = mountCard()
    await flushPromises()
    expect(usable.find('[data-testid="webhook-secret-unusable"]').exists()).toBe(false)
    expect(usable.find('[data-testid="webhook-rotate-unusable"]').exists()).toBe(false)
    usable.unmount()

    api.getWebhookInfo.mockResolvedValue(configured())
    const unknown = mountCard()
    await flushPromises()
    expect(unknown.find('[data-testid="webhook-secret-unusable"]').exists()).toBe(false)
    expect(unknown.find('[data-testid="webhook-rotate-unusable"]').exists()).toBe(false)
    unknown.unmount()

    api.getWebhookInfo.mockResolvedValue({
      ...notConfigured(),
      currentSecretUsable: false,
      previousSecretUsable: false,
    })
    const unconfigured = mountCard()
    await flushPromises()
    expect(unconfigured.find('[data-testid="webhook-secret-unusable"]').exists()).toBe(false)
    expect(unconfigured.find('[data-testid="webhook-previous-unusable"]').exists()).toBe(false)
    expect(unconfigured.find('[data-testid="webhook-rotate-unusable"]').exists()).toBe(false)
    unconfigured.unmount()
  })

  it('FG-116 FR1: hides the warning action while its rotate is pending', async () => {
    api.getWebhookInfo.mockResolvedValue({
      ...configured(),
      currentSecretUsable: false,
    })
    let resolveRotate: (value: unknown) => void = () => {}
    api.rotateWebhookSecret.mockReturnValue(new Promise((resolve) => {
      resolveRotate = resolve
    }))
    const wrapper = mountCard()
    await flushPromises()

    const button = wrapper.get('[data-testid="webhook-rotate-unusable"]')
    await button.trigger('click')

    expect(wrapper.find('[data-testid="webhook-rotate-unusable"]').exists()).toBe(false)
    const main = wrapper.get('[data-testid="webhook-rotate"]')
    expect(main.attributes('disabled')).toBeDefined()
    expect(main.text()).toBe('Rotating…')

    resolveRotate({
      ...configured(),
      currentSecretUsable: true,
      previousSecretUsable: true,
      secret: SECRET,
    })
    await flushPromises()
    wrapper.unmount()
  })

  it('FG-116 FR1: hides the warning action while the main rotate is pending', async () => {
    api.getWebhookInfo.mockResolvedValue({
      ...configured(),
      currentSecretUsable: false,
    })
    let resolveRotate: (value: unknown) => void = () => {}
    api.rotateWebhookSecret.mockReturnValue(new Promise((resolve) => {
      resolveRotate = resolve
    }))
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.find('[data-testid="webhook-rotate-unusable"]').exists()).toBe(true)
    const main = wrapper.get('[data-testid="webhook-rotate"]')
    await main.trigger('click')

    expect(wrapper.find('[data-testid="webhook-rotate-unusable"]').exists()).toBe(false)
    expect(main.attributes('disabled')).toBeDefined()
    expect(main.text()).toBe('Rotating…')

    resolveRotate({
      ...configured(),
      currentSecretUsable: true,
      previousSecretUsable: true,
      secret: SECRET,
    })
    await flushPromises()
    wrapper.unmount()
  })

  it('shows an empty state when there are no deliveries', async () => {
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-deliveries-empty"]').text()).toBe('No deliveries yet.')
  })

  it('loads the next page with the last delivery id', async () => {
    const first = {
      id: '12',
      deliveryId: 'delivery-2',
      event: 'pull_request',
      action: 'opened',
      outcome: 'applied',
      ticketId: null,
      reviewNumber: null,
      errorCode: null,
      eventAt: null,
      receivedAt: '2026-12-02T10:00:01.120Z',
      processedAt: null,
    }
    api.listWebhookDeliveries
      .mockResolvedValueOnce({ provider: 'forgejo', deliveries: [first], hasMore: true })
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [{ ...first, id: '11', deliveryId: 'delivery-1' }],
        hasMore: false,
      })

    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-deliveries-more"]').trigger('click')
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: '12',
      outcome: null,
      event: null,
      ticketId: null,
    })
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="webhook-deliveries-more"]').exists()).toBe(false)
  })

  it('shows a delivery-list error without hiding the webhook state', async () => {
    api.listWebhookDeliveries.mockRejectedValue(new Error('deliveries unavailable'))

    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-deliveries-error"]').text())
      .toBe('deliveries unavailable')
    expect(wrapper.get('[data-testid="webhook-url"]').text()).toBe(URL)
  })

  it('keeps the loaded rows and offers a retry when paging fails', async () => {
    const first = {
      id: '12',
      deliveryId: 'delivery-2',
      event: 'pull_request',
      action: 'opened',
      outcome: 'applied',
      ticketId: null,
      reviewNumber: null,
      errorCode: null,
      eventAt: null,
      receivedAt: '2026-12-02T10:00:01.120Z',
      processedAt: null,
    }
    api.listWebhookDeliveries
      .mockResolvedValueOnce({ provider: 'forgejo', deliveries: [first], hasMore: true })
      .mockRejectedValueOnce(new Error('page unavailable'))
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [{ ...first, id: '11', deliveryId: 'delivery-1' }],
        hasMore: false,
      })

    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-deliveries-more"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="webhook-deliveries-error"]').text())
      .toBe('page unavailable')
    const retry = wrapper.get('[data-testid="webhook-deliveries-more"]')
    expect(retry.text()).toBe('Retry')

    await retry.trigger('click')
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: '12',
      outcome: null,
      event: null,
      ticketId: null,
    })
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="webhook-deliveries-error"]').exists()).toBe(false)
  })

  it('clears the previous provider state while the new read is pending', async () => {
    api.getWebhookInfo.mockResolvedValueOnce(configured())
    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.get('[data-testid="webhook-url"]').text()).toBe(URL)

    let resolveNext: (value: unknown) => void = () => {}
    api.getWebhookInfo.mockImplementationOnce(
      () => new Promise((resolve) => { resolveNext = resolve }),
    )
    await wrapper.setProps({ provider: 'github', providerLabel: 'GitHub' })
    await flushPromises()

    expect(wrapper.find('[data-testid="webhook-url"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="webhook-rotate"]').exists()).toBe(false)

    resolveNext({
      provider: 'github',
      configured: true,
      webhookUrl: 'https://ci.example.test/api/v1/git/webhooks/42/github',
      createdAt: null,
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-url"]').text())
      .toBe('https://ci.example.test/api/v1/git/webhooks/42/github')
  })

  it('drops an in-flight delivery page from the previous provider', async () => {
    const stale = {
      id: '12',
      deliveryId: 'delivery-2',
      event: 'pull_request',
      action: 'opened',
      outcome: 'applied',
      ticketId: null,
      reviewNumber: null,
      errorCode: null,
      eventAt: null,
      receivedAt: '2026-12-02T10:00:01.120Z',
      processedAt: null,
    }
    api.getWebhookInfo.mockResolvedValue(configured())
    let resolveOld: (value: unknown) => void = () => {}
    api.listWebhookDeliveries
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValue({ provider: 'github', deliveries: [], hasMore: false })

    const wrapper = mountCard()
    await flushPromises()

    await wrapper.setProps({ provider: 'github', providerLabel: 'GitHub' })
    await flushPromises()

    resolveOld({ provider: 'forgejo', deliveries: [stale], hasMore: false })
    await flushPromises()

    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(0)
    expect(wrapper.get('[data-testid="webhook-deliveries-empty"]').text())
      .toBe('No deliveries yet.')
  })

  // FR3
  it('filters by outcome and resets the cursor', async () => {
    const wrapper = mountCard()
    await flushPromises()

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ outcome: 'ignored' })],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('ignored')
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: 'ignored',
      event: null,
      ticketId: null,
    })
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
  })

  it('applies the event and ticket filters as trimmed values', async () => {
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-filter-event"]').setValue('  pull_request_review  ')
    await wrapper.get('[data-testid="webhook-filter-event"]').trigger('change')
    await flushPromises()
    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: null,
      event: 'pull_request_review',
      ticketId: null,
    })

    await wrapper.get('[data-testid="webhook-filter-ticket"]').setValue(' 42 ')
    await wrapper.get('[data-testid="webhook-filter-ticket"]').trigger('change')
    await flushPromises()
    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: null,
      event: 'pull_request_review',
      ticketId: '42',
    })
  })

  it('keeps the filters on Load more and shows a filter-aware empty state', async () => {
    const wrapper = mountCard()
    await flushPromises()

    api.listWebhookDeliveries
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [delivery()],
        hasMore: true,
      })
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [delivery({ id: '11', deliveryId: 'delivery-1' })],
        hasMore: false,
      })
    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('applied')
    await flushPromises()

    await wrapper.get('[data-testid="webhook-deliveries-more"]').trigger('click')
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenNthCalledWith(2, '42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: 'applied',
      event: null,
      ticketId: null,
    })
    expect(api.listWebhookDeliveries).toHaveBeenNthCalledWith(3, '42', 'forgejo', {
      limit: 10,
      before: '12',
      outcome: 'applied',
      event: null,
      ticketId: null,
    })
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(2)

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('failed')
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-deliveries-empty"]').text())
      .toBe('No deliveries match these filters.')
  })

  it('clears the filters and reloads the unfiltered page', async () => {
    const wrapper = mountCard()
    await flushPromises()

    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('ignored')
    await flushPromises()

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-filter-clear"]').trigger('click')
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: null,
      event: null,
      ticketId: null,
    })
    expect(wrapper.get('[data-testid="webhook-deliveries-empty"]').text())
      .toBe('No deliveries yet.')
    expect(wrapper.find('[data-testid="webhook-filter-clear"]').exists()).toBe(false)
  })

  // FR4
  it('offers Retry after a failed initial read and recovers', async () => {
    api.getWebhookInfo.mockRejectedValueOnce(new Error('backend unavailable'))
    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-error"]').text()).toBe('backend unavailable')
    expect(wrapper.find('[data-testid="webhook-retry"]').exists()).toBe(true)

    api.getWebhookInfo.mockResolvedValueOnce(configured())
    await wrapper.get('[data-testid="webhook-retry"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-url"]').text()).toBe(URL)
    expect(wrapper.find('[data-testid="webhook-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="webhook-retry"]').exists()).toBe(false)
  })

  it('offers Retry when the first delivery page fails', async () => {
    api.listWebhookDeliveries
      .mockRejectedValueOnce(new Error('deliveries unavailable'))
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [delivery()],
        hasMore: false,
      })

    const wrapper = mountCard()
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-deliveries-error"]').text())
      .toBe('deliveries unavailable')
    const retry = wrapper.get('[data-testid="webhook-deliveries-more"]')
    expect(retry.text()).toBe('Retry')

    await retry.trigger('click')
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: null,
      event: null,
      ticketId: null,
    })
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="webhook-deliveries-error"]').exists()).toBe(false)
  })

  it('offers Retry when a filter request fails', async () => {
    const wrapper = mountCard()
    await flushPromises()

    api.listWebhookDeliveries
      .mockRejectedValueOnce(new Error('filter failed'))
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [delivery({ outcome: 'ignored' })],
        hasMore: false,
      })

    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('ignored')
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-deliveries-error"]').text()).toBe('filter failed')
    const retry = wrapper.get('[data-testid="webhook-deliveries-more"]')
    expect(retry.text()).toBe('Retry')

    await retry.trigger('click')
    await flushPromises()

    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: 'ignored',
      event: null,
      ticketId: null,
    })
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
  })

  // FR1
  it('polls the newest page with the filters and prepends unseen rows once', async () => {
    vi.useFakeTimers()
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    api.listWebhookDeliveries
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [delivery({ id: '13', deliveryId: 'delivery-3' })],
        hasMore: false,
      })
      .mockResolvedValue({
        provider: 'forgejo',
        deliveries: [
          delivery({ id: '14', deliveryId: 'delivery-4', ticketId: '99' }),
          delivery({ id: '13', deliveryId: 'delivery-3' }),
        ],
        hasMore: false,
      })

    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('applied')
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="webhook-live-toggle"]').text()).toBe('Stop live')

    await vi.advanceTimersByTimeAsync(10000)

    expect(api.listWebhookDeliveries).toHaveBeenCalledWith('42', 'forgejo', {
      limit: 10,
      before: null,
      outcome: 'applied',
      event: null,
      ticketId: null,
    })
    let rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ticket 99')

    await vi.advanceTimersByTimeAsync(10000)

    rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ticket 99')
    wrapper.unmount()
  })

  it('drops a poll that resolves after live is turned off', async () => {
    vi.useFakeTimers()
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    let resolvePoll: (value: unknown) => void = () => {}
    api.listWebhookDeliveries.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePoll = resolve }),
    )
    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    resolvePoll({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13' })],
      hasMore: false,
    })
    await flushPromises()

    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('stops polling when toggled off', async () => {
    vi.useFakeTimers()
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="webhook-live-toggle"]').text()).toBe('Live')
    await vi.advanceTimersByTimeAsync(20000)

    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('stops polling on a provider change and on unmount', async () => {
    vi.useFakeTimers()
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await wrapper.setProps({ provider: 'github', providerLabel: 'GitHub' })
    await flushPromises()

    expect(wrapper.get('[data-testid="webhook-live-toggle"]').text()).toBe('Live')
    await vi.advanceTimersByTimeAsync(20000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the rows and shows no error when a poll fails', async () => {
    vi.useFakeTimers()
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    api.listWebhookDeliveries
      .mockRejectedValueOnce(new Error('poll failed'))
      .mockResolvedValueOnce({
        provider: 'forgejo',
        deliveries: [delivery()],
        hasMore: false,
      })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)

    expect(wrapper.find('[data-testid="webhook-deliveries-error"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    wrapper.unmount()
  })

  // NFR1
  it('keeps at most one poll in flight and never changes hasMore', async () => {
    vi.useFakeTimers()
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery()],
      hasMore: true,
    })
    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.find('[data-testid="webhook-deliveries-more"]').exists()).toBe(true)
    api.listWebhookDeliveries.mockClear()

    let resolvePoll: (value: unknown) => void = () => {}
    api.listWebhookDeliveries.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePoll = resolve }),
    )
    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)

    resolvePoll({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13' })],
      hasMore: false,
    })
    await flushPromises()
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="webhook-deliveries-more"]').exists()).toBe(true)

    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('ignores a poll that started before a filter change', async () => {
    vi.useFakeTimers()
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    let resolvePoll: (value: unknown) => void = () => {}
    api.listWebhookDeliveries.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePoll = resolve }),
    )
    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '21', outcome: 'ignored' })],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('ignored')
    await flushPromises()

    resolvePoll({
      provider: 'forgejo',
      deliveries: [delivery({ id: '20', outcome: 'applied' })],
      hasMore: false,
    })
    await flushPromises()

    const rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('ignored')
    expect(rows[0].text()).not.toContain('applied')
    wrapper.unmount()
  })

  it('keeps one poll in flight across a quick off/on toggle', async () => {
    vi.useFakeTimers()
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()

    let resolvePoll: (value: unknown) => void = () => {}
    api.listWebhookDeliveries.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePoll = resolve }),
    )
    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(1)

    resolvePoll({ provider: 'forgejo', deliveries: [], hasMore: false })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('refreshes a delivery that changed outcome while it was listed', async () => {
    vi.useFakeTimers()
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '12', outcome: 'received' })],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.get('[data-testid="webhook-delivery"]').text()).toContain('received')

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '12', outcome: 'applied' })],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)

    const rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('applied')
    wrapper.unmount()
  })

  // fg-80 FR1
  it('prepends while the deliveries section is visible and shows no badge', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '12' })],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    mockDeliveriesRect(wrapper, true)
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [
        delivery({ id: '13', deliveryId: 'delivery-3', ticketId: '99' }),
        delivery({ id: '12' }),
      ],
      hasMore: false,
    })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)

    const rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ticket 99')
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    wrapper.unmount()
  })

  // fg-80 FR2
  it('keeps off-screen rows in place, counts unique deliveries and dedupes', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '12', outcome: 'received' })],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    mockDeliveriesRect(wrapper, false)
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [
        delivery({ id: '13', deliveryId: 'delivery-3', ticketId: '99' }),
        delivery({ id: '12', outcome: 'applied' }),
      ],
      hasMore: false,
    })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)

    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('1 new delivery')
    expect(wrapper.get('[data-testid="webhook-delivery"]').text()).toContain('applied')

    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('1 new delivery')

    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [
        delivery({ id: '14', deliveryId: 'delivery-4', ticketId: '98' }),
        delivery({ id: '13', deliveryId: 'delivery-3', ticketId: '99' }),
        delivery({ id: '12', outcome: 'applied' }),
      ],
      hasMore: false,
    })
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('2 new deliveries')
    wrapper.unmount()
  })

  // fg-80 FR3
  it('applies the badge, then clears it on a filter change', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '12' })],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    mockDeliveriesRect(wrapper, false)
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [
        delivery({ id: '13', deliveryId: 'delivery-3', ticketId: '99' }),
        delivery({ id: '12' }),
      ],
      hasMore: false,
    })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('1 new delivery')

    await wrapper.get('[data-testid="webhook-new-deliveries"]').trigger('click')
    await flushPromises()
    const rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ticket 99')
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13', outcome: 'ignored', ticketId: '99' })],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-filter-outcome"]').setValue('ignored')
    await flushPromises()
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    wrapper.unmount()
  })

  // fg-80 NFR1
  it('treats a zero-size section as visible', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '12' })],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [
        delivery({ id: '13', deliveryId: 'delivery-3', ticketId: '99' }),
        delivery({ id: '12' }),
      ],
      hasMore: false,
    })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)

    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    wrapper.unmount()
  })

  // fg-80 NFR1
  it('caps the badge at 99+ and keeps it when an apply fails', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '12' })],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    mockDeliveriesRect(wrapper, false)
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries.mockResolvedValue({
      provider: 'forgejo',
      deliveries: Array.from({ length: 100 }, (_, index) => delivery({
        id: String(100 + index),
        deliveryId: `delivery-${100 + index}`,
      })),
      hasMore: false,
    })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('99+ new deliveries')

    api.listWebhookDeliveries.mockRejectedValueOnce(new Error('apply failed'))
    await wrapper.get('[data-testid="webhook-new-deliveries"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('99+ new deliveries')
    wrapper.unmount()
  })

  // fg-80 B1
  it('reloads the newest page on apply and keeps older pending rows reachable', async () => {
    vi.useFakeTimers()
    const page = (start: number, end: number) => Array.from(
      { length: start - end + 1 },
      (_, index) => delivery({
        id: String(start - index),
        deliveryId: `delivery-${start - index}`,
        ticketId: String(start - index),
      }),
    )
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '0', deliveryId: 'delivery-0' })],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    mockDeliveriesRect(wrapper, false)
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries
      .mockResolvedValueOnce({ provider: 'forgejo', deliveries: page(10, 1), hasMore: false })
      .mockResolvedValueOnce({ provider: 'forgejo', deliveries: page(20, 11), hasMore: false })
      .mockResolvedValueOnce({ provider: 'forgejo', deliveries: page(20, 11), hasMore: true })
      .mockResolvedValueOnce({ provider: 'forgejo', deliveries: page(10, 1), hasMore: false })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('20 new deliveries')

    await wrapper.get('[data-testid="webhook-new-deliveries"]').trigger('click')
    await flushPromises()

    let rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(10)
    expect(rows[0].text()).toContain('ticket 20')
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    const more = wrapper.get('[data-testid="webhook-deliveries-more"]')
    expect(more.text()).toBe('Load more')

    await more.trigger('click')
    await flushPromises()
    rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(20)
    expect(api.listWebhookDeliveries).toHaveBeenLastCalledWith('42', 'forgejo', {
      limit: 10,
      before: '11',
      outcome: null,
      event: null,
      ticketId: null,
    })
    wrapper.unmount()
  })

  // fg-80 FR3/NFR1
  it('hides the empty state for a pending badge and applies with Live off', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.find('[data-testid="webhook-deliveries-empty"]').exists()).toBe(true)
    mockDeliveriesRect(wrapper, false)
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13', deliveryId: 'delivery-3' })],
      hasMore: false,
    })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('1 new delivery')
    expect(wrapper.find('[data-testid="webhook-deliveries-empty"]').exists()).toBe(false)

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13', deliveryId: 'delivery-3' })],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-new-deliveries"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="webhook-deliveries-empty"]').exists()).toBe(false)
    wrapper.unmount()
  })

  // fg-80 N1/N2
  it('clears an accumulated badge and error when Retry reloads successfully', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockRejectedValueOnce(new Error('deliveries unavailable'))
    const wrapper = mountCard()
    await flushPromises()
    expect(wrapper.get('[data-testid="webhook-deliveries-error"]').text())
      .toBe('deliveries unavailable')
    mockDeliveriesRect(wrapper, false)
    api.listWebhookDeliveries.mockClear()
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13', deliveryId: 'delivery-3' })],
      hasMore: false,
    })

    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('1 new delivery')

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13', deliveryId: 'delivery-3' })],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-deliveries-more"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('[data-testid="webhook-delivery"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="webhook-deliveries-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  // fg-100 FR1 (fg-80 D2)
  it('serializes a badge apply with an in-flight live poll', async () => {
    vi.useFakeTimers()
    api.getWebhookInfo.mockResolvedValue(configured())
    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery()],
      hasMore: false,
    })
    const wrapper = mountCard()
    await flushPromises()
    mockDeliveriesRect(wrapper, false)
    api.listWebhookDeliveries.mockClear()

    api.listWebhookDeliveries.mockResolvedValueOnce({
      provider: 'forgejo',
      deliveries: [delivery({ id: '13', deliveryId: 'delivery-3' }), delivery()],
      hasMore: false,
    })
    await wrapper.get('[data-testid="webhook-live-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.get('[data-testid="webhook-new-deliveries"]').text())
      .toBe('1 new delivery')

    let resolvePoll: (value: unknown) => void = () => {}
    let resolveApply: (value: unknown) => void = () => {}
    api.listWebhookDeliveries
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePoll = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveApply = resolve }))

    await vi.advanceTimersByTimeAsync(10000)
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(2)

    await wrapper.get('[data-testid="webhook-new-deliveries"]').trigger('click')
    await flushPromises()
    // The apply waits for the poll instead of racing its older snapshot.
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(2)

    resolvePoll({
      provider: 'forgejo',
      deliveries: [
        delivery({ id: '14', deliveryId: 'delivery-4', ticketId: '99' }),
        delivery({ id: '13', deliveryId: 'delivery-3' }),
        delivery(),
      ],
      hasMore: false,
    })
    await flushPromises()
    expect(api.listWebhookDeliveries).toHaveBeenCalledTimes(3)

    resolveApply({
      provider: 'forgejo',
      deliveries: [
        delivery({ id: '14', deliveryId: 'delivery-4', ticketId: '99' }),
        delivery({ id: '13', deliveryId: 'delivery-3' }),
        delivery(),
      ],
      hasMore: false,
    })
    await flushPromises()

    const rows = wrapper.findAll('[data-testid="webhook-delivery"]')
    expect(rows).toHaveLength(3)
    expect(rows[0].text()).toContain('ticket 99')
    expect(wrapper.find('[data-testid="webhook-new-deliveries"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
