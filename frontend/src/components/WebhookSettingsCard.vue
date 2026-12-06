<template>
  <section class="webhook-card" data-testid="webhook-card">
    <div class="webhook-header">
      <h2>Webhook</h2>
      <span
        v-if="info && !loading"
        class="webhook-status"
        :class="{ configured: info.configured }"
        data-testid="webhook-status"
      >
        {{ info.configured ? 'Configured' : 'Not configured' }}
      </span>
    </div>

    <p v-if="loading" class="webhook-note">Loading webhook settings…</p>
    <div v-if="error" class="webhook-error-row">
      <p class="webhook-error" data-testid="webhook-error">{{ error }}</p>
      <button
        v-if="!info && !loading"
        type="button"
        class="btn-secondary"
        data-testid="webhook-retry"
        @click="load"
      >
        Retry
      </button>
    </div>

    <template v-if="info">
      <div class="webhook-row">
        <span class="webhook-label">Receiver URL</span>
        <code v-if="info.webhookUrl" class="webhook-value" data-testid="webhook-url">
          {{ info.webhookUrl }}
        </code>
        <span v-else class="webhook-value webhook-muted" data-testid="webhook-url-missing">
          Not configured by this deployment
        </span>
      </div>

      <div v-if="info.configured && createdAtLabel" class="webhook-row">
        <span class="webhook-label">Secret created</span>
        <span class="webhook-value" data-testid="webhook-created">{{ createdAtLabel }}</span>
      </div>

      <div
        v-if="info.configured && info.currentSecretUsable === false"
        class="webhook-row"
        data-testid="webhook-secret-unusable"
      >
        <span class="webhook-label">Secret</span>
        <span class="webhook-value webhook-warning">
          Stored secret cannot be decrypted. Rotate it to restore deliveries.
        </span>
      </div>

      <div
        v-if="info.configured && info.previousSecretUsable === false"
        class="webhook-row"
        data-testid="webhook-previous-unusable"
      >
        <span class="webhook-label">Previous secret</span>
        <span class="webhook-value webhook-warning">
          The retained previous secret cannot be decrypted; deliveries signed with it will fail until it is cleared.
        </span>
      </div>

      <div
        v-if="info.configured && (info.currentSecretUsable === false || info.previousSecretUsable === false)"
        class="webhook-warning-action"
      >
        <button
          type="button"
          class="btn-secondary"
          :disabled="rotating"
          data-testid="webhook-rotate-unusable"
          @click="rotate"
        >
          {{ rotating ? 'Rotating…' : 'Rotate secret to fix this' }}
        </button>
      </div>

      <div
        v-if="info.previousSecretExpiresAt"
        class="webhook-row"
        data-testid="webhook-previous-expiry"
      >
        <span class="webhook-label">Previous secret expires</span>
        <span class="webhook-value">{{ formatDate(info.previousSecretExpiresAt) }}</span>
      </div>

      <div class="webhook-actions">
        <button
          type="button"
          class="btn-primary"
          :disabled="rotating"
          data-testid="webhook-rotate"
          @click="rotate"
        >
          {{ rotating ? 'Rotating…' : (info.configured ? 'Rotate secret' : 'Generate secret') }}
        </button>
        <span class="webhook-note">The provider signs each delivery with this secret.</span>
      </div>

      <div v-if="secret" class="webhook-secret" data-testid="webhook-secret">
        <p class="webhook-note">
          Copy the new secret into {{ providerLabel }} now — it is shown once.
        </p>
        <code class="webhook-secret-value" data-testid="webhook-secret-value">{{ secret }}</code>
        <button
          type="button"
          class="btn-secondary"
          data-testid="webhook-copy"
          @click="copySecret"
        >
          {{ copyLabel }}
        </button>
      </div>

      <div
        ref="deliveriesSection"
        class="webhook-deliveries"
        data-testid="webhook-deliveries"
      >
        <div class="webhook-deliveries-header">
          <h3>Recent deliveries</h3>
          <div class="webhook-deliveries-actions">
            <button
              v-if="pendingNewCount > 0"
              type="button"
              class="btn-secondary webhook-new-deliveries"
              data-testid="webhook-new-deliveries"
              aria-live="polite"
              @click="applyNewDeliveries"
            >
              {{ pendingNewLabel }}
            </button>
            <button
              type="button"
              class="btn-secondary"
              data-testid="webhook-live-toggle"
              :aria-pressed="liveEnabled"
              @click="toggleLive"
            >
              {{ liveEnabled ? 'Stop live' : 'Live' }}
            </button>
          </div>
        </div>
        <div class="webhook-filters">
          <label class="webhook-filter">
            <span>Outcome</span>
            <select
              v-model="filterOutcome"
              data-testid="webhook-filter-outcome"
              @change="applyFilters"
            >
              <option value="">All</option>
              <option value="received">received</option>
              <option value="applied">applied</option>
              <option value="ignored">ignored</option>
              <option value="failed">failed</option>
            </select>
          </label>
          <label class="webhook-filter">
            <span>Event</span>
            <input
              v-model="filterEvent"
              data-testid="webhook-filter-event"
              placeholder="e.g. pull_request_review"
              @change="applyFilters"
            >
          </label>
          <label class="webhook-filter">
            <span>Ticket</span>
            <input
              v-model="filterTicket"
              data-testid="webhook-filter-ticket"
              inputmode="numeric"
              placeholder="42"
              @change="applyFilters"
            >
          </label>
          <button
            v-if="hasActiveFilters"
            type="button"
            class="btn-secondary"
            data-testid="webhook-filter-clear"
            @click="clearFilters"
          >
            Clear filters
          </button>
        </div>
        <p v-if="deliveriesLoading && deliveries.length === 0" class="webhook-note">
          Loading deliveries…
        </p>
        <template v-else>
          <p
            v-if="deliveriesError"
            class="webhook-error"
            data-testid="webhook-deliveries-error"
          >
            {{ deliveriesError }}
          </p>
          <p
            v-if="deliveries.length === 0 && pendingNewCount === 0 && !deliveriesError"
            class="webhook-note"
            data-testid="webhook-deliveries-empty"
          >
            {{ hasActiveFilters ? 'No deliveries match these filters.' : 'No deliveries yet.' }}
          </p>
          <ul v-if="deliveries.length > 0" class="webhook-delivery-list">
            <li v-for="row in deliveries" :key="row.id" data-testid="webhook-delivery">
              <span class="webhook-delivery-event">{{ row.event }}</span>
              <span
                class="webhook-delivery-outcome"
                :class="row.outcome"
                data-testid="webhook-delivery-outcome"
              >
                {{ row.outcome }}
              </span>
              <span v-if="row.ticketId" class="webhook-delivery-meta">ticket {{ row.ticketId }}</span>
              <span v-if="row.reviewNumber !== null" class="webhook-delivery-meta">
                review #{{ row.reviewNumber }}
              </span>
              <span
                v-if="row.errorCode"
                class="webhook-delivery-meta"
                data-testid="webhook-delivery-error"
              >
                {{ row.errorCode }}
              </span>
              <span class="webhook-delivery-meta">{{ formatDate(row.receivedAt) }}</span>
            </li>
          </ul>
          <button
            v-if="hasMore || deliveriesError"
            type="button"
            class="btn-secondary"
            data-testid="webhook-deliveries-more"
            :disabled="deliveriesLoading"
            @click="retryDeliveries"
          >
            {{ deliveriesLoading ? 'Loading…' : deliveriesError ? 'Retry' : 'Load more' }}
          </button>
        </template>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  getWebhookInfo,
  listWebhookDeliveries,
  rotateWebhookSecret,
  type GitWebhookDelivery,
  type GitWebhookInfo,
} from '@/api/git'

const props = defineProps<{
  projectId: string
  provider: string
  providerLabel: string
}>()

const info = ref<GitWebhookInfo | null>(null)
const loading = ref(false)
const error = ref('')
const rotating = ref(false)
const secret = ref('')
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
const deliveries = ref<GitWebhookDelivery[]>([])
const deliveriesLoading = ref(false)
const deliveriesError = ref('')
const hasMore = ref(false)
const filterOutcome = ref('')
const filterEvent = ref('')
const filterTicket = ref('')
const liveEnabled = ref(false)
const deliveriesSection = ref<HTMLElement | null>(null)
const pendingNewCount = ref(0)
const pendingNewIds = new Set<string>()
let liveTimer: ReturnType<typeof setInterval> | null = null
let liveInFlight = false
// fg-100 (fg-80 D2): let an apply wait for the poll it overlaps.
let applyInFlight = false
let liveDone: Promise<void> = Promise.resolve()
let resolveLiveDone: (() => void) | null = null
let requestSeq = 0
let deliverySeq = 0

const LIVE_INTERVAL_MS = 10000
const MAX_PENDING_NEW = 99

const hasActiveFilters = computed(() => (
  Boolean(filterOutcome.value)
  || Boolean(filterEvent.value.trim())
  || Boolean(filterTicket.value.trim())
))

const copyLabel = computed(() => {
  if (copyState.value === 'copied') return 'Copied'
  if (copyState.value === 'failed') return 'Copy failed — select the secret'
  return 'Copy secret'
})

const pendingNewLabel = computed(() => {
  if (pendingNewCount.value >= MAX_PENDING_NEW) {
    return `${MAX_PENDING_NEW}+ new deliveries`
  }
  return pendingNewCount.value === 1 ? '1 new delivery' : `${pendingNewCount.value} new deliveries`
})

function resetPendingNew() {
  pendingNewIds.clear()
  pendingNewCount.value = 0
}

function rememberPending(rows: GitWebhookDelivery[]) {
  for (const row of rows) {
    if (pendingNewIds.size >= MAX_PENDING_NEW) break
    pendingNewIds.add(row.id)
  }
  pendingNewCount.value = pendingNewIds.size
}

function deliveriesAreVisible(): boolean {
  const section = deliveriesSection.value
  if (!section || typeof section.getBoundingClientRect !== 'function') return true
  const rect = section.getBoundingClientRect()
  // jsdom and a not-yet-measured element report a zero rect; treat as visible.
  if (!rect || (rect.width === 0 && rect.height === 0)) return true
  const viewport = typeof window === 'undefined' ? 0 : window.innerHeight
  return rect.bottom > 0 && rect.top < viewport
}

function formatDate(raw?: string | null): string {
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`
}

const createdAtLabel = computed(() => formatDate(info.value?.createdAt))

function messageFor(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function clearSecret() {
  secret.value = ''
  copyState.value = 'idle'
}

function deliveryFilters() {
  return {
    outcome: (filterOutcome.value || null) as GitWebhookDelivery['outcome'] | null,
    event: filterEvent.value.trim() || null,
    ticketId: filterTicket.value.trim() || null,
  }
}

async function loadDeliveries(append = false): Promise<boolean> {
  const seq = ++deliverySeq
  deliveriesLoading.value = true
  deliveriesError.value = ''
  try {
    const page = await listWebhookDeliveries(props.projectId, props.provider, {
      limit: 10,
      before: append ? deliveries.value[deliveries.value.length - 1]?.id : null,
      ...deliveryFilters(),
    })
    if (seq !== deliverySeq) return false
    deliveries.value = append
      ? [...deliveries.value, ...page.deliveries]
      : page.deliveries
    hasMore.value = page.hasMore
    // Reloading from the top replaces any buffered badge; paging appends keep it.
    if (!append) resetPendingNew()
    return true
  } catch (err) {
    if (seq !== deliverySeq) return false
    deliveriesError.value = messageFor(err, 'Could not load webhook deliveries')
    return false
  } finally {
    if (seq === deliverySeq) deliveriesLoading.value = false
  }
}

function stopLive() {
  if (liveTimer !== null) {
    clearInterval(liveTimer)
    liveTimer = null
  }
  liveEnabled.value = false
  // Keep liveInFlight: a pending request still owns the single poll slot until
  // its finally clears it, even across a quick off/on toggle.
}

function startLive() {
  if (liveTimer !== null) return
  liveEnabled.value = true
  liveTimer = setInterval(() => { void pollLive() }, LIVE_INTERVAL_MS)
}

function toggleLive() {
  if (liveEnabled.value) stopLive()
  else startLive()
}

async function fetchNewest(): Promise<boolean> {
  if (liveInFlight || applyInFlight || !liveEnabled.value || !info.value) return false
  liveInFlight = true
  liveDone = new Promise((resolve) => { resolveLiveDone = resolve })
  // A filter change or reload bumps deliverySeq; a response started before it
  // must not prepend rows for the previous filter set.
  const seq = deliverySeq
  const projectId = props.projectId
  const provider = props.provider
  try {
    const page = await listWebhookDeliveries(projectId, provider, {
      limit: 10,
      before: null,
      ...deliveryFilters(),
    })
    if (
      seq !== deliverySeq
      || !liveEnabled.value
      || projectId !== props.projectId
      || provider !== props.provider
    ) return false
    // Update rows we already show (an outcome can move received -> applied).
    const incoming = new Map(page.deliveries.map(row => [row.id, row]))
    const known = new Set(deliveries.value.map(row => row.id))
    const fresh = page.deliveries.filter(row => !known.has(row.id))
    let updated = false
    const merged = deliveries.value.map((row) => {
      const next = incoming.get(row.id)
      if (!next) return row
      updated = true
      return next
    })
    if (deliveriesAreVisible()) {
      // The list is in view: show new rows and drop any accumulated badge.
      if (pendingNewCount.value > 0) resetPendingNew()
      if (fresh.length > 0 || updated) {
        deliveries.value = [...fresh, ...merged]
      }
    } else {
      // Leave the visible rows untouched and count each new delivery once.
      if (fresh.length > 0) rememberPending(fresh)
      if (updated) deliveries.value = merged
    }
    return true
  } catch {
    // A failed poll/apply must not disturb the list or clear the badge.
    return false
  } finally {
    liveInFlight = false
    resolveLiveDone?.()
    resolveLiveDone = null
  }
}

async function pollLive() {
  await fetchNewest()
}

async function applyNewDeliveries() {
  if (applyInFlight) return
  // Reload from the newest row instead of prepending a bounded page: this makes
  // every counted delivery reachable through the normal Load more cursor and
  // sets hasMore from the fresh page. The badge clears only on success.
  applyInFlight = true
  try {
    // fg-100: a poll already in flight owns newer rows; let it merge before
    // this reload so its older snapshot cannot replace them. New polls are
    // skipped while applyInFlight is set.
    if (liveInFlight) await liveDone
    await loadDeliveries(false)
  } finally {
    applyInFlight = false
  }
}

function retryDeliveries() {
  // A paging failure keeps the rows and re-reads the next page; a failed
  // first page or filter request reloads from the top.
  void loadDeliveries(deliveries.value.length > 0 && hasMore.value)
}

function applyFilters() {
  if (!info.value) return
  resetPendingNew()
  deliveries.value = []
  hasMore.value = false
  deliveriesError.value = ''
  void loadDeliveries(false)
}

function clearFilters() {
  filterOutcome.value = ''
  filterEvent.value = ''
  filterTicket.value = ''
  applyFilters()
}

async function load() {
  const seq = ++requestSeq
  stopLive()
  loading.value = true
  rotating.value = false
  error.value = ''
  // Drop the previous provider's state immediately so a switch never shows a
  // stale URL/actions, and invalidate any in-flight delivery page.
  info.value = null
  resetPendingNew()
  deliveries.value = []
  hasMore.value = false
  deliveriesError.value = ''
  deliveriesLoading.value = false
  filterOutcome.value = ''
  filterEvent.value = ''
  filterTicket.value = ''
  deliverySeq++
  clearSecret()
  try {
    const loaded = await getWebhookInfo(props.projectId, props.provider)
    if (seq !== requestSeq) return
    if (!loaded) {
      info.value = null
      error.value = 'Could not load webhook settings'
      return
    }
    info.value = loaded
    void loadDeliveries(false)
  } catch (err) {
    if (seq !== requestSeq) return
    info.value = null
    error.value = messageFor(err, 'Could not load webhook settings')
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

async function rotate() {
  const seq = ++requestSeq
  rotating.value = true
  error.value = ''
  clearSecret()
  try {
    const rotated = await rotateWebhookSecret(props.projectId, props.provider)
    if (seq !== requestSeq) return
    info.value = rotated
    secret.value = rotated.secret
  } catch (err) {
    if (seq !== requestSeq) return
    error.value = messageFor(err, 'Could not rotate the webhook secret')
  } finally {
    if (seq === requestSeq) rotating.value = false
  }
}

async function copySecret() {
  if (!secret.value) return
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
    await navigator.clipboard.writeText(secret.value)
    copyState.value = 'copied'
  } catch {
    copyState.value = 'failed'
  }
}

watch(
  () => [props.projectId, props.provider],
  () => { void load() },
  { immediate: true },
)

onBeforeUnmount(() => {
  stopLive()
  clearSecret()
})
</script>

<style scoped>
.webhook-card {
  margin-top: 1.5rem;
  padding: 1rem 1.25rem;
  border: 1px solid var(--color-border, #ddd);
  border-radius: 8px;
}

.webhook-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.webhook-header h2 { margin: 0; font-size: 1.1rem; }

.webhook-status {
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  background: var(--color-surface-muted, #f2f2f2);
  color: var(--color-text-muted, #666);
  font-size: 0.8rem;
  white-space: nowrap;
}

.webhook-status.configured { background: var(--color-success-bg, #e6f4ea); color: var(--color-success, #1e7b34); }

.webhook-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.75rem;
  margin-top: 0.75rem;
}

.webhook-label { min-width: 7rem; color: var(--color-text-muted, #666); font-size: 0.85rem; }

.webhook-value { word-break: break-all; font-family: var(--font-mono, monospace); font-size: 0.85rem; }

.webhook-muted { color: var(--color-text-muted, #666); font-family: inherit; }

.webhook-note { margin: 0.25rem 0 0; color: var(--color-text-muted, #666); font-size: 0.85rem; }

.webhook-error { margin-top: 0.75rem; color: var(--color-danger, #b3261e); font-size: 0.85rem; }

.webhook-warning { color: var(--color-danger, #b3261e); }

.webhook-warning-action { margin-top: 0.5rem; }

.webhook-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  margin-top: 1rem;
}

.webhook-secret {
  display: grid;
  gap: 0.5rem;
  justify-items: start;
  margin-top: 1rem;
  padding: 0.75rem;
  border: 1px dashed var(--color-warning, #a15c00);
  border-radius: 6px;
  background: var(--color-warning-bg, #fff8e5);
}

.webhook-secret-value {
  word-break: break-all;
  font-family: var(--font-mono, monospace);
  font-size: 0.85rem;
}

.webhook-deliveries {
  margin-top: 1.25rem;
  border-top: 1px solid var(--color-border, #ddd);
  padding-top: 1rem;
}

.webhook-deliveries-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.5rem;
}

.webhook-deliveries-header h3 {
  margin: 0;
  font-size: 0.95rem;
}

.webhook-deliveries-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.webhook-error-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}

.webhook-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.6rem;
  margin-bottom: 0.75rem;
}

.webhook-filter {
  display: grid;
  gap: 0.2rem;
  font-size: 0.8rem;
  color: var(--color-text-muted, #666);
}

.webhook-filter input,
.webhook-filter select {
  padding: 0.3rem 0.4rem;
  border: 1px solid var(--color-border, #ddd);
  border-radius: 4px;
  font-size: 0.85rem;
}

.webhook-delivery-list {
  display: grid;
  gap: 0.4rem;
  margin: 0 0 0.75rem;
  padding: 0;
  list-style: none;
}

.webhook-delivery-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 0.85rem;
}

.webhook-delivery-event {
  font-family: var(--font-mono, monospace);
}

.webhook-delivery-outcome {
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: var(--color-surface-muted, #f2f2f2);
  color: var(--color-text-muted, #666);
  font-size: 0.75rem;
}

.webhook-delivery-outcome.applied { background: var(--color-success-bg, #e6f4ea); color: var(--color-success, #1e7b34); }
.webhook-delivery-outcome.failed { background: var(--color-danger-bg, #fdecea); color: var(--color-danger, #b3261e); }
.webhook-delivery-outcome.ignored { background: var(--color-warning-bg, #fff8e5); color: var(--color-warning, #a15c00); }

.webhook-delivery-meta {
  color: var(--color-text-muted, #666);
}
</style>
