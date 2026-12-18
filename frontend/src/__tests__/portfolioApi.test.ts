import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/client', () => ({
  get: vi.fn(),
}))

import { get } from '../api/client'
import { fetchPortfolioAttention, fetchPortfolioOverview } from '../api/portfolio'

const mockGet = get as ReturnType<typeof vi.fn>

describe('portfolio API client fg-153', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('FR1 requests overview with limit/cursor query parameters', async () => {
    const response = { projects: [], page: { limit: 10, hasMore: false, nextCursor: null } }
    mockGet.mockResolvedValue(response)

    await expect(
      fetchPortfolioOverview({ limit: 10, cursor: 'offset:0' })
    ).resolves.toEqual(response)
    expect(mockGet).toHaveBeenCalledWith(
      '/api/v1/portfolio/overview?limit=10&cursor=offset%3A0'
    )

    await fetchPortfolioOverview()
    expect(mockGet).toHaveBeenLastCalledWith('/api/v1/portfolio/overview')
  })

  it('FR2/NFR1 encodes attention filters and omits empty values', async () => {
    const response = { items: [], page: { limit: 5, hasMore: false, nextCursor: null } }
    mockGet.mockResolvedValue(response)

    await expect(fetchPortfolioAttention({
      projectId: 1,
      type: 'approval_pending',
      severity: 'high',
      limit: 5,
      cursor: 'offset:1',
    })).resolves.toEqual(response)
    expect(mockGet).toHaveBeenCalledWith(
      '/api/v1/portfolio/attention?projectId=1&type=approval_pending&severity=high&limit=5&cursor=offset%3A1'
    )

    await fetchPortfolioAttention({ projectId: '', type: null, severity: undefined })
    expect(mockGet).toHaveBeenLastCalledWith('/api/v1/portfolio/attention')
  })
})
