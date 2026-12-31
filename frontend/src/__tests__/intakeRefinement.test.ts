import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/client', () => ({
  get: vi.fn(),
  post: vi.fn(),
}))

import { get, post } from '../api/client'
import {
  applyIntakeRefinement,
  discardIntakeRefinement,
  listIntakeRefinements,
  refineIntakeProposal,
} from '../api/intake'

const mockGet = get as ReturnType<typeof vi.fn>
const mockPost = post as ReturnType<typeof vi.fn>
const PROPOSAL_ID = '11111111-1111-4111-8111-000000000001'
const REFINEMENT_ID = '22222222-2222-4222-8222-000000000001'

describe('intake refinement API client fg-182 (FR6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('FR1 posts bounded feedback with expected revision and reads reinforcement history', async () => {
    const refinement = { id: REFINEMENT_ID, status: 'proposed', turn: 1 }
    mockPost.mockResolvedValue(refinement)
    mockGet.mockResolvedValue([refinement])

    await expect(refineIntakeProposal('5', PROPOSAL_ID, 2, 'Split the auth task'))
      .resolves.toEqual(refinement)
    expect(mockPost).toHaveBeenCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}/refine`,
      { expectedRevision: 2, feedback: 'Split the auth task' },
    )

    await expect(listIntakeRefinements(5, PROPOSAL_ID, 10)).resolves.toEqual([refinement])
    expect(mockGet).toHaveBeenCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}/refinements?limit=10`,
    )
  })

  it('FR4 applies and discards refinements explicitly', async () => {
    const applied = {
      proposal: { id: PROPOSAL_ID, revision: 3 },
      refinement: { id: REFINEMENT_ID, status: 'applied' },
    }
    mockPost.mockResolvedValueOnce(applied)
    await expect(applyIntakeRefinement('5', PROPOSAL_ID, REFINEMENT_ID, 2)).resolves.toEqual(applied)
    expect(mockPost).toHaveBeenCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}/refinements/${REFINEMENT_ID}/apply`,
      { expectedRevision: 2 },
    )

    mockPost.mockResolvedValueOnce({ id: REFINEMENT_ID, status: 'discarded' })
    await expect(discardIntakeRefinement('5', PROPOSAL_ID, REFINEMENT_ID))
      .resolves.toEqual({ id: REFINEMENT_ID, status: 'discarded' })
    expect(mockPost).toHaveBeenLastCalledWith(
      `/api/v1/projects/5/intake/proposals/${PROPOSAL_ID}/refinements/${REFINEMENT_ID}/discard`,
      {},
    )
  })
})
