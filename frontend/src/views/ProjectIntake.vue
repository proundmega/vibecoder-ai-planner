<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  applyIntakeRefinement,
  approveIntakeProposal,
  discardIntakeRefinement,
  generateIntakeProposal,
  listIntakeRefinements,
  refineIntakeProposal,
  rejectIntakeProposal,
  updateIntakeDraft,
  type IntakeConstraints,
  type IntakeItem,
  type IntakeProposal,
  type IntakeRefinement,
} from '@/api/intake'
import { listTemplates } from '@/api/templates'
import IntakeDraftEditor from '@/components/IntakeDraftEditor.vue'
import IntakeRefinementPanel from '@/components/IntakeRefinementPanel.vue'

const route = useRoute()
const projectId = computed(() => String(route.params.id))

const BUILTIN_TEMPLATES = ['architecture', 'technical', 'simple', 'specification']
const templateOptions = ref<string[]>([...BUILTIN_TEMPLATES])

const idea = ref('')
const maxItems = ref(20)
const defaultTemplate = ref('simple')
const baseBranch = ref('')
const budgetCapUsd = ref<string | number>('')

const generating = ref(false)
const saving = ref(false)
const formError = ref('')
const actionError = ref('')
const successMessage = ref('')
const proposal = ref<IntakeProposal | null>(null)

const refinements = ref<IntakeRefinement[]>([])
const refinementLoading = ref(false)
const refining = ref(false)
const applyingRefinementId = ref<string | null>(null)
const refinementError = ref('')
const refinementMessage = ref('')

const generationError = computed(() => {
  const meta = proposal.value?.generationMetadata || {}
  return meta.failureMessage
    || meta.failureCode
    || 'Intake proposal generation failed'
})

async function loadTemplates(): Promise<void> {
  try {
    const templates = await listTemplates(projectId.value)
    const names = Array.isArray(templates)
      ? templates.map(template => template.name).filter(Boolean)
      : []
    templateOptions.value = [...new Set([...BUILTIN_TEMPLATES, ...names])]
    if (!templateOptions.value.includes(defaultTemplate.value)) {
      defaultTemplate.value = templateOptions.value[0] || 'simple'
    }
  } catch {
    templateOptions.value = [...BUILTIN_TEMPLATES]
  }
}

onMounted(loadTemplates)
watch(projectId, () => {
  proposal.value = null
  formError.value = ''
  actionError.value = ''
  successMessage.value = ''
  refinements.value = []
  refinementError.value = ''
  refinementMessage.value = ''
  loadTemplates()
})

function buildConstraints(): IntakeConstraints | string {
  const parsedMax = Number(maxItems.value)
  if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 50) {
    return 'Max items must be an integer between 1 and 50'
  }
  const constraints: IntakeConstraints = {
    maxItems: parsedMax,
    defaultTemplate: defaultTemplate.value,
  }
  const branch = baseBranch.value.trim()
  if (branch) {
    if (branch.length > 200) return 'Base branch must be at most 200 characters'
    constraints.baseBranch = branch
  }
  const rawCap = String(budgetCapUsd.value ?? '').trim()
  if (rawCap !== '') {
    const cap = Number(rawCap)
    if (!Number.isFinite(cap) || cap < 0 || cap > 1000) {
      return 'Budget cap must be between 0 and 1000 USD'
    }
    constraints.budgetCapUsd = cap
  }
  return constraints
}

async function handleGenerate(): Promise<void> {
  formError.value = ''
  actionError.value = ''
  successMessage.value = ''
  const trimmedIdea = idea.value.trim()
  if (!trimmedIdea) {
    formError.value = 'Describe the project idea first'
    return
  }
  if (trimmedIdea.length > 10000) {
    formError.value = 'Idea must be at most 10000 characters'
    return
  }
  const constraints = buildConstraints()
  if (typeof constraints === 'string') {
    formError.value = constraints
    return
  }
  generating.value = true
  try {
    proposal.value = await generateIntakeProposal(projectId.value, {
      idea: trimmedIdea,
      constraints,
    })
    refinements.value = []
    refinementError.value = ''
    refinementMessage.value = ''
    if (proposal.value && proposal.value.status !== 'failed') {
      await loadRefinements()
    }
  } catch (err) {
    formError.value = err instanceof Error ? err.message : 'Could not generate the roadmap proposal'
  } finally {
    generating.value = false
  }
}

async function loadRefinements(): Promise<void> {
  if (!proposal.value) return
  refinementLoading.value = true
  refinementError.value = ''
  try {
    refinements.value = await listIntakeRefinements(projectId.value, proposal.value.id)
  } catch (err) {
    refinementError.value = err instanceof Error
      ? err.message
      : 'Could not load refinement history'
  } finally {
    refinementLoading.value = false
  }
}

async function handleRefine(feedback: string): Promise<void> {
  if (!proposal.value || proposal.value.status !== 'draft') return
  refining.value = true
  refinementError.value = ''
  refinementMessage.value = ''
  try {
    const refinement = await refineIntakeProposal(
      projectId.value,
      proposal.value.id,
      proposal.value.revision,
      feedback,
    )
    const existing = refinements.value.filter(item => item.id !== refinement.id)
    refinements.value = [...existing, refinement].sort((a, b) => a.turn - b.turn)
    if (refinement.status === 'proposed') {
      refinementMessage.value = 'Refinement suggestion ready for review'
    } else if (refinement.status === 'failed') {
      const code = refinement.failureCode
      const message = refinement.failureMessage || 'Refinement failed'
      refinementError.value = code ? `${code}: ${message}` : message
    }
  } catch (err) {
    refinementError.value = err instanceof Error ? err.message : 'Could not refine the roadmap'
  } finally {
    refining.value = false
  }
}

async function handleApplyRefinement(refinement: IntakeRefinement): Promise<void> {
  if (!proposal.value || proposal.value.status !== 'draft') return
  applyingRefinementId.value = refinement.id
  refinementError.value = ''
  refinementMessage.value = ''
  actionError.value = ''
  successMessage.value = ''
  try {
    const result = await applyIntakeRefinement(
      projectId.value,
      proposal.value.id,
      refinement.id,
      proposal.value.revision,
    )
    proposal.value = result.proposal
    refinements.value = refinements.value.map(item => (
      item.id === result.refinement.id ? result.refinement : item
    ))
    refinementMessage.value = `Applied refinement as revision ${result.proposal.revision}`
  } catch (err) {
    refinementError.value = err instanceof Error ? err.message : 'Could not apply the refinement'
  } finally {
    applyingRefinementId.value = null
  }
}

async function handleDiscardRefinement(refinement: IntakeRefinement): Promise<void> {
  if (!proposal.value || proposal.value.status !== 'draft') return
  applyingRefinementId.value = refinement.id
  refinementError.value = ''
  refinementMessage.value = ''
  try {
    const discarded = await discardIntakeRefinement(
      projectId.value,
      proposal.value.id,
      refinement.id,
    )
    refinements.value = refinements.value.map(item => (
      item.id === discarded.id ? discarded : item
    ))
    refinementMessage.value = 'Refinement discarded'
  } catch (err) {
    refinementError.value = err instanceof Error ? err.message : 'Could not discard the refinement'
  } finally {
    applyingRefinementId.value = null
  }
}

async function handleSave(payload: { expectedRevision: number; items: IntakeItem[] }): Promise<void> {
  if (!proposal.value) return
  saving.value = true
  actionError.value = ''
  successMessage.value = ''
  try {
    proposal.value = await updateIntakeDraft(projectId.value, proposal.value.id, {
      expectedRevision: payload.expectedRevision,
      items: payload.items,
    })
    successMessage.value = 'Draft saved'
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Could not save the draft'
  } finally {
    saving.value = false
  }
}

async function handleApprove(payload: {
  expectedRevision: number
  items?: IntakeItem[]
  dirty?: boolean
}): Promise<void> {
  if (!proposal.value) return
  saving.value = true
  actionError.value = ''
  successMessage.value = ''
  try {
    let expectedRevision = payload.expectedRevision
    if (payload.dirty && payload.items) {
      proposal.value = await updateIntakeDraft(projectId.value, proposal.value.id, {
        expectedRevision,
        items: payload.items,
      })
      expectedRevision = proposal.value.revision
    }
    proposal.value = await approveIntakeProposal(
      projectId.value,
      proposal.value.id,
      expectedRevision,
    )
    successMessage.value = 'Roadmap approved and tickets created'
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Could not approve the roadmap'
  } finally {
    saving.value = false
  }
}

async function handleReject(payload: { expectedRevision: number; reason: string }): Promise<void> {
  if (!proposal.value) return
  saving.value = true
  actionError.value = ''
  successMessage.value = ''
  try {
    proposal.value = await rejectIntakeProposal(
      projectId.value,
      proposal.value.id,
      payload.expectedRevision,
      payload.reason,
    )
    successMessage.value = 'Proposal rejected'
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Could not reject the proposal'
  } finally {
    saving.value = false
  }
}

function startNewProposal(): void {
  proposal.value = null
  actionError.value = ''
  successMessage.value = ''
  formError.value = ''
  refinements.value = []
  refinementError.value = ''
  refinementMessage.value = ''
}
</script>

<template>
  <div class="project-intake" data-testid="project-intake">
    <header class="intake-header">
      <h1>Project Intake</h1>
      <p class="subtitle">
        Describe a project idea, review the bounded roadmap draft, and approve it to create backlog tickets.
      </p>
    </header>

    <form
      v-if="!proposal || proposal.status === 'failed'"
      class="intake-form"
      data-testid="intake-form"
      @submit.prevent="handleGenerate"
    >
      <label>
        Project idea
        <textarea
          v-model="idea"
          rows="6"
          maxlength="10000"
          placeholder="Describe what you want to build and any important constraints…"
          data-testid="intake-idea"
          :disabled="generating"
        />
      </label>

      <div class="form-grid">
        <label>
          Max items
          <input
            v-model.number="maxItems"
            type="number"
            min="1"
            max="50"
            data-testid="intake-max-items"
            :disabled="generating"
          />
        </label>
        <label>
          Default template
          <select
            v-model="defaultTemplate"
            data-testid="intake-default-template"
            :disabled="generating"
          >
            <option v-for="template in templateOptions" :key="template" :value="template">
              {{ template }}
            </option>
          </select>
        </label>
        <label>
          Base branch (optional)
          <input
            v-model="baseBranch"
            type="text"
            maxlength="200"
            placeholder="main"
            data-testid="intake-base-branch"
            :disabled="generating"
          />
        </label>
        <label>
          Budget cap USD (optional)
          <input
            v-model="budgetCapUsd"
            type="number"
            min="0"
            max="1000"
            step="0.01"
            placeholder="Uses project policy"
            data-testid="intake-budget-cap"
            :disabled="generating"
          />
        </label>
      </div>

      <p class="hint">
        Generation is bounded by the project provider, privacy and budget policy. Proposals are
        drafts and never create tickets until you explicitly approve the roadmap.
      </p>
      <p v-if="formError" class="error" data-testid="intake-form-error">{{ formError }}</p>
      <button
        type="submit"
        class="btn-primary"
        data-testid="intake-generate"
        :disabled="generating"
      >
        {{ generating ? 'Generating…' : 'Generate roadmap' }}
      </button>
      <p v-if="generating" class="generating" data-testid="intake-generating">
        Generating a bounded roadmap proposal…
      </p>
    </form>

    <div
      v-if="proposal && proposal.status === 'failed'"
      class="failed-banner"
      data-testid="intake-generation-failed"
    >
      <strong v-if="proposal.generationMetadata?.failureCode">
        Generation failed ({{ proposal.generationMetadata.failureCode }}):
      </strong>
      <strong v-else>Generation failed:</strong>
      {{ generationError }}
      <div class="failed-actions">
        <button type="button" data-testid="intake-reset" @click="startNewProposal">
          Start a new proposal
        </button>
      </div>
    </div>

    <template v-if="proposal && proposal.status !== 'failed'">
      <div class="toolbar">
        <button type="button" data-testid="intake-new-proposal" @click="startNewProposal">
          Start new proposal
        </button>
      </div>
      <IntakeDraftEditor
        :proposal="proposal"
        :saving="saving"
        :error="actionError"
        :success-message="successMessage"
        :template-options="templateOptions"
        @save="handleSave"
        @approve="handleApprove"
        @reject="handleReject"
      />
      <IntakeRefinementPanel
        :proposal="proposal"
        :refinements="refinements"
        :loading="refinementLoading"
        :refining="refining"
        :applying-id="applyingRefinementId"
        :error="refinementError || null"
        :success-message="refinementMessage || null"
        @refine="handleRefine"
        @apply="handleApplyRefinement"
        @discard="handleDiscardRefinement"
      />
    </template>
  </div>
</template>

<style scoped>
.project-intake {
  max-width: 1000px;
  margin: 0 auto;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.intake-header h1 {
  margin: 0 0 6px;
  font-size: 26px;
}

.subtitle {
  margin: 0;
  color: var(--color-text-secondary, #64748b);
}

.intake-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 10px;
  padding: 16px;
  background: var(--color-bg, #fff);
}

.intake-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
}

.intake-form textarea,
.intake-form input,
.intake-form select {
  padding: 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  font-size: 14px;
  color: var(--color-text, #1f2937);
  background: var(--color-bg, #fff);
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 12px;
}

.hint {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
}

.error {
  margin: 0;
  color: var(--color-danger, #dc2626);
}

.btn-primary {
  align-self: flex-start;
  padding: 9px 16px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: white;
  cursor: pointer;
  font-size: 14px;
}

.btn-primary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.generating {
  margin: 0;
  color: var(--color-text-secondary, #64748b);
}

.failed-banner {
  border: 1px solid #fca5a5;
  background: #fef2f2;
  color: #991b1b;
  border-radius: 8px;
  padding: 12px;
}

.failed-actions {
  margin-top: 8px;
}

.toolbar {
  display: flex;
  justify-content: flex-end;
}

.toolbar button,
.failed-actions button {
  padding: 7px 12px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  background: var(--color-surface, #f8fafc);
  cursor: pointer;
}
</style>
