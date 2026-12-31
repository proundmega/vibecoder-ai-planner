<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { IntakeProposal, IntakeRefinement } from '@/api/intake'

const props = defineProps<{
  proposal: IntakeProposal
  refinements: IntakeRefinement[]
  loading: boolean
  refining: boolean
  applyingId: string | null
  error: string | null
  successMessage: string | null
}>()

const emit = defineEmits<{
  (e: 'refine', feedback: string): void
  (e: 'apply', refinement: IntakeRefinement): void
  (e: 'discard', refinement: IntakeRefinement): void
}>()

const feedback = ref('')
const localError = ref('')

const isDraft = computed(() => props.proposal.status === 'draft')
const canSubmit = computed(() => (
  isDraft.value && !props.refining && feedback.value.trim().length > 0
))

watch(
  () => props.proposal.id,
  () => {
    feedback.value = ''
    localError.value = ''
  },
)

function refinementProvenance(refinement: IntakeRefinement): string {
  const meta = refinement.metadata || {}
  const parts: string[] = []
  if (refinement.provider || refinement.model) {
    parts.push(`${refinement.provider || 'provider'}/${refinement.model || 'model'}`)
  }
  if (meta.costUsd !== undefined && meta.costUsd !== null) {
    parts.push(`Cost $${Number(meta.costUsd).toFixed(6)}`)
  }
  if (meta.tokensIn !== undefined || meta.tokensOut !== undefined) {
    parts.push(`Tokens ${meta.tokensIn || 0} in / ${meta.tokensOut || 0} out`)
  }
  if (meta.turn !== undefined && meta.maxTurns !== undefined) {
    parts.push(`Turn ${meta.turn}/${meta.maxTurns}`)
  }
  return parts.join(' · ')
}

function diffSummaryText(refinement: IntakeRefinement): string {
  const summary = refinement.diff?.summary || {}
  const parts = [
    `${summary.proposedCount ?? refinement.proposedItems?.length ?? 0} items`,
    `+${summary.added ?? 0} added`,
    `-${summary.removed ?? 0} removed`,
    `~${summary.modified ?? 0} modified`,
  ]
  return parts.join(' · ')
}

function isStale(refinement: IntakeRefinement): boolean {
  return refinement.status === 'proposed' && refinement.baseRevision !== props.proposal.revision
}

function submitRefinement(): void {
  localError.value = ''
  const trimmed = feedback.value.trim()
  if (!trimmed) {
    localError.value = 'Describe the refinement you want before requesting it'
    return
  }
  if (trimmed.length > 4000) {
    localError.value = 'Feedback must be at most 4000 characters'
    return
  }
  if (!isDraft.value || props.refining) return
  emit('refine', trimmed)
  feedback.value = ''
}
</script>

<template>
  <section class="refinement-panel" data-testid="intake-refinement-panel">
    <header class="refinement-header">
      <div>
        <h2>Refine roadmap with AI</h2>
        <p class="hint">
          Ask for a critique and revised roadmap. Suggestions are drafts: applying a revision is
          explicit and never creates tickets.
        </p>
      </div>
      <span v-if="refinements.length > 0" class="count" data-testid="intake-refinement-count">
        {{ refinements.length }} turn{{ refinements.length === 1 ? '' : 's' }}
      </span>
    </header>

    <p v-if="error" class="error" data-testid="intake-refinement-error">{{ error }}</p>
    <p v-if="successMessage" class="success" data-testid="intake-refinement-success">
      {{ successMessage }}
    </p>

    <form
      v-if="isDraft"
      class="refinement-form"
      data-testid="intake-refinement-form"
      @submit.prevent="submitRefinement"
    >
      <label>
        Refinement feedback
        <textarea
          v-model="feedback"
          rows="3"
          maxlength="4000"
          placeholder="e.g. Split the auth work, add a migration task, and lower the estimate for the UI item"
          data-testid="intake-refinement-feedback"
          :disabled="refining"
        />
      </label>
      <p v-if="localError" class="error" data-testid="intake-refinement-local-error">{{ localError }}</p>
      <button
        type="submit"
        class="btn-primary"
        data-testid="intake-refinement-submit"
        :disabled="!canSubmit"
      >
        {{ refining ? 'Reviewing…' : 'Request refinement' }}
      </button>
    </form>
    <p v-else class="hint" data-testid="intake-refinement-locked">
      Refinements can only be requested for draft proposals.
    </p>

    <p v-if="loading" class="hint" data-testid="intake-refinement-loading">
      Loading refinement history…
    </p>
    <p
      v-else-if="refinements.length === 0"
      class="hint"
      data-testid="intake-refinement-empty"
    >
      No refinement turns yet.
    </p>

    <div v-else class="refinement-list">
      <article
        v-for="(refinement, index) in refinements"
        :key="refinement.id"
        class="refinement-card"
        :data-testid="`intake-refinement-${index}`"
      >
        <header class="card-header">
          <div>
            <strong>Turn {{ refinement.turn }}</strong>
            <span class="status-badge" :class="refinement.status">
              {{ refinement.status }}
            </span>
          </div>
          <span class="provenance">{{ refinementProvenance(refinement) }}</span>
        </header>

        <p class="feedback" data-testid="intake-refinement-feedback-text">
          <strong>Feedback:</strong> {{ refinement.feedback }}
        </p>

        <template v-if="refinement.status === 'proposed'">
          <p v-if="refinement.summary" class="summary" data-testid="intake-refinement-summary">
            {{ refinement.summary }}
          </p>
          <div
            v-if="refinement.critique?.issues?.length"
            class="critique"
            data-testid="intake-refinement-critique"
          >
            <p v-if="refinement.critique.summary" class="critique-summary">
              {{ refinement.critique.summary }}
            </p>
            <ul>
              <li
                v-for="(issue, issueIndex) in refinement.critique.issues"
                :key="issueIndex"
                :class="['issue', issue.severity]"
              >
                <strong>{{ issue.severity.toUpperCase() }}:</strong> {{ issue.title }} — {{ issue.detail }}
                <span v-if="issue.itemIndex !== undefined"> (item {{ issue.itemIndex + 1 }})</span>
              </li>
            </ul>
          </div>
          <div
            v-if="refinement.proposedItems?.length"
            class="proposed-items"
            data-testid="intake-refinement-proposed-items"
          >
            <h4>Proposed items ({{ refinement.proposedItems.length }})</h4>
            <ol>
              <li
                v-for="(item, itemIndex) in refinement.proposedItems"
                :key="itemIndex"
                data-testid="intake-refinement-proposed-item"
              >
                <strong>{{ item.title }}</strong>
                <span v-if="item.priority" class="item-meta"> · {{ item.priority }}</span>
                <span v-if="item.template" class="item-meta"> · {{ item.template }}</span>
                <span v-if="item.estimate != null" class="item-meta"> · {{ item.estimate }} pts</span>
                <span v-if="item.dependsOn?.length" class="item-meta">
                  · depends on {{ item.dependsOn.map(i => `#${i + 1}`).join(', ') }}
                </span>
              </li>
            </ol>
          </div>
          <p class="diff-summary" data-testid="intake-refinement-diff-summary">
            {{ diffSummaryText(refinement) }}
          </p>
          <div
            v-if="refinement.diff?.changes?.length"
            class="diff-changes"
            data-testid="intake-refinement-diff-changes"
          >
            <ul>
              <li
                v-for="(change, changeIndex) in refinement.diff.changes"
                :key="changeIndex"
                data-testid="intake-refinement-diff-change"
              >
                <strong>{{ change.type }}</strong> #{{ change.index + 1 }} {{ change.title || '' }}
                <span v-if="change.previousTitle"> (was {{ change.previousTitle }})</span>
                <span v-if="change.fields?.length"> — {{ change.fields.join(', ') }}</span>
              </li>
            </ul>
          </div>
          <p v-if="isStale(refinement)" class="error" data-testid="intake-refinement-stale">
            Based on revision {{ refinement.baseRevision }}; current revision is
            {{ proposal.revision }}. Request a fresh refinement before applying.
          </p>
          <div class="card-actions">
            <button
              type="button"
              class="btn-apply"
              data-testid="intake-refinement-apply"
              :disabled="!isDraft || applyingId !== null || isStale(refinement)"
              @click="emit('apply', refinement)"
            >
              {{ applyingId === refinement.id ? 'Applying…' : 'Apply revision' }}
            </button>
            <button
              type="button"
              class="btn-discard"
              data-testid="intake-refinement-discard"
              :disabled="!isDraft || applyingId !== null"
              @click="emit('discard', refinement)"
            >
              Discard
            </button>
          </div>
        </template>

        <template v-else-if="refinement.status === 'failed'">
          <p class="error" data-testid="intake-refinement-failure">
            <strong v-if="refinement.failureCode">{{ refinement.failureCode }}:</strong>
            {{ refinement.failureMessage || 'Refinement failed' }}
          </p>
        </template>

        <p v-else-if="refinement.status === 'applied'" class="applied-note">
          Applied as revision {{ refinement.appliedRevision }}.
        </p>
        <p v-else-if="refinement.status === 'discarded'" class="discarded-note">
          Discarded — the draft was not changed.
        </p>
        <p v-else class="hint">Generating refinement suggestion…</p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.refinement-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 10px;
  padding: 16px;
  background: var(--color-bg, #fff);
}

.refinement-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.refinement-header h2 {
  margin: 0 0 4px;
  font-size: 18px;
}

.hint {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
}

.count {
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
  white-space: nowrap;
}

.refinement-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.refinement-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
}

.refinement-form textarea {
  padding: 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  font-size: 14px;
  color: var(--color-text, #1f2937);
  background: var(--color-bg, #fff);
}

.btn-primary {
  align-self: flex-start;
  padding: 8px 14px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: white;
  cursor: pointer;
  font-size: 13px;
}

.btn-primary:disabled,
.card-actions button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.error {
  margin: 0;
  color: var(--color-danger, #dc2626);
}

.success {
  margin: 0;
  color: #047857;
}

.refinement-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.refinement-card {
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--color-surface, #f8fafc);
}

.card-header {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.status-badge {
  margin-left: 8px;
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 12px;
  text-transform: capitalize;
}

.provenance {
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.feedback,
.summary,
.critique-summary,
.diff-summary {
  margin: 0;
  font-size: 13px;
}

.critique ul {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 13px;
}

.issue.blocking {
  color: #b91c1c;
}

.issue.warning {
  color: #92400e;
}

.card-actions {
  display: flex;
  gap: 8px;
}

.card-actions button {
  padding: 6px 10px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  background: var(--color-bg, #fff);
}

.btn-apply {
  background: #10b981 !important;
  border-color: #10b981 !important;
  color: white;
}

.applied-note {
  margin: 0;
  font-size: 13px;
  color: #065f46;
}

.discarded-note {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
}
</style>
