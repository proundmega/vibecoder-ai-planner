import { del, get, post, put } from './client'

export interface ProjectCiConfig {
  projectId: string
  provider: 'jenkins'
  configured: boolean
  enabled: boolean
  requiredCheck: boolean
  tokenConfigured: boolean
  webhookConfigured: boolean
  allowedJobs: string[]
  defaultJob: string
  checkName: string
  baseUrl: string | null
  username: string | null
}

export interface ProjectCiConfigUpdate {
  baseUrl?: string
  username?: string
  apiToken?: string
  allowedJobs?: string[]
  defaultJob?: string
  checkName?: string
  requiredCheck?: boolean
  enabled?: boolean
}

export interface ProjectCiTestResult {
  ok: boolean
  message: string
}

export interface ProjectCiWebhookSecret {
  projectId: string
  webhookConfigured: boolean
  secret?: string
  createdAt?: string | null
}

export interface CiBuild {
  id: string
  projectId: string
  ticketId: string
  provider: string
  jobPath: string
  checkName: string
  headSha: string
  refName: string | null
  queueId: number | null
  buildNumber: number | null
  buildUrl: string | null
  status: string
  errorCode: string | null
  errorMessage: string | null
  createdAt?: string | null
  updatedAt?: string | null
  startedAt?: string | null
  finishedAt?: string | null
}

export interface CiBuildList {
  configured: boolean
  enabled: boolean
  builds: CiBuild[]
  limit: number
  offset: number
}

export interface CiLogChunk {
  text: string
  nextOffset: number
  truncated: boolean
}

export interface TicketReviewCheck {
  name: string
  state: string
  source?: string | null
  status?: string | null
  conclusion?: string | null
  url?: string | null
  missing?: boolean
  buildId?: string | null
  buildNumber?: number | null
  headSha?: string | null
  jobPath?: string | null
}

export interface TicketReviewChecks {
  ticketId: string | number
  reviewNumber?: number | null
  provider?: string | null
  headSha?: string | null
  state: string
  required?: boolean
  requiredChecks?: string[]
  checks: TicketReviewCheck[]
  gate?: {
    state: string
    reason: string | null
    missing: string[]
  } | null
}

export function fetchProjectCiConfig(projectId: string): Promise<ProjectCiConfig> {
  return get<ProjectCiConfig>(`/api/v1/projects/${projectId}/ci-config`)
}

export function updateProjectCiConfig(
  projectId: string,
  config: ProjectCiConfigUpdate,
): Promise<ProjectCiConfig> {
  return put<ProjectCiConfig>(`/api/v1/projects/${projectId}/ci-config`, config)
}

export function deleteProjectCiConfig(projectId: string): Promise<ProjectCiConfig> {
  return del<ProjectCiConfig>(`/api/v1/projects/${projectId}/ci-config`)
}

export function testProjectCiConfig(
  projectId: string,
  candidate: ProjectCiConfigUpdate = {},
): Promise<ProjectCiTestResult> {
  return post<ProjectCiTestResult>(`/api/v1/projects/${projectId}/ci-config/test`, candidate)
}

export function generateProjectCiWebhookSecret(
  projectId: string,
): Promise<ProjectCiWebhookSecret> {
  return post<ProjectCiWebhookSecret>(
    `/api/v1/projects/${projectId}/ci-config/webhook-secret`,
    {},
  )
}

export function clearProjectCiWebhookSecret(
  projectId: string,
): Promise<ProjectCiWebhookSecret> {
  return del<ProjectCiWebhookSecret>(
    `/api/v1/projects/${projectId}/ci-config/webhook-secret`,
  )
}

export function triggerTicketCiBuild(
  ticketId: string | number,
  options: { job?: string; sha?: string } = {},
): Promise<CiBuild> {
  return post<CiBuild>(`/api/v1/tickets/${ticketId}/ci/builds`, options)
}

export function fetchTicketReviewChecks(
  ticketId: string | number,
): Promise<TicketReviewChecks> {
  return get<TicketReviewChecks>(`/api/v1/git/${ticketId}/review/checks`)
}

export function fetchTicketCiBuilds(
  ticketId: string | number,
  params: { limit?: number; offset?: number } = {},
): Promise<CiBuildList> {
  const query = new URLSearchParams()
  if (params.limit != null) query.set('limit', String(params.limit))
  if (params.offset != null) query.set('offset', String(params.offset))
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return get<CiBuildList>(`/api/v1/tickets/${ticketId}/ci/builds${suffix}`)
}

export function fetchTicketCiBuild(
  ticketId: string | number,
  buildId: string,
): Promise<CiBuild> {
  return get<CiBuild>(`/api/v1/tickets/${ticketId}/ci/builds/${encodeURIComponent(buildId)}`)
}

export function fetchTicketCiBuildLogs(
  ticketId: string | number,
  buildId: string,
  params: { offset?: number; limit?: number } = {},
): Promise<CiLogChunk> {
  const query = new URLSearchParams()
  if (params.offset != null) query.set('offset', String(params.offset))
  if (params.limit != null) query.set('limit', String(params.limit))
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return get<CiLogChunk>(
    `/api/v1/tickets/${ticketId}/ci/builds/${encodeURIComponent(buildId)}/logs${suffix}`,
  )
}
