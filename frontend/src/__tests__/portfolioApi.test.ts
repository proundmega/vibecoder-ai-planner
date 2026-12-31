import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/client', () => ({
  get: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

import { get, put, del } from '../api/client'
import {
  deletePortfolioView,
  fetchPortfolioAttention,
  fetchPortfolioAttentionStates,
  fetchPortfolioOverview,
  fetchPortfolioViews,
  savePortfolioView,
  setPortfolioAttentionState,
} from '../api/portfolio'

const mockGet = get as ReturnType<typeof vi.fn>
const mockPut = put as ReturnType<typeof vi.fn>
const mockDel = del as ReturnType<typeof vi.fn>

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

  it('FR3 encodes the state filter on attention reads', async () => {
    const response = { items: [], page: { limit: 50, hasMore: false, nextCursor: null } }
    mockGet.mockResolvedValue(response)
    await fetchPortfolioAttention({ state: 'all', limit: 50 })
    expect(mockGet).toHaveBeenCalledWith(
      '/api/v1/portfolio/attention?state=all&limit=50'
    )
  })

  it('FR4 reads attention states and idempotently mutates presentation state', async () => {
    mockGet.mockResolvedValue({ states: [], limit: 500 })
    await fetchPortfolioAttentionStates({ projectId: 2 })
    expect(mockGet).toHaveBeenCalledWith('/api/v1/portfolio/attention/state?projectId=2')

    const result = {
      state: {
        itemId: 'approval:10',
        projectId: 1,
        itemType: 'approval',
        state: 'read',
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:05:00.000Z',
      },
    }
    mockPut.mockResolvedValue(result)
    await expect(setPortfolioAttentionState({
      itemId: 'approval:10',
      projectId: 1,
      state: 'read',
    })).resolves.toEqual(result)
    expect(mockPut).toHaveBeenCalledWith(
      '/api/v1/portfolio/attention/state',
      { itemId: 'approval:10', projectId: 1, state: 'read' },
    )
  })

  it('FR5 lists, saves and deletes per-user views through the shared client', async () => {
    mockGet.mockResolvedValue({ views: [] })
    await fetchPortfolioViews()
    expect(mockGet).toHaveBeenCalledWith('/api/v1/portfolio/views')

    mockPut.mockResolvedValue({ view: { id: 'v1', name: 'Critical' } })
    await savePortfolioView({ name: 'Critical', filters: { severity: 'critical', state: 'active' } })
    expect(mockPut).toHaveBeenCalledWith('/api/v1/portfolio/views', {
      name: 'Critical',
      filters: { severity: 'critical', state: 'active' },
    })

    mockDel.mockResolvedValue({ id: 'v1', deleted: true })
    await deletePortfolioView('v1')
    expect(mockDel).toHaveBeenCalledWith('/api/v1/portfolio/views/v1')
  })
})
