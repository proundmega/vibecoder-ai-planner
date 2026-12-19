import { get } from './client'

export type PortfolioSeverity = 'critical' | 'high' | 'normal' | 'info'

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
}

export interface PortfolioAttentionResponse {
  items: PortfolioAttentionItem[]
  page: PortfolioPage
}

export interface PortfolioOverviewParams {
  limit?: number
  cursor?: string | null
}

export interface PortfolioAttentionFilters {
  projectId?: number | string | null
  type?: string | null
  severity?: PortfolioSeverity | string | null
  limit?: number
  cursor?: string | null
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
  appendParams(params, 'limit', filters.limit)
  appendParams(params, 'cursor', filters.cursor)
  const query = params.toString()
  return get<PortfolioAttentionResponse>(`/api/v1/portfolio/attention${query ? `?${query}` : ''}`)
}
