import { describe, it, expect, vi, beforeEach } from 'vitest'

const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

vi.mock('@/api/client', () => client)

import { fetchProjectAutonomyMetrics } from '@/api/autonomy'

describe('fetchProjectAutonomyMetrics query parameters (fg-164 FR1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    client.get.mockResolvedValue({})
  })

  it('FR1 encodes date, tier, template and model filters into the metrics query', async () => {
    await fetchProjectAutonomyMetrics('7', {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T23:59:59.999Z',
      tier: 'low',
      template: 'standard',
      model: 'claude',
    })

    expect(client.get).toHaveBeenCalledWith(
      '/api/v1/projects/7/autonomy/metrics'
        + '?from=2026-11-01T00%3A00%3A00.000Z'
        + '&to=2026-11-30T23%3A59%3A59.999Z'
        + '&tier=low&template=standard&model=claude',
    )
  })

  it('FR1 omits the query string when no filters are supplied', async () => {
    await fetchProjectAutonomyMetrics('7')
    expect(client.get).toHaveBeenCalledWith('/api/v1/projects/7/autonomy/metrics')
  })
})
