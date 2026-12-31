import { get } from './client'

export type FleetHealthStatus = 'healthy' | 'warning' | 'critical'
export type FleetAlertSeverity = 'warning' | 'critical'
export type FleetAlertKind =
  | 'node_down'
  | 'runtime_crash_loop'
  | 'model_verification_failure'

export interface FleetHealthNode {
  id: number | string
  ownerId: number | string | null
  name: string
  hostname: string | null
  status: string
  lastSeenAt: string | null
  createdAt: string | null
  down: boolean
  staleMinutes: number | null
  runtimeCount: number
}

export interface FleetHealthRuntime {
  id: number | string
  nodeId: number | string
  nodeName: string | null
  name: string
  role: string
  status: string
  modelId: number | string | null
  model: string | null
  modelStatus: string | null
  credentialName: string | null
  providerType: string | null
  currentProjectId: number | string | null
  lastSeenAt: string | null
  createdAt: string | null
  failedRuns: number
  crashLoop: boolean
  lastFailureAt: string | null
  lastError: string | null
}

export interface FleetHealthModel {
  id: number | string
  credentialId: number | string
  credentialName: string | null
  providerType: string | null
  projectId: number | string | null
  model: string
  status: string
  lastVerifiedAt: string | null
  lastVerifyError: string | null
  updatedAt: string | null
  usedByActiveRuntime: boolean
  runtimeIds: Array<number | string>
  nodeIds: Array<number | string>
}

export interface FleetHealthAlert {
  id: string
  kind: FleetAlertKind
  severity: FleetAlertSeverity
  nodeId: number | string | null
  runtimeId: number | string | null
  modelId: number | string | null
  message: string
  value: number | null
  threshold: number | null
  lastSeenAt?: string | null
  lastFailureAt?: string | null
  updatedAt?: string | null
}

export interface FleetHealthResponse {
  generatedAt: string
  scope: { projectId: number | string | null; global: boolean }
  thresholds: {
    nodeDownMinutes: number
    crashLoopThreshold: number
    crashLoopWindowMinutes: number
  }
  summary: {
    status: FleetHealthStatus
    nodesTotal: number
    nodesDown: number
    runtimesTotal: number
    runtimesCrashLoop: number
    modelsUnverified: number
    alertsTotal: number
    alertsCritical: number
    alertsWarning: number
    alertsTruncated: boolean
    truncated: boolean
  }
  nodes: FleetHealthNode[]
  runtimes: FleetHealthRuntime[]
  models: FleetHealthModel[]
  alerts: FleetHealthAlert[]
  filters: {
    severity: FleetAlertSeverity | null
    kind: FleetAlertKind | null
    nodeId: number | string | null
    runtimeId: number | string | null
    limit: number
  }
}

export interface FleetHealthQuery {
  projectId?: number | string
  severity?: FleetAlertSeverity
  kind?: FleetAlertKind
  nodeId?: number | string
  runtimeId?: number | string
  limit?: number
}

function query(params: FleetHealthQuery): string {
  const search = new URLSearchParams()
  if (params.projectId != null && params.projectId !== '') {
    search.set('projectId', String(params.projectId))
  }
  if (params.severity) search.set('severity', params.severity)
  if (params.kind) search.set('kind', params.kind)
  if (params.nodeId != null && params.nodeId !== '') {
    search.set('nodeId', String(params.nodeId))
  }
  if (params.runtimeId != null && params.runtimeId !== '') {
    search.set('runtimeId', String(params.runtimeId))
  }
  if (params.limit != null) search.set('limit', String(params.limit))
  const text = search.toString()
  return text ? `?${text}` : ''
}

export function getFleetHealth(params: FleetHealthQuery = {}): Promise<FleetHealthResponse> {
  return get<FleetHealthResponse>(`/api/v1/fleet/health${query(params)}`)
}
