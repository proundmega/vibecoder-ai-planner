<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  getFleetHealth,
  type FleetAlertKind,
  type FleetAlertSeverity,
  type FleetHealthAlert,
  type FleetHealthResponse,
} from '@/api/fleetHealth'
import VButton from '@/components/VButton.vue'

const POLL_INTERVAL_MS = 30000

const health = ref<FleetHealthResponse | null>(null)
const loading = ref(true)
const refreshing = ref(false)
const error = ref<string | null>(null)
const lastUpdated = ref<string | null>(null)
const severityFilter = ref<'' | FleetAlertSeverity>('')
const kindFilter = ref<'' | FleetAlertKind>('')
const nodeFilter = ref('')
const runtimeFilter = ref('')

let pollTimer: ReturnType<typeof setInterval> | null = null
let requestSequence = 0
let inFlight = false

const filteredAlerts = computed<FleetHealthAlert[]>(() => {
  const alerts = health.value?.alerts ?? []
  return alerts.filter((alert) => {
    if (severityFilter.value && alert.severity !== severityFilter.value) return false
    if (kindFilter.value && alert.kind !== kindFilter.value) return false
    if (nodeFilter.value && String(alert.nodeId ?? '') !== nodeFilter.value) return false
    if (runtimeFilter.value && String(alert.runtimeId ?? '') !== runtimeFilter.value) {
      return false
    }
    return true
  })
})

const statusClass = computed(
  () => `status-${health.value?.summary.status ?? 'unknown'}`
)

const hasActiveFilters = computed(
  () => Boolean(severityFilter.value || kindFilter.value || nodeFilter.value || runtimeFilter.value)
)

const emptyMessage = computed(() => {
  if (!health.value) return 'No fleet health data.'
  if (health.value.summary.nodesTotal === 0) {
    return 'No agent nodes reported for this scope.'
  }
  if (hasActiveFilters.value) {
    return 'No alerts match the selected filters.'
  }
  return 'No active fleet health alerts.'
})

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function severityLabel(severity: FleetAlertSeverity): string {
  return severity === 'critical' ? 'Critical' : 'Warning'
}

function kindLabel(kind: FleetAlertKind): string {
  if (kind === 'node_down') return 'Node down'
  if (kind === 'runtime_crash_loop') return 'Runtime crash loop'
  return 'Model verification failure'
}

function clearFilters(): void {
  severityFilter.value = ''
  kindFilter.value = ''
  nodeFilter.value = ''
  runtimeFilter.value = ''
}

async function loadHealth(manual = false): Promise<void> {
  if (!manual && typeof document !== 'undefined' && document.hidden) return
  if (inFlight) return
  inFlight = true
  const sequence = ++requestSequence
  if (manual || health.value) {
    refreshing.value = true
  } else {
    loading.value = true
  }
  error.value = null
  try {
    const data = await getFleetHealth()
    if (sequence !== requestSequence) return
    health.value = data
    lastUpdated.value = data.generatedAt
  } catch (err) {
    if (sequence !== requestSequence) return
    error.value = err instanceof Error ? err.message : 'Failed to load fleet health'
  } finally {
    inFlight = false
    if (sequence === requestSequence) {
      loading.value = false
      refreshing.value = false
    }
  }
}

function onRefresh(): void {
  void loadHealth(true)
}

onMounted(() => {
  void loadHealth()
  pollTimer = setInterval(() => {
    void loadHealth()
  }, POLL_INTERVAL_MS)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
  requestSequence += 1
})
</script>

<template>
  <section class="fleet-health-panel" aria-labelledby="fleet-health-title">
    <div class="fh-header">
      <div>
        <h2 id="fleet-health-title">Fleet Health</h2>
        <p class="fh-subtitle">
          Node heartbeats, runtime crash loops and model verification failures.
        </p>
      </div>
      <div class="fh-header-actions">
        <span v-if="lastUpdated" class="fh-updated">
          Updated {{ formatDateTime(lastUpdated) }}
        </span>
        <VButton
          variant="secondary"
          size="small"
          :loading="refreshing"
          @click="onRefresh"
        >
          Refresh
        </VButton>
      </div>
    </div>

    <div v-if="loading" class="fh-state">Loading fleet health...</div>
    <div v-else-if="error && !health" class="fh-error" role="alert">
      <span>{{ error }}</span>
      <VButton variant="secondary" size="small" @click="onRefresh">Retry</VButton>
    </div>

    <template v-else-if="health">
      <div v-if="error" class="fh-error fh-inline-error" role="alert">
        {{ error }}
      </div>

      <div class="fh-summary">
        <span :class="['fh-status-badge', statusClass]">
          {{ health.summary.status }}
        </span>
        <span class="fh-stat"><strong>{{ health.summary.nodesTotal }}</strong> nodes</span>
        <span class="fh-stat"><strong>{{ health.summary.nodesDown }}</strong> down</span>
        <span class="fh-stat">
          <strong>{{ health.summary.runtimesCrashLoop }}</strong> crash loops
        </span>
        <span class="fh-stat">
          <strong>{{ health.summary.modelsUnverified }}</strong> model failures
        </span>
        <span class="fh-stat">
          <strong>{{ health.summary.alertsCritical }}</strong> critical,
          <strong>{{ health.summary.alertsWarning }}</strong> warning
        </span>
      </div>

      <div class="fh-filters">
        <label>
          <span>Severity</span>
          <select v-model="severityFilter" data-testid="fh-severity-filter">
            <option value="">All</option>
            <option value="critical">Critical</option>
            <option value="warning">Warning</option>
          </select>
        </label>
        <label>
          <span>Kind</span>
          <select v-model="kindFilter" data-testid="fh-kind-filter">
            <option value="">All</option>
            <option value="node_down">Node down</option>
            <option value="runtime_crash_loop">Runtime crash loop</option>
            <option value="model_verification_failure">Model verification failure</option>
          </select>
        </label>
        <label>
          <span>Node</span>
          <select v-model="nodeFilter" data-testid="fh-node-filter">
            <option value="">All</option>
            <option v-for="node in health.nodes" :key="node.id" :value="String(node.id)">
              {{ node.name }}
            </option>
          </select>
        </label>
        <label v-if="health.runtimes.length > 0">
          <span>Runtime</span>
          <select v-model="runtimeFilter" data-testid="fh-runtime-filter">
            <option value="">All</option>
            <option
              v-for="runtime in health.runtimes"
              :key="runtime.id"
              :value="String(runtime.id)"
            >
              {{ runtime.name }}
            </option>
          </select>
        </label>
        <button
          v-if="hasActiveFilters"
          type="button"
          class="fh-clear"
          data-testid="fh-clear-filters"
          @click="clearFilters"
        >
          Clear filters
        </button>
      </div>

      <p v-if="health.summary.truncated" class="fh-hint">
        Results were capped for safety; narrow the scope to inspect more.
      </p>
      <p v-if="health.summary.alertsTruncated" class="fh-hint">
        Showing the first {{ health.alerts.length }} of {{ health.summary.alertsTotal }} alerts.
      </p>

      <div v-if="filteredAlerts.length === 0" class="fh-state fh-empty" role="status">
        {{ emptyMessage }}
      </div>
      <ul v-else class="fh-alert-list">
        <li
          v-for="alert in filteredAlerts"
          :key="alert.id"
          class="fh-alert-row"
          :data-alert-kind="alert.kind"
        >
          <div class="fh-alert-main">
            <span :class="['fh-severity-badge', `severity-${alert.severity}`]">
              {{ severityLabel(alert.severity) }}
            </span>
            <span class="fh-kind">{{ kindLabel(alert.kind) }}</span>
            <p class="fh-message">{{ alert.message }}</p>
            <span class="fh-alert-meta">
              <template v-if="alert.lastSeenAt">
                Last seen: {{ formatDateTime(alert.lastSeenAt) }}
              </template>
              <template v-else-if="alert.lastFailureAt">
                Last failure: {{ formatDateTime(alert.lastFailureAt) }}
              </template>
              <template v-else-if="alert.updatedAt">
                Updated: {{ formatDateTime(alert.updatedAt) }}
              </template>
            </span>
          </div>
          <div class="fh-alert-links">
            <router-link
              v-if="alert.runtimeId != null"
              :to="`/agents/${alert.runtimeId}`"
              class="fh-link"
              data-testid="fh-runtime-link"
            >
              Runtime
            </router-link>
            <router-link
              v-if="alert.nodeId != null"
              :to="`/agents/${alert.nodeId}`"
              class="fh-link"
              data-testid="fh-node-link"
            >
              Node
            </router-link>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.fleet-health-panel {
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 1rem 1.25rem;
  margin-bottom: 1.25rem;
}

.fh-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
}

.fh-header h2 {
  margin: 0 0 0.25rem;
  font-size: 18px;
  color: #1f2937;
}

.fh-subtitle {
  margin: 0;
  color: #6b7280;
  font-size: 13px;
}

.fh-header-actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.fh-updated {
  color: #6b7280;
  font-size: 12px;
}

.fh-state {
  padding: 24px 8px;
  color: #6b7280;
  text-align: center;
}

.fh-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  padding: 16px;
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 6px;
  margin-top: 0.75rem;
}

.fh-inline-error {
  margin-bottom: 0.75rem;
}

.fh-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  margin: 0.75rem 0;
  font-size: 13px;
}

.fh-status-badge,
.fh-severity-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.status-healthy {
  background: #dcfce7;
  color: #166534;
}

.status-warning,
.severity-warning {
  background: #fef3c7;
  color: #92400e;
}

.status-critical,
.severity-critical {
  background: #fee2e2;
  color: #991b1b;
}

.status-unknown {
  background: #e5e7eb;
  color: #374151;
}

.fh-stat strong {
  color: #111827;
}

.fh-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}

.fh-filters label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 12px;
  color: #4b5563;
}

.fh-filters select {
  padding: 4px 6px;
  border: 1px solid #d1d5db;
  border-radius: 4px;
  font-size: 13px;
}

.fh-clear {
  padding: 4px 8px;
  background: #f3f4f6;
  border: 1px solid #d1d5db;
  border-radius: 4px;
  font-size: 12px;
  cursor: pointer;
}

.fh-hint {
  margin: 0.25rem 0;
  color: #6b7280;
  font-size: 12px;
}

.fh-alert-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.fh-alert-row {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
  padding: 0.75rem;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
}

.fh-alert-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.fh-kind {
  font-weight: 600;
  color: #1f2937;
  font-size: 13px;
}

.fh-message {
  width: 100%;
  margin: 0.25rem 0 0;
  color: #374151;
  font-size: 13px;
  word-break: break-word;
}

.fh-alert-meta {
  width: 100%;
  color: #6b7280;
  font-size: 12px;
}

.fh-alert-links {
  display: flex;
  gap: 0.5rem;
  flex-shrink: 0;
}

.fh-link {
  color: #2563eb;
  font-size: 12px;
  text-decoration: none;
}

.fh-link:hover {
  text-decoration: underline;
}
</style>
