<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  fetchTicketQa,
  rerunTicketQa,
  type QaVerification,
} from '@/api/qa'

const props = withDefaults(defineProps<{
  ticketId: string
  canRerun?: boolean
  refreshKey?: number
}>(), {
  canRerun: false,
  refreshKey: 0,
})

const latest = ref<QaVerification | null>(null)
const loading = ref(false)
const rerunning = ref(false)
const error = ref<string | null>(null)

const report = computed(() => latest.value?.evidence?.report || null)
const outcomes = computed(() => latest.value?.evidence?.command_outcomes || [])
const verdict = computed(() => (latest.value?.verdict || report.value?.verdict || '').toLowerCase())
const verdictLabel = computed(() => verdict.value ? verdict.value.toUpperCase() : '')
const verdictClass = computed(() => {
  switch (verdict.value) {
    case 'pass': return 'good'
    case 'fail':
    case 'error': return 'bad'
    case 'partial': return 'warn'
    default: return 'neutral'
  }
})
const statusLabel = computed(() => latest.value?.status || 'none')
const canRequestRerun = computed(() => props.canRerun && !rerunning.value)

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function shortSha(sha?: string | null): string {
  return sha ? String(sha).slice(0, 12) : ''
}

async function load(): Promise<void> {
  if (!props.ticketId) return
  loading.value = true
  error.value = null
  try {
    latest.value = await fetchTicketQa(props.ticketId)
  } catch (err) {
    error.value = message(err, 'Could not load behavioral QA')
    latest.value = null
  } finally {
    loading.value = false
  }
}

async function rerun(): Promise<void> {
  if (!props.canRerun || rerunning.value) return
  rerunning.value = true
  error.value = null
  try {
    latest.value = await rerunTicketQa(props.ticketId)
  } catch (err) {
    error.value = message(err, 'Could not rerun behavioral QA')
  } finally {
    rerunning.value = false
  }
}

onMounted(load)
watch(() => [props.ticketId, props.refreshKey], load)
</script>

<template>
  <section class="qa-panel" data-testid="qa-panel">
    <header class="panel-header">
      <h3>Behavioral QA</h3>
      <div class="qa-actions">
        <button type="button" class="btn-small" :disabled="loading" @click="load">Refresh</button>
        <button
          v-if="canRerun"
          type="button"
          class="btn-small"
          data-testid="qa-rerun"
          :disabled="!canRequestRerun"
          @click="rerun"
        >{{ rerunning ? 'Queuing…' : 'Rerun QA' }}</button>
      </div>
    </header>

    <p v-if="loading" class="muted">Loading behavioral QA…</p>
    <p v-else-if="error" class="error">{{ error }}</p>
    <p v-else-if="!latest" class="muted">No behavioral QA has run for this ticket yet.</p>
    <template v-else>
      <div class="meta">
        <span class="badge" :class="latest.status === 'completed' ? 'good' : latest.status === 'failed' ? 'bad' : 'neutral'">
          {{ statusLabel }}
        </span>
        <span v-if="verdictLabel" class="badge" :class="verdictClass" data-testid="qa-verdict">
          {{ verdictLabel }}
        </span>
        <span v-if="latest.headSha" class="muted mono">{{ shortSha(latest.headSha) }}</span>
        <span v-if="latest.errorCode" class="error-code">{{ latest.errorCode }}</span>
      </div>

      <p v-if="report?.summary || latest.summary" class="summary" data-testid="qa-summary">
        {{ report?.summary || latest.summary }}
      </p>

      <div v-if="report?.covered_behavior?.length" class="block">
        <h4>Covered behavior</h4>
        <ul data-testid="qa-covered">
          <li v-for="(item, index) in report.covered_behavior" :key="index">{{ item }}</li>
        </ul>
      </div>

      <div v-if="report?.evidence?.length" class="block">
        <h4>Evidence</h4>
        <ul data-testid="qa-evidence">
          <li v-for="(item, index) in report.evidence" :key="index">
            <span v-for="(value, key) in item" :key="key" class="evidence-item">
              <strong>{{ key }}:</strong> {{ value }}
            </span>
          </li>
        </ul>
      </div>

      <div v-if="outcomes.length" class="block">
        <h4>Command outcomes</h4>
        <ul data-testid="qa-outcomes">
          <li v-for="(item, index) in outcomes" :key="index">
            <span class="badge" :class="item.passed ? 'good' : 'bad'">
              {{ item.passed ? 'PASS' : 'FAIL' }}
            </span>
            <span class="muted">{{ item.phase }}</span>
            <code>{{ item.command }}</code>
            <span v-if="item.output" class="muted"> — {{ item.output }}</span>
          </li>
        </ul>
      </div>

      <div v-if="report?.edge_cases?.length" class="block">
        <h4>Edge cases</h4>
        <ul>
          <li v-for="(item, index) in report.edge_cases" :key="index">{{ item }}</li>
        </ul>
      </div>

      <div v-if="report?.limitations?.length" class="block" data-testid="qa-limitations">
        <h4>Limitations</h4>
        <ul>
          <li v-for="(item, index) in report.limitations" :key="index">{{ item }}</li>
        </ul>
      </div>

      <div v-if="report?.base_reproduction?.attempted !== undefined" class="block">
        <h4>Base reproduction</h4>
        <p class="muted">
          attempted: {{ report.base_reproduction.attempted ? 'yes' : 'no' }};
          reproduced: {{ report.base_reproduction.reproduced === true ? 'yes' : report.base_reproduction.reproduced === false ? 'no' : 'unknown' }}
          <template v-if="report.base_reproduction.reason"> — {{ report.base_reproduction.reason }}</template>
        </p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.qa-panel {
  border: 1px solid var(--border-color, #ddd);
  border-radius: 8px;
  padding: 1rem;
  margin-top: 1rem;
}
.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
}
.panel-header h3 { margin: 0; }
.qa-actions { display: flex; gap: 0.5rem; }
.meta { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; margin: 0.75rem 0; }
.badge { padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.8rem; background: #eee; }
.badge.good { background: #dcfce7; color: #166534; }
.badge.bad { background: #fee2e2; color: #991b1b; }
.badge.warn { background: #fef3c7; color: #92400e; }
.block { margin-top: 0.75rem; }
.block h4 { margin: 0 0 0.35rem; }
.block ul { margin: 0; padding-left: 1.25rem; }
.evidence-item { margin-right: 0.75rem; }
.muted { color: #666; }
.error { color: #b91c1c; }
.mono { font-family: monospace; }
.btn-small { padding: 0.25rem 0.6rem; }
</style>
