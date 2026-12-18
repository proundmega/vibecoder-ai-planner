<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  fetchTicketCiBuilds,
  fetchTicketReviewChecks,
  type CiBuild,
  type TicketReviewChecks,
} from '@/api/ci'

const props = withDefaults(defineProps<{
  ticketId: string
  hasReview?: boolean
  refreshKey?: number
}>(), {
  hasReview: false,
  refreshKey: 0,
})

const builds = ref<CiBuild[]>([])
const configured = ref(false)
const enabled = ref(false)
const checks = ref<TicketReviewChecks | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const checksError = ref<string | null>(null)

const gateState = computed(() => checks.value?.gate?.state || checks.value?.state || '')
const gateLabel = computed(() => {
  switch (gateState.value) {
    case 'success': return 'Checks passing'
    case 'failure': return 'Checks failing'
    case 'pending': return 'Checks pending'
    case 'skipped': return 'Checks not required'
    case 'unsupported': return 'Checks unsupported'
    case 'none': return 'No checks reported'
    default: return gateState.value || 'Checks unknown'
  }
})
const gateClass = computed(() => {
  switch (gateState.value) {
    case 'success': return 'good'
    case 'failure': return 'bad'
    case 'pending':
    case 'unsupported': return 'warn'
    default: return 'neutral'
  }
})
const gateReason = computed(() => checks.value?.gate?.reason || '')
const missingRequired = computed(() => (
  Array.isArray(checks.value?.gate?.missing) ? checks.value?.gate?.missing ?? [] : []
))
const checkRows = computed(() => (
  Array.isArray(checks.value?.checks) ? checks.value?.checks ?? [] : []
))

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function shortSha(value?: string | null): string {
  if (!value) return ''
  return String(value).slice(0, 12)
}

function checkLabel(state?: string | null): string {
  switch (state) {
    case 'success': return 'Passing'
    case 'failure': return 'Failing'
    case 'pending': return 'Pending'
    default: return state || 'Unknown'
  }
}

function checkClass(state?: string | null): string {
  switch (state) {
    case 'success': return 'good'
    case 'failure': return 'bad'
    case 'pending': return 'warn'
    default: return 'neutral'
  }
}

function statusClass(status?: string | null): string {
  switch (status) {
    case 'success': return 'good'
    case 'failure':
    case 'error':
    case 'aborted': return 'bad'
    case 'queued':
    case 'running': return 'warn'
    default: return 'neutral'
  }
}

function linkable(url?: string | null): boolean {
  return typeof url === 'string' && /^https?:\/\//i.test(url)
}

async function load(): Promise<void> {
  if (!props.ticketId) return
  loading.value = true
  error.value = null
  checksError.value = null
  try {
    const response = await fetchTicketCiBuilds(props.ticketId, { limit: 10 })
    builds.value = Array.isArray(response?.builds) ? response.builds : []
    configured.value = Boolean(response?.configured)
    enabled.value = Boolean(response?.enabled)
  } catch (err) {
    error.value = errorMessage(err, 'Could not load CI builds')
    builds.value = []
    configured.value = false
    enabled.value = false
  }

  if (props.hasReview) {
    try {
      const response = await fetchTicketReviewChecks(props.ticketId)
      if (!response || typeof response !== 'object' || Array.isArray(response)
          || !Array.isArray(response.checks)) {
        throw new Error('Unexpected review checks response')
      }
      checks.value = response
    } catch (err) {
      checksError.value = errorMessage(err, 'Could not load review checks')
      checks.value = null
    }
  } else {
    checks.value = null
  }
  loading.value = false
}

onMounted(load)
watch(() => [props.ticketId, props.hasReview, props.refreshKey], load)
</script>

<template>
  <section class="ticket-ci-panel">
    <div class="panel-heading">
      <h3>Jenkins CI</h3>
      <button type="button" class="btn-small" :disabled="loading" @click="load">
        Refresh
      </button>
    </div>

    <div v-if="loading" class="muted">Loading CI status…</div>
    <template v-else>
      <p v-if="error" class="error">{{ error }}</p>

      <div class="status-row">
        <span class="badge" :class="configured ? 'good' : 'neutral'">
          {{ configured ? 'Configured' : 'Not configured' }}
        </span>
        <span v-if="configured" class="badge" :class="enabled ? 'good' : 'neutral'">
          {{ enabled ? 'Enabled' : 'Disabled' }}
        </span>
      </div>

      <div class="checks">
        <h4>Review checks</h4>
        <p v-if="!hasReview" class="muted">No review request linked yet.</p>
        <p v-else-if="checksError" class="error">{{ checksError }}</p>
        <p v-else-if="!checks" class="muted">No review checks available.</p>
        <template v-else>
          <div class="status-row">
            <span class="badge" :class="gateClass">{{ gateLabel }}</span>
            <span v-if="gateReason" class="muted mono">{{ gateReason }}</span>
            <span v-if="checks.headSha" class="muted mono">{{ shortSha(checks.headSha) }}</span>
          </div>
          <p v-if="missingRequired.length" class="warn-text">
            Missing: {{ missingRequired.join(', ') }}
          </p>
          <ul v-if="checkRows.length" class="check-list">
            <li v-for="check in checkRows" :key="check.name">
              <span class="badge" :class="checkClass(check.state)">
                {{ checkLabel(check.state) }}
              </span>
              <span>{{ check.name }}</span>
              <span v-if="check.missing" class="muted">missing</span>
              <span v-else-if="check.buildNumber" class="muted">build #{{ check.buildNumber }}</span>
            </li>
          </ul>
          <p v-else class="muted">No checks reported.</p>
        </template>
      </div>

      <div class="builds">
        <h4>Recent builds</h4>
        <p v-if="!configured" class="muted">Jenkins CI is not configured for this project.</p>
        <p v-else-if="builds.length === 0" class="muted">No CI builds yet.</p>
        <ul v-else class="build-list">
          <li v-for="build in builds" :key="build.id">
            <span class="badge" :class="statusClass(build.status)">{{ build.status }}</span>
            <span>{{ build.checkName || build.jobPath }}</span>
            <span v-if="build.buildNumber" class="muted">#{{ build.buildNumber }}</span>
            <span class="muted mono">{{ shortSha(build.headSha) }}</span>
            <a
              v-if="linkable(build.buildUrl)"
              :href="build.buildUrl || undefined"
              target="_blank"
              rel="noopener"
            >Open build</a>
            <span v-if="build.errorCode" class="error-code">{{ build.errorCode }}</span>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style scoped>
.ticket-ci-panel {
  border: 1px solid var(--border-color, #ddd);
  border-radius: 8px;
  padding: 1rem;
  margin-top: 1rem;
}
.panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.panel-heading h3, .checks h4, .builds h4 { margin: 0; }
.status-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin: 0.75rem 0;
}
.badge {
  display: inline-block;
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  font-size: 0.8rem;
  background: #eee;
}
.badge.good { background: #e6f4ea; color: #1e6b35; }
.badge.warn { background: #fff4d6; color: #8a5a00; }
.badge.bad { background: #fde8e8; color: #9b1c1c; }
.badge.neutral { background: #eee; color: #555; }
.muted { color: var(--text-muted, #666); }
.mono { font-family: monospace; font-size: 0.8rem; }
.error, .error-code { color: #9b1c1c; }
.warn-text { color: #8a5a00; }
.checks, .builds { margin-top: 1rem; }
.check-list, .build-list { margin: 0.5rem 0 0; padding: 0; list-style: none; }
.check-list li, .build-list li {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  padding: 0.3rem 0;
  border-top: 1px solid var(--border-color, #eee);
}
.btn-small {
  cursor: pointer;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  padding: 0.25rem 0.6rem;
  background: transparent;
}
</style>
