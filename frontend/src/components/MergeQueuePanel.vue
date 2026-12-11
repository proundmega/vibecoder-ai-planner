<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  fetchMergeForceLimit,
  fetchMergeQueue,
  forceMergeQueueEntry,
  type MergeForceLimit,
  type MergeQueueEntry,
} from '@/api/mergeQueue'
import {
  getHarnessProjectEvents,
  type HarnessEvent,
} from '@/api/harnessObservability'

const props = defineProps<{
  projectId: string | number
}>()

const entries = ref<MergeQueueEntry[]>([])
const forceLimit = ref<MergeForceLimit | null>(null)
const statusFilter = ref('')
// The filter that produced the rows currently on screen. A failed read must not
// leave those rows under a selection that never loaded.
const appliedFilter = ref('')
// A read can overlap another (a filter change while a force is in flight, then
// the force's own reload). Only the newest read may write the panel.
let loadSeq = 0
const STATUS_OPTIONS = ['queued', 'merging', 'merged', 'failed', 'cancelled'] as const
const loading = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const warning = ref<string | null>(null)
const confirming = ref<string | null>(null)
const forcing = ref<string | null>(null)
const forcedEvents = ref<HarnessEvent[]>([])
let forcedSeq = 0
const cooldownLeft = ref(0)
let cooldownUntil: number | null = null
let cooldownTimer: ReturnType<typeof setTimeout> | null = null
// A force request can settle after the panel unmounts; a late 429 must not
// schedule a ticker or write cooldown state on the discarded instance.
let disposed = false

function clearCooldown(): void {
  if (cooldownTimer) {
    clearTimeout(cooldownTimer)
    cooldownTimer = null
  }
  cooldownUntil = null
  cooldownLeft.value = 0
}

function tickCooldown(): void {
  if (cooldownUntil == null) return
  const remaining = Math.ceil((cooldownUntil - Date.now()) / 1000)
  if (remaining <= 0) {
    clearCooldown()
    return
  }
  cooldownLeft.value = remaining
  cooldownTimer = setTimeout(tickCooldown, 1000)
}

function startCooldown(seconds: number): void {
  if (disposed) return
  clearCooldown()
  cooldownUntil = Date.now() + seconds * 1000
  tickCooldown()
}

function messageOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return 'Could not reach the merge queue'
}

function notProcessedMessage(reason: string | null | undefined): string {
  if (reason === 'busy') {
    return 'Another merge is in progress; the entry was not forced.'
  }
  if (reason === 'empty') {
    return 'The merge queue is empty; nothing was forced.'
  }
  return 'The merge queue entry was not processed.'
}

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  error.value = null
  const requestedFilter = statusFilter.value
  try {
    const rows = await fetchMergeQueue(
      props.projectId,
      requestedFilter ? { status: requestedFilter } : {},
    )
    if (seq !== loadSeq) return
    entries.value = rows
    appliedFilter.value = requestedFilter
  } catch (err) {
    // A superseded read must not paint an error over the newer rows.
    if (seq !== loadSeq) return
    error.value = messageOf(err)
    // Keep the selection and the rows consistent: the visible rows belong to
    // the last successful filter, so fall back to it rather than mislabelling
    // them under the failed selection.
    if (statusFilter.value === requestedFilter) {
      statusFilter.value = appliedFilter.value
    }
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function loadPolicy(): Promise<void> {
  try {
    forceLimit.value = await fetchMergeForceLimit(props.projectId)
  } catch {
    // Informational only: a policy read failure must not hide the queue.
    forceLimit.value = null
  }
}

/**
 * fg-133: the human-force audit trail. Best-effort like the policy read: a
 * failure or a denied read must never hide the queue or raise its error.
 */
async function loadForced(): Promise<void> {
  const seq = ++forcedSeq
  try {
    const events = await getHarnessProjectEvents(props.projectId, {
      type: 'merge_queue.forced',
      limit: '10',
    })
    if (seq !== forcedSeq) return
    forcedEvents.value = events
  } catch {
    // Informational only.
  }
}

async function refresh(): Promise<void> {
  await Promise.all([load(), loadPolicy(), loadForced()])
}

async function force(entry: MergeQueueEntry): Promise<void> {
  // The panel can switch projects while a force is in flight; its result then
  // belongs to the previous project and must not touch the new one.
  const projectId = props.projectId
  forcing.value = entry.id
  error.value = null
  notice.value = null
  warning.value = null
  try {
    const result = await forceMergeQueueEntry(projectId, entry.id)
    if (disposed || props.projectId !== projectId) return
    confirming.value = null
    // The route answers 200 with processed:false (busy/empty) or an error when
    // the merge gate blocks, so the body decides the outcome, not the status.
    await Promise.all([load(), loadForced()])
    // The reloads are another await boundary: a project switch (or unmount)
    // here must not paint project A's outcome on project B.
    if (disposed || props.projectId !== projectId) return
    if (result.error) {
      error.value = result.error.message || 'The merge gate failed'
    } else if (result.processed === false) {
      warning.value = notProcessedMessage(result.reason)
    } else if (!error.value) {
      notice.value = `Merge queue entry #${entry.ticketId} was forced.`
    }
  } catch (err) {
    if (disposed || props.projectId !== projectId) return
    const status = (err as { status?: number }).status
    if (status === 429) {
      const retryAfter = (err as { rateLimitInfo?: { retryAfter?: number } })
        .rateLimitInfo?.retryAfter
      startCooldown(retryAfter && retryAfter > 0 ? retryAfter : 60)
      // The live countdown replaces the static "try again in N seconds" text.
      confirming.value = null
      error.value = null
    } else {
      error.value = messageOf(err)
    }
  } finally {
    if (props.projectId === projectId) forcing.value = null
  }
}

function formatTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function shortSha(value: string | null): string {
  return value ? value.slice(0, 8) : '—'
}

function nextAttempt(entry: MergeQueueEntry): string {
  if (entry.status !== 'queued' || !entry.nextAttemptAt) return '—'
  return formatTime(entry.nextAttemptAt)
}

interface ForcedRow {
  id: string
  at: string
  ticketId: number | null
  prNumber: number | null
  provider: string | null
  headSha: string | null
  actorId: string | null
  attempts: number | null
}

function payloadOf(event: HarnessEvent): Record<string, unknown> {
  return event.payload && typeof event.payload === 'object' ? event.payload : {}
}

function payloadText(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function payloadNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// fg-133: the event payload is untyped, so each field is read defensively.
const forcedRows = computed<ForcedRow[]>(() =>
  forcedEvents.value.map((event) => {
    const payload = payloadOf(event)
    return {
      id: event.event_id,
      at: formatTime(event.created_at),
      ticketId: event.ticket_id,
      prNumber: payloadNumber(payload.prNumber),
      provider: payloadText(payload.provider),
      headSha: payloadText(payload.headSha),
      actorId: payloadText(payload.actorId),
      attempts: payloadNumber(payload.attempts),
    }
  }),
)

onMounted(refresh)

/**
 * fg-135: `/projects/1` -> `/projects/2` reuses this instance, so the prop
 * change must clear the old project's view before loading the new one.
 */
function resetForProject(): void {
  entries.value = []
  forceLimit.value = null
  statusFilter.value = ''
  appliedFilter.value = ''
  forcedEvents.value = []
  error.value = null
  notice.value = null
  warning.value = null
  confirming.value = null
  forcing.value = null
  clearCooldown()
}

watch(
  () => props.projectId,
  () => {
    if (disposed) return
    resetForProject()
    void refresh()
  },
)
onUnmounted(() => {
  disposed = true
  clearCooldown()
})
</script>

<template>
  <section class="merge-queue-panel">
    <header class="panel-header">
      <div>
        <h2>Merge Queue</h2>
        <p v-if="forceLimit" class="policy">
          Force limit: {{ forceLimit.maxRequests }} per {{ forceLimit.windowSeconds }}s
        </p>
      </div>
      <div class="panel-actions">
        <label class="filter">
          <span>Status</span>
          <select v-model="statusFilter" :disabled="loading" @change="load">
            <option value="">All</option>
            <option v-for="status in STATUS_OPTIONS" :key="status" :value="status">
              {{ status }}
            </option>
          </select>
        </label>
        <button class="btn-secondary" :disabled="loading" @click="refresh">
          Refresh
        </button>
      </div>
    </header>

    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="warning" class="warning" role="status">{{ warning }}</p>
    <p v-if="cooldownLeft > 0" class="warning" role="status">
      Force limit reached; try again in {{ cooldownLeft }}s.
    </p>
    <p v-if="error" class="error" role="alert">
      {{ error }}
      <button class="btn-small" :disabled="loading" @click="refresh">Retry</button>
    </p>
    <p v-if="loading && entries.length === 0" class="loading">Loading merge queue...</p>
    <p v-else-if="!loading && !error && entries.length === 0" class="empty">No merge queue entries.</p>
    <table v-if="entries.length > 0" class="queue-table">
      <thead>
        <tr>
          <th>Status</th>
          <th>Ticket</th>
          <th>Head</th>
          <th>Method</th>
          <th>Attempts</th>
          <th>Next attempt</th>
          <th>Last error</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="entry in entries" :key="entry.id">
          <td>
            <span class="pill" :class="`pill-${entry.status}`">{{ entry.status }}</span>
          </td>
          <td>#{{ entry.ticketId }}</td>
          <td><code>{{ shortSha(entry.headSha) }}</code></td>
          <td>{{ entry.mergeMethod }}</td>
          <td>{{ entry.attempts }}</td>
          <td>{{ nextAttempt(entry) }}</td>
          <td class="error-cell" :title="entry.error || ''">{{ entry.error || '—' }}</td>
          <td class="actions">
            <template v-if="entry.status === 'queued'">
              <template v-if="confirming === entry.id">
                <button
                  class="btn-small danger"
                  :disabled="forcing === entry.id || cooldownLeft > 0"
                  @click="force(entry)"
                >
                  {{ forcing === entry.id ? 'Forcing...' : 'Confirm force' }}
                </button>
                <button
                  class="btn-small"
                  :disabled="forcing === entry.id"
                  @click="confirming = null"
                >
                  Cancel
                </button>
              </template>
              <button
                v-else
                class="btn-small"
                :disabled="forcing !== null || cooldownLeft > 0"
                @click="confirming = entry.id"
              >
                Force now
              </button>
            </template>
            <span v-else class="muted">—</span>
          </td>
        </tr>
      </tbody>
    </table>

    <section v-if="forcedRows.length > 0" class="forced-timeline">
      <h3>Recent forced merges</h3>
      <ul>
        <li v-for="row in forcedRows" :key="row.id">
          <span class="forced-at">{{ row.at }}</span>
          <span v-if="row.ticketId != null" class="forced-ticket">ticket #{{ row.ticketId }}</span>
          <span v-if="row.prNumber != null" class="forced-pr">
            PR #{{ row.prNumber }}<template v-if="row.provider"> ({{ row.provider }})</template>
          </span>
          <code v-if="row.headSha" class="forced-head">{{ shortSha(row.headSha) }}</code>
          <span v-if="row.actorId" class="forced-actor">by user {{ row.actorId }}</span>
          <span v-if="row.attempts != null" class="forced-attempts">
            attempt {{ row.attempts }}
          </span>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.merge-queue-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.forced-timeline h3 {
  margin: 0 0 0.4rem;
  font-size: 0.95rem;
  color: #374151;
}

.forced-timeline ul {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 0.85rem;
  color: #4b5563;
}

.forced-timeline li {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: baseline;
}

.forced-at {
  color: #6b7280;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.panel-header h2 {
  margin: 0;
  font-size: 1.1rem;
}

.policy {
  margin: 0.25rem 0 0;
  color: #6b7280;
  font-size: 0.85rem;
}

.panel-actions {
  display: flex;
  align-items: flex-end;
  gap: 0.75rem;
}

.filter {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  color: #6b7280;
  font-size: 0.8rem;
}

.filter select {
  padding: 0.4rem 0.6rem;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  background: #fff;
  color: #111827;
}

.notice {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-radius: 6px;
  background: #ecfdf5;
  color: #065f46;
}

.warning {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-radius: 6px;
  background: #fffbeb;
  color: #92400e;
}

.error {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-radius: 6px;
  background: #fef2f2;
  color: #991b1b;
}

.loading,
.empty {
  margin: 0;
  color: #6b7280;
}

.queue-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
}

.queue-table th,
.queue-table td {
  padding: 0.5rem 0.6rem;
  border-bottom: 1px solid #e5e7eb;
  text-align: left;
  vertical-align: top;
}

.queue-table th {
  color: #6b7280;
  font-weight: 600;
  white-space: nowrap;
}

.pill {
  display: inline-block;
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  background: #f3f4f6;
  color: #374151;
  font-size: 0.8rem;
  white-space: nowrap;
}

.pill-queued {
  background: #e0f2fe;
  color: #075985;
}

.pill-merging {
  background: #fef9c3;
  color: #854d0e;
}

.pill-merged {
  background: #dcfce7;
  color: #166534;
}

.pill-failed {
  background: #fee2e2;
  color: #991b1b;
}

.pill-cancelled {
  background: #f3f4f6;
  color: #4b5563;
}

.error-cell {
  max-width: 18rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.muted {
  color: #9ca3af;
}

.btn-secondary,
.btn-small {
  border: 1px solid #d1d5db;
  border-radius: 6px;
  background: #fff;
  color: #111827;
  cursor: pointer;
}

.btn-secondary {
  padding: 0.45rem 0.9rem;
}

.btn-small {
  padding: 0.3rem 0.65rem;
}

.btn-small.danger {
  border-color: #fecaca;
  background: #fef2f2;
  color: #991b1b;
}

.btn-secondary:disabled,
.btn-small:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
</style>
