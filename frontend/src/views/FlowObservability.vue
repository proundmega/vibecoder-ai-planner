<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { fetchProjectsStrict, type Project } from '@/api/projects'
import {
  getFlowMetrics,
  type FlowMetrics,
  type FlowStage,
  type FlowWindow,
} from '@/api/flowMetrics'

const props = defineProps({
  pollIntervalMs: { type: Number, default: 30000 },
})

const route = useRoute()
const authStore = useAuthStore()
const GLOBAL = 'global'

const projects = ref<Project[]>([])
const projectsError = ref<string | null>(null)
const selected = ref<string>('')
const windowKey = ref<FlowWindow>('7d')
const metrics = ref<FlowMetrics | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
let pollTimer: ReturnType<typeof setInterval> | null = null
let requestSeq = 0
let loadedScopeKey = ''

const isSuperAdmin = computed(() => authStore.isSuperAdmin())
const canViewGlobal = computed(() => isSuperAdmin.value)
const stageLabels: Record<string, string> = {
  backlog: 'Backlog',
  planning: 'Planning',
  ready: 'Ready',
  in_progress: 'In progress',
  review: 'Review',
  human_approval: 'Human approval',
  done: 'Done',
}
const windowOptions: FlowWindow[] = ['24h', '7d', '30d', '90d']
const stepLabels: Array<{ key: keyof NonNullable<FlowMetrics['harness']>['stepDurationSeconds']; label: string }> = [
  { key: 'claim', label: 'Claim' },
  { key: 'clone', label: 'Clone' },
  { key: 'prompt', label: 'Prompt' },
  { key: 'verify', label: 'Verify' },
  { key: 'publish', label: 'Publish' },
]

function stageScore(stage: FlowStage): number {
  const age = Math.max(stage.p95AgeSeconds ?? 0, stage.oldest?.ageSeconds ?? 0)
  return stage.count * age
}

const bottleneckStage = computed<FlowStage | null>(() => {
  if (!metrics.value) return null
  const candidates = metrics.value.stages.filter(
    stage => stage.stage !== 'done' && stage.count > 0
  )
  if (candidates.length === 0) return null
  return candidates.reduce((best, current) => (
    stageScore(current) > stageScore(best) ? current : best
  ))
})

const hasNoProjects = computed(() => (
  projects.value.length === 0 && !canViewGlobal.value && !selected.value
))

function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return value.toLocaleString()
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—'
  if (seconds < 60) return `${Math.round(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  return `${days}d ${hours}h`
}

function formatDurationNullable(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return 'Not instrumented'
  return formatDuration(seconds)
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Not instrumented'
  return `${Math.round(value * 1000) / 10}%`
}

function formatCost(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Not instrumented'
  return `$${value.toFixed(4)}`
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let amount = value
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${amount.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

async function loadMetrics(options: { background?: boolean } = {}): Promise<void> {
  const seq = ++requestSeq
  if (!selected.value) {
    metrics.value = null
    error.value = null
    loadedScopeKey = ''
    loading.value = false
    return
  }
  const projectId = selected.value === GLOBAL ? null : selected.value
  const requestedWindow = windowKey.value
  const scopeKey = `${selected.value}:${requestedWindow}`
  const background = options.background === true
    && loadedScopeKey === scopeKey
    && metrics.value !== null
  if (!background) {
    metrics.value = null
    loading.value = true
  }
  error.value = null
  try {
    const result = await getFlowMetrics(projectId, requestedWindow)
    if (seq !== requestSeq) return
    metrics.value = result
    loadedScopeKey = scopeKey
  } catch (err) {
    if (seq !== requestSeq) return
    error.value = err instanceof Error && err.message
      ? err.message
      : 'Could not load flow metrics'
    metrics.value = null
    loadedScopeKey = ''
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

async function loadProjectsThenMetrics(): Promise<void> {
  try {
    projects.value = await fetchProjectsStrict()
    projectsError.value = null
  } catch (err) {
    projects.value = []
    projectsError.value = err instanceof Error && err.message
      ? err.message
      : 'Could not load projects'
  }
  const queryProject = typeof route.query?.projectId === 'string'
    ? route.query.projectId
    : ''
  if (queryProject) {
    selected.value = queryProject
  } else if (canViewGlobal.value) {
    selected.value = GLOBAL
  } else {
    selected.value = projects.value[0]?.id ? String(projects.value[0].id) : ''
  }
  await loadMetrics()
}

function pollTick(): void {
  if (document.hidden || loading.value) return
  void loadMetrics({ background: true })
}

onMounted(async () => {
  await loadProjectsThenMetrics()
  if (props.pollIntervalMs > 0) {
    pollTimer = setInterval(pollTick, props.pollIntervalMs)
  }
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
})
</script>

<template>
  <section class="flow-observability" data-testid="flow-observability">
    <header class="flow-header">
      <div>
        <h1>Flow Observability</h1>
        <p class="flow-subtitle">
          Read-only queue health, harness timing, provider cost and review/fix flow.
        </p>
      </div>
      <div class="flow-controls">
        <label class="flow-field">
          <span>Scope</span>
          <select
            v-model="selected"
            data-testid="flow-project-select"
            aria-label="Flow project scope"
            @change="loadMetrics()"
          >
            <option v-if="canViewGlobal" :value="GLOBAL">All projects (global)</option>
            <option
              v-for="project in projects"
              :key="project.id"
              :value="String(project.id)"
            >
              {{ project.name }}
            </option>
          </select>
        </label>
        <label class="flow-field">
          <span>Window</span>
          <select
            v-model="windowKey"
            data-testid="flow-window-select"
            aria-label="Flow window"
            @change="loadMetrics()"
          >
            <option v-for="option in windowOptions" :key="option" :value="option">
              {{ option }}
            </option>
          </select>
        </label>
        <button
          type="button"
          class="flow-refresh"
          data-testid="flow-refresh"
          :disabled="loading"
          @click="loadMetrics()"
        >
          Refresh
        </button>
      </div>
    </header>

    <p v-if="projectsError" class="flow-inline-error" data-testid="flow-projects-error">
      {{ projectsError }}
    </p>

    <div v-if="loading" class="flow-loading" data-testid="flow-loading">
      Loading flow metrics...
    </div>
    <div v-else-if="error" class="flow-error" data-testid="flow-error" role="alert">
      {{ error }}
    </div>
    <div v-else-if="hasNoProjects" class="flow-empty" data-testid="flow-empty">
      No projects available for flow metrics.
    </div>
    <div
      v-else-if="!metrics || metrics.sampleSize === 0"
      class="flow-empty"
      data-testid="flow-empty"
    >
      No live tickets in this scope.
    </div>
    <template v-else>
      <div v-if="metrics.truncated" class="flow-warning" data-testid="flow-truncated">
        Results truncated after {{ metrics.sampleSize }} tickets
        <template v-if="metrics.truncatedAt"> (next ticket #{{ metrics.truncatedAt }})</template>.
        Totals are partial until the scan cap is raised.
      </div>

      <div class="flow-summary" data-testid="flow-summary">
        <div class="flow-stat" data-testid="flow-wip">
          <span class="flow-stat-label">WIP</span>
          <strong>{{ formatNumber(metrics.wip) }}</strong>
        </div>
        <div class="flow-stat" data-testid="flow-done">
          <span class="flow-stat-label">Done ({{ metrics.window }})</span>
          <strong>{{ formatNumber(metrics.doneInWindow) }}</strong>
          <small>{{ metrics.donePerDay.toFixed(2) }}/day · {{ metrics.doneLast7d }} last 7d</small>
        </div>
        <div class="flow-stat">
          <span class="flow-stat-label">Generated</span>
          <strong>{{ new Date(metrics.generatedAt).toLocaleString() }}</strong>
        </div>
      </div>

      <section class="flow-section" data-testid="flow-stages">
        <div class="flow-section-heading">
          <h2>Stages</h2>
          <span class="flow-muted">
            Ages use updated_at (approximate){{ metrics.truncated ? ' · truncated sample' : '' }}
          </span>
        </div>
        <div class="flow-stage-grid">
          <article
            v-for="stage in metrics.stages"
            :key="stage.stage"
            class="flow-stage-card"
            :class="{ bottleneck: bottleneckStage?.stage === stage.stage }"
            :data-stage="stage.stage"
            data-testid="stage-card"
          >
            <div class="flow-stage-title">
              <h3>{{ stageLabels[stage.stage] || stage.stage }}</h3>
              <span
                v-if="bottleneckStage?.stage === stage.stage"
                class="flow-bottleneck-badge"
                data-testid="bottleneck-badge"
              >
                Bottleneck
              </span>
            </div>
            <strong class="flow-stage-count">{{ formatNumber(stage.count) }}</strong>
            <div class="flow-stage-meta">
              <span>p50 {{ formatDuration(stage.p50AgeSeconds) }}</span>
              <span>p95 {{ formatDuration(stage.p95AgeSeconds) }}</span>
            </div>
            <div v-if="stage.oldest" class="flow-stage-oldest">
              Oldest #{{ stage.oldest.ticketId }} · {{ formatDuration(stage.oldest.ageSeconds) }}
            </div>
            <div v-else class="flow-stage-oldest muted">No tickets</div>
          </article>
        </div>
        <p v-if="metrics.stageSubstates.assigned || metrics.stageSubstates.fixing" class="flow-muted">
          In progress substates: assigned {{ metrics.stageSubstates.assigned }} ·
          fixing {{ metrics.stageSubstates.fixing }}
        </p>
      </section>

      <div class="flow-grid">
        <section class="flow-section" data-testid="flow-agents">
          <h2>Agent pool</h2>
          <dl class="flow-metrics-list">
            <div><dt>Busy</dt><dd>{{ formatNumber(metrics.agents.busy) }}</dd></div>
            <div><dt>Idle</dt><dd>{{ formatNumber(metrics.agents.idle) }}</dd></div>
            <div><dt>Starting</dt><dd>{{ formatNumber(metrics.agents.starting) }}</dd></div>
            <div><dt>Capacity</dt><dd>{{ formatNumber(metrics.agents.capacity) }}</dd></div>
          </dl>
        </section>

        <section class="flow-section" data-testid="flow-providers">
          <h2>Providers</h2>
          <dl class="flow-metrics-list">
            <div><dt>Total tokens</dt><dd>{{ formatNumber(metrics.providers.tokens) }}</dd></div>
            <div><dt>Cost</dt><dd>{{ formatCost(metrics.providers.costUsd) }}</dd></div>
            <div><dt>Requests</dt><dd>{{ formatNumber(metrics.providers.requests) }}</dd></div>
            <div><dt>Latency</dt><dd>Not instrumented</dd></div>
          </dl>
          <table v-if="metrics.providers.models && metrics.providers.models.length" class="flow-table">
            <thead>
              <tr><th>Model</th><th>Tokens in</th><th>Tokens out</th><th>Cost</th></tr>
            </thead>
            <tbody>
              <tr v-for="model in metrics.providers.models" :key="model.model">
                <td>{{ model.model }}</td>
                <td>{{ formatNumber(model.inputTokens) }}</td>
                <td>{{ formatNumber(model.outputTokens) }}</td>
                <td>{{ formatCost(model.costUsd) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else-if="metrics.providers.models === null" class="flow-muted">
            Not instrumented: provider usage.
          </p>
        </section>

        <section class="flow-section" data-testid="flow-review">
          <h2>Review / fix</h2>
          <dl class="flow-metrics-list">
            <div><dt>Review rounds</dt><dd>{{ formatNumber(metrics.review.rounds) }}</dd></div>
            <div><dt>Request changes</dt><dd>{{ formatNumber(metrics.review.requestChanges) }}</dd></div>
            <div><dt>Request changes rate</dt><dd>{{ formatPercent(metrics.review.requestChangesRate) }}</dd></div>
            <div><dt>Findings</dt><dd>{{ formatNumber(metrics.review.findings) }}</dd></div>
            <div><dt>Fix rounds</dt><dd>{{ formatNumber(metrics.review.fixRounds) }}</dd></div>
            <div><dt>Escalations</dt><dd>{{ formatNumber(metrics.review.escalations) }}</dd></div>
          </dl>
          <p v-if="metrics.review.findingsBySeverity" class="flow-muted">
            Critical {{ metrics.review.findingsBySeverity.critical }} ·
            Warning {{ metrics.review.findingsBySeverity.warning }} ·
            Info {{ metrics.review.findingsBySeverity.info }}
          </p>
          <p v-else class="flow-muted">Not instrumented: findings.</p>
        </section>

        <section class="flow-section" data-testid="flow-merge">
          <h2>Merge</h2>
          <template v-if="metrics.mergeKnown && metrics.merge">
            <dl class="flow-metrics-list">
              <div><dt>Merged</dt><dd>{{ formatNumber(metrics.merge.mergedCount) }}</dd></div>
              <div><dt>Avg merge time</dt><dd>{{ formatDurationNullable(metrics.merge.avgMergeTimeSeconds) }}</dd></div>
              <div><dt>Conflicts</dt><dd>{{ formatNumber(metrics.merge.conflictCount) }}</dd></div>
              <div><dt>Conflict rate</dt><dd>{{ formatPercent(metrics.merge.conflictRate) }}</dd></div>
              <div><dt>Stale PRs</dt><dd>{{ formatNumber(metrics.merge.stalePrs) }}</dd></div>
              <div><dt>Time to approval</dt><dd>{{ formatDurationNullable(metrics.merge.timeToApprovalSeconds) }}</dd></div>
            </dl>
          </template>
          <p v-else class="flow-muted" data-testid="merge-not-instrumented">
            Not instrumented: merge metrics.
          </p>
        </section>

        <section class="flow-section" data-testid="flow-storage">
          <h2>Storage</h2>
          <dl v-if="metrics.storage" class="flow-metrics-list">
            <div><dt>Disk free</dt><dd>{{ formatBytes(metrics.storage.diskFreeBytes) }}</dd></div>
            <div><dt>Inodes free</dt><dd>{{ formatNumber(metrics.storage.inodesFree) }}</dd></div>
          </dl>
          <p v-else class="flow-muted">Not instrumented: storage metrics.</p>
        </section>

        <section class="flow-section" data-testid="flow-readiness">
          <h2>Readiness</h2>
          <template v-if="metrics.readiness">
            <dl class="flow-metrics-list">
              <div><dt>Blocked tickets</dt><dd>{{ formatNumber(metrics.readiness.blocked) }}</dd></div>
              <div><dt>Blocked events</dt><dd>{{ formatNumber(metrics.readiness.events) }}</dd></div>
            </dl>
            <ul v-if="metrics.readiness.topCodes && metrics.readiness.topCodes.length" class="flow-code-list">
              <li v-for="item in metrics.readiness.topCodes" :key="item.code">
                <code>{{ item.code }}</code> · {{ item.count }}
              </li>
            </ul>
            <p v-else class="flow-muted">No blocked readiness codes in this window.</p>
          </template>
          <p v-else class="flow-muted">Not instrumented: readiness metrics.</p>
        </section>

        <section class="flow-section" data-testid="flow-harness">
          <h2>Harness</h2>
          <template v-if="metrics.harness">
            <dl class="flow-metrics-list">
              <div><dt>Runs</dt><dd>{{ formatNumber(metrics.harness.runs.total) }}</dd></div>
              <div><dt>Succeeded</dt><dd>{{ formatNumber(metrics.harness.runs.succeeded) }}</dd></div>
              <div><dt>Failed</dt><dd>{{ formatNumber(metrics.harness.runs.failed) }}</dd></div>
              <div><dt>Success rate</dt><dd>{{ formatPercent(metrics.harness.runs.successRate) }}</dd></div>
              <div><dt>Duration p50</dt><dd>{{ formatDuration(metrics.harness.runs.durationSeconds.p50) }}</dd></div>
              <div><dt>Duration p95</dt><dd>{{ formatDuration(metrics.harness.runs.durationSeconds.p95) }}</dd></div>
            </dl>
            <ul class="flow-code-list">
              <li v-for="step in stepLabels" :key="step.key">
                {{ step.label }}:
                <template v-if="metrics.harness.stepDurationSeconds[step.key]">
                  p50 {{ formatDuration(metrics.harness.stepDurationSeconds[step.key]?.p50Seconds) }} ·
                  p95 {{ formatDuration(metrics.harness.stepDurationSeconds[step.key]?.p95Seconds) }}
                </template>
                <template v-else>Not instrumented</template>
              </li>
            </ul>
          </template>
          <p v-else class="flow-muted">Not instrumented: harness metrics.</p>
        </section>

        <section class="flow-section" data-testid="flow-qa">
          <h2>QA</h2>
          <dl v-if="metrics.qa" class="flow-metrics-list">
            <div><dt>Total</dt><dd>{{ formatNumber(metrics.qa.total) }}</dd></div>
            <div><dt>Pending</dt><dd>{{ formatNumber(metrics.qa.pending) }}</dd></div>
            <div><dt>Pass</dt><dd>{{ formatNumber(metrics.qa.verdicts.pass) }}</dd></div>
            <div><dt>Fail</dt><dd>{{ formatNumber(metrics.qa.verdicts.fail) }}</dd></div>
            <div><dt>Partial</dt><dd>{{ formatNumber(metrics.qa.verdicts.partial) }}</dd></div>
            <div><dt>Error</dt><dd>{{ formatNumber(metrics.qa.verdicts.error) }}</dd></div>
          </dl>
          <p v-else class="flow-muted">Not instrumented: QA metrics.</p>
        </section>

        <section class="flow-section" data-testid="flow-tasks">
          <h2>Multi-agent tasks</h2>
          <dl v-if="metrics.tasks" class="flow-metrics-list">
            <div><dt>Total</dt><dd>{{ formatNumber(metrics.tasks.total) }}</dd></div>
            <div><dt>Running</dt><dd>{{ formatNumber(metrics.tasks.running) }}</dd></div>
            <div><dt>Awaiting approval</dt><dd>{{ formatNumber(metrics.tasks.awaitingApproval) }}</dd></div>
            <div><dt>Completed</dt><dd>{{ formatNumber(metrics.tasks.completed) }}</dd></div>
            <div><dt>Failed</dt><dd>{{ formatNumber(metrics.tasks.failed) }}</dd></div>
            <div><dt>Blocked</dt><dd>{{ formatNumber(metrics.tasks.blocked) }}</dd></div>
          </dl>
          <p v-else class="flow-muted">Not instrumented: task metrics.</p>
        </section>

        <section class="flow-section" data-testid="flow-judge">
          <h2>Completion judge</h2>
          <p class="flow-muted">
            {{ metrics.judge ? 'Judge events available.' : 'Not instrumented.' }}
          </p>
        </section>
      </div>
    </template>
  </section>
</template>

<style scoped>
.flow-observability {
  max-width: 1200px;
  margin: 0 auto;
  padding: 24px 20px;
}
.flow-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.flow-subtitle { color: var(--color-text-secondary, #666); margin: 4px 0 0; }
.flow-controls { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; }
.flow-field { display: flex; flex-direction: column; gap: 4px; font-size: 0.85rem; }
.flow-refresh { padding: 8px 14px; border: 1px solid var(--color-border, #ddd); border-radius: 6px; cursor: pointer; }
.flow-warning { background: #fff7e6; border: 1px solid #f0c36d; padding: 10px 14px; border-radius: 6px; margin-bottom: 16px; }
.flow-error { color: #b00020; background: #fdecee; padding: 12px 14px; border-radius: 6px; }
.flow-empty, .flow-loading { padding: 24px; color: var(--color-text-secondary, #666); }
.flow-inline-error { color: #b00020; }
.flow-summary { display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.flow-stat { background: var(--color-bg, #fff); border: 1px solid var(--color-border, #e5e5e5); border-radius: 8px; padding: 12px 16px; display: flex; flex-direction: column; gap: 4px; min-width: 160px; }
.flow-stat-label { font-size: 0.8rem; color: var(--color-text-secondary, #666); }
.flow-section { background: var(--color-bg, #fff); border: 1px solid var(--color-border, #e5e5e5); border-radius: 8px; padding: 16px; margin-bottom: 16px; }
.flow-section h2 { margin: 0 0 12px; font-size: 1rem; }
.flow-section-heading { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.flow-stage-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
.flow-stage-card { border: 1px solid var(--color-border, #e5e5e5); border-radius: 8px; padding: 12px; }
.flow-stage-card.bottleneck { border-color: #d97706; box-shadow: 0 0 0 1px #d97706; background: #fffaf0; }
.flow-stage-title { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
.flow-stage-title h3 { margin: 0; font-size: 0.85rem; }
.flow-bottleneck-badge { background: #d97706; color: #fff; border-radius: 999px; padding: 2px 8px; font-size: 0.7rem; }
.flow-stage-count { display: block; font-size: 1.6rem; margin: 6px 0; }
.flow-stage-meta { display: flex; gap: 8px; font-size: 0.75rem; color: var(--color-text-secondary, #666); flex-wrap: wrap; }
.flow-stage-oldest { margin-top: 6px; font-size: 0.75rem; }
.flow-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
.flow-metrics-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; margin: 0; }
.flow-metrics-list div { display: flex; justify-content: space-between; gap: 8px; }
.flow-metrics-list dt { color: var(--color-text-secondary, #666); font-size: 0.8rem; }
.flow-metrics-list dd { margin: 0; font-weight: 600; }
.flow-table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 0.8rem; }
.flow-table th, .flow-table td { text-align: left; padding: 6px; border-bottom: 1px solid var(--color-border, #eee); }
.flow-code-list { margin: 10px 0 0; padding-left: 18px; font-size: 0.8rem; }
.flow-muted { color: var(--color-text-secondary, #666); font-size: 0.8rem; }
.muted { color: var(--color-text-secondary, #999); }
</style>
