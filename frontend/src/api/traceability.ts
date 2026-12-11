import { get, post, del } from './client'

export type TraceabilityStatus = 'verified' | 'partial' | 'missing' | 'waived'

export interface TraceabilityVerificationRef {
  ref: string
  sha: string | null
  passed: boolean
}

export interface TraceabilityRequirement {
  id: string
  status: TraceabilityStatus
  codeRefs: string[]
  testRefs: string[]
  verificationRefs: TraceabilityVerificationRef[]
  waiverReason?: string | null
  waiverExpiresAt?: string | null
}

export interface TraceabilityCounts {
  verified: number
  partial: number
  missing: number
  waived: number
}

export interface TraceabilityReport {
  ticketId: string
  evidenceSha: string | null
  computedAt: string | null
  counts: TraceabilityCounts
  requirements: TraceabilityRequirement[]
}

export interface TraceabilityEvent {
  id: string
  action: string
  runId: string | null
  evidenceSha: string | null
  actorType: string
  actorUserId: number | null
  actorAgentId: number | null
  detail: unknown
  createdAt: string
}

export interface TraceabilityWaiver {
  requirementIds: string[]
  reason: string
  expiresAt?: string | null
}

export function fetchTraceability(ticketId: string): Promise<TraceabilityReport> {
  return get<TraceabilityReport>(`/api/v1/tickets/${ticketId}/traceability`)
}

export function fetchTraceabilityEvents(ticketId: string, runId?: string): Promise<TraceabilityEvent[]> {
  const query = runId ? `?runId=${encodeURIComponent(runId)}` : ''
  return get<TraceabilityEvent[]>(`/api/v1/tickets/${ticketId}/traceability/events${query}`)
}

export function waiveTraceability(ticketId: string, waiver: TraceabilityWaiver): Promise<TraceabilityReport> {
  return post<TraceabilityReport>(`/api/v1/tickets/${ticketId}/traceability/waive`, waiver)
}

export function revokeTraceabilityWaiver(ticketId: string, requirementId: string): Promise<TraceabilityReport> {
  return del<TraceabilityReport>(
    `/api/v1/tickets/${ticketId}/traceability/waive/${encodeURIComponent(requirementId)}`
  )
}
