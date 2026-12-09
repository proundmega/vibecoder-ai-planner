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
): Promise<unknown> {
  return post(`/api/v1/git/${projectId}/merge-queue/${encodeURIComponent(queueId)}/force`)
}
