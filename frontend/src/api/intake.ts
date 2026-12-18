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
