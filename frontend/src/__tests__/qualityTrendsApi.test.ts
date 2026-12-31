import { describe, it, expect, vi, beforeEach } from 'vitest'

const client = vi.hoisted(() => ({
  get: vi.fn(),
}))

vi.mock('@/api/client', () => client)

import { fetchQualityTrends, fetchEvalRunReport } from '@/api/qualityTrends'

describe('qualityTrends API client (fg-171)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    client.get.mockResolvedValue({ projectId: 5 })
  })

  it('builds a bounded project-scoped trend request with optional filters', async () => {
    await fetchQualityTrends('5', {
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-30T00:00:00.000Z',
      days: 14,
      limit: 25,
      profileId: '44444444-4444-4444-8444-444444444444',
    })
    expect(client.get).toHaveBeenCalledWith(
      '/api/v1/projects/5/quality/trends'
      + '?from=2026-12-01T00%3A00%3A00.000Z'
      + '&to=2026-12-30T00%3A00%3A00.000Z'
      + '&days=14&limit=25'
      + '&profileId=44444444-4444-4444-8444-444444444444',
    )
  })

  it('uses the existing eval run report endpoint for report detail', async () => {
    await fetchEvalRunReport(5, '11111111-1111-4111-8111-111111111111')
    expect(client.get).toHaveBeenCalledWith(
      '/api/v1/projects/5/eval/runs/11111111-1111-4111-8111-111111111111',
    )
  })
})
