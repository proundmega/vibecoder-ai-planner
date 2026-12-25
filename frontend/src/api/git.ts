/**
 * Hand-written provider-neutral Git client (like `github.ts`). The generated
 * `api/generated` client is intentionally not used for Git; regenerate the
 * OpenAPI spec with `npm run generate:spec` when route JSDoc changes.
 */
import { get, post, del } from './client'
import type { DiffEntry } from './review'
import {
  normalizeRepoStatus,
  ticketIdFromBranch,
  type RawRepoStatus,
  type RepoStatus,
  type Branch,
} from './github'

/** Provider capability row returned by `GET /api/v1/git/providers`. */
export interface GitCapabilities {
  id: string
  label: string
  supportsReviewRequests: boolean
  supportsInstallations: boolean
  supportsWebhooks?: boolean
  requiresBaseUrl: boolean
  reviewRequestName: string
  authModes: string[]
  registered: boolean
}

/** Connection row returned by the generic Git routes. */
export interface GitRepoStatus extends RepoStatus {
  provider: string
  providerBaseUrl: string | null
  providerProjectId: string | null
  authMode: string | null
}

export interface ConnectRepoInput {
  provider: string
  repoUrl: string
  baseUrl?: string
  authMode?: string
  token?: string
  sshKey?: string
  defaultBranch?: string
}

export interface ReviewRequest {
  id?: number
  number: number
  title?: string
  state: string
  url: string
  head?: string
  base?: string
}

interface RawReviewRequest {
  id?: number
  number?: number
  title?: string
  state?: string
  url?: string
  html_url?: string
  head?: string | { ref?: string }
  base?: string | { ref?: string }
}

function providerQuery(provider?: string | null): string {
  return provider ? `?provider=${encodeURIComponent(provider)}` : ''
}

/**
 * Review URLs come from a provider, which may be a compromised self-hosted
 * instance. Only absolute http(s) URLs are exposed, and self-hosted rows must
 * stay on the connected provider origin; anything else becomes an empty string
 * so callers render text instead of a link.
 */
export function safeReviewUrl(rawUrl?: string | null, baseUrl?: string | null): string {
  if (!rawUrl) return ''
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return ''
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  if (baseUrl) {
    let base: URL
    try {
      base = new URL(baseUrl)
    } catch {
      return ''
    }
    if (url.origin !== base.origin) return ''
  }
  return url.toString()
}

export function normalizeGitRepoStatus(raw: RawRepoStatus | null | undefined): GitRepoStatus | null {
  const base = normalizeRepoStatus(raw)
  if (!base) return null
  return {
    ...base,
    provider: raw?.provider || 'github',
    providerBaseUrl: raw?.providerBaseUrl ?? raw?.provider_base_url ?? null,
    providerProjectId: raw?.providerProjectId ?? raw?.provider_project_id ?? null,
    authMode: raw?.authMode ?? raw?.auth_mode ?? null,
  }
}

function normalizeReview(raw: RawReviewRequest, baseUrl?: string | null): ReviewRequest {
  return {
    id: raw.id,
    number: raw.number ?? 0,
    title: raw.title,
    state: raw.state ?? 'open',
    url: safeReviewUrl(raw.url || raw.html_url, baseUrl),
    head: typeof raw.head === 'string' ? raw.head : raw.head?.ref,
    base: typeof raw.base === 'string' ? raw.base : raw.base?.ref,
  }
}

export function listProviders(): Promise<GitCapabilities[]> {
  return get<GitCapabilities[]>('/api/v1/git/providers')
    .then((rows) => (Array.isArray(rows) ? rows : []))
    .catch(() => [])
}

export function getRepoStatus(
  projectId: string,
  provider?: string,
): Promise<GitRepoStatus | null> {
  return get<RawRepoStatus | null>(`/api/v1/git/${projectId}/repo${providerQuery(provider)}`)
    .then(normalizeGitRepoStatus)
    .catch(() => null)
}

export function listRepos(projectId: string): Promise<GitRepoStatus[]> {
  return get<RawRepoStatus[]>(`/api/v1/git/${projectId}/repos`)
    .then((rows) => (Array.isArray(rows) ? rows : [])
      .map(normalizeGitRepoStatus)
      .filter((row): row is GitRepoStatus => row !== null))
    .catch(() => [])
}

export function connectRepo(
  projectId: string,
  input: ConnectRepoInput,
): Promise<GitRepoStatus | null> {
  return post<RawRepoStatus>(`/api/v1/git/${projectId}/repo/connect`, input)
    .then(normalizeGitRepoStatus)
}

export function disconnectRepo(projectId: string, provider?: string): Promise<void> {
  return del<void>(`/api/v1/git/${projectId}/repo${providerQuery(provider)}`)
}

export function listBranches(projectId: string, provider?: string): Promise<Branch[]> {
  return get<Array<string | { name?: string }>>(
    `/api/v1/git/${projectId}/branches${providerQuery(provider)}`,
  )
    .then((rows) => (Array.isArray(rows) ? rows : [])
      .map((row) => (typeof row === 'string' ? row : row?.name || ''))
      .filter((name) => name.length > 0)
      .map((name) => ({ name, ticketId: ticketIdFromBranch(name) })))
    .catch(() => [])
}

export function createBranch(ticketId: string, provider?: string): Promise<{ branchName: string }> {
  return post<{ branchName: string }>(`/api/v1/git/${ticketId}/branch`, { provider })
}

export function deleteBranch(ticketId: string, provider?: string): Promise<void> {
  return del<void>(`/api/v1/git/${ticketId}/branch${providerQuery(provider)}`)
}

export function listReviews(
  projectId: string,
  provider?: string,
  baseUrl?: string | null,
): Promise<ReviewRequest[]> {
  return get<RawReviewRequest[]>(
    `/api/v1/git/${projectId}/reviews${providerQuery(provider)}`,
  )
    .then((rows) => (Array.isArray(rows)
      ? rows.map((row) => normalizeReview(row, baseUrl))
      : []))
    .catch(() => [])
}

export function createReview(
  ticketId: string,
  description: string,
  provider?: string,
  baseUrl?: string | null,
): Promise<ReviewRequest> {
  return post<RawReviewRequest>(`/api/v1/git/${ticketId}/review`, {
    description,
    ...(provider ? { provider } : {}),
  }).then((row) => normalizeReview(row, baseUrl))
}

export interface ReviewGateStatus {
  mode?: string
  state?: string
  required?: boolean
  approved?: boolean
  reason?: string | null
  reviewedSha?: string | null
  attemptId?: string | null
  reviewer?: {
    kind?: string | null
    runtimeId?: number | null
    sessionId?: string | null
    provider?: string | null
    model?: string | null
  } | null
  writer?: {
    runtimeIds?: string[]
    sessionIds?: string[]
    models?: string[]
  } | null
}

export interface MergeReviewability {
  ticketId?: number | null
  reviewNumber?: number | null
  provider?: string | null
  state?: string
  merged?: boolean
  mergeable?: boolean | null
  mergeableState?: string | null
  baseBranch?: string | null
  baseSha?: string | null
  headRef?: string | null
  headSha?: string | null
  reviewGate?: ReviewGateStatus | null
  checkedAt?: string
  [key: string]: unknown
}

export interface MergeReviewResult {
  merged?: boolean
  alreadyMerged?: boolean
  externalMerge?: boolean
  externalMergeDetails?: {
    observedHeadSha?: string | null
    approvedHeadSha?: string | null
    headMatched?: boolean
  } | null
  reviewGate?: ReviewGateStatus | null
  method?: string | null
  headSha?: string | null
  mergeCommitSha?: string | null
  reviewNumber?: number | null
  queued?: boolean
  [key: string]: unknown
}

export function fetchReviewMergeability(
  ticketId: string | number,
): Promise<MergeReviewability> {
  return get<MergeReviewability>(`/api/v1/git/${ticketId}/review/mergeability`)
}

export function fetchTicketReviewDiff(
  ticketId: string | number,
): Promise<DiffEntry[]> {
  return get<{ files?: DiffEntry[] }>(`/api/v1/git/${ticketId}/review/diff`)
    .then((data) => (Array.isArray(data?.files) ? data.files : []))
}

export function mergeTicketReview(
  ticketId: string | number,
  expectedHeadSha: string,
): Promise<MergeReviewResult> {
  return post<MergeReviewResult>(`/api/v1/git/${ticketId}/review/merge`, {
    expectedHeadSha,
  })
}

/** Webhook state returned by the owner-only read endpoint (never the secret). */
export interface GitWebhookInfo {
  provider: string
  configured: boolean
  webhookUrl: string | null
  createdAt: string | null
  currentSecretUsable: boolean | null
  previousSecretUsable: boolean | null
  previousSecretExpiresAt: string | null
}

/** Rotation response: the webhook state plus the secret that is shown once. */
export interface GitWebhookSecret extends GitWebhookInfo {
  secret: string
}

interface RawWebhookInfo {
  provider?: string
  configured?: boolean
  webhookUrl?: string | null
  webhook_url?: string | null
  createdAt?: string | null
  created_at?: string | null
  currentSecretUsable?: boolean | null
  current_secret_usable?: boolean | null
  previousSecretUsable?: boolean | null
  previous_secret_usable?: boolean | null
  previousSecretExpiresAt?: string | null
  previous_secret_expires_at?: string | null
  secret?: string
}

function normalizeWebhookInfo(raw: RawWebhookInfo | null): GitWebhookInfo | null {
  if (!raw || typeof raw !== 'object') return null
  return {
    provider: raw.provider || '',
    configured: raw.configured === true,
    webhookUrl: raw.webhookUrl ?? raw.webhook_url ?? null,
    createdAt: raw.createdAt ?? raw.created_at ?? null,
    currentSecretUsable: raw.currentSecretUsable
      ?? raw.current_secret_usable
      ?? null,
    previousSecretUsable: raw.previousSecretUsable
      ?? raw.previous_secret_usable
      ?? null,
    previousSecretExpiresAt: raw.previousSecretExpiresAt
      ?? raw.previous_secret_expires_at
      ?? null,
  }
}

export function getWebhookInfo(projectId: string, provider: string): Promise<GitWebhookInfo | null> {
  return get<RawWebhookInfo>(`/api/v1/git/${projectId}/repo/${provider}/webhook`)
    .then(normalizeWebhookInfo)
}

export function rotateWebhookSecret(
  projectId: string,
  provider: string,
): Promise<GitWebhookSecret> {
  return post<RawWebhookInfo>(
    `/api/v1/git/${projectId}/repo/${provider}/webhook/secret`,
    {},
  ).then((raw) => {
    const info = normalizeWebhookInfo(raw)
    if (!info || typeof raw?.secret !== 'string' || !raw.secret) {
      throw new Error('Webhook secret response was invalid')
    }
    return { ...info, configured: true, secret: raw.secret }
  })
}

/** Audit row from the owner-only delivery listing (never the payload). */
export interface GitWebhookDelivery {
  id: string
  deliveryId: string
  event: string
  action: string | null
  outcome: 'received' | 'applied' | 'ignored' | 'failed'
  ticketId: string | null
  reviewNumber: number | null
  errorCode: string | null
  eventAt: string | null
  receivedAt: string
  processedAt: string | null
}

export interface GitWebhookDeliveryPage {
  provider: string
  deliveries: GitWebhookDelivery[]
  hasMore: boolean
}

interface RawWebhookDelivery extends Partial<GitWebhookDelivery> {
  delivery_id?: string
  ticket_id?: string | null
  review_number?: number | null
  error_code?: string | null
  event_at?: string | null
  received_at?: string
  processed_at?: string | null
}

interface RawWebhookDeliveryPage {
  provider?: string
  deliveries?: RawWebhookDelivery[]
  hasMore?: boolean
  has_more?: boolean
}

const DELIVERY_OUTCOMES = new Set(['received', 'applied', 'ignored', 'failed'])

function normalizeDelivery(raw: RawWebhookDelivery): GitWebhookDelivery {
  const outcome = String(raw.outcome ?? '')
  if (!DELIVERY_OUTCOMES.has(outcome)) {
    // Contract drift: never mislabel an unknown outcome as a failure.
    throw new Error(`Unknown webhook delivery outcome: ${outcome || '(missing)'}`)
  }
  return {
    id: String(raw.id ?? ''),
    deliveryId: raw.deliveryId ?? raw.delivery_id ?? '',
    event: raw.event ?? '',
    action: raw.action ?? null,
    outcome: outcome as GitWebhookDelivery['outcome'],
    ticketId: raw.ticketId ?? raw.ticket_id ?? null,
    reviewNumber: raw.reviewNumber ?? raw.review_number ?? null,
    errorCode: raw.errorCode ?? raw.error_code ?? null,
    eventAt: raw.eventAt ?? raw.event_at ?? null,
    receivedAt: raw.receivedAt ?? raw.received_at ?? '',
    processedAt: raw.processedAt ?? raw.processed_at ?? null,
  }
}

function normalizeDeliveryPage(raw: RawWebhookDeliveryPage | null): GitWebhookDeliveryPage {
  const rows = Array.isArray(raw?.deliveries) ? raw!.deliveries : []
  return {
    provider: raw?.provider || '',
    deliveries: rows.map(normalizeDelivery),
    hasMore: raw?.hasMore === true || raw?.has_more === true,
  }
}

export interface GitWebhookDeliveryFilters {
  limit?: number
  before?: string | null
  outcome?: GitWebhookDelivery['outcome'] | null
  event?: string | null
  ticketId?: string | null
}

export function listWebhookDeliveries(
  projectId: string,
  provider: string,
  {
    limit = 20,
    before = null,
    outcome = null,
    event = null,
    ticketId = null,
  }: GitWebhookDeliveryFilters = {},
): Promise<GitWebhookDeliveryPage> {
  const query = new URLSearchParams({ limit: String(limit) })
  if (before) query.set('before', before)
  // fg-70: optional filters; an empty value is omitted so the API keeps the
  // unfiltered listing.
  if (outcome) query.set('outcome', outcome)
  if (event) query.set('event', event)
  if (ticketId) query.set('ticketId', ticketId)
  return get<RawWebhookDeliveryPage>(
    `/api/v1/git/${projectId}/repo/${provider}/webhook/deliveries?${query.toString()}`,
  ).then(normalizeDeliveryPage)
}
