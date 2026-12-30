import { del, get, post, put } from './client'

export type AutonomyMode = 'off' | 'auto_approve' | 'shadow' | 'auto_merge_low_risk'
export type AutonomyBand = 'low' | 'medium' | 'high'
export type AutonomyTier = 'low' | 'medium' | 'high' | 'critical'
export type AutonomyAction = 'off' | 'shadow' | 'auto_approve' | 'auto_merge_low_risk'
export type AutonomyPolicyTemplateName = 'conservative' | 'standard' | 'high_throughput'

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
  policyTemplate?: AutonomyPolicyTemplateName
  templateEnabled?: boolean
  sampleRate?: number | null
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

export interface AutonomyPauseThresholds {
  sampleVetoRate: number
  rollbackCount: number
  verificationFailureRate: number
  budgetUtilization: number
  errorRate: number
}

export interface AutonomyRiskTemplate {
  name: AutonomyPolicyTemplateName
  description: string
  maxTier: AutonomyTier
  maxEffort: number
  maxRisk: number
  minConfidence: number
  allowedAction: AutonomyAction
  dailyCap: number
  sampleRate: number
  maxFiles: number
  maxChangedLines: number
  pauseThresholds: AutonomyPauseThresholds
}

export interface AutonomyTemplateResponse {
  projectId: number
  policyTemplate: AutonomyPolicyTemplateName
  templateEnabled: boolean
  sampleRate: number
  template: AutonomyRiskTemplate
  tiers: AutonomyTier[]
  actions: AutonomyAction[]
}

export interface AutonomyRolloutCohort {
  id: string
  name: string
  stage: AutonomyRolloutStage
  percentage: number
  rolloutEpoch: number
  position: number
  active: boolean
  projectIds: number[]
  createdAt?: string | null
  updatedAt?: string | null
}

export interface AutonomyRolloutPause {
  id: string
  scope: 'global' | 'cohort' | 'project'
  projectId?: number | null
  cohortId?: string | null
  triggerCode: string
  reason: string
  active: boolean
  createdAt?: string | null
  clearedAt?: string | null
}

export interface AutonomyPauseReason {
  source: 'pause' | 'trigger'
  id?: string
  scope?: string
  triggerCode?: string
  code?: string
  reason?: string
  detail?: string
}

export interface AutonomyRolloutState {
  projectId: number
  rolloutStage: AutonomyRolloutStage
  globalStage?: AutonomyRolloutStage
  allowlisted: boolean
  explicitAllowlisted?: boolean
  cohort?: AutonomyRolloutCohort | null
  killSwitch: boolean
  evidenceOk?: boolean
  d14Ready?: boolean
  missingEvidence?: CanaryEvidenceKind[]
  paused: boolean
  pauseReasons: AutonomyPauseReason[]
  triggers: Array<{ code: string; detail: string }>
  thresholds?: AutonomyPauseThresholds
  template?: AutonomyPolicyTemplateName
  keysAllowed: { auto_approve: boolean; auto_merge_low_risk: boolean }
  allowed: { auto_approve: boolean; auto_merge_low_risk: boolean }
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
  paused?: boolean
  pauseReasons?: AutonomyPauseReason[]
  triggers?: Array<{ code: string; detail: string }>
  cohort?: AutonomyRolloutCohort | null
  template?: AutonomyPolicyTemplateName
  thresholds?: AutonomyPauseThresholds
  evidenceOk?: boolean
  d14Ready?: boolean
  globalStage?: AutonomyRolloutStage
}

export interface AutonomyMetrics {
  projectId: number
  range: { from: string; to: string }
  decisions: {
    total: number
    autoApproved: number
    allowed: number
    autoMerged: number
    wouldMerge: number
    downgraded: number
    human: number
    vetoed: number
    byMode: Record<string, number>
    byDecision: Record<string, number>
    byTier: Record<string, number>
    byTemplate: Record<string, number>
    byModel: Record<string, number>
  }
  coverage: {
    lowRiskTotal: number
    lowRiskAuto: number
    autoCoverageOfLowRisk: number
  }
  samples: {
    total: number
    pending: number
    confirmed: number
    vetoed: number
    expired: number
    resolved: number
    confirmRate: number
    vetoRate: number
  }
  merge: {
    merged: number
    verificationTotal: number
    verificationFailed: number
    verificationFailureRate: number
    incidents: number
    rollbacks: number
    queueFailed: number
    postMergeCiFailures: number
    usageCostUsd: number
    costPerMergedTicketUsd: number | null
    avgTimeToApprovalSeconds: number | null
  }
  rates: Record<string, number>
  calibration: Record<string, number>
  filters?: Record<string, unknown>
}

export interface AutonomySampleReview {
  id: string
  projectId: number
  ticketId: number
  decisionId: string
  policyTemplate: string
  riskTier: AutonomyTier
  sampleRateBasis: number
  selectionHash: string
  status: 'pending' | 'confirmed' | 'vetoed' | 'expired'
  evidence: Record<string, unknown>
  selectedAt: string | null
  expiresAt: string | null
  reviewedBy: number | null
  reviewedAt: string | null
  resolutionNote: string | null
  rollbackIncidentId: string | null
}

export interface AutonomyMetricsParams {
  from?: string | null
  to?: string | null
  tier?: AutonomyTier | string | null
  template?: AutonomyPolicyTemplateName | string | null
  model?: string | null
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
  maxEffort?: number
  maxRisk?: number
  minConfidence?: number
  killSwitch?: boolean
  additionalDenyPaths?: string[]
  additionalRequiredGates?: string[]
  maxReviewRounds?: number
  maxAutoMergesPerDay?: number
  requireTests?: boolean
  maxFiles?: number
  maxChangedLines?: number
  policyTemplate?: AutonomyPolicyTemplateName
  templateEnabled?: boolean
  sampleRate?: number | null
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


export function fetchProjectAutonomyTemplate(
  projectId: string,
): Promise<AutonomyTemplateResponse> {
  return get<AutonomyTemplateResponse>(
    `/api/v1/projects/${projectId}/autonomy/template`,
  )
}

export function fetchProjectAutonomyMetrics(
  projectId: string,
  params: AutonomyMetricsParams = {},
): Promise<AutonomyMetrics> {
  const query = new URLSearchParams()
  if (params.from) query.set('from', params.from)
  if (params.to) query.set('to', params.to)
  if (params.tier) query.set('tier', String(params.tier))
  if (params.template) query.set('template', String(params.template))
  if (params.model) query.set('model', String(params.model))
  const suffix = query.toString()
  return get<AutonomyMetrics>(
    `/api/v1/projects/${projectId}/autonomy/metrics${suffix ? `?${suffix}` : ''}`,
  )
}

export function fetchProjectRollout(projectId: string): Promise<AutonomyRolloutState> {
  return get<AutonomyRolloutState>(`/api/v1/projects/${projectId}/autonomy/rollout`)
}

export function fetchProjectAutonomySamples(
  projectId: string,
  params: { status?: string | null; limit?: number } = {},
): Promise<AutonomySampleReview[]> {
  const query = new URLSearchParams()
  if (params.status) query.set('status', params.status)
  if (params.limit) query.set('limit', String(params.limit))
  const suffix = query.toString()
  return get<AutonomySampleReview[]>(
    `/api/v1/projects/${projectId}/autonomy/samples${suffix ? `?${suffix}` : ''}`,
  )
}

export function fetchProjectAutonomySample(
  projectId: string,
  sampleId: string,
): Promise<AutonomySampleReview> {
  return get<AutonomySampleReview>(
    `/api/v1/projects/${projectId}/autonomy/samples/${sampleId}`,
  )
}

export function respondAutonomySample(
  projectId: string | number,
  sampleId: string,
  action: 'confirm' | 'veto',
  rationale: string,
): Promise<{
  sample: AutonomySampleReview
  idempotent: boolean
  action: 'confirm' | 'veto'
  rollbackIncidentId?: string | null
}> {
  return post(
    `/api/v1/projects/${projectId}/autonomy/samples/${sampleId}/respond`,
    { action, rationale: rationale.trim() },
  )
}

export function fetchRolloutCohorts(): Promise<AutonomyRolloutCohort[]> {
  return get<AutonomyRolloutCohort[]>('/api/v1/autonomy/rollout/cohorts')
}

export function createRolloutCohort(
  payload: Partial<AutonomyRolloutCohort> & { name: string; stage: AutonomyRolloutStage; reason?: string },
): Promise<AutonomyRolloutCohort> {
  return post<AutonomyRolloutCohort>('/api/v1/autonomy/rollout/cohorts', payload)
}

export function updateRolloutCohort(
  cohortId: string,
  payload: Partial<AutonomyRolloutCohort> & { name: string; stage: AutonomyRolloutStage; reason?: string },
): Promise<AutonomyRolloutCohort> {
  return put<AutonomyRolloutCohort>(`/api/v1/autonomy/rollout/cohorts/${cohortId}`, payload)
}

export function deleteRolloutCohort(cohortId: string): Promise<{ id: string; removed: boolean }> {
  return del<{ id: string; removed: boolean }>(`/api/v1/autonomy/rollout/cohorts/${cohortId}`)
}

export function fetchRolloutPauses(): Promise<AutonomyRolloutPause[]> {
  return get<AutonomyRolloutPause[]>('/api/v1/autonomy/rollout/pauses')
}

export function createRolloutPause(payload: {
  scope: 'global' | 'cohort' | 'project'
  projectId?: number | null
  cohortId?: string | null
  triggerCode?: string
  reason: string
}): Promise<{ pause: AutonomyRolloutPause; created: boolean }> {
  return post<{ pause: AutonomyRolloutPause; created: boolean }>(
    '/api/v1/autonomy/rollout/pauses',
    payload,
  )
}

export function resumeRolloutPause(
  pauseId: string,
  reason?: string,
): Promise<AutonomyRolloutPause> {
  return post<AutonomyRolloutPause>(
    `/api/v1/autonomy/rollout/pauses/${pauseId}/resume`,
    { reason: reason?.trim() || undefined },
  )
}

export function evaluateAutonomyRollout(payload: {
  projectId?: number
  limit?: number
  recordPause?: boolean
} = {}): Promise<AutonomyRolloutState | Record<string, unknown>> {
  return post('/api/v1/autonomy/rollout/evaluate', payload)
}
