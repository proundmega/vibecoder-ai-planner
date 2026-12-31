import { get } from './client'

export type FlowWindow = '24h' | '7d' | '30d' | '90d'

export interface FlowStageAge {
  ticketId: string
  ageSeconds: number
  updatedAt: string
}

export interface FlowStage {
  stage: 'backlog' | 'planning' | 'ready' | 'in_progress' | 'review' | 'human_approval' | 'done'
  count: number
  p50AgeSeconds: number | null
  p95AgeSeconds: number | null
  oldest: FlowStageAge | null
}

export interface FlowMergeMetrics {
  mergedCount: number | null
  avgMergeTimeSeconds: number | null
  conflictCount: number | null
  conflictRate: number | null
  stalePrs: number | null
  staleQueued: number | null
  timeToApprovalSeconds: number | null
}

export interface FlowProviderModel {
  model: string
  requests: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

export interface FlowMetrics {
  generatedAt: string
  projectId: number | null
  scope: 'project' | 'global'
  window: FlowWindow
  truncated: boolean
  sampleSize: number
  truncatedAt: string | null
  ageBasis: string
  ageApproximate: boolean
  stages: FlowStage[]
  stageSubstates: {
    assigned: number
    fixing: number
    approvalRecorded: number
    merged: number
  }
  wip: number
  doneLast7d: number
  doneInWindow: number
  donePerDay: number
  doneApproximate: boolean
  mergeKnown: boolean
  merge: FlowMergeMetrics | null
  agents: {
    busy: number | null
    idle: number | null
    starting: number | null
    capacity: number | null
  }
  providers: {
    tokens: number | null
    inputTokens: number | null
    outputTokens: number | null
    costUsd: number | null
    requests: number | null
    latency: number | null
    errors: number | null
    models: FlowProviderModel[] | null
  }
  review: {
    rounds: number | null
    requestChanges: number | null
    requestChangesRate: number | null
    findings: number | null
    findingsBySeverity: { critical: number; warning: number; info: number } | null
    fixRounds: number | null
    escalations: number | null
  }
  harness: {
    runs: {
      total: number
      succeeded: number
      failed: number
      running: number
      successRate: number | null
      durationSeconds: { p50: number | null; p95: number | null }
    }
    stepDurationSeconds: {
      claim: { samples: number; p50Seconds: number | null; p95Seconds: number | null } | null
      clone: { samples: number; p50Seconds: number | null; p95Seconds: number | null } | null
      prompt: { samples: number; p50Seconds: number | null; p95Seconds: number | null } | null
      verify: { samples: number; p50Seconds: number | null; p95Seconds: number | null } | null
      publish: { samples: number; p50Seconds: number | null; p95Seconds: number | null } | null
    }
  } | null
  qa: {
    total: number
    pending: number
    verdicts: { pass: number; fail: number; partial: number; error: number }
  } | null
  judge: Record<string, unknown> | null
  tasks: {
    total: number
    pending: number
    ready: number
    blocked: number
    claiming: number
    running: number
    awaitingApproval: number
    completed: number
    failed: number
    cancelled: number
    deadLetter: number
  } | null
  storage: {
    diskFreeBytes: number
    inodesFree: number
  } | null
  readiness: {
    blocked: number
    events: number
    topCodes: Array<{ code: string; count: number }> | null
  } | null
}

export interface FlowMetricsRequest {
  projectId?: string | number | null
  window?: FlowWindow
}

export function getFlowMetrics(
  projectId?: string | number | null,
  window: FlowWindow = '7d'
): Promise<FlowMetrics> {
  const params = new URLSearchParams()
  if (projectId !== undefined && projectId !== null && String(projectId) !== '') {
    params.set('projectId', String(projectId))
  }
  params.set('window', window)
  return get<FlowMetrics>(`/api/v1/metrics/flow?${params.toString()}`)
}
