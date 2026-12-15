import { get, post, put } from './client'

export type AutonomyMode = 'off' | 'auto_approve' | 'shadow' | 'auto_merge_low_risk'
export type AutonomyBand = 'low' | 'medium' | 'high'

export interface AutonomyPolicy {
  projectId: number | string | null
  projectName?: string
  mode: AutonomyMode
  maxEffort: number
  maxRisk: number
  minConfidence: number
  additionalDenyPaths: string[]
  additionalRequiredGates: string[]
  maxReviewRounds: number
  maxAutoMergesPerDay: number
  requireTests: boolean
  maxFiles: number
  maxChangedLines: number
  killSwitch: boolean
  updatedAt?: string | null
}

export interface SpecReviewFinding {
  severity: 'blocking' | 'warning' | 'info'
  section?: string | null
  message: string
  suggestion?: string | null
}

export interface SpecReview {
  id: string
  spec_revision: string
  round: number
  verdict: 'approve' | 'request_changes'
  findings: SpecReviewFinding[]
  reviewer_agent?: string | null
  reviewer_model?: string | null
  created_at?: string
}

export interface Assessment {
  id: string
  spec_revision: string
  effort: number
  risk: number
  confidence: number | string
  band: AutonomyBand
  signals?: Record<string, unknown> | null
  missing_info?: string[]
  rationale: string
  estimator_agent?: string | null
  estimator_model?: string | null
  created_at?: string
}

export interface AutonomyDecision {
  id: string
  mode: AutonomyMode
  decision: 'human' | 'auto_approve' | 'allow' | 'would_merge' | 'merged' | 'downgraded' | 'vetoed'
  reasons: Array<{ code: string; message: string; path?: string; category?: string }>
  actor_type?: string
  actor_id?: string | null
  reviewed_sha?: string | null
  merge_queue_id?: string | null
  merge_commit_sha?: string | null
  revert_incident_id?: string | null
  created_at?: string
}

export interface TicketAutonomy {
  specRevision: string | null
  review: SpecReview | null
  assessment: Assessment | null
  policy: AutonomyPolicy
  killSwitch?: {
    active: boolean
    env: boolean
    global: boolean
    project: boolean
  }
  decisions: AutonomyDecision[]
}

export type AutonomyRolloutStage = 'off' | 'auto_approve' | 'low_risk'
export type CanaryEvidenceKind = 'shadow_smoke' | 'calibration' | 'security_review'

export interface GlobalAutonomyControl {
  killSwitch: boolean
  envKillSwitch: boolean
  rolloutStage?: AutonomyRolloutStage
  updatedAt?: string | null
}

export interface CanaryProject {
  projectId: number
  projectName?: string | null
  enabledBy?: number | null
  createdAt?: string
}

export interface CanaryEvidence {
  id: string
  projectId: number | null
  kind: CanaryEvidenceKind
  status: 'active' | 'superseded' | 'rejected'
  evidence: Record<string, unknown>
  actorType: 'system' | 'agent' | 'human'
  actorId?: string | null
  recordedBy?: number | null
  recordedAt?: string
  expiresAt: string
}

export interface CanaryEvidenceGate {
  ok: boolean
  missing: CanaryEvidenceKind[]
  evidence: Partial<Record<CanaryEvidenceKind, CanaryEvidence>>
}

export interface CanaryState {
  projectId: number | string
  rolloutStage: AutonomyRolloutStage
  allowlisted: boolean
  killSwitch: boolean
  evidence: Partial<Record<CanaryEvidenceKind, CanaryEvidence>>
  missingEvidence: CanaryEvidenceKind[]
  keysAllowed: { auto_approve: boolean; auto_merge_low_risk: boolean }
  allowed: { auto_approve: boolean; auto_merge_low_risk: boolean }
}

export interface CanaryEvidencePayload {
  kind: CanaryEvidenceKind
  evidence: Record<string, unknown>
  expiresAt: string
  reason?: string
  projectId?: number | null
}

export function fetchTicketAutonomy(ticketId: string): Promise<TicketAutonomy> {
  return get<TicketAutonomy>(`/api/v1/tickets/${ticketId}/autonomy`)
}

export interface AutonomyDecisionResult {
  decision: AutonomyDecision['decision']
  mode: AutonomyMode
  reasons: AutonomyDecision['reasons']
}

export function decideTicketAutonomy(ticketId: string): Promise<AutonomyDecisionResult> {
  return post<AutonomyDecisionResult>(`/api/v1/tickets/${ticketId}/autonomy/decide`, {})
}

export function vetoTicketAutonomy(ticketId: string, reason?: string): Promise<AutonomyDecision> {
  return post<AutonomyDecision>(`/api/v1/tickets/${ticketId}/autonomy/veto`, {
    reason: reason?.trim() || undefined,
  })
}

export function fetchProjectAutonomyPolicy(projectId: string): Promise<AutonomyPolicy> {
  return get<AutonomyPolicy>(`/api/v1/projects/${projectId}/autonomy-policy`)
}

export interface AutonomyPolicyUpdate {
  mode?: AutonomyMode
  killSwitch?: boolean
  additionalDenyPaths?: string[]
  reason?: string
}

export function updateProjectAutonomyPolicy(
  projectId: string,
  patch: AutonomyPolicyUpdate,
): Promise<AutonomyPolicy> {
  return put<AutonomyPolicy>(`/api/v1/projects/${projectId}/autonomy-policy`, patch)
}

export function fetchGlobalAutonomyControl(): Promise<GlobalAutonomyControl> {
  return get<GlobalAutonomyControl>('/api/v1/autonomy/global-control')
}

export function updateGlobalAutonomyControl(
  killSwitch: boolean,
  reason?: string,
): Promise<GlobalAutonomyControl> {
  return put<GlobalAutonomyControl>('/api/v1/autonomy/global-control', {
    killSwitch,
    reason: reason?.trim() || undefined,
  })
}

export function updateGlobalRolloutStage(
  rolloutStage: AutonomyRolloutStage,
  reason?: string,
): Promise<GlobalAutonomyControl> {
  return put<GlobalAutonomyControl>('/api/v1/autonomy/global-control', {
    rolloutStage,
    reason: reason?.trim() || undefined,
  })
}

export function fetchCanaryProjects(): Promise<CanaryProject[]> {
  return get<CanaryProject[]>('/api/v1/autonomy/canary-projects')
}

export function updateCanaryProject(
  projectId: string,
  enabled: boolean,
  reason?: string,
): Promise<{ projectId: number; canary: boolean }> {
  return put<{ projectId: number; canary: boolean }>(
    `/api/v1/autonomy/canary-projects/${projectId}`,
    { enabled, reason: reason?.trim() || undefined },
  )
}

export function fetchProjectCanaryState(projectId: string): Promise<CanaryState> {
  return get<CanaryState>(`/api/v1/projects/${projectId}/autonomy/canary`)
}

export function fetchProjectCanaryEvidence(
  projectId: string,
): Promise<{ evidence: CanaryEvidence[]; gate: CanaryEvidenceGate }> {
  return get<{ evidence: CanaryEvidence[]; gate: CanaryEvidenceGate }>(
    `/api/v1/projects/${projectId}/autonomy/canary-evidence`,
  )
}

export function recordProjectCanaryEvidence(
  projectId: string,
  payload: CanaryEvidencePayload,
): Promise<CanaryEvidence> {
  return post<CanaryEvidence>(
    `/api/v1/projects/${projectId}/autonomy/canary-evidence`,
    {
      kind: payload.kind,
      evidence: payload.evidence,
      expiresAt: payload.expiresAt,
      reason: payload.reason?.trim() || undefined,
    },
  )
}

export function fetchPlatformCanaryEvidence(): Promise<{
  evidence: CanaryEvidence[]
  gate: CanaryEvidenceGate
}> {
  return get<{ evidence: CanaryEvidence[]; gate: CanaryEvidenceGate }>(
    '/api/v1/autonomy/canary-evidence',
  )
}

export function recordPlatformCanaryEvidence(
  payload: CanaryEvidencePayload,
): Promise<CanaryEvidence> {
  return post<CanaryEvidence>('/api/v1/autonomy/canary-evidence', {
    projectId: payload.projectId ?? null,
    kind: payload.kind,
    evidence: payload.evidence,
    expiresAt: payload.expiresAt,
    reason: payload.reason?.trim() || undefined,
  })
}
