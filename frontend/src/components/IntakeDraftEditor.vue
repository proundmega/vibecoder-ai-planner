<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { IntakeItem, IntakeProposal } from '@/api/intake'

const props = defineProps<{
  proposal: IntakeProposal
  saving: boolean
  error: string | null
  successMessage: string | null
  templateOptions: string[]
}>()

const emit = defineEmits<{
  (e: 'save', payload: { expectedRevision: number; items: IntakeItem[] }): void
  (e: 'approve', payload: {
    expectedRevision: number
    items: IntakeItem[]
    dirty: boolean
  }): void
  (e: 'reject', payload: { expectedRevision: number; reason: string }): void
}>()

const draftItems = ref<IntakeItem[]>([])
const criteriaDrafts = ref<string[]>([])
const confirming = ref<'approve' | 'reject' | null>(null)
const rejectReason = ref('')

function cloneItems(items: IntakeItem[]): IntakeItem[] {
  const fallbackTemplate = props.proposal.constraints.defaultTemplate || 'simple'
  return items.map(item => ({
    ...item,
    acceptanceCriteria: [...(item.acceptanceCriteria || [])],
    dependsOn: [...(item.dependsOn || [])],
    template: item.template || fallbackTemplate,
  }))
}

function resetFromProposal(): void {
  draftItems.value = cloneItems(props.proposal.items || [])
  criteriaDrafts.value = draftItems.value.map(item => item.acceptanceCriteria.join('\n'))
  confirming.value = null
  rejectReason.value = ''
}

watch(
  () => [props.proposal.id, props.proposal.revision] as const,
  resetFromProposal,
  { immediate: true },
)

const isDraft = computed(() => props.proposal.status === 'draft')

const isApproved = computed(() => props.proposal.status === 'approved')

const isRejected = computed(() => props.proposal.status === 'rejected')

const provenance = computed(() => {
  const meta = props.proposal.generationMetadata || {}
  const parts: string[] = []
  if (props.proposal.provider || props.proposal.model) {
    parts.push(`${props.proposal.provider || 'provider'}/${props.proposal.model || 'model'}`)
  }
  if (meta.costUsd !== undefined && meta.costUsd !== null) {
    parts.push(`Cost $${Number(meta.costUsd).toFixed(6)}`)
  }
  if (meta.budgetCapUsd !== undefined && meta.budgetCapUsd !== null) {
    parts.push(`cap $${Number(meta.budgetCapUsd).toFixed(4)}`)
  }
  if (meta.tokensIn !== undefined || meta.tokensOut !== undefined) {
    parts.push(`Tokens ${meta.tokensIn || 0} in / ${meta.tokensOut || 0} out`)
  }
  if (meta.durationMs !== undefined && meta.durationMs !== null) {
    parts.push(`${meta.durationMs}ms`)
  }
  if (meta.attempts !== undefined) parts.push(`${meta.attempts} attempt(s)`)
  return parts.join(' · ')
})

function cycleDetected(items: IntakeItem[]): boolean {
  const visiting = new Set<number>()
  const visited = new Set<number>()
  const visit = (index: number): boolean => {
    if (visiting.has(index)) return true
    if (visited.has(index)) return false
    visiting.add(index)
    for (const dep of items[index]?.dependsOn || []) {
      if (dep >= 0 && dep < items.length && visit(dep)) return true
    }
    visiting.delete(index)
    visited.add(index)
    return false
  }
  return items.some((_, index) => visit(index))
}

const validationIssues = computed(() => {
  const issues: string[] = []
  const titles = new Map<string, number>()
  draftItems.value.forEach((item, index) => {
    const title = item.title.trim()
    if (!title) {
      issues.push(`Item ${index + 1}: title is required`)
    } else {
      const key = title.toLowerCase()
      if (titles.has(key)) issues.push(`Item ${index + 1}: duplicate title "${title}"`)
      else titles.set(key, index)
    }
    if (!item.description.trim()) issues.push(`Item ${index + 1}: description is required`)
    const criteria = (criteriaDrafts.value[index] || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
    if (criteria.length === 0) {
      issues.push(`Item ${index + 1}: at least one acceptance criterion is required`)
    }
    if (!Number.isInteger(item.estimate) || item.estimate < 1 || item.estimate > 100) {
      issues.push(`Item ${index + 1}: estimate must be an integer between 1 and 100`)
    }
    if (!item.rationale.trim()) issues.push(`Item ${index + 1}: rationale is required`)
    for (const dep of item.dependsOn) {
      if (dep === index) issues.push(`Item ${index + 1}: cannot depend on itself`)
      else if (!Number.isInteger(dep) || dep < 0 || dep >= draftItems.value.length) {
        issues.push(`Item ${index + 1}: invalid dependency index ${dep}`)
      }
    }
  })
  if (cycleDetected(draftItems.value)) issues.push('Dependency cycle detected')
  return issues
})

const canSubmit = computed(() => (
  isDraft.value && !props.saving && validationIssues.value.length === 0
))

function normalizeItem(item: IntakeItem): IntakeItem {
  return {
    title: item.title.trim(),
    description: item.description.trim(),
    acceptanceCriteria: (item.acceptanceCriteria || [])
      .map(line => String(line).trim())
      .filter(Boolean),
    priority: item.priority,
    estimate: Number(item.estimate),
    risk: item.risk,
    rationale: item.rationale.trim(),
    dependsOn: [...(item.dependsOn || [])].sort((a, b) => a - b),
    template: item.template || props.proposal.constraints.defaultTemplate || 'simple',
  }
}

function normalizedItems(): IntakeItem[] {
  return draftItems.value.map((item, index) => normalizeItem({
    ...item,
    acceptanceCriteria: (criteriaDrafts.value[index] || '').split(/\r?\n/),
  }))
}

const isDirty = computed(() => {
  if (!isDraft.value) return false
  const saved = (props.proposal.items || []).map(normalizeItem)
  return JSON.stringify(normalizedItems()) !== JSON.stringify(saved)
})

function addItem(): void {
  if (!isDraft.value || draftItems.value.length >= 50) return
  draftItems.value.push({
    title: '',
    description: '',
    acceptanceCriteria: [],
    priority: 'medium',
    estimate: 1,
    risk: 'medium',
    rationale: '',
    dependsOn: [],
    template: props.proposal.constraints.defaultTemplate || 'simple',
  })
  criteriaDrafts.value.push('')
}

function removeItem(index: number): void {
  if (!isDraft.value || draftItems.value.length <= 1) return
  draftItems.value.splice(index, 1)
  criteriaDrafts.value.splice(index, 1)
  for (const item of draftItems.value) {
    item.dependsOn = [...new Set(item.dependsOn
      .filter(dep => dep !== index)
      .map(dep => (dep > index ? dep - 1 : dep)))]
  }
}

function toggleDependency(item: IntakeItem, dependencyIndex: number, checked: boolean): void {
  if (!isDraft.value) return
  const next = new Set(item.dependsOn)
  if (checked) next.add(dependencyIndex)
  else next.delete(dependencyIndex)
  item.dependsOn = [...next].sort((a, b) => a - b)
}

function onDependencyChange(item: IntakeItem, dependencyIndex: number, event: Event): void {
  const target = event.target as HTMLInputElement | null
  toggleDependency(item, dependencyIndex, Boolean(target?.checked))
}

function handleSave(): void {
  if (!canSubmit.value) return
  emit('save', {
    expectedRevision: props.proposal.revision,
    items: normalizedItems(),
  })
}

function requestApprove(): void {
  if (!canSubmit.value) return
  confirming.value = 'approve'
}

function confirmApprove(): void {
  if (!canSubmit.value || confirming.value !== 'approve') return
  emit('approve', {
    expectedRevision: props.proposal.revision,
    items: normalizedItems(),
    dirty: isDirty.value,
  })
  confirming.value = null
}

function requestReject(): void {
  if (!isDraft.value || props.saving) return
  confirming.value = 'reject'
}

function confirmReject(): void {
  const reason = rejectReason.value.trim()
  if (!reason || props.saving) return
  emit('reject', {
    expectedRevision: props.proposal.revision,
    reason,
  })
  confirming.value = null
  rejectReason.value = ''
}

const createdTickets = computed(() => {
  if (Array.isArray(props.proposal.createdTickets) && props.proposal.createdTickets.length > 0) {
    return props.proposal.createdTickets
  }
  return (props.proposal.createdTicketIds || []).map((ticketId, index) => ({
    index,
    ticketId,
    title: props.proposal.items?.[index]?.title || `Ticket #${ticketId}`,
    template: props.proposal.items?.[index]?.template || null,
  }))
})
</script>

<template>
  <section class="intake-editor" data-testid="intake-editor">
    <header class="editor-header">
      <div>
        <h2>Draft roadmap</h2>
        <p class="idea-preview">{{ proposal.idea }}</p>
      </div>
      <div class="editor-meta">
        <span class="status-badge" :class="proposal.status">{{ proposal.status }}</span>
        <span>Revision {{ proposal.revision }}</span>
      </div>
    </header>

    <p v-if="provenance" class="provenance" data-testid="intake-provenance">
      {{ provenance }}
    </p>

    <p v-if="successMessage" class="success" data-testid="intake-success">
      {{ successMessage }}
    </p>
    <p v-if="error" class="error" data-testid="intake-action-error">{{ error }}</p>

    <div
      v-if="isDraft && validationIssues.length > 0"
      class="validation-issues"
      data-testid="intake-validation-issues"
    >
      <strong>Fix validation issues before saving or approving:</strong>
      <ul>
        <li v-for="issue in validationIssues" :key="issue">{{ issue }}</li>
      </ul>
    </div>

    <div v-if="isRejected" class="rejected-banner" data-testid="intake-rejected">
      <strong>Proposal rejected.</strong>
      <span v-if="proposal.rejectionReason"> {{ proposal.rejectionReason }}</span>
    </div>

    <div v-if="isApproved" class="approved-banner" data-testid="intake-approved">
      <strong>Roadmap approved.</strong>
      <p>Created tickets:</p>
      <ul class="created-links" data-testid="intake-approved-links">
        <li v-for="ticket in createdTickets" :key="ticket.ticketId">
          <router-link :to="`/projects/${proposal.projectId}/tickets/${ticket.ticketId}`">
            {{ ticket.title || `Ticket #${ticket.ticketId}` }}
          </router-link>
          <span v-if="ticket.template" class="template-label"> · {{ ticket.template }}</span>
        </li>
      </ul>
      <router-link
        :to="`/projects/${proposal.projectId}/tickets`"
        class="board-link"
        data-testid="intake-board-link"
      >
        Open project board
      </router-link>
    </div>

    <div class="items-list">
      <article
        v-for="(item, index) in draftItems"
        :key="index"
        class="item-card"
        :data-testid="`intake-item-${index}`"
      >
        <div class="item-header">
          <h3>Item {{ index + 1 }}</h3>
          <button
            v-if="isDraft && draftItems.length > 1"
            type="button"
            class="btn-remove"
            :data-testid="`intake-remove-item-${index}`"
            :disabled="saving"
            @click="removeItem(index)"
          >
            Remove
          </button>
        </div>

        <label>
          Title
          <input
            v-model="item.title"
            type="text"
            maxlength="200"
            :data-testid="`intake-title-${index}`"
            :disabled="!isDraft || saving"
          />
        </label>

        <label>
          Description
          <textarea
            v-model="item.description"
            rows="3"
            maxlength="2000"
            :data-testid="`intake-description-${index}`"
            :disabled="!isDraft || saving"
          />
        </label>

        <label>
          Acceptance criteria (one per line)
          <textarea
            v-model="criteriaDrafts[index]"
            rows="3"
            :data-testid="`intake-criteria-${index}`"
            :disabled="!isDraft || saving"
          />
        </label>

        <div class="field-row">
          <label>
            Priority
            <select
              v-model="item.priority"
              :data-testid="`intake-priority-${index}`"
              :disabled="!isDraft || saving"
            >
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
              <option value="critical">critical</option>
              <option value="urgent">urgent</option>
            </select>
          </label>
          <label>
            Estimate
            <input
              v-model.number="item.estimate"
              type="number"
              min="1"
              max="100"
              :data-testid="`intake-estimate-${index}`"
              :disabled="!isDraft || saving"
            />
          </label>
          <label>
            Risk
            <select
              v-model="item.risk"
              :data-testid="`intake-risk-${index}`"
              :disabled="!isDraft || saving"
            >
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
              <option value="critical">critical</option>
            </select>
          </label>
          <label>
            Template
            <select
              v-model="item.template"
              :data-testid="`intake-template-${index}`"
              :disabled="!isDraft || saving"
            >
              <option v-for="template in templateOptions" :key="template" :value="template">
                {{ template }}
              </option>
            </select>
          </label>
        </div>

        <label>
          Rationale
          <textarea
            v-model="item.rationale"
            rows="2"
            maxlength="1000"
            :data-testid="`intake-rationale-${index}`"
            :disabled="!isDraft || saving"
          />
        </label>

        <fieldset v-if="draftItems.length > 1" class="dependencies">
          <legend>Dependencies</legend>
          <template v-for="(_, dependencyIndex) in draftItems" :key="dependencyIndex">
            <label
              v-if="dependencyIndex !== index"
              class="dependency-option"
            >
              <input
                type="checkbox"
                :checked="item.dependsOn.includes(dependencyIndex)"
                :data-testid="`intake-dependency-${index}-${dependencyIndex}`"
                :disabled="!isDraft || saving"
                @change="onDependencyChange(item, dependencyIndex, $event)"
              />
              {{ dependencyIndex + 1 }}. {{ draftItems[dependencyIndex]?.title || 'Untitled item' }}
            </label>
          </template>
          <span v-if="item.dependsOn.length === 0" class="no-deps">None</span>
        </fieldset>
      </article>
    </div>

    <button
      v-if="isDraft"
      type="button"
      class="btn-add"
      data-testid="intake-add-item"
      :disabled="saving || draftItems.length >= 50"
      @click="addItem"
    >
      Add item
    </button>

    <div v-if="isDraft" class="editor-actions">
      <button
        type="button"
        class="btn-save"
        data-testid="intake-save"
        :disabled="!canSubmit"
        @click="handleSave"
      >
        {{ saving ? 'Saving…' : 'Save draft' }}
      </button>
      <button
        type="button"
        class="btn-approve"
        data-testid="intake-approve"
        :disabled="!canSubmit"
        @click="requestApprove"
      >
        Approve roadmap
      </button>
      <button
        type="button"
        class="btn-reject"
        data-testid="intake-reject"
        :disabled="saving"
        @click="requestReject"
      >
        Reject
      </button>
    </div>

    <div v-if="confirming === 'approve'" class="confirm-panel" data-testid="intake-approve-confirm">
      <p>Approve this roadmap and create {{ draftItems.length }} tickets in the backlog?</p>
      <button
        type="button"
        class="btn-approve"
        data-testid="intake-confirm-approve"
        :disabled="!canSubmit"
        @click="confirmApprove"
      >
        Confirm approval
      </button>
      <button type="button" @click="confirming = null">Cancel</button>
    </div>

    <div v-if="confirming === 'reject'" class="confirm-panel" data-testid="intake-reject-confirm">
      <label>
        Rejection reason
        <textarea
          v-model="rejectReason"
          rows="2"
          maxlength="1000"
          data-testid="intake-reject-reason"
          :disabled="saving"
        />
      </label>
      <button
        type="button"
        class="btn-reject"
        data-testid="intake-confirm-reject"
        :disabled="saving || !rejectReason.trim()"
        @click="confirmReject"
      >
        Confirm rejection
      </button>
      <button type="button" @click="confirming = null">Cancel</button>
    </div>
  </section>
</template>

<style scoped>
.intake-editor {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.editor-header {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: flex-start;
}

.editor-header h2 {
  margin: 0 0 4px;
}

.idea-preview {
  margin: 0;
  color: var(--color-text-secondary, #64748b);
  font-size: 14px;
}

.editor-meta {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 13px;
}

.status-badge {
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 2px 8px;
  text-transform: capitalize;
}

.provenance {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
}

.success {
  color: #047857;
}

.error {
  color: var(--color-danger, #dc2626);
}

.validation-issues {
  border: 1px solid #f59e0b;
  background: #fffbeb;
  border-radius: 8px;
  padding: 10px 12px;
  color: #92400e;
  font-size: 13px;
}

.validation-issues ul {
  margin: 6px 0 0;
  padding-left: 18px;
}

.approved-banner,
.rejected-banner {
  border-radius: 8px;
  padding: 12px;
  background: #ecfdf5;
  color: #065f46;
}

.rejected-banner {
  background: #fef2f2;
  color: #991b1b;
}

.created-links {
  margin: 8px 0;
  padding-left: 18px;
}

.board-link {
  color: var(--color-primary, #2563eb);
}

.items-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.item-card {
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 10px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--color-bg, #fff);
}

.item-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.item-header h3 {
  margin: 0;
  font-size: 15px;
}

.item-card label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
}

.item-card input[type='text'],
.item-card textarea,
.item-card select {
  padding: 6px 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  font-size: 14px;
  color: var(--color-text, #1f2937);
  background: var(--color-bg, #fff);
}

.field-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 10px;
}

.dependencies {
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
}

.dependencies legend {
  padding: 0 4px;
  color: var(--color-text-secondary, #64748b);
}

.dependency-option {
  flex-direction: row !important;
  align-items: center;
  gap: 4px !important;
}

.no-deps {
  color: var(--color-text-secondary, #94a3b8);
}

.editor-actions,
.confirm-panel {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.editor-actions button,
.confirm-panel button,
.btn-add,
.btn-remove {
  padding: 7px 12px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  background: var(--color-surface, #f8fafc);
  cursor: pointer;
  font-size: 13px;
}

.btn-approve {
  background: #10b981 !important;
  border-color: #10b981 !important;
  color: white;
}

.btn-reject {
  background: #ef4444 !important;
  border-color: #ef4444 !important;
  color: white;
}

button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
