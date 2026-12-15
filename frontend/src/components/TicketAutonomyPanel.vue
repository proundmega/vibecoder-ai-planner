<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  decideTicketAutonomy,
  fetchTicketAutonomy,
  vetoTicketAutonomy,
  type AutonomyDecision,
  type TicketAutonomy,
} from '@/api/autonomy'

const props = withDefaults(defineProps<{
  ticketId: string
  canVeto?: boolean
  canEvaluate?: boolean
}>(), {
  canVeto: false,
  canEvaluate: false,
})

const state = ref<TicketAutonomy | null>(null)
const loading = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const vetoReason = ref('')

const modeLabel = computed(() => {
  const mode = state.value?.policy?.mode || 'off'
  return {
    off: 'Human only',
    shadow: 'Shadow',
    auto_approve: 'Auto-approve',
    auto_merge_low_risk: 'Low-risk merge',
  }[mode]
})

const latestMerge = computed(() => (
  state.value?.decisions?.find(
    decision => decision.decision === 'merged'
      && (decision.merge_commit_sha || decision.revert_incident_id),
  ) || null
))

async function load() {
  if (!props.ticketId) return
  loading.value = true
  error.value = null
  try {
    const data = await fetchTicketAutonomy(props.ticketId)
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.policy) {
      throw new Error('Unexpected autonomy response')
    }
    state.value = data
  } catch (err) {
    error.value = (err as Error)?.message || 'Could not load autonomy state'
    state.value = null
  } finally {
    loading.value = false
  }
}

async function evaluate() {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    const result = await decideTicketAutonomy(props.ticketId)
    const label = {
      would_merge: 'Would merge',
      allow: 'Merge allowed',
      downgraded: 'Downgraded to human',
      human: 'Human review',
      vetoed: 'Vetoed',
      merged: 'Merged',
      auto_approve: 'Auto-approved',
    }[result.decision] || result.decision
    notice.value = `Decision recorded: ${label}.`
    await load()
  } catch (err) {
    error.value = (err as Error)?.message || 'Could not evaluate autonomy'
  } finally {
    busy.value = false
  }
}

async function veto() {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    await vetoTicketAutonomy(props.ticketId, vetoReason.value)
    vetoReason.value = ''
    notice.value = 'Autonomy vetoed for this ticket.'
    await load()
  } catch (err) {
    error.value = (err as Error)?.message || 'Could not veto autonomy'
  } finally {
    busy.value = false
  }
}

function decisionLabel(decision: AutonomyDecision): string {
  return {
    human: 'Human review',
    allow: 'Merge allowed',
    would_merge: 'Would merge',
    merged: 'Merged',
    downgraded: 'Downgraded to human',
    vetoed: 'Vetoed',
    auto_approve: 'Auto-approved',
  }[decision.decision] || decision.decision
}

function decisionClass(decision: AutonomyDecision): string {
  if (decision.decision === 'would_merge'
      || decision.decision === 'allow'
      || decision.decision === 'merged'
      || decision.decision === 'auto_approve') return 'good'
  if (decision.decision === 'vetoed' || decision.decision === 'downgraded') return 'warn'
  return 'neutral'
}

function shortRef(value: string | null | undefined): string {
  if (!value) return ''
  return String(value).slice(0, 12)
}

function decisionDetails(decision: AutonomyDecision): Array<{ label: string; value: string }> {
  const details: Array<{ label: string; value: string }> = []
  if (decision.actor_type) {
    const actor = decision.actor_id ? `${decision.actor_type} #${decision.actor_id}` : decision.actor_type
    details.push({ label: 'Actor', value: actor })
  }
  if (decision.reviewed_sha) {
    details.push({ label: 'Reviewed SHA', value: shortRef(decision.reviewed_sha) })
  }
  if (decision.merge_queue_id) {
    details.push({ label: 'Queue', value: shortRef(decision.merge_queue_id) })
  }
  if (decision.merge_commit_sha) {
    details.push({ label: 'Merge commit', value: shortRef(decision.merge_commit_sha) })
  }
  if (decision.revert_incident_id) {
    details.push({ label: 'Revert incident', value: shortRef(decision.revert_incident_id) })
  }
  return details
}

onMounted(load)
watch(() => props.ticketId, load)
</script>

<template>
  <section class="autonomy-panel">
    <div class="panel-heading">
      <h3>Autonomy</h3>
      <button type="button" class="btn-small" :disabled="loading || busy" @click="load">
        Refresh
      </button>
    </div>

    <div v-if="loading" class="muted">Loading autonomy state…</div>
    <div v-else-if="error" class="error">{{ error }}</div>
    <template v-else-if="state">
      <div class="summary-row">
        <span class="badge" :class="state.policy.mode">{{ modeLabel }}</span>
        <span v-if="state.killSwitch?.active || state.policy.killSwitch" class="badge danger">Kill switch on</span>
        <span v-if="latestMerge?.revert_incident_id" class="badge danger">
          Reverted (incident {{ shortRef(latestMerge.revert_incident_id) }})
        </span>
        <span v-else-if="latestMerge?.merge_commit_sha" class="badge good">
          Merged {{ shortRef(latestMerge.merge_commit_sha) }}
        </span>
        <span v-if="state.specRevision" class="muted mono">
          spec {{ state.specRevision.slice(0, 12) }}
        </span>
      </div>

      <div v-if="notice" class="success">{{ notice }}</div>

      <div class="grid">
        <article class="card">
          <h4>Spec review</h4>
          <p v-if="!state.review" class="muted">No spec review recorded yet.</p>
          <template v-else>
            <p>
              <span class="badge" :class="state.review.verdict">{{ state.review.verdict }}</span>
              <span class="muted">round {{ state.review.round }}</span>
            </p>
            <p v-if="state.review.findings?.length === 0" class="muted">
              No findings.
            </p>
            <ul v-else class="finding-list">
              <li v-for="(finding, index) in state.review.findings" :key="index">
                <span class="severity" :class="finding.severity">{{ finding.severity }}</span>
                <span>{{ finding.message }}</span>
              </li>
            </ul>
          </template>
        </article>

        <article class="card">
          <h4>Assessment</h4>
          <p v-if="!state.assessment" class="muted">No effort/risk assessment yet.</p>
          <template v-else>
            <dl class="score-grid">
              <div><dt>Effort</dt><dd>{{ state.assessment.effort }}</dd></div>
              <div><dt>Risk</dt><dd>{{ state.assessment.risk }}</dd></div>
              <div><dt>Confidence</dt><dd>{{ Number(state.assessment.confidence).toFixed(2) }}</dd></div>
              <div><dt>Band</dt><dd>{{ state.assessment.band }}</dd></div>
            </dl>
            <p v-if="state.assessment.missing_info?.length" class="warn-text">
              Missing information: {{ state.assessment.missing_info.join(', ') }}
            </p>
            <p class="rationale">{{ state.assessment.rationale }}</p>
          </template>
        </article>
      </div>

      <div class="decisions">
        <div class="panel-heading">
          <h4>Recent decisions</h4>
          <button
            v-if="canEvaluate"
            type="button"
            class="btn-small"
            :disabled="busy"
            @click="evaluate"
          >
            {{ busy ? 'Working…' : 'Evaluate autonomy decision' }}
          </button>
        </div>
        <p v-if="!state.decisions?.length" class="muted">No decisions recorded yet.</p>
        <ul v-else class="decision-list">
          <li v-for="decision in state.decisions.slice(0, 5)" :key="decision.id">
            <span class="badge" :class="decisionClass(decision)">{{ decisionLabel(decision) }}</span>
            <span class="muted">{{ decision.mode }}</span>
            <dl v-if="decisionDetails(decision).length" class="decision-meta">
              <div v-for="detail in decisionDetails(decision)" :key="detail.label">
                <dt>{{ detail.label }}</dt>
                <dd class="mono">{{ detail.value }}</dd>
              </div>
            </dl>
            <ul v-if="decision.reasons?.length" class="reason-list">
              <li v-for="reason in decision.reasons" :key="reason.code">{{ reason.message }}</li>
            </ul>
          </li>
        </ul>
      </div>

      <form v-if="canVeto" class="veto" @submit.prevent="veto">
        <input
          v-model="vetoReason"
          type="text"
          maxlength="500"
          placeholder="Reason (optional)"
          :disabled="busy"
        />
        <button type="submit" class="btn-danger" :disabled="busy">Veto autonomy</button>
      </form>
    </template>
  </section>
</template>

<style scoped>
.autonomy-panel { border: 1px solid var(--border-color, #ddd); border-radius: 8px; padding: 1rem; margin-top: 1rem; }
.panel-heading { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.panel-heading h3, .panel-heading h4 { margin: 0; }
.summary-row { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin: 0.75rem 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.75rem; }
.card { border: 1px solid var(--border-color, #eee); border-radius: 6px; padding: 0.75rem; }
.card h4 { margin-top: 0; }
.badge { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.8rem; background: #eee; }
.badge.off, .badge.request_changes, .badge.danger, .badge.warn { background: #fde8e8; color: #9b1c1c; }
.badge.shadow, .badge.good { background: #e6f4ea; color: #1e6b35; }
.badge.approve { background: #e6f4ea; color: #1e6b35; }
.muted { color: var(--text-muted, #666); }
.mono { font-family: monospace; font-size: 0.8rem; }
.finding-list, .decision-list, .reason-list { margin: 0.35rem 0 0; padding-left: 1.1rem; }
.decision-meta { display: flex; flex-wrap: wrap; gap: 0.25rem 0.75rem; margin: 0.25rem 0 0; font-size: 0.8rem; }
.decision-meta div { display: flex; gap: 0.25rem; }
.decision-meta dt { color: var(--text-muted, #666); }
.decision-meta dd { margin: 0; }
.severity { font-weight: 600; margin-right: 0.35rem; text-transform: uppercase; font-size: 0.7rem; }
.severity.blocking { color: #9b1c1c; }
.severity.warning { color: #8a5a00; }
.score-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.35rem; margin: 0; }
.score-grid dt { color: var(--text-muted, #666); font-size: 0.75rem; }
.score-grid dd { margin: 0; font-weight: 600; }
.rationale { margin: 0.5rem 0 0; font-size: 0.9rem; }
.decisions { margin-top: 1rem; }
.veto { display: flex; gap: 0.5rem; margin-top: 1rem; }
.veto input { flex: 1; }
.error { color: #9b1c1c; }
.success { color: #1e6b35; margin: 0.5rem 0; }
.warn-text { color: #8a5a00; }
.btn-small, .btn-danger, .btn-secondary {
  cursor: pointer;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  padding: 0.35rem 0.7rem;
  background: #fff;
  font: inherit;
}
.btn-small { font-size: 0.85rem; }
.btn-danger { background: #b42318; border-color: #b42318; color: #fff; }
.btn-secondary { background: #f3f4f6; }
.btn-small:disabled, .btn-danger:disabled, .btn-secondary:disabled { opacity: 0.6; cursor: not-allowed; }
</style>
