import { get, post } from './client'

export interface QaReportEvidenceItem {
  [key: string]: string | number | boolean | null
}

export interface QaReport {
  verdict: 'pass' | 'fail' | 'partial' | 'error'
  summary: string
  covered_behavior?: string[]
  evidence?: QaReportEvidenceItem[]
  edge_cases?: string[]
  limitations?: string[]
  base_reproduction?: {
    attempted?: boolean
    reproduced?: boolean | null
    base_ref?: string
    reason?: string
  }
}

export interface QaCommandOutcome {
  phase: string
  command: string
  exit_code: number | null
  passed: boolean
  timed_out?: boolean
  output?: string
}

export interface QaVerification {
  id: string
  projectId: number
  ticketId: number
  prUrl: string | null
  baseRef: string | null
  headRef: string | null
  headSha: string
  profileId: string | null
  status: 'queued' | 'claimed' | 'completed' | 'failed' | 'cancelled'
  verdict: 'pass' | 'fail' | 'partial' | 'error' | null
  summary: string | null
  evidence: {
    report?: QaReport
    command_outcomes?: QaCommandOutcome[]
    base_reproduction?: Record<string, unknown>
    [key: string]: unknown
  }
  claimedByRuntime: number | null
  attempts: number
  retryCount?: number
  failureStreak?: number
  nextAttemptAt?: string | null
  lastFailureKind?: string | null
  errorCode: string | null
  createdAt: string | null
  updatedAt: string | null
  completedAt: string | null
}

export function fetchTicketQa(ticketId: string): Promise<QaVerification | null> {
  return get<QaVerification | null>(`/api/v1/tickets/${ticketId}/qa`)
}

export function rerunTicketQa(ticketId: string): Promise<QaVerification> {
  return post<QaVerification>(`/api/v1/tickets/${ticketId}/qa/rerun`, {})
}
