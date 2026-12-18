<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  fetchReviewMergeability,
  mergeTicketReview,
  type MergeReviewResult,
  type ReviewGateStatus,
} from '@/api/git'

const props = withDefaults(defineProps<{
  ticketId: string
  status?: string | null
  phase?: string | null
  reviewedSha?: string | null
  canMerge?: boolean
}>(), {
  status: null,
  phase: null,
  reviewedSha: null,
  canMerge: false,
})

const emit = defineEmits<{
  (event: 'merged', result: MergeReviewResult): void
}>()

const confirming = ref(false)
const merging = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const reviewGate = ref<ReviewGateStatus | null>(null)
const gateLoading = ref(false)

const canShow = computed(() => (
  props.canMerge === true
  && props.status === 'review'
  && props.phase === 'human_approval'
  && Boolean(props.reviewedSha)
))
const shortSha = computed(() => (
  props.reviewedSha ? String(props.reviewedSha).slice(0, 12) : ''
))
const gateLabel = computed(() => {
  const gate = reviewGate.value
  if (!gate) return ''
  if (gate.mode === 'off' || gate.state === 'disabled') return 'Review gate disabled'
  if (gate.state === 'approved') {
    const model = gate.reviewer?.model ? ` (${gate.reviewer.model})` : ''
    return `Review approved by agent${model}`
  }
  const reason = gate.reason ? ` — ${gate.reason}` : ''
  return `Review gate blocked${reason}`
})

async function loadReviewGate(): Promise<void> {
  if (!canShow.value) {
    reviewGate.value = null
    return
  }
  gateLoading.value = true
  try {
    const mergeability = await fetchReviewMergeability(props.ticketId)
    reviewGate.value = mergeability?.reviewGate || null
  } catch {
    reviewGate.value = null
  } finally {
    gateLoading.value = false
  }
}

watch(
  () => [props.ticketId, props.status, props.phase, props.reviewedSha, props.canMerge],
  loadReviewGate,
  { immediate: true },
)

function short(value?: string | null): string {
  return value ? String(value).slice(0, 12) : ''
}

function errorMessage(err: unknown): string {
  const value = err as Error & { details?: { reason?: string | null; state?: string | null } }
  let message = value?.message || 'Could not merge the review'
  const reason = value?.details?.reason
  if (reason) message += ` (${reason})`
  return message
}

async function submitMerge(): Promise<void> {
  if (!props.reviewedSha) return
  merging.value = true
  error.value = null
  notice.value = null
  try {
    const result = await mergeTicketReview(props.ticketId, props.reviewedSha)
    if (result?.queued) {
      notice.value = 'Merge queued.'
    } else if (result?.alreadyMerged) {
      notice.value = result.externalMerge
        ? 'This was merged externally.'
        : result.mergeCommitSha
          ? `Review was already merged (${short(result.mergeCommitSha)}).`
          : 'Review was already merged.'
    } else {
      notice.value = result?.mergeCommitSha
        ? `Merged (${short(result.mergeCommitSha)}).`
        : 'Merged.'
    }
    confirming.value = false
    emit('merged', result)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    merging.value = false
  }
}
</script>

<template>
  <section v-if="canShow" class="ticket-merge-action">
    <div class="merge-row">
      <div>
        <h3>Merge</h3>
        <p class="muted">
          Approved head: <span class="mono">{{ shortSha }}</span>
        </p>
        <p v-if="gateLoading" class="muted">Checking review gate…</p>
        <p v-else-if="reviewGate" class="gate-status" :class="reviewGate.state">
          {{ gateLabel }}
        </p>
      </div>
      <button
        v-if="!confirming"
        type="button"
        class="btn-primary"
        :disabled="merging"
        @click="confirming = true; error = null; notice = null"
      >
        Merge pull request
      </button>
    </div>

    <div v-if="confirming" class="merge-confirm">
      <p>
        Merge the approved review at <span class="mono">{{ shortSha }}</span>?
        The backend checks the phase, exact head, required checks and merge
        queue before calling the provider.
      </p>
      <div class="merge-actions">
        <button
          type="button"
          class="btn-primary"
          :disabled="merging"
          @click="submitMerge"
        >
          {{ merging ? 'Merging…' : 'Confirm merge' }}
        </button>
        <button
          type="button"
          class="btn-secondary"
          :disabled="merging"
          @click="confirming = false"
        >
          Cancel
        </button>
      </div>
    </div>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="notice" class="success">{{ notice }}</p>
  </section>
</template>

<style scoped>
.ticket-merge-action {
  border: 1px solid var(--border-color, #ddd);
  border-radius: 8px;
  padding: 1rem;
  margin-top: 1rem;
}
.merge-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.merge-row h3 { margin: 0; }
.muted { color: var(--text-muted, #666); margin: 0.25rem 0 0; }
.gate-status { margin: 0.25rem 0 0; font-size: 0.9rem; }
.gate-status.approved { color: #1e6b35; }
.gate-status.blocked { color: #9b1c1c; }
.mono { font-family: monospace; font-size: 0.85rem; }
.merge-confirm {
  margin-top: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--border-color, #eee);
}
.merge-actions {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.btn-primary, .btn-secondary {
  padding: 0.5rem 0.9rem;
  border-radius: 6px;
  border: 1px solid var(--border-color, #ccc);
  cursor: pointer;
}
.btn-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #fff;
}
.btn-primary:disabled, .btn-secondary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.btn-secondary { background: transparent; }
.error { color: #9b1c1c; }
.success { color: #1e6b35; }
</style>
