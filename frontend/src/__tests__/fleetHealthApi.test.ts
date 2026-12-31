import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/api/client', () => ({
  get: vi.fn(),
}))

import * as client from '@/api/client'
import { getFleetHealth } from '@/api/fleetHealth'

describe('fleet health API client (fg-179 FR2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('loads fleet health without filters', async () => {
    ;(client.get as ReturnType<typeof vi.fn>).mockResolvedValue({ summary: { status: 'healthy' } })
    await getFleetHealth()
    expect(client.get).toHaveBeenCalledWith('/api/v1/fleet/health')
  })

  it('serializes every supported filter and omits blanks', async () => {
    ;(client.get as ReturnType<typeof vi.fn>).mockResolvedValue({})
    await getFleetHealth({
      projectId: 5,
      severity: 'critical',
      kind: 'runtime_crash_loop',
      nodeId: 3,
      runtimeId: 11,
      limit: 25,
    })
    expect(client.get).toHaveBeenCalledWith(
      '/api/v1/fleet/health?projectId=5&severity=critical&kind=runtime_crash_loop&nodeId=3&runtimeId=11&limit=25'
    )

    await getFleetHealth({ projectId: '' as unknown as number, limit: undefined })
    expect(client.get).toHaveBeenLastCalledWith('/api/v1/fleet/health')
  })
})
