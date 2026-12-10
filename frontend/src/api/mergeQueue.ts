import { get, post } from './client'

/** fg-125: the merge queue row returned by `GET /api/v1/git/:projectId/merge-queue`. */
export interface MergeQueueEntry {
  id: string
  projectId: number
  ticketId: number
  prNumber: number | null
  provider: string | null
  headSha: string
  baseBranch: string | null
  baseSha: string | null
  mergeMethod: string
  priority: number
  status: string
  retryable: boolean
  attempts: number
  nextAttemptAt: string | null
  errorCode: string | null
  error: string | null
  enqueuedAt: string | null
  updatedAt: string | null
  mergedAt: string | null
}

export interface MergeQueueQuery {
  status?: string
  limit?: number
}

/** Error object serialized by the force route when the merge gate fails. */
export interface MergeQueueForceError {
  code?: string
  message?: string
  details?: unknown
}

/**
 * `POST /merge-queue/:queueId/force` result. The route returns HTTP 200 even
 * when nothing was processed (`processed: false`, e.g. `busy`/`empty`) or the
 * merge gate failed (`processed: true` with `error`), so callers must inspect
 * the body rather than the status code.
 */
export interface MergeQueueForceResult {
  processed: boolean
  reason?: string | null
  stale?: unknown[] | null
  merged?: boolean
  retryScheduled?: boolean
  retryDelaySeconds?: number
  entry?: MergeQueueEntry | null
  error?: MergeQueueForceError | null
}

/** Effective per-user force limit returned by the policy route. */
export interface MergeForceLimit {
  maxRequests: number
  windowSeconds: number
}

export function fetchMergeQueue(
  projectId: string | number,
  query: MergeQueueQuery = {},
): Promise<MergeQueueEntry[]> {
  const params = new URLSearchParams()
  if (query.status) params.set('status', query.status)
  if (query.limit != null) params.set('limit', String(query.limit))
  const suffix = params.toString()
  return get<MergeQueueEntry[]>(
    `/api/v1/git/${projectId}/merge-queue${suffix ? `?${suffix}` : ''}`,
  )
}

export function forceMergeQueueEntry(
  projectId: string | number,
  queueId: string,
): Promise<MergeQueueForceResult> {
  return post<MergeQueueForceResult>(
    `/api/v1/git/${projectId}/merge-queue/${encodeURIComponent(queueId)}/force`,
  )
}

export function fetchMergeForceLimit(
  projectId: string | number,
): Promise<MergeForceLimit> {
  return get<MergeForceLimit>(`/api/v1/git/${projectId}/merge-queue-policy`)
}
