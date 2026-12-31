import { del, get, post } from './client'

export type ApiTokenScope = 'read' | 'write'

export interface UserApiToken {
  id: string
  name: string
  prefix: string
  scopes: ApiTokenScope[]
  expiresAt: string | null
  revokedAt: string | null
  lastUsedAt: string | null
  createdAt: string | null
  active: boolean
  rotatedFromId: string | null
  replacedByTokenId: string | null
}

export interface CreateUserApiTokenInput {
  name: string
  scopes: ApiTokenScope[]
  expiresInDays?: number
}

export interface UserApiTokenCreated {
  token: string
  apiToken: UserApiToken
}

export interface RotateUserApiTokenInput {
  expiresInDays?: number
}

export interface UserApiTokenRotation {
  token: string
  apiToken: UserApiToken
  replacedToken: UserApiToken
}

export function listUserApiTokens(): Promise<UserApiToken[]> {
  return get<UserApiToken[]>('/api/v1/user/api-tokens')
}

export function createUserApiToken(input: CreateUserApiTokenInput): Promise<UserApiTokenCreated> {
  return post<UserApiTokenCreated>('/api/v1/user/api-tokens', input)
}

export function rotateUserApiToken(
  tokenId: string,
  input: RotateUserApiTokenInput = {},
): Promise<UserApiTokenRotation> {
  return post<UserApiTokenRotation>(
    `/api/v1/user/api-tokens/${encodeURIComponent(tokenId)}/rotate`,
    input,
  )
}

export function revokeUserApiToken(tokenId: string): Promise<UserApiToken> {
  return del<UserApiToken>(`/api/v1/user/api-tokens/${encodeURIComponent(tokenId)}`)
}
