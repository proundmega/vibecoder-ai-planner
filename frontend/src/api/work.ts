import { get, post } from './client'

/**
 * fg-173: bounded read/approve wrappers over the fg-40 work orchestration
 * routes. Backend rows are snake_case and handoff payloads are validated JSON;
 * this module maps only allowlisted display fields to camelCase so unexpected
 * keys, prompts, raw args or secrets never reach UI state.
 */

export type WorkPlanStatus =
  | 'pending_approval'
  | 'approved'
  | 'running'
  | 'integrating'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'rejected'

export type WorkTaskStatus =
  | 'pending'
  | 'ready'
  | 'blocked'
  | 'claiming'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'dead_letter'

export interface WorkIntegrationCheck {
  name: string
  status: string
}

export interface WorkIntegrationEvidence {
  headSha: string | null
  branch: string | null
  prUrl: string | null
  diffPaths: string[]
  verification: {
    passed: boolean
    checks: WorkIntegrationCheck[]
  }
  integratedAt: string | null
  actorType: string | null
  reviewRequestError: string | null
}

export interface WorkPlan {
  id: string
  projectId: string
  ticketId: string
  version: number
  status: string
  checksum: string
  baseBranch: string | null
  integrationBranch: string | null
  rejectionReason: string | null
  errorCode: string | null
  errorMessage: string | null
  approvedBy: string | null
  approvedAt: string | null
  rejectedBy: string | null
  rejectedAt: string | null
  createdBy: string | null
  createdAt: string | null
  updatedAt: string | null
  integration: WorkIntegrationEvidence | null
}

export interface WorkTask {
  id: string
  planId: string
  projectId: string
  ticketId: string
  taskKey: string
  position: number
  priority: number
  role: string
  runtimeRole: string
  title: string
  dependsOn: string[]
  writeScope: string[]
  baseBranch: string | null
  baseSha: string | null
  branch: string
  acceptanceCheckNames: string[]
  status: string
  attempts: number
  maxRetries: number
  errorCode: string | null
  startedAt: string | null
  finishedAt: string | null
  updatedAt: string | null
}

export interface WorkSummary {
  total: number
  completed: number
  failed: number
  running: number
  pending: number
  cancelled: number
}

export interface WorkApprovalHit {
  path: string | null
  category: string | null
}

export interface WorkPendingApproval {
  scopeType: string
  headSha: string | null
  hits: WorkApprovalHit[]
}

export interface TicketWorkStatus {
  enabled: boolean
  plan: WorkPlan | null
  tasks: WorkTask[]
  summary: WorkSummary
  pendingApproval: WorkPendingApproval | null
}

export interface ProjectWorkStatus {
  enabled: boolean
  plan: WorkPlan | null
  tasks: WorkTask[]
  summary: WorkSummary
  pendingApproval: WorkPendingApproval | null
}

export interface WorkHandoffCheck {
  name: string
  status: string
  exitCode: number | null
  durationMs: number | null
}

export interface WorkHandoffFinding {
  severity: string
  message: string
  path: string | null
  line: number | null
}

export interface WorkHandoff {
  id: string | null
  taskId: string | null
  attempt: number
  schemaVersion: number
  role: string
  status: string
  branch: string
  headSha: string
  diffSummary: {
    filesChanged: number
    additions: number
    deletions: number
    paths: string[]
  }
  verification: {
    passed: boolean
    checks: WorkHandoffCheck[]
  }
  findings: WorkHandoffFinding[]
  decisions: string[]
  residualRisks: string[]
  openQuestions: string[]
  createdAt: string | null
}

export interface WorkApproval {
  id: string
  projectId: string
  ticketId: string
  planId: string | null
  taskId: string | null
  planVersion: number | null
  attempt: number | null
  headSha: string | null
  scopeType: string
  decision: string
  actorId: string
  reason: string | null
  checksum: string
  createdAt: string | null
}

export interface WorkTaskApprovalInput {
  decision: 'approve' | 'reject'
  scopeType?: 'task'
  headSha?: string | null
  attempt?: number | null
  reason: string
}

export interface WorkIntegrationApprovalInput {
  decision: 'approve' | 'reject'
  headSha: string
  planId?: string | null
  reason: string
}

type Raw = Record<string, unknown>

function asObject(value: unknown): Raw | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Raw
  }
  return null
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function textOr(value: unknown, fallback = ''): string {
  return text(value) ?? fallback
}

function intOr(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function nullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function nullableText(value: unknown): string | null {
  return text(value)
}

function listOfText(value: unknown, max = 100): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (out.length >= max) break
    if (typeof item === 'string') out.push(item)
    else if (typeof item === 'number' && Number.isFinite(item)) out.push(String(item))
  }
  return out
}

function mapSummary(value: unknown): WorkSummary {
  const raw = asObject(value) || {}
  return {
    total: intOr(raw.total, 0),
    completed: intOr(raw.completed, 0),
    failed: intOr(raw.failed, 0),
    running: intOr(raw.running, 0),
    pending: intOr(raw.pending, 0),
    cancelled: intOr(raw.cancelled, 0),
  }
}

function mapChecks(value: unknown, max = 50): WorkIntegrationCheck[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, max).map((entry) => {
    const item = asObject(entry) || {}
    return { name: textOr(item.name), status: textOr(item.status) }
  }).filter((item) => item.name.length > 0)
}

function mapIntegration(graphValue: unknown): WorkIntegrationEvidence | null {
  const graph = asObject(parseMaybeJson(graphValue))
  const integration = asObject(graph?.integration)
  if (!integration) return null
  const verification = asObject(integration.verification) || {}
  return {
    headSha: nullableText(integration.headSha),
    branch: nullableText(integration.branch),
    prUrl: nullableText(integration.prUrl),
    diffPaths: listOfText(integration.diffPaths, 200),
    verification: {
      passed: verification.passed === true,
      checks: mapChecks(verification.checks),
    },
    integratedAt: nullableText(integration.integratedAt),
    actorType: nullableText(integration.actorType),
    reviewRequestError: nullableText(integration.reviewRequestError),
  }
}

function mapPlan(value: unknown): WorkPlan | null {
  const raw = asObject(value)
  if (!raw) return null
  const graph = asObject(parseMaybeJson(raw.graph)) || {}
  return {
    id: textOr(raw.id),
    projectId: textOr(raw.project_id),
    ticketId: textOr(raw.ticket_id),
    version: intOr(raw.version, 0),
    status: textOr(raw.status),
    checksum: textOr(raw.checksum),
    baseBranch: nullableText(raw.base_branch) ?? nullableText(graph.baseBranch),
    integrationBranch: nullableText(raw.integration_branch) ?? nullableText(graph.integrationBranch),
    rejectionReason: nullableText(raw.rejection_reason),
    errorCode: nullableText(raw.error_code),
    errorMessage: nullableText(raw.error_message),
    approvedBy: nullableText(raw.approved_by),
    approvedAt: nullableText(raw.approved_at),
    rejectedBy: nullableText(raw.rejected_by),
    rejectedAt: nullableText(raw.rejected_at),
    createdBy: nullableText(raw.created_by),
    createdAt: nullableText(raw.created_at),
    updatedAt: nullableText(raw.updated_at),
    integration: mapIntegration(graph),
  }
}

function mapTask(value: unknown): WorkTask | null {
  const raw = asObject(value)
  if (!raw) return null
  const checks: string[] = []
  if (Array.isArray(raw.acceptance_checks)) {
    for (const entry of raw.acceptance_checks.slice(0, 20)) {
      if (typeof entry === 'string') {
        if (entry.trim()) checks.push(entry.trim())
      } else {
        const item = asObject(entry)
        const name = textOr(item?.name).trim()
        if (name) checks.push(name)
      }
    }
  }
  return {
    id: textOr(raw.id),
    planId: textOr(raw.plan_id),
    projectId: textOr(raw.project_id),
    ticketId: textOr(raw.ticket_id),
    taskKey: textOr(raw.task_key),
    position: intOr(raw.position, 0),
    priority: intOr(raw.priority, 0),
    role: textOr(raw.role),
    runtimeRole: textOr(raw.runtime_role),
    title: textOr(raw.title),
    dependsOn: listOfText(parseMaybeJson(raw.depends_on), 64),
    writeScope: listOfText(parseMaybeJson(raw.write_scope), 64),
    baseBranch: nullableText(raw.base_branch),
    baseSha: nullableText(raw.base_sha),
    branch: textOr(raw.branch),
    acceptanceCheckNames: checks,
    status: textOr(raw.status),
    attempts: intOr(raw.attempts, 0),
    maxRetries: intOr(raw.max_retries, 0),
    errorCode: nullableText(raw.error_code),
    startedAt: nullableText(raw.started_at),
    finishedAt: nullableText(raw.finished_at),
    updatedAt: nullableText(raw.updated_at),
  }
}

function mapPendingApproval(value: unknown): WorkPendingApproval | null {
  const raw = asObject(value)
  if (!raw) return null
  const hits = Array.isArray(raw.hits)
    ? raw.hits.slice(0, 50).map((entry) => {
      const hit = asObject(entry) || {}
      return { path: nullableText(hit.path), category: nullableText(hit.category) }
    })
    : []
  return {
    scopeType: textOr(raw.scopeType),
    headSha: nullableText(raw.headSha),
    hits,
  }
}

export function mapWorkStatus(value: unknown): TicketWorkStatus {
  const raw = asObject(value) || {}
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.slice(0, 64).map(mapTask).filter((task): task is WorkTask => task !== null)
    : []
  return {
    enabled: raw.enabled === true,
    plan: mapPlan(raw.plan),
    tasks,
    summary: mapSummary(raw.summary),
    pendingApproval: mapPendingApproval(raw.pendingApproval),
  }
}

function mapHandoff(value: unknown): WorkHandoff | null {
  const row = asObject(value)
  if (!row) return null
  const payload = asObject(parseMaybeJson(row.payload)) || {}
  const diff = asObject(payload.diffSummary) || {}
  const paths = listOfText(diff.paths, 200)
  if (paths.length === 0 && Array.isArray(diff.files)) {
    for (const entry of diff.files.slice(0, 200)) {
      const file = asObject(entry)
      const path = text(file?.path)
      if (path && !paths.includes(path)) paths.push(path)
    }
  }
  const verification = asObject(payload.verification) || {}
  const checks: WorkHandoffCheck[] = Array.isArray(verification.checks)
    ? verification.checks.slice(0, 50).map((entry) => {
      const item = asObject(entry) || {}
      return {
        name: textOr(item.name),
        status: textOr(item.status),
        exitCode: nullableInt(item.exitCode),
        durationMs: nullableInt(item.durationMs),
      }
    }).filter((item) => item.name.length > 0)
    : []
  const findings: WorkHandoffFinding[] = Array.isArray(payload.findings)
    ? payload.findings.slice(0, 50).map((entry) => {
      const item = asObject(entry) || {}
      return {
        severity: textOr(item.severity),
        message: textOr(item.message),
        path: nullableText(item.path),
        line: nullableInt(item.line),
      }
    }).filter((item) => item.message.length > 0)
    : []
  return {
    id: nullableText(row.id),
    taskId: nullableText(payload.taskId) ?? nullableText(row.task_id),
    attempt: intOr(payload.attempt ?? row.attempt, 0),
    schemaVersion: intOr(payload.schemaVersion ?? row.schema_version, 0),
    role: textOr(payload.role),
    status: textOr(payload.status),
    branch: textOr(payload.branch),
    headSha: textOr(payload.headSha),
    diffSummary: {
      filesChanged: intOr(diff.filesChanged, Array.isArray(diff.files) ? diff.files.length : 0),
      additions: intOr(diff.additions, 0),
      deletions: intOr(diff.deletions, 0),
      paths,
    },
    verification: {
      passed: verification.passed === true,
      checks,
    },
    findings,
    decisions: listOfText(payload.decisions, 30),
    residualRisks: listOfText(payload.residualRisks, 30),
    openQuestions: listOfText(payload.openQuestions, 30),
    createdAt: nullableText(row.created_at),
  }
}

function mapApproval(value: unknown): WorkApproval | null {
  const raw = asObject(value)
  if (!raw) return null
  return {
    id: textOr(raw.id),
    projectId: textOr(raw.project_id),
    ticketId: textOr(raw.ticket_id),
    planId: nullableText(raw.plan_id),
    taskId: nullableText(raw.task_id),
    planVersion: nullableInt(raw.plan_version),
    attempt: nullableInt(raw.attempt),
    headSha: nullableText(raw.head_sha),
    scopeType: textOr(raw.scope_type),
    decision: textOr(raw.decision),
    actorId: textOr(raw.actor_id),
    reason: nullableText(raw.reason),
    checksum: textOr(raw.checksum),
    createdAt: nullableText(raw.created_at),
  }
}

function encodeId(value: string | number): string {
  return encodeURIComponent(String(value))
}

export function fetchTicketWorkStatus(ticketId: string | number): Promise<TicketWorkStatus> {
  return get<unknown>(`/api/v1/tickets/${encodeId(ticketId)}/work/status`)
    .then(mapWorkStatus)
}

export function fetchTicketWorkPlans(ticketId: string | number): Promise<WorkPlan[]> {
  return get<unknown[]>(`/api/v1/tickets/${encodeId(ticketId)}/work/plans`)
    .then((rows) => (Array.isArray(rows) ? rows : [])
      .map(mapPlan)
      .filter((plan): plan is WorkPlan => plan !== null))
}

export function fetchTicketWorkPlanDetail(
  ticketId: string | number,
  planId: string,
): Promise<{ plan: WorkPlan | null; tasks: WorkTask[] }> {
  return get<unknown>(
    `/api/v1/tickets/${encodeId(ticketId)}/work/plans/${encodeId(planId)}`,
  ).then((value) => {
    const raw = asObject(value) || {}
    const tasks = Array.isArray(raw.tasks)
      ? raw.tasks.slice(0, 64).map(mapTask).filter((task): task is WorkTask => task !== null)
      : []
    return { plan: mapPlan(raw.plan), tasks }
  })
}

export function fetchTicketWorkHandoffs(ticketId: string | number): Promise<WorkHandoff[]> {
  return get<unknown[]>(`/api/v1/tickets/${encodeId(ticketId)}/work/handoffs`)
    .then((rows) => (Array.isArray(rows) ? rows : [])
      .map(mapHandoff)
      .filter((row): row is WorkHandoff => row !== null))
}

export function fetchTicketWorkApprovals(
  ticketId: string | number,
  query: { limit?: number; taskId?: string } = {},
): Promise<WorkApproval[]> {
  const params = new URLSearchParams()
  if (query.limit != null) params.set('limit', String(query.limit))
  if (query.taskId) params.set('taskId', query.taskId)
  const suffix = params.toString()
  return get<unknown[]>(
    `/api/v1/tickets/${encodeId(ticketId)}/work/approvals${suffix ? `?${suffix}` : ''}`,
  ).then((rows) => (Array.isArray(rows) ? rows : [])
    .map(mapApproval)
    .filter((row): row is WorkApproval => row !== null))
}

export function approveWorkPlan(
  ticketId: string | number,
  planId: string,
): Promise<unknown> {
  return post<unknown>(
    `/api/v1/tickets/${encodeId(ticketId)}/work/plans/${encodeId(planId)}/approve`,
    {},
  )
}

export function rejectWorkPlan(
  ticketId: string | number,
  planId: string,
  reason: string,
): Promise<unknown> {
  return post<unknown>(
    `/api/v1/tickets/${encodeId(ticketId)}/work/plans/${encodeId(planId)}/reject`,
    { reason },
  )
}

export function submitWorkTaskApproval(
  ticketId: string | number,
  taskId: string,
  input: WorkTaskApprovalInput,
): Promise<unknown> {
  const body: Record<string, unknown> = {
    decision: input.decision,
    scopeType: input.scopeType || 'task',
    reason: input.reason,
  }
  if (input.headSha) body.headSha = input.headSha
  if (input.attempt != null) body.attempt = input.attempt
  return post<unknown>(
    `/api/v1/tickets/${encodeId(ticketId)}/work/tasks/${encodeId(taskId)}/approvals`,
    body,
  )
}

export function submitWorkIntegrationApproval(
  ticketId: string | number,
  input: WorkIntegrationApprovalInput,
): Promise<unknown> {
  const body: Record<string, unknown> = {
    decision: input.decision,
    headSha: input.headSha,
    reason: input.reason,
  }
  if (input.planId) body.planId = input.planId
  return post<unknown>(
    `/api/v1/tickets/${encodeId(ticketId)}/work/integration/approvals`,
    body,
  )
}

export function fetchProjectWorkStatus(projectId: string | number): Promise<ProjectWorkStatus> {
  return get<unknown>(`/api/v1/projects/${encodeId(projectId)}/work/status`)
    .then(mapWorkStatus)
}

export function fetchProjectWorkPlans(
  projectId: string | number,
  query: { status?: string; limit?: number } = {},
): Promise<WorkPlan[]> {
  const params = new URLSearchParams()
  if (query.status) params.set('status', query.status)
  if (query.limit != null) params.set('limit', String(query.limit))
  const suffix = params.toString()
  return get<unknown[]>(
    `/api/v1/projects/${encodeId(projectId)}/work/plans${suffix ? `?${suffix}` : ''}`,
  ).then((rows) => (Array.isArray(rows) ? rows : [])
    .map(mapPlan)
    .filter((plan): plan is WorkPlan => plan !== null))
}
