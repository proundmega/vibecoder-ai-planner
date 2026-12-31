import { get, patch, post } from './client'

export type IntakeProposalStatus = 'generating' | 'draft' | 'failed' | 'approved' | 'rejected'

export interface IntakeConstraints {
  maxItems?: number
  defaultTemplate?: string
  baseBranch?: string
  budgetCapUsd?: number
  modelId?: number
  credentialId?: number
}

export interface IntakeItem {
  title: string
  description: string
  acceptanceCriteria: string[]
  priority: string
  estimate: number
  risk: string
  rationale: string
  dependsOn: number[]
  template?: string
}

export interface IntakeGenerationMetadata {
  schemaVersion?: number
  promptHash?: string
  maxItems?: number
  defaultTemplate?: string
  attempts?: number
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  durationMs?: number
  budgetCapUsd?: number | null
  failureCode?: string
  failureMessage?: string
}

export interface IntakeCreatedTicket {
  index: number
  ticketId: number | string
  title: string | null
  template: string | null
}

export interface IntakeProposal {
  id: string
  projectId: number
  createdBy: number | null
  createdByName?: string | null
  idea: string
  constraints: IntakeConstraints
  status: IntakeProposalStatus
  revision: number
  provider: string | null
  model: string | null
  items: IntakeItem[]
  generationMetadata: IntakeGenerationMetadata
  createdTicketIds: Array<number | string>
  createdTickets: IntakeCreatedTicket[]
  approvedBy?: number | null
  approvedAt?: string | null
  rejectedBy?: number | null
  rejectedAt?: string | null
  rejectionReason?: string | null
  createdAt?: string | null
  updatedAt?: string | null
}

export interface GenerateIntakeProposalPayload {
  idea: string
  constraints?: IntakeConstraints
}

export interface UpdateIntakeDraftPayload {
  expectedRevision: number
  items?: IntakeItem[]
  constraints?: IntakeConstraints
}

export function generateIntakeProposal(
  projectId: string | number,
  payload: GenerateIntakeProposalPayload,
): Promise<IntakeProposal> {
  return post<IntakeProposal>(`/api/v1/projects/${projectId}/intake/proposals`, payload)
}

export function listIntakeProposals(
  projectId: string | number,
  limit = 20,
): Promise<IntakeProposal[]> {
  return get<IntakeProposal[]>(
    `/api/v1/projects/${projectId}/intake/proposals?limit=${limit}`,
  )
}

export function fetchIntakeProposal(
  projectId: string | number,
  proposalId: string,
): Promise<IntakeProposal> {
  return get<IntakeProposal>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}`,
  )
}

export function updateIntakeDraft(
  projectId: string | number,
  proposalId: string,
  payload: UpdateIntakeDraftPayload,
): Promise<IntakeProposal> {
  return patch<IntakeProposal>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}`,
    payload,
  )
}

export function approveIntakeProposal(
  projectId: string | number,
  proposalId: string,
  expectedRevision: number,
): Promise<IntakeProposal> {
  return post<IntakeProposal>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}/approve`,
    { expectedRevision },
  )
}

export function rejectIntakeProposal(
  projectId: string | number,
  proposalId: string,
  expectedRevision: number,
  reason: string,
): Promise<IntakeProposal> {
  return post<IntakeProposal>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}/reject`,
    { expectedRevision, reason },
  )
}

export type IntakeRefinementStatus =
  | 'generating'
  | 'proposed'
  | 'applied'
  | 'discarded'
  | 'failed'

export interface IntakeCritiqueIssue {
  severity: 'info' | 'warning' | 'blocking'
  title: string
  detail: string
  itemIndex?: number
}

export interface IntakeCritique {
  summary?: string
  issues?: IntakeCritiqueIssue[]
}

export interface IntakeRefinementDiffChange {
  type: 'added' | 'removed' | 'modified'
  index: number
  title?: string
  previousTitle?: string
  fields?: string[]
}

export interface IntakeRefinementDiff {
  summary?: {
    baseCount?: number
    proposedCount?: number
    added?: number
    removed?: number
    modified?: number
  }
  changes?: IntakeRefinementDiffChange[]
}

export interface IntakeRefinementMetadata {
  schemaVersion?: number
  promptHash?: string
  turn?: number
  maxTurns?: number
  baseRevision?: number
  attempts?: number
  tokensIn?: number
  tokensOut?: number
  costUsd?: number
  durationMs?: number
  budgetCapUsd?: number | null
  itemCount?: number
  changedCount?: number
  failureCode?: string
  failureMessage?: string
}

export interface IntakeRefinement {
  id: string
  proposalId: string
  projectId: number | null
  turn: number
  baseRevision: number
  feedback: string
  status: IntakeRefinementStatus
  summary: string | null
  critique: IntakeCritique
  proposedItems: IntakeItem[]
  diff: IntakeRefinementDiff
  metadata: IntakeRefinementMetadata
  provider: string | null
  model: string | null
  failureCode: string | null
  failureMessage: string | null
  createdBy: number | null
  createdAt: string | null
  appliedBy: number | null
  appliedAt: string | null
  appliedRevision: number | null
  discardedBy: number | null
  discardedAt: string | null
}

export interface ApplyIntakeRefinementResult {
  proposal: IntakeProposal
  refinement: IntakeRefinement
}

export function refineIntakeProposal(
  projectId: string | number,
  proposalId: string,
  expectedRevision: number,
  feedback: string,
): Promise<IntakeRefinement> {
  return post<IntakeRefinement>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}/refine`,
    { expectedRevision, feedback },
  )
}

export function listIntakeRefinements(
  projectId: string | number,
  proposalId: string,
  limit = 20,
): Promise<IntakeRefinement[]> {
  return get<IntakeRefinement[]>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}/refinements?limit=${limit}`,
  )
}

export function applyIntakeRefinement(
  projectId: string | number,
  proposalId: string,
  refinementId: string,
  expectedRevision: number,
): Promise<ApplyIntakeRefinementResult> {
  return post<ApplyIntakeRefinementResult>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}/refinements/${refinementId}/apply`,
    { expectedRevision },
  )
}

export function discardIntakeRefinement(
  projectId: string | number,
  proposalId: string,
  refinementId: string,
): Promise<IntakeRefinement> {
  return post<IntakeRefinement>(
    `/api/v1/projects/${projectId}/intake/proposals/${proposalId}/refinements/${refinementId}/discard`,
    {},
  )
}
