import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/client', () => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}))

import { get, patch, post } from '../api/client'
import {
  approveIntakeProposal,
  fetchIntakeProposal,
  generateIntakeProposal,
  listIntakeProposals,
  rejectIntakeProposal,
  updateIntakeDraft,
} from '../api/intake'

const mockGet = get as ReturnType<typeof vi.fn>
const mockPost = post as ReturnType<typeof vi.fn>
const mockPatch = patch as ReturnType<typeof vi.fn>

const PROPOSAL_ID = '11111111-1111-4111-8111-000000000001'

describe('project intake API client fg-154', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('FR1 posts bounded idea/constraints and reads proposals', async () => {
    const proposal = { id: PROPOSAL_ID, status: 'draft', revision: 1 }
    mockPost.mockResolvedValue(proposal)
    mockGet.mockResolvedValue([proposal])
    mockPost.mockResolvedValueOnce(proposal)

    await expect(generateIntakeProposal('5', {
      idea: 'Build an intake flow',
      constraints: { maxItems: 5, defaultTemplate: 'technical', budgetCapUsd: 2 },
    })).resolves.toEqual(proposal)
    expect(mockPost).toHaveBeenCalledWith('/api/v1/projects/5/intake/proposals', {
      idea: 'Build an intake flow',
      constraints: { maxItems: 5, defaultTemplate: 'technical', budgetCapUsd: 2 },
    })

    await expect(listIntakeProposals(5, 10)).resolves.toEqual([proposal])
    expect(mockGet).toHaveBeenCalledWith('/api/v1/projects/5/intake/proposals?limit=10')

    mockGet.mockResolvedValue(proposal)
    await expect(fetchIntakeProposal('5', PROPOSAL_ID)).resolves.toEqual(proposal)
    expect(mockGet).toHaveBeenLastCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}`
    )
  })

  it('FR3 patches drafts and approves/rejects with expected revision', async () => {
    const proposal = { id: PROPOSAL_ID, status: 'draft', revision: 2 }
    mockPatch.mockResolvedValue(proposal)
    mockPost.mockResolvedValue({ ...proposal, status: 'approved' })

    const items = [{
      title: 'Build API',
      description: 'Implement endpoints',
      acceptanceCriteria: ['Returns 200'],
      priority: 'high',
      estimate: 3,
      risk: 'medium',
      rationale: 'Core work',
      dependsOn: [],
      template: 'simple',
    }]
    await expect(updateIntakeDraft('5', PROPOSAL_ID, {
      expectedRevision: 1,
      items,
      constraints: { maxItems: 3 },
    })).resolves.toEqual(proposal)
    expect(mockPatch).toHaveBeenCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}`,
      { expectedRevision: 1, items, constraints: { maxItems: 3 } }
    )

    await approveIntakeProposal('5', PROPOSAL_ID, 2)
    expect(mockPost).toHaveBeenCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}/approve`,
      { expectedRevision: 2 }
    )

    await rejectIntakeProposal('5', PROPOSAL_ID, 2, 'Not right')
    expect(mockPost).toHaveBeenLastCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}/reject`,
      { expectedRevision: 2, reason: 'Not right' }
    )
  })
})
