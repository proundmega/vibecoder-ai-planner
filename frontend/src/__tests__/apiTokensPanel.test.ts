import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  listUserApiTokens: vi.fn(),
  createUserApiToken: vi.fn(),
  rotateUserApiToken: vi.fn(),
  revokeUserApiToken: vi.fn(),
}))

vi.mock('@/api/userApiTokens', () => api)

import ApiTokensPanel from '@/components/ApiTokensPanel.vue'
import AccountSettings from '@/views/AccountSettings.vue'
import type { UserApiToken } from '@/api/userApiTokens'

enableAutoUnmount(afterEach)

function token(overrides: Partial<UserApiToken> = {}): UserApiToken {
  return {
    id: '1',
    name: 'CI deploy',
    prefix: 'pat_abcdefgh',
    scopes: ['read', 'write'],
    expiresAt: '2027-01-15T10:30:00.000Z',
    revokedAt: null,
    lastUsedAt: '2026-12-30T09:00:00.000Z',
    createdAt: '2026-12-01T08:00:00.000Z',
    active: true,
    rotatedFromId: null,
    replacedByTokenId: null,
    ...overrides,
  }
}

function input(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.find(`[aria-label="${label}"]`)
}

describe('ApiTokensPanel (fg-176 FR3/NFR1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.listUserApiTokens.mockResolvedValue([token()])
    api.createUserApiToken.mockResolvedValue({
      token: 'pat_newsecretvalue',
      apiToken: token({ id: '2', name: 'New CI', prefix: 'pat_newsecret' }),
    })
    api.rotateUserApiToken.mockResolvedValue({
      token: 'pat_rotatedsecret',
      apiToken: token({ id: '3', name: 'CI deploy', prefix: 'pat_rotateds', rotatedFromId: '1' }),
      replacedToken: token({ id: '1', revokedAt: '2026-12-30T12:00:00.000Z', replacedByTokenId: '3', active: false }),
    })
    api.revokeUserApiToken.mockResolvedValue(
      token({ id: '1', revokedAt: '2026-12-30T12:00:00.000Z', active: false }),
    )
  })

  it('lists token metadata with prefixes, scopes, dates and derived statuses', async () => {
    api.listUserApiTokens.mockResolvedValue([
      token({ id: '1' }),
      token({
        id: '2',
        name: 'Expired',
        prefix: 'pat_expiredxx',
        active: false,
        lastUsedAt: null,
        expiresAt: '2026-01-01T00:00:00.000Z',
      }),
      token({
        id: '3',
        name: 'Revoked',
        prefix: 'pat_revokedxx',
        active: false,
        revokedAt: '2026-12-20T00:00:00.000Z',
      }),
      token({
        id: '4',
        name: 'Rotated',
        prefix: 'pat_rotatedxx',
        active: false,
        revokedAt: '2026-12-21T00:00:00.000Z',
        replacedByTokenId: '5',
      }),
    ])

    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    expect(api.listUserApiTokens).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('CI deploy')
    expect(wrapper.text()).toContain('pat_abcdefgh…')
    expect(wrapper.text()).toContain('read')
    expect(wrapper.text()).toContain('write')
    expect(wrapper.text()).toContain('2026-12-01 08:00 UTC')
    expect(wrapper.text()).toContain('2026-12-30 09:00 UTC')
    expect(wrapper.text()).toContain('2027-01-15 10:30 UTC')
    expect(wrapper.find('[data-testid="token-row-1"]').text()).toContain('Active')
    expect(wrapper.find('[data-testid="token-row-2"]').text()).toContain('Expired')
    expect(wrapper.find('[data-testid="token-row-2"]').text()).toContain('Never')
    expect(wrapper.find('[data-testid="token-row-3"]').text()).toContain('Revoked')
    expect(wrapper.find('[data-testid="token-row-4"]').text()).toContain('Rotated')
    expect(wrapper.find('[data-testid="rotate-token-1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="revoke-token-1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rotate-token-2"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="revoke-token-2"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rotate-token-3"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="revoke-token-3"]').exists()).toBe(false)
  })

  it('shows empty and load-error states', async () => {
    api.listUserApiTokens.mockResolvedValueOnce([])
    const empty = mount(ApiTokensPanel)
    await flushPromises()
    expect(empty.text()).toContain('No API tokens yet')

    api.listUserApiTokens.mockRejectedValueOnce(new Error('Backend unavailable'))
    const failed = mount(ApiTokensPanel)
    await flushPromises()
    expect(failed.text()).toContain('Backend unavailable')
  })

  it('validates the create form before calling the API', async () => {
    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="form-error"]').text()).toBe('Token name is required')
    expect(api.createUserApiToken).not.toHaveBeenCalled()

    await input(wrapper, 'Token name').setValue('CI')
    await input(wrapper, 'Read scope').setValue(false)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="form-error"]').text()).toBe('Select at least one scope')

    await input(wrapper, 'Read scope').setValue(true)
    await input(wrapper, 'Expires in days').setValue('0')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="form-error"]').text())
      .toBe('Expiry must be an integer between 1 and 365 days')
    expect(api.createUserApiToken).not.toHaveBeenCalled()
  })

  it('creates a bounded token, reveals it once, copies and dismisses it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await input(wrapper, 'Token name').setValue('  New CI  ')
    await input(wrapper, 'Write scope').setValue(true)
    await input(wrapper, 'Expires in days').setValue('7')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.createUserApiToken).toHaveBeenCalledWith({
      name: 'New CI',
      scopes: ['read', 'write'],
      expiresInDays: 7,
    })
    expect(api.listUserApiTokens).toHaveBeenCalledTimes(2)
    const reveal = wrapper.find('[data-testid="token-reveal"]')
    expect(reveal.exists()).toBe(true)
    expect(reveal.text()).toContain('shown only once')
    expect((input(wrapper, 'New API token').element as HTMLInputElement).value)
      .toBe('pat_newsecretvalue')

    await wrapper.find('[data-testid="copy-token"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('pat_newsecretvalue')
    expect(wrapper.find('[data-testid="copy-message"]').text()).toBe('Copied to clipboard.')

    await wrapper.find('[data-testid="dismiss-token"]').trigger('click')
    expect(wrapper.find('[data-testid="token-reveal"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('pat_newsecretvalue')
  })

  it('keeps a failed copy selectable for manual copying and shows create errors', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await input(wrapper, 'Token name').setValue('New CI')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await wrapper.find('[data-testid="copy-token"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="copy-message"]').text())
      .toContain('Select the token and copy it manually')
    expect((input(wrapper, 'New API token').element as HTMLInputElement).value)
      .toBe('pat_newsecretvalue')

    await wrapper.find('[data-testid="dismiss-token"]').trigger('click')
    api.createUserApiToken.mockRejectedValueOnce(new Error('name is required'))
    await input(wrapper, 'Token name').setValue('Broken')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('name is required')
  })

  it('requires confirmation before rotating and reveals the replacement token', async () => {
    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await wrapper.find('[data-testid="rotate-token-1"]').trigger('click')
    expect(wrapper.find('[role="alertdialog"]').text()).toContain('Rotate "CI deploy"')
    expect(wrapper.find('[role="alertdialog"]').text()).toContain('pat_abcdefgh…')
    expect(api.rotateUserApiToken).not.toHaveBeenCalled()

    await wrapper.findAll('button').find(button => button.text() === 'Cancel')!.trigger('click')
    expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
    expect(api.rotateUserApiToken).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="rotate-token-1"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()

    expect(api.rotateUserApiToken).toHaveBeenCalledWith('1')
    expect(wrapper.text()).toContain('Token rotated. The previous token was revoked.')
    expect((input(wrapper, 'New API token').element as HTMLInputElement).value)
      .toBe('pat_rotatedsecret')
    expect(wrapper.find('[data-testid="token-reveal"]').text()).toContain('Replacement for')
    expect(api.listUserApiTokens).toHaveBeenCalledTimes(2)
  })

  it('surfaces rotation and revocation errors', async () => {
    api.rotateUserApiToken.mockRejectedValueOnce(new Error('API token has expired and cannot be rotated'))
    api.revokeUserApiToken.mockRejectedValueOnce(new Error('API token not found'))
    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await wrapper.find('[data-testid="rotate-token-1"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('API token has expired and cannot be rotated')

    await wrapper.find('[data-testid="revoke-token-1"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('API token not found')
  })

  it('keeps the created token reveal when revoking a different token with the same name', async () => {
    const sameNamedOther = token({ id: '1', name: 'New CI', prefix: 'pat_abcdefgh' })
    const createdToken = token({ id: '2', name: 'New CI', prefix: 'pat_newsecret' })
    api.listUserApiTokens.mockResolvedValue([sameNamedOther, createdToken])
    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await input(wrapper, 'Token name').setValue('New CI')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect((input(wrapper, 'New API token').element as HTMLInputElement).value)
      .toBe('pat_newsecretvalue')

    await wrapper.find('[data-testid="revoke-token-1"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect(api.revokeUserApiToken).toHaveBeenCalledWith('1')
    expect(wrapper.find('[data-testid="token-reveal"]').exists()).toBe(true)
    expect((input(wrapper, 'New API token').element as HTMLInputElement).value)
      .toBe('pat_newsecretvalue')

    await wrapper.find('[data-testid="revoke-token-2"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect(api.revokeUserApiToken).toHaveBeenLastCalledWith('2')
    expect(wrapper.find('[data-testid="token-reveal"]').exists()).toBe(false)
  })

  it('keeps the rotated token reveal when revoking another same-named token', async () => {
    const original = token({ id: '1', name: 'CI deploy', prefix: 'pat_abcdefgh' })
    const other = token({ id: '4', name: 'CI deploy', prefix: 'pat_otherxxx' })
    const replacement = token({
      id: '3',
      name: 'CI deploy',
      prefix: 'pat_rotateds',
      rotatedFromId: '1',
    })
    const replaced = token({
      id: '1',
      name: 'CI deploy',
      revokedAt: '2026-12-30T12:00:00.000Z',
      replacedByTokenId: '3',
      active: false,
    })
    api.listUserApiTokens
      .mockResolvedValueOnce([original, other])
      .mockResolvedValue([replaced, replacement, other])
    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await wrapper.find('[data-testid="rotate-token-1"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect((input(wrapper, 'New API token').element as HTMLInputElement).value)
      .toBe('pat_rotatedsecret')

    await wrapper.find('[data-testid="revoke-token-4"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect(api.revokeUserApiToken).toHaveBeenCalledWith('4')
    expect(wrapper.find('[data-testid="token-reveal"]').exists()).toBe(true)
    expect((input(wrapper, 'New API token').element as HTMLInputElement).value)
      .toBe('pat_rotatedsecret')

    await wrapper.find('[data-testid="revoke-token-3"]').trigger('click')
    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect(api.revokeUserApiToken).toHaveBeenLastCalledWith('3')
    expect(wrapper.find('[data-testid="token-reveal"]').exists()).toBe(false)
  })

  it('requires confirmation before revoking and reloads the list', async () => {
    const wrapper = mount(ApiTokensPanel)
    await flushPromises()

    await wrapper.find('[data-testid="revoke-token-1"]').trigger('click')
    expect(wrapper.find('[role="alertdialog"]').text()).toContain('Revoke "CI deploy"')
    expect(wrapper.find('[role="alertdialog"]').text()).toContain('lose access immediately')
    expect(api.revokeUserApiToken).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="confirm-token-action"]').trigger('click')
    await flushPromises()
    expect(api.revokeUserApiToken).toHaveBeenCalledWith('1')
    expect(wrapper.text()).toContain('Token revoked.')
    expect(api.listUserApiTokens).toHaveBeenCalledTimes(2)
  })

  it('renders inside the account settings view', async () => {
    const wrapper = mount(AccountSettings)
    await flushPromises()
    expect(wrapper.find('h1').text()).toBe('Account settings')
    expect(wrapper.text()).toContain('Personal API tokens')
    expect(api.listUserApiTokens).toHaveBeenCalled()
  })
})
