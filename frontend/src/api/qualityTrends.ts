import { get } from './client'

export interface QualityTrendRange {
  from: string
  to: string
  days: number
}

export interface QualityTrendFilters {
  limit: number
  profileId: string | null
}

export interface EvalTrendPoint {
  id: string | null
  runKey: string | null
  kind: string | null
  model: string | null
  provider: string | null
  promptVersion: string | null
  startedAt: string | null
  finishedAt: string | null
  passRate: number | null
  verifyPassRate: number | null
  avgCostUsd: number | null
  avgTokens: number | null
  avgDurationMs: number | null
  createdAt: string | null
}

export interface EvaluationTrends {
  instrumented: boolean
  tableAvailable: boolean
  source: string
  totalRuns: number
  byKind: { coding: number; adversarial: number; calibration: number }
  averages: {
    passRate: number | null
    verifyPassRate: number | null
    avgCostUsd: number | null
  }
  latest: EvalTrendPoint | null
  runs: EvalTrendPoint[]
  trend: EvalTrendPoint[]
}

export interface CalibrationMetricGroup {
  precision: number | null
  recall: number | null
  f1: number | null
  accuracy: number | null
}

export interface CalibrationMetrics {
  sampleSize: number | null
  labeledSamples: number | null
  unlabeledSamples: number | null
  verdict: CalibrationMetricGroup | null
  findings: CalibrationMetricGroup | null
}

export interface CalibrationRun extends EvalTrendPoint {
  metrics: CalibrationMetrics | null
}

export interface CalibrationTrends {
  instrumented: boolean
  tableAvailable: boolean
  source: string
  runCount: number
  latest: CalibrationRun | null
  latestMetrics: {
    runId: string | null
    runKey: string | null
    finishedAt: string | null
    metrics: CalibrationMetrics
  } | null
  trend: Array<{
    id: string | null
    runKey: string | null
    finishedAt: string | null
    passRate: number | null
    verifyPassRate: number | null
    avgCostUsd: number | null
    metrics: CalibrationMetrics | null
  }>
}

export interface JudgeTrends {
  instrumented: boolean
  tableAvailable: boolean
  source: string
  observed: number
  verdicts: { complete: null; incomplete: number; failed: number }
  score: { samples: number; average: null; min: null; max: null }
  phases: Array<{ phase: string; count: number }>
  missingReasons: Array<{ reason: string; count: number }>
  failureReasons: Array<{ reason: string; count: number }>
  trend: Array<{
    day: string
    observed: number
    incomplete: number
    failed: number
  }>
}

export interface QaVerdictCounts {
  pass: number
  fail: number
  partial: number
  error: number
}

export interface QaVerdictRates {
  pass: number | null
  fail: number | null
  partial: number | null
  error: number | null
}

export interface QaStatusCounts {
  queued: number
  claimed: number
  completed: number
  failed: number
  cancelled: number
  unknown?: number
}

export interface QaTrends {
  instrumented: boolean
  tableAvailable: boolean
  source: string
  total: number
  byStatus: QaStatusCounts
  verdicts: QaVerdictCounts
  rates: QaVerdictRates
  byProfile: Array<{
    profileId: string | null
    total: number
    verdicts: QaVerdictCounts
    rates: QaVerdictRates
  }>
  byTicket: Array<{
    ticketId: number
    total: number
    verdicts: QaVerdictCounts
    rates: QaVerdictRates
    statuses: QaStatusCounts
    lastAt: string | null
  }>
  trend: Array<{
    day: string
    total: number
    pass: number
    partial: number
    fail: number
    error: number
  }>
}

export interface QualityTrends {
  projectId: number
  generatedAt: string
  range: QualityTrendRange
  filters: QualityTrendFilters
  evaluation: EvaluationTrends
  calibration: CalibrationTrends
  judge: JudgeTrends
  qa: QaTrends
}

export interface QualityTrendsParams {
  from?: string
  to?: string
  days?: number
  limit?: number
  profileId?: string
}

export function fetchQualityTrends(
  projectId: string | number,
  params: QualityTrendsParams = {},
): Promise<QualityTrends> {
  const query = new URLSearchParams()
  if (params.from) query.set('from', params.from)
  if (params.to) query.set('to', params.to)
  if (params.days) query.set('days', String(params.days))
  if (params.limit) query.set('limit', String(params.limit))
  if (params.profileId) query.set('profileId', params.profileId)
  const suffix = query.toString()
  return get<QualityTrends>(
    `/api/v1/projects/${projectId}/quality/trends${suffix ? `?${suffix}` : ''}`,
  )
}

export interface EvaluationReportSummary {
  schemaVersion: number
  runId: string
  projectId: number
  runKey: string
  kind: string
  allPassed: boolean
  totalTasks: number
  passedTasks: number
  passRate: number | null
  verifyPassRate: number | null
  avgCostUsd: number | null
  avgTokens: number | null
  avgDurationMs: number | null
}

export interface EvaluationTaskRow {
  taskId: string
  passed: boolean
  guardBlocked: boolean | null
  verifyPassed: boolean | null
  costUsd: number | null
  tokens: number | null
  durationMs: number | null
  failureReasons: string[]
  logsPath: string | null
}

export interface EvaluationRunDetail {
  run: EvalTrendPoint & { runKey: string | null }
  tasks: EvaluationTaskRow[]
  report: {
    summary: EvaluationReportSummary
    markdown?: string
  }
}

export function fetchEvalRunReport(
  projectId: string | number,
  runId: string,
): Promise<EvaluationRunDetail> {
  return get<EvaluationRunDetail>(
    `/api/v1/projects/${projectId}/eval/runs/${runId}`,
  )
}
