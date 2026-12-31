import { get, post } from './client'

export type PlanningDraftStatus = 'draft' | 'applied' | 'discarded'

export interface PlanningDraftDiff {
  changed?: boolean
  added?: number
  removed?: number
  baseLines?: number
  newLines?: number
  preview?: string
}

export interface PlanningDraftMetadata {
  schemaVersion?: number
  promptHash?: string
  fileKey?: string
  templateName?: string
  requiredSections?: string[]
  maxContentChars?: number
  attempts?: number
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  durationMs?: number
  budgetCapUsd?: number | null
}

export interface PlanningDraft {
  id: string
  ticketId: number | null
  projectId: number | null
  fileKey: string
  templateName: string | null
  status: PlanningDraftStatus
  content: string
  diff: PlanningDraftDiff
  baseVersion: number | null
  baseContentHash: string | null
  provider: string | null
  model: string | null
  metadata: PlanningDraftMetadata
  createdBy: number | null
  createdAt: string | null
  appliedBy: number | null
  appliedAt: string | null
  appliedFileVersion: number | null
  discardedAt: string | null
}

export interface GeneratePlanningDraftPayload {
  fileKey: string
  templateName?: string
  guidance?: string
}

export interface AppliedPlanningFile {
  key: string
  content: string
  version: number
}

export interface ApplyPlanningDraftResult {
  draft: PlanningDraft
  file: AppliedPlanningFile
}

export function generatePlanningDraft(
  ticketId: string | number,
  payload: GeneratePlanningDraftPayload,
): Promise<PlanningDraft> {
  return post<PlanningDraft>(`/api/v1/tickets/${ticketId}/planning/drafts`, payload)
}

export function fetchPlanningDraft(
  ticketId: string | number,
  draftId: string,
): Promise<PlanningDraft> {
  return get<PlanningDraft>(`/api/v1/tickets/${ticketId}/planning/drafts/${draftId}`)
}

export function applyPlanningDraft(
  ticketId: string | number,
  draftId: string,
  expectedVersion: number,
): Promise<ApplyPlanningDraftResult> {
  return post<ApplyPlanningDraftResult>(
    `/api/v1/tickets/${ticketId}/planning/drafts/${draftId}/apply`,
    { expectedVersion },
  )
}

export function discardPlanningDraft(
  ticketId: string | number,
  draftId: string,
): Promise<PlanningDraft> {
  return post<PlanningDraft>(
    `/api/v1/tickets/${ticketId}/planning/drafts/${draftId}/discard`,
    {},
  )
}
