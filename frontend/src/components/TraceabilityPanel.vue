<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import {
  fetchTraceability,
  fetchTraceabilityEvents,
  type TraceabilityCounts,
  type TraceabilityEvent,
  type TraceabilityReport,
} from '@/api/traceability'

const props = defineProps<{ ticketId: string }>()

const statusOrder: Array<keyof TraceabilityCounts> = ['verified', 'partial', 'missing', 'waived']
const report = ref<TraceabilityReport | null>(null)
const events = ref<TraceabilityEvent[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
// Ignore a slower response for a previous ticket after the prop changes.
let loadToken = 0

function errorMessage(value: unknown): string {
  return (value as Error)?.message || 'Could not load traceability'
}

function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, 8) : 'n/a'
}

async function load() {
  const token = ++loadToken
  loading.value = true
  error.value = null
  try {
    const [reportResult, eventsResult] = await Promise.allSettled([
      fetchTraceability(props.ticketId),
      fetchTraceabilityEvents(props.ticketId),
    ])
    if (token !== loadToken) return
    if (reportResult.status === 'rejected') throw reportResult.reason
    report.value = reportResult.value
    // The report is the useful part; a failed event read must not hide it.
    events.value = eventsResult.status === 'fulfilled' ? eventsResult.value : []
  } catch (cause) {
    if (token !== loadToken) return
    error.value = errorMessage(cause)
    report.value = null
    events.value = []
  } finally {
    if (token === loadToken) loading.value = false
  }
}

onMounted(load)
watch(() => props.ticketId, load)
</script>

<template>
  <section class="traceability-panel">
    <header class="panel-header">
      <h3>Requirement traceability</h3>
      <span v-if="report?.evidenceSha" class="evidence-sha">SHA {{ shortSha(report.evidenceSha) }}</span>
      <button type="button" class="refresh" :disabled="loading" @click="load">Refresh</button>
    </header>

    <p v-if="loading" class="state">Loading traceability…</p>
    <p v-else-if="error" class="state error">{{ error }}</p>
    <p v-else-if="!report?.evidenceSha" class="state">
      No traceability snapshot has been computed for this ticket yet.
    </p>
    <template v-else>
      <div class="counts">
        <span
          v-for="status in statusOrder"
          :key="status"
          :class="['count', `count-${status}`]"
        >
          {{ status }}: {{ report.counts[status] ?? 0 }}
        </span>
      </div>

      <table v-if="report.requirements.length" class="requirements">
        <thead>
          <tr>
            <th scope="col">Requirement</th>
            <th scope="col">Status</th>
            <th scope="col">Evidence</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in report.requirements" :key="row.id">
            <td class="requirement-id">{{ row.id }}</td>
            <td>
              <span :class="['pill', `pill-${row.status}`]">{{ row.status }}</span>
            </td>
            <td class="evidence">
              <span v-if="row.codeRefs.length" class="evidence-item">
                code: {{ row.codeRefs.join(', ') }}
              </span>
              <span v-if="row.testRefs.length" class="evidence-item">
                tests: {{ row.testRefs.join(', ') }}
              </span>
              <span v-for="verification in row.verificationRefs" :key="verification.ref" class="evidence-item">
                {{ verification.ref }}
              </span>
              <span v-if="row.waiverReason" class="evidence-item waiver">
                waived: {{ row.waiverReason }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="state">No requirements found in the planning file.</p>

      <details v-if="events.length" class="events">
        <summary>Computation events ({{ events.length }})</summary>
        <ul>
          <li v-for="event in events" :key="event.id">
            <span class="event-action">{{ event.action }}</span>
            <span v-if="event.runId" class="event-run">run {{ event.runId }}</span>
            <span v-if="event.evidenceSha" class="event-sha">{{ shortSha(event.evidenceSha) }}</span>
            <span class="event-actor">{{ event.actorType }}</span>
          </li>
        </ul>
      </details>
    </template>
  </section>
</template>

<style scoped>
.traceability-panel {
  margin-top: 1.5rem;
  padding: 1rem;
  border: 1px solid var(--border-color, #e2e8f0);
  border-radius: 8px;
  background: var(--surface-color, #fff);
}

.panel-header {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}

.panel-header h3 {
  margin: 0;
  flex: 1;
}

.evidence-sha {
  font-family: monospace;
  font-size: 0.85rem;
  color: var(--text-muted, #64748b);
}

.refresh {
  border: 1px solid var(--border-color, #cbd5e1);
  border-radius: 6px;
  background: transparent;
  padding: 0.25rem 0.6rem;
  cursor: pointer;
}

.state {
  color: var(--text-muted, #64748b);
}

.state.error {
  color: var(--danger-color, #b91c1c);
}

.counts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.count {
  border-radius: 999px;
  padding: 0.15rem 0.6rem;
  font-size: 0.85rem;
  background: var(--surface-muted, #f1f5f9);
}

.count-verified {
  background: #dcfce7;
  color: #166534;
}

.count-partial {
  background: #fef9c3;
  color: #854d0e;
}

.count-missing {
  background: #fee2e2;
  color: #991b1b;
}

.count-waived {
  background: #e0e7ff;
  color: #3730a3;
}

.requirements {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
}

.requirements th,
.requirements td {
  text-align: left;
  padding: 0.4rem 0.5rem;
  border-bottom: 1px solid var(--border-color, #e2e8f0);
  vertical-align: top;
}

.requirement-id {
  font-family: monospace;
  font-weight: 600;
  white-space: nowrap;
}

.pill {
  border-radius: 999px;
  padding: 0.1rem 0.5rem;
  font-size: 0.8rem;
  text-transform: capitalize;
}

.pill-verified {
  background: #dcfce7;
  color: #166534;
}

.pill-partial {
  background: #fef9c3;
  color: #854d0e;
}

.pill-missing {
  background: #fee2e2;
  color: #991b1b;
}

.pill-waived {
  background: #e0e7ff;
  color: #3730a3;
}

.evidence {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  color: var(--text-muted, #475569);
  word-break: break-word;
}

.waiver {
  color: #3730a3;
}

.events {
  margin-top: 0.75rem;
}

.events ul {
  margin: 0.5rem 0 0;
  padding-left: 1.25rem;
}

.events li {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  font-size: 0.85rem;
  color: var(--text-muted, #475569);
}

.event-action {
  font-weight: 600;
}
</style>
