import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/client', () => ({
  get: vi.fn(),
  post: vi.fn(),
}))

import { get, post } from '../api/client'
import {
  applyPlanningDraft,
  discardPlanningDraft,
  fetchPlanningDraft,
  generatePlanningDraft,
} from '../api/planningDraft'

const mockGet = get as ReturnType<typeof vi.fn>
const mockPost = post as ReturnType<typeof vi.fn>
const DRAFT_ID = '33333333-3333-4333-8333-000000000001'

describe('planning draft API client fg-182 (FR6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('FR1 generates and fetches bounded planning drafts', async () => {
    const draft = { id: DRAFT_ID, status: 'draft', fileKey: '01_ARCHITECT_REQUIREMENT.md' }
    mockPost.mockResolvedValue(draft)
    mockGet.mockResolvedValue(draft)

    await expect(generatePlanningDraft('11', {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      guidance: 'Focus on failure modes',
    })).resolves.toEqual(draft)
    expect(mockPost).toHaveBeenCalledWith('/api/v1/tickets/11/planning/drafts', {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      guidance: 'Focus on failure modes',
    })

    await expect(fetchPlanningDraft('11', DRAFT_ID)).resolves.toEqual(draft)
    expect(mockGet).toHaveBeenCalledWith('/api/v1/tickets/11/planning/drafts/' + DRAFT_ID)
  })

  it('FR3 applies and discards drafts only with explicit calls', async () => {
    const applied = {
      draft: { id: DRAFT_ID, status: 'applied' },
      file: { key: '01_ARCHITECT_REQUIREMENT.md', content: '# Draft', version: 2 },
    }
    mockPost.mockResolvedValueOnce(applied)
    await expect(applyPlanningDraft('11', DRAFT_ID, 1)).resolves.toEqual(applied)
    expect(mockPost).toHaveBeenCalledWith(
      `/api/v1/tickets/11/planning/drafts/${DRAFT_ID}/apply`,
      { expectedVersion: 1 },
    )

    mockPost.mockResolvedValueOnce({ id: DRAFT_ID, status: 'discarded' })
    await expect(discardPlanningDraft('11', DRAFT_ID))
      .resolves.toEqual({ id: DRAFT_ID, status: 'discarded' })
    expect(mockPost).toHaveBeenLastCalledWith(
      `/api/v1/tickets/11/planning/drafts/${DRAFT_ID}/discard`,
      {},
    )
  })
})
