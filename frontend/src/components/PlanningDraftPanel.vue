<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  applyPlanningDraft,
  discardPlanningDraft,
  generatePlanningDraft,
  type ApplyPlanningDraftResult,
  type PlanningDraft,
} from '@/api/planningDraft'

const props = defineProps<{
  ticketId: string
  fileKey: string
}>()

const emit = defineEmits<{
  (e: 'applied', payload: ApplyPlanningDraftResult): void
}>()

const guidance = ref('')
const generating = ref(false)
const applying = ref(false)
const discarding = ref(false)
const error = ref('')
const message = ref('')
const draft = ref<PlanningDraft | null>(null)

const canGenerate = computed(() => (
  Boolean(props.ticketId && props.fileKey) && !generating.value && !applying.value
))

const provenance = computed(() => {
  const current = draft.value
  if (!current) return ''
  const meta = current.metadata || {}
  const parts: string[] = []
  if (current.provider || current.model) {
    parts.push(`${current.provider || 'provider'}/${current.model || 'model'}`)
  }
  if (meta.costUsd !== undefined && meta.costUsd !== null) {
    parts.push(`Cost $${Number(meta.costUsd).toFixed(6)}`)
  }
  if (meta.tokensIn !== undefined || meta.tokensOut !== undefined) {
    parts.push(`Tokens ${meta.tokensIn || 0} in / ${meta.tokensOut || 0} out`)
  }
  if (meta.requiredSections?.length) {
    parts.push(`Sections: ${meta.requiredSections.join(', ')}`)
  }
  return parts.join(' · ')
})

watch(
  () => [props.ticketId, props.fileKey] as const,
  () => {
    draft.value = null
    guidance.value = ''
    error.value = ''
    message.value = ''
  },
)

async function handleGenerate(): Promise<void> {
  error.value = ''
  message.value = ''
  if (!canGenerate.value) return
  if (guidance.value.length > 4000) {
    error.value = 'Guidance must be at most 4000 characters'
    return
  }
  generating.value = true
  try {
    const payload: { fileKey: string; guidance?: string } = { fileKey: props.fileKey }
    const trimmed = guidance.value.trim()
    if (trimmed) payload.guidance = trimmed
    draft.value = await generatePlanningDraft(props.ticketId, payload)
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Could not draft the planning document'
  } finally {
    generating.value = false
  }
}

async function handleApply(): Promise<void> {
  if (!draft.value || draft.value.status !== 'draft') return
  applying.value = true
  error.value = ''
  message.value = ''
  try {
    const result = await applyPlanningDraft(
      props.ticketId,
      draft.value.id,
      draft.value.baseVersion ?? 0,
    )
    draft.value = result.draft
    message.value = `Draft applied as version ${result.file.version}`
    emit('applied', result)
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Could not apply the planning draft'
  } finally {
    applying.value = false
  }
}

async function handleDiscard(): Promise<void> {
  if (!draft.value || draft.value.status !== 'draft') return
  discarding.value = true
  error.value = ''
  message.value = ''
  try {
    draft.value = await discardPlanningDraft(props.ticketId, draft.value.id)
    message.value = 'Draft discarded — planning file not changed'
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Could not discard the planning draft'
  } finally {
    discarding.value = false
  }
}
</script>

<template>
  <section class="planning-draft-panel" data-testid="planning-draft-panel">
    <header class="draft-header">
      <div>
        <h5>AI planning draft</h5>
        <p class="hint">
          Draft a bounded update for {{ fileKey }} including assumptions and failure modes. The
          draft is a preview only; nothing is saved or approved until you apply it.
        </p>
      </div>
    </header>

    <label class="guidance-field">
      Guidance (optional)
      <textarea
        v-model="guidance"
        rows="2"
        maxlength="4000"
        placeholder="e.g. Focus on rollback, migration risk and test strategy"
        data-testid="planning-draft-guidance"
        :disabled="generating || applying"
      />
    </label>

    <p v-if="error" class="error" data-testid="planning-draft-error">{{ error }}</p>
    <p v-if="message" class="success" data-testid="planning-draft-success">{{ message }}</p>

    <div class="draft-actions">
      <button
        type="button"
        class="btn-draft"
        data-testid="planning-draft-generate"
        :disabled="!canGenerate"
        @click="handleGenerate"
      >
        {{ generating ? 'Drafting…' : 'Draft with AI' }}
      </button>
    </div>
    <p v-if="generating" class="hint" data-testid="planning-draft-generating">
      Generating a bounded planning draft preview…
    </p>

    <div v-if="draft" class="draft-preview" data-testid="planning-draft-preview">
      <div class="preview-header">
        <span class="status-badge" :class="draft.status">{{ draft.status }}</span>
        <span class="provenance" data-testid="planning-draft-provenance">{{ provenance }}</span>
      </div>

      <div
        v-if="draft.diff?.changed"
        class="diff-summary"
        data-testid="planning-draft-diff-summary"
      >
        +{{ draft.diff.added || 0 }} / -{{ draft.diff.removed || 0 }} line(s)
      </div>
      <pre
        v-if="draft.diff?.preview"
        class="diff-preview"
        data-testid="planning-draft-diff"
      >{{ draft.diff.preview }}</pre>
      <pre class="content-preview" data-testid="planning-draft-content">{{ draft.content }}</pre>

      <div v-if="draft.status === 'draft'" class="draft-actions">
        <button
          type="button"
          class="btn-apply"
          data-testid="planning-draft-apply"
          :disabled="applying || discarding"
          @click="handleApply"
        >
          {{ applying ? 'Applying…' : 'Apply draft to planning file' }}
        </button>
        <button
          type="button"
          class="btn-discard"
          data-testid="planning-draft-discard"
          :disabled="applying || discarding"
          @click="handleDiscard"
        >
          {{ discarding ? 'Discarding…' : 'Discard draft' }}
        </button>
      </div>
      <p v-else class="hint" data-testid="planning-draft-closed">
        This draft is {{ draft.status }} and cannot be applied again.
      </p>
    </div>
  </section>
</template>

<style scoped>
.planning-draft-panel {
  margin-top: 14px;
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--color-surface, #f8fafc);
}

.draft-header h5 {
  margin: 0 0 4px;
  font-size: 14px;
}

.hint {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.guidance-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.guidance-field textarea {
  padding: 6px 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  font-size: 13px;
  color: var(--color-text, #1f2937);
  background: var(--color-bg, #fff);
}

.draft-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.draft-actions button {
  padding: 6px 10px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  background: var(--color-bg, #fff);
}

.btn-draft {
  background: #2563eb !important;
  border-color: #2563eb !important;
  color: white;
}

.btn-apply {
  background: #10b981 !important;
  border-color: #10b981 !important;
  color: white;
}

.draft-actions button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.error {
  margin: 0;
  color: var(--color-danger, #dc2626);
  font-size: 13px;
}

.success {
  margin: 0;
  color: #047857;
  font-size: 13px;
}

.draft-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.preview-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.status-badge {
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 12px;
  text-transform: capitalize;
}

.provenance,
.diff-summary {
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.diff-preview,
.content-preview {
  margin: 0;
  max-height: 240px;
  overflow: auto;
  padding: 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border, #e2e8f0);
  background: var(--color-bg, #fff);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.content-preview {
  max-height: 320px;
}
</style>
