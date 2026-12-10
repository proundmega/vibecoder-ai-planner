import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/api/client', () => ({ get: vi.fn(), post: vi.fn() }))

import { get, post } from '@/api/client'
import { fetchMergeForceLimit, fetchMergeQueue, forceMergeQueueEntry } from '@/api/mergeQueue'

const mockGet = get as ReturnType<typeof vi.fn>
const mockPost = post as ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
})

describe('mergeQueue API', () => {
  it('FG-125 FR1 builds the list URL without a query', async () => {
    mockGet.mockResolvedValue([])

    await fetchMergeQueue(7)

    expect(mockGet).toHaveBeenCalledWith('/api/v1/git/7/merge-queue')
  })

  it('FG-125 FR1 adds status and limit query parameters', async () => {
    mockGet.mockResolvedValue([])

    await fetchMergeQueue('7', { status: 'queued', limit: 5 })

    expect(mockGet).toHaveBeenCalledWith(
      '/api/v1/git/7/merge-queue?status=queued&limit=5',
    )
  })

  it('FG-126 FR1 fetches the force-limit policy', async () => {
    mockGet.mockResolvedValue({ maxRequests: 10, windowSeconds: 60 })

    await fetchMergeForceLimit(7)

    expect(mockGet).toHaveBeenCalledWith('/api/v1/git/7/merge-queue-policy')
  })

  it('FG-125 FR2 propagates a client error from the force route', async () => {
    mockPost.mockRejectedValue(new Error('Merge queue entry not found'))

    await expect(forceMergeQueueEntry(7, 'q1')).rejects.toThrow(
      'Merge queue entry not found',
    )
  })

  it('FG-125 FR2 posts to the encoded force route', async () => {
    mockPost.mockResolvedValue({ processed: true })

    await forceMergeQueueEntry(7, 'queue id/1')

    expect(mockPost).toHaveBeenCalledWith(
      '/api/v1/git/7/merge-queue/queue%20id%2F1/force',
    )
  })
})
