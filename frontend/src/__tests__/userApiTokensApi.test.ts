import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as tokensApi from '@/api/userApiTokens'
import * as client from '@/api/client'

vi.mock('@/api/client', () => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

describe('user API tokens client (fg-176 FR3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists, creates, rotates and revokes through the existing API client', async () => {
    await tokensApi.listUserApiTokens()
    expect(client.get).toHaveBeenCalledWith('/api/v1/user/api-tokens')

    await tokensApi.createUserApiToken({
      name: 'CI',
      scopes: ['read', 'write'],
      expiresInDays: 7,
    })
    expect(client.post).toHaveBeenCalledWith('/api/v1/user/api-tokens', {
      name: 'CI',
      scopes: ['read', 'write'],
      expiresInDays: 7,
    })

    await tokensApi.rotateUserApiToken('42')
    expect(client.post).toHaveBeenCalledWith('/api/v1/user/api-tokens/42/rotate', {})

    await tokensApi.rotateUserApiToken('42', { expiresInDays: 14 })
    expect(client.post).toHaveBeenLastCalledWith('/api/v1/user/api-tokens/42/rotate', {
      expiresInDays: 14,
    })

    await tokensApi.revokeUserApiToken('42')
    expect(client.del).toHaveBeenCalledWith('/api/v1/user/api-tokens/42')
  })

  it('encodes token ids in rotation/revocation paths', async () => {
    await tokensApi.rotateUserApiToken('a/b')
    expect(client.post).toHaveBeenCalledWith('/api/v1/user/api-tokens/a%2Fb/rotate', {})
    await tokensApi.revokeUserApiToken('a/b')
    expect(client.del).toHaveBeenCalledWith('/api/v1/user/api-tokens/a%2Fb')
  })
})
