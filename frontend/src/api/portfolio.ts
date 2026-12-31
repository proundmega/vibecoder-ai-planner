import { get, put, del } from './client'
import { useAuthStore } from '@/stores/auth'

export type PortfolioSeverity = 'critical' | 'high' | 'normal' | 'info'

export type PortfolioAttentionStateStatus = 'unread' | 'read' | 'dismissed'

export type PortfolioAttentionStateFilter =
  | 'active'
  | 'unread'
  | 'read'
  | 'dismissed'
  | 'all'

export interface PortfolioPage {
  limit: number
  hasMore: boolean
  nextCursor: string | null
}

export interface PortfolioTicketCounts {
  total: number
  backlog: number
  inProgress: number
  review: number
  done: number
  blocked: number
  humanApproval: number
}

export interface PortfolioOverviewProject {
  id: number
  name: string
  description: string | null
  lastActivityAt: string | null
  ticketCounts: PortfolioTicketCounts
  runs: { active: number; stale: number }
  pendingActions: { approvals: number; questions: number }
  mergeQueue: { active: number; failed: number }
  ci: { recentFailures: number; lastFailureAt: string | null }
  budget: { spendUsd: number; capUsd: number; utilization: number | null }
  autonomy: {
    mode: string
    rolloutStage: string
    canaryReady: boolean
    killSwitch: boolean
    killSwitchSources?: string[]
  }
  repo: {
    connected: boolean
    provider: string | null
    ciConfigured: boolean
  }
  pool: {
    active: number
    queued: number
    cleanup: number
    recentFailed: number
  }
}

export interface PortfolioOverviewResponse {
  projects: PortfolioOverviewProject[]
  page: PortfolioPage
}

export interface PortfolioAttentionAction {
  type: string
  actions?: string[]
  questionKind?: string
  sampleId?: string | null
}

export interface PortfolioSampleEvidence {
  riskTier?: string | null
  template?: string | null
  mode?: string | null
  decision?: string | null
  reviewedSha?: string | null
  reasons?: Array<{ code?: string | null; message?: string | null }>
  assessment?: {
    effort?: number | null
    risk?: number | null
    confidence?: number | null
    band?: string | null
    estimatorModel?: string | null
  } | null
  attestation?: {
    state?: string | null
    approved?: boolean
    reason?: string | null
    reviewedSha?: string | null
    attemptId?: string | null
  } | null
  checks?: {
    state?: string | null
    headSha?: string | null
    requiredChecksOk?: boolean
  } | null
  diff?: {
    changedFiles?: number | null
    changedLines?: number | null
    testsChanged?: boolean
    paths?: string[]
  } | null
  merge?: {
    queueId?: string | null
    mergeCommitSha?: string | null
    provider?: string | null
    reviewedSha?: string | null
  } | null
  verification?: {
    status?: string | null
    errorCode?: string | null
  } | null
}

export interface PortfolioAttentionItem {
  id: string
  type: string
  projectId: number
  projectName?: string | null
  ticketId?: number | null
  runId?: string | null
  questionId?: number | null
  approvalId?: number | null
  sampleId?: string | null
  evidence?: PortfolioSampleEvidence | null
  severity: PortfolioSeverity
  title: string
  summary: string
  createdAt: string | null
  link: string
  action?: PortfolioAttentionAction | null
  state?: PortfolioAttentionStateStatus
  stateUpdatedAt?: string | null
}

export interface PortfolioAttentionResponse {
  items: PortfolioAttentionItem[]
  page: PortfolioPage
}

export interface PortfolioAttentionItemState {
  itemId: string
  projectId: number
  itemType: string
  state: PortfolioAttentionStateStatus
  createdAt: string | null
  updatedAt: string | null
}

export interface PortfolioAttentionStatesResponse {
  states: PortfolioAttentionItemState[]
  limit: number
}

export interface PortfolioSavedViewFilters {
  projectId?: number | null
  type?: string | null
  severity?: PortfolioSeverity | null
  state?: PortfolioAttentionStateFilter
}

export interface PortfolioSavedView {
  id: string
  name: string
  filters: PortfolioSavedViewFilters
  createdAt: string | null
  updatedAt: string | null
}

export interface PortfolioSavedViewsResponse {
  views: PortfolioSavedView[]
}

export interface PortfolioOverviewParams {
  limit?: number
  cursor?: string | null
}

export interface PortfolioAttentionFilters {
  projectId?: number | string | null
  type?: string | null
  severity?: PortfolioSeverity | string | null
  state?: PortfolioAttentionStateFilter | null
  limit?: number
  cursor?: string | null
}

export interface PortfolioAttentionStateMutation {
  itemId: string
  projectId: number
  state: PortfolioAttentionStateStatus
}

export interface PortfolioAttentionStreamEvent {
  event: string
  data: unknown
}

export interface PortfolioAttentionStreamHandlers {
  onOpen?: () => void
  onEvent: (event: PortfolioAttentionStreamEvent) => void
  onError?: (error: Error) => void
}

export interface PortfolioAttentionStreamHandle {
  close: () => void
}

function appendParams(params: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null || value === '') return
  params.set(key, String(value))
}

export function fetchPortfolioOverview(
  options: PortfolioOverviewParams = {},
): Promise<PortfolioOverviewResponse> {
  const params = new URLSearchParams()
  appendParams(params, 'limit', options.limit)
  appendParams(params, 'cursor', options.cursor)
  const query = params.toString()
  return get<PortfolioOverviewResponse>(`/api/v1/portfolio/overview${query ? `?${query}` : ''}`)
}

export function fetchPortfolioAttention(
  filters: PortfolioAttentionFilters = {},
): Promise<PortfolioAttentionResponse> {
  const params = new URLSearchParams()
  appendParams(params, 'projectId', filters.projectId)
  appendParams(params, 'type', filters.type)
  appendParams(params, 'severity', filters.severity)
  appendParams(params, 'state', filters.state)
  appendParams(params, 'limit', filters.limit)
  appendParams(params, 'cursor', filters.cursor)
  const query = params.toString()
  return get<PortfolioAttentionResponse>(`/api/v1/portfolio/attention${query ? `?${query}` : ''}`)
}

export function fetchPortfolioAttentionStates(
  filters: { projectId?: number | string | null } = {},
): Promise<PortfolioAttentionStatesResponse> {
  const params = new URLSearchParams()
  appendParams(params, 'projectId', filters.projectId)
  const query = params.toString()
  return get<PortfolioAttentionStatesResponse>(
    `/api/v1/portfolio/attention/state${query ? `?${query}` : ''}`,
  )
}

export function setPortfolioAttentionState(
  mutation: PortfolioAttentionStateMutation,
): Promise<{ state: PortfolioAttentionItemState }> {
  return put<{ state: PortfolioAttentionItemState }>(
    '/api/v1/portfolio/attention/state',
    mutation,
  )
}

export function fetchPortfolioViews(): Promise<PortfolioSavedViewsResponse> {
  return get<PortfolioSavedViewsResponse>('/api/v1/portfolio/views')
}

export function savePortfolioView(input: {
  name: string
  filters: PortfolioSavedViewFilters
}): Promise<{ view: PortfolioSavedView }> {
  return put<{ view: PortfolioSavedView }>('/api/v1/portfolio/views', input)
}

export function deletePortfolioView(
  id: string,
): Promise<{ id: string; deleted: boolean }> {
  return del<{ id: string; deleted: boolean }>(
    `/api/v1/portfolio/views/${encodeURIComponent(id)}`,
  )
}

export function parsePortfolioSseBuffer(buffer: string): {
  events: PortfolioAttentionStreamEvent[]
  rest: string
} {
  const normalized = buffer.replace(/\r\n/g, '\n')
  const blocks = normalized.split('\n\n')
  const rest = blocks.pop() ?? ''
  const events: PortfolioAttentionStreamEvent[] = []
  for (const block of blocks) {
    if (!block.trim()) continue
    let eventName = 'message'
    const dataLines: string[] = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const separator = line.indexOf(':')
      const field = separator === -1 ? line : line.slice(0, separator)
      let value = separator === -1 ? '' : line.slice(separator + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') eventName = value
      else if (field === 'data') dataLines.push(value)
    }
    if (dataLines.length === 0) continue
    try {
      events.push({
        event: eventName,
        data: JSON.parse(dataLines.join('\n')),
      })
    } catch {
      // Malformed frames are ignored without killing the stream.
    }
  }
  return { events, rest }
}

export function openPortfolioAttentionStream(
  filters: PortfolioAttentionFilters,
  handlers: PortfolioAttentionStreamHandlers,
): PortfolioAttentionStreamHandle {
  if (
    typeof fetch !== 'function'
    || typeof ReadableStream === 'undefined'
    || typeof TextDecoder === 'undefined'
  ) {
    throw new Error('Portfolio stream is unavailable')
  }
  const authStore = useAuthStore()
  const token = authStore.token.value
  const params = new URLSearchParams()
  appendParams(params, 'projectId', filters.projectId)
  appendParams(params, 'type', filters.type)
  appendParams(params, 'severity', filters.severity)
  appendParams(params, 'state', filters.state)
  appendParams(params, 'limit', filters.limit)
  const query = params.toString()
  const url = `/api/v1/portfolio/attention/stream${query ? `?${query}` : ''}`
  const controller = new AbortController()
  let closed = false
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

  const fail = (error: unknown) => {
    if (closed) return
    closed = true
    try {
      controller.abort()
    } catch {
      // Ignore abort errors.
    }
    if (reader) {
      void reader.cancel().catch(() => {})
      reader = null
    }
    const normalized = error instanceof Error
      ? error
      : new Error('Portfolio stream failed')
    handlers.onError?.(normalized)
  }

  const run = async () => {
    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream' }
      if (token) headers.Authorization = `Bearer ${token}`
      const response = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
        cache: 'no-store',
      })
      if (!response.ok) throw new Error(`Portfolio stream HTTP ${response.status}`)
      const contentType = response.headers?.get?.('content-type') || ''
      if (!contentType.includes('text/event-stream')) {
        throw new Error('Portfolio stream unavailable')
      }
      if (closed) return
      handlers.onOpen?.()
      const body = response.body
      if (!body || typeof body.getReader !== 'function') {
        throw new Error('Portfolio stream unavailable')
      }
      reader = body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (!closed) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const { events, rest } = parsePortfolioSseBuffer(buffer)
        buffer = rest
        for (const event of events) {
          if (closed) break
          handlers.onEvent(event)
        }
      }
      if (!closed) fail(new Error('Portfolio stream ended'))
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      fail(error)
    }
  }
  void run()

  return {
    close: () => {
      if (closed) return
      closed = true
      try {
        controller.abort()
      } catch {
        // Ignore abort errors.
      }
      if (reader) {
        void reader.cancel().catch(() => {})
        reader = null
      }
    },
  }
}
