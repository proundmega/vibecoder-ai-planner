import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as client from '@/api/client'
import { getFlowMetrics } from '@/api/flowMetrics'
import { validateFlowMetrics } from '@/api/validator'

vi.mock('@/api/client', () => ({
  get: vi.fn(),
}))

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: '2026-12-30T12:00:00.000Z',
    projectId: 5,
    scope: 'project',
    window: '7d',
    truncated: false,
    sampleSize: 2,
    truncatedAt: null,
    ageBasis: 'updated_at',
    ageApproximate: true,
    stages: [
      {
        stage: 'backlog',
        count: 2,
        p50AgeSeconds: 60,
        p95AgeSeconds: 120,
        oldest: { ticketId: '1', ageSeconds: 120, updatedAt: '2026-12-30T11:58:00.000Z' },
      },
    ],
    stageSubstates: { assigned: 0, fixing: 0, approvalRecorded: 0, merged: 0 },
    wip: 0,
    doneLast7d: 0,
    doneInWindow: 0,
    donePerDay: 0,
    doneApproximate: true,
    mergeKnown: false,
    merge: null,
    agents: { busy: 0, idle: 0, starting: 0, capacity: 0 },
    providers: {
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      requests: 0,
      latency: null,
      errors: null,
      models: [],
    },
    review: {
      rounds: 0,
      requestChanges: 0,
      requestChangesRate: null,
      findings: 0,
      findingsBySeverity: { critical: 0, warning: 0, info: 0 },
      fixRounds: 0,
      escalations: 0,
    },
    harness: null,
    qa: null,
    judge: null,
    tasks: null,
    storage: null,
    readiness: null,
    ...overrides,
  }
}

describe('flow metrics API', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('requests project-scoped flow metrics with the selected window', async () => {
    await getFlowMetrics('7', '30d')
    expect(client.get).toHaveBeenCalledWith(
      '/api/v1/metrics/flow?projectId=7&window=30d'
    )
  })

  it('omits projectId for a super_admin global request', async () => {
    await getFlowMetrics(null, '7d')
    expect(client.get).toHaveBeenCalledWith('/api/v1/metrics/flow?window=7d')
  })

  it('FR12 validates the flow metrics response contract', () => {
    expect(validateFlowMetrics(validPayload())).toEqual([])
    expect(validateFlowMetrics(validPayload({ scope: 'galaxy' })).length).toBeGreaterThan(0)
    const invalidStage = validPayload({
      stages: [{ stage: 'unknown', count: 1, p50AgeSeconds: null, p95AgeSeconds: null, oldest: null }],
    })
    expect(validateFlowMetrics(invalidStage).length).toBeGreaterThan(0)
  })
})
