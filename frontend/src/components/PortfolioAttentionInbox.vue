<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { approveRequest, rejectRequest } from '@/api/approvals'
import { answerQuestion } from '@/api/questions'
import { respondAutonomySample } from '@/api/autonomy'
import {
  deletePortfolioView,
  fetchPortfolioViews,
  savePortfolioView,
  setPortfolioAttentionState,
} from '@/api/portfolio'
import type {
  PortfolioAttentionItem,
  PortfolioAttentionStateFilter,
  PortfolioSeverity,
  PortfolioAttentionStateStatus,
  PortfolioSavedView,
  PortfolioSavedViewFilters,
} from '@/api/portfolio'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  items: PortfolioAttentionItem[]
  loading: boolean
  error: string | null
}>()

const emit = defineEmits<{
  (e: 'changed', payload: { id: string; type: string; action: string }): void
  (e: 'state-changed', payload: { id: string; state: PortfolioAttentionStateStatus }): void
}>()

const authStore = useAuthStore()
const projectFilter = ref('')
const typeFilter = ref('')
const severityFilter = ref('')
const stateFilter = ref<PortfolioAttentionStateFilter>('active')
const resolvedIds = ref<Set<string>>(new Set())
const stateOverrides = reactive<Record<string, PortfolioAttentionStateStatus>>({})
const actionError = ref('')
const submittingId = ref<string | null>(null)
const submittingStateId = ref<string | null>(null)
const savedViews = ref<PortfolioSavedView[]>([])
const viewsError = ref('')
const savingView = ref(false)
const viewName = ref('')
const activeViewId = ref('')
const deletingViewId = ref<string | null>(null)
const drafts = reactive<Record<string, string>>({})
const sampleDrafts = reactive<Record<string, string>>({})

const canApprove = computed(() => authStore.hasPermission('APPROVAL_APPROVE'))
const canReject = computed(() => authStore.hasPermission('APPROVAL_REJECT'))
const canAnswerQuestions = computed(() => authStore.hasPermission('AGENT_READ'))

function canReviewSample(item: PortfolioAttentionItem): boolean {
  const actions = item.action?.actions || []
  return actions.includes('confirm') && actions.includes('veto')
}

const projectOptions = computed(() => {
  const seen = new Map<number, string>()
  for (const item of props.items) {
    if (!seen.has(item.projectId)) {
      seen.set(item.projectId, item.projectName || `Project ${item.projectId}`)
    }
  }
  if (projectFilter.value && !seen.has(Number(projectFilter.value))) {
    seen.set(Number(projectFilter.value), `Project ${projectFilter.value}`)
  }
  return [...seen.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
})

const typeOptions = computed(() => {
  const types = new Set(props.items.map(item => item.type))
  if (typeFilter.value) types.add(typeFilter.value)
  return [...types].sort()
})

const severityOptions = ['critical', 'high', 'normal', 'info']
const stateFilterOptions: Array<{ value: PortfolioAttentionStateFilter; label: string }> = [
  { value: 'active', label: 'Active' },
  { value: 'unread', label: 'Unread' },
  { value: 'read', label: 'Read' },
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'all', label: 'All' },
]

function itemState(item: PortfolioAttentionItem): PortfolioAttentionStateStatus {
  return stateOverrides[item.id] ?? item.state ?? 'unread'
}

const activeItems = computed(() => {
  const unresolved = props.items.filter(item => !resolvedIds.value.has(item.id))
  return unresolved.filter((item) => {
    if (projectFilter.value && String(item.projectId) !== projectFilter.value) return false
    if (typeFilter.value && item.type !== typeFilter.value) return false
    if (severityFilter.value && item.severity !== severityFilter.value) return false
    const state = itemState(item)
    if (stateFilter.value === 'active' && state === 'dismissed') return false
    if (
      stateFilter.value !== 'active'
      && stateFilter.value !== 'all'
      && state !== stateFilter.value
    ) return false
    return true
  })
})

function currentViewFilters(): PortfolioSavedViewFilters {
  const filters: PortfolioSavedViewFilters = { state: stateFilter.value }
  if (projectFilter.value) filters.projectId = Number(projectFilter.value)
  if (typeFilter.value) filters.type = typeFilter.value
  if (severityFilter.value) filters.severity = severityFilter.value as PortfolioSeverity
  return filters
}

async function updateState(
  item: PortfolioAttentionItem,
  state: PortfolioAttentionStateStatus,
): Promise<void> {
  if (submittingStateId.value) return
  submittingStateId.value = item.id
  actionError.value = ''
  try {
    await setPortfolioAttentionState({
      itemId: item.id,
      projectId: item.projectId,
      state,
    })
    stateOverrides[item.id] = state
    emit('state-changed', { id: item.id, state })
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Could not update attention state'
  } finally {
    submittingStateId.value = null
  }
}

async function loadViews(): Promise<void> {
  try {
    const response = await fetchPortfolioViews()
    savedViews.value = Array.isArray(response?.views) ? response.views : []
    viewsError.value = ''
  } catch (err) {
    viewsError.value = err instanceof Error ? err.message : 'Saved views unavailable'
  }
}

async function saveCurrentView(): Promise<void> {
  const name = viewName.value.trim()
  if (!name || savingView.value) return
  savingView.value = true
  viewsError.value = ''
  try {
    const response = await savePortfolioView({
      name,
      filters: currentViewFilters(),
    })
    viewName.value = ''
    await loadViews()
    activeViewId.value = response?.view?.id || ''
  } catch (err) {
    viewsError.value = err instanceof Error ? err.message : 'Could not save view'
  } finally {
    savingView.value = false
  }
}

function applyView(view: PortfolioSavedView): void {
  projectFilter.value = view.filters.projectId ? String(view.filters.projectId) : ''
  typeFilter.value = view.filters.type || ''
  severityFilter.value = view.filters.severity || ''
  stateFilter.value = view.filters.state || 'active'
  activeViewId.value = view.id
}

async function removeView(view: PortfolioSavedView): Promise<void> {
  if (deletingViewId.value) return
  deletingViewId.value = view.id
  viewsError.value = ''
  try {
    await deletePortfolioView(view.id)
    if (activeViewId.value === view.id) activeViewId.value = ''
    await loadViews()
  } catch (err) {
    viewsError.value = err instanceof Error ? err.message : 'Could not delete view'
  } finally {
    deletingViewId.value = null
  }
}

onMounted(() => {
  void loadViews()
})

function resolveItem(item: PortfolioAttentionItem, action: string): void {
  resolvedIds.value = new Set([...resolvedIds.value, item.id])
  emit('changed', { id: item.id, type: item.type, action })
}

async function runApproval(
  item: PortfolioAttentionItem,
  action: 'approve' | 'reject',
): Promise<void> {
  if (item.approvalId === null || item.approvalId === undefined || submittingId.value) return
  submittingId.value = item.id
  actionError.value = ''
  try {
    const approvalId = String(item.approvalId)
    if (action === 'approve') await approveRequest(approvalId)
    else await rejectRequest(approvalId)
    resolveItem(item, action)
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : `Could not ${action} request`
  } finally {
    submittingId.value = null
  }
}

async function runSample(
  item: PortfolioAttentionItem,
  action: 'confirm' | 'veto',
): Promise<void> {
  const sampleId = item.action?.sampleId || item.sampleId
  const rationale = (sampleDrafts[item.id] || '').trim()
  if (submittingId.value || !rationale || !sampleId) return
  submittingId.value = item.id
  actionError.value = ''
  try {
    await respondAutonomySample(item.projectId, sampleId, action, rationale)
    sampleDrafts[item.id] = ''
    resolveItem(item, action)
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Could not record sample review'
  } finally {
    submittingId.value = null
  }
}

async function runQuestion(
  item: PortfolioAttentionItem,
  value?: string,
): Promise<void> {
  const answer = (value ?? drafts[item.id] ?? '').trim()
  if (submittingId.value || !answer || !item.runId
      || item.questionId === null || item.questionId === undefined) {
    return
  }
  submittingId.value = item.id
  actionError.value = ''
  try {
    await answerQuestion(item.runId, item.questionId, answer)
    drafts[item.id] = ''
    resolveItem(item, answer)
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Could not answer the harness'
  } finally {
    submittingId.value = null
  }
}
</script>

<template>
  <section class="attention-inbox" data-testid="portfolio-attention">
    <header class="inbox-header">
      <div>
        <h2>Needs attention</h2>
        <p class="subtitle">Approvals, questions, failed checks and stalled work across your projects.</p>
      </div>
      <div class="filters">
        <label>
          Project
          <select v-model="projectFilter" data-testid="attention-project-filter">
            <option value="">All projects</option>
            <option v-for="option in projectOptions" :key="option.id" :value="String(option.id)">
              {{ option.name }}
            </option>
          </select>
        </label>
        <label>
          Type
          <select v-model="typeFilter" data-testid="attention-type-filter">
            <option value="">All types</option>
            <option v-for="type in typeOptions" :key="type" :value="type">{{ type }}</option>
          </select>
        </label>
        <label>
          Severity
          <select v-model="severityFilter" data-testid="attention-severity-filter">
            <option value="">All severities</option>
            <option v-for="severity in severityOptions" :key="severity" :value="severity">
              {{ severity }}
            </option>
          </select>
        </label>
        <label>
          State
          <select v-model="stateFilter" data-testid="attention-state-filter">
            <option v-for="option in stateFilterOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
      </div>
    </header>

    <div class="saved-views" data-testid="portfolio-saved-views">
      <span class="saved-views-label">Saved views</span>
      <div v-if="savedViews.length > 0" class="saved-view-list">
        <span
          v-for="view in savedViews"
          :key="view.id"
          class="saved-view-item"
        >
          <button
            type="button"
            class="view-chip"
            :class="{ active: activeViewId === view.id }"
            :data-testid="`saved-view-${view.name}`"
            @click="applyView(view)"
          >
            {{ view.name }}
          </button>
          <button
            type="button"
            class="view-delete"
            :disabled="deletingViewId === view.id"
            :data-testid="`saved-view-delete-${view.name}`"
            :aria-label="`Delete view ${view.name}`"
            @click="removeView(view)"
          >
            ×
          </button>
        </span>
      </div>
      <form class="save-view-form" @submit.prevent="saveCurrentView">
        <input
          v-model="viewName"
          maxlength="60"
          placeholder="Save current filters as…"
          data-testid="saved-view-name"
        />
        <button
          type="submit"
          :disabled="savingView || !viewName.trim()"
          data-testid="saved-view-save"
        >
          {{ savingView ? 'Saving…' : 'Save view' }}
        </button>
      </form>
      <p v-if="viewsError" class="views-error" data-testid="saved-views-error">
        {{ viewsError }}
      </p>
    </div>

    <p v-if="loading" class="inbox-status" data-testid="portfolio-attention-loading">
      Loading attention items…
    </p>
    <p v-else-if="error" class="inbox-status inbox-error" data-testid="portfolio-attention-error">
      {{ error }}
    </p>
    <div
      v-else-if="activeItems.length === 0"
      class="inbox-empty"
      data-testid="portfolio-attention-empty"
    >
      <p>Nothing needs attention right now.</p>
    </div>
    <ul v-else class="attention-list" data-testid="portfolio-attention-list">
      <li
        v-for="item in activeItems"
        :key="item.id"
        class="attention-item"
        :class="[`severity-${item.severity}`, `state-${itemState(item)}`]"
        :data-testid="`attention-item-${item.id}`"
        :data-state="itemState(item)"
      >
        <div class="item-meta">
          <span class="severity-badge">{{ item.severity }}</span>
          <span class="type-label">{{ item.type.replace(/_/g, ' ') }}</span>
          <span class="state-badge" :data-testid="`attention-state-badge-${item.id}`">
            {{ itemState(item) }}
          </span>
          <span v-if="item.projectName" class="project-name">{{ item.projectName }}</span>
        </div>
        <h3>{{ item.title }}</h3>
        <p class="item-summary">{{ item.summary }}</p>
        <details
          v-if="item.action?.type === 'autonomy_sample' && item.evidence"
          class="sample-evidence"
          :data-testid="`sample-evidence-${item.id}`"
        >
          <summary>Review evidence packet</summary>
          <dl class="evidence-grid">
            <div>
              <dt>Risk tier</dt>
              <dd>{{ item.evidence.riskTier || '—' }}</dd>
            </div>
            <div>
              <dt>Template</dt>
              <dd>{{ item.evidence.template || '—' }}</dd>
            </div>
            <div>
              <dt>Decision</dt>
              <dd>{{ item.evidence.mode || '—' }} / {{ item.evidence.decision || '—' }}</dd>
            </div>
            <div>
              <dt>Reviewed SHA</dt>
              <dd class="mono">{{ item.evidence.reviewedSha || '—' }}</dd>
            </div>
            <div>
              <dt>Assessment</dt>
              <dd>
                <template v-if="item.evidence.assessment">
                  effort {{ item.evidence.assessment.effort ?? '—' }} ·
                  risk {{ item.evidence.assessment.risk ?? '—' }} ·
                  confidence {{ item.evidence.assessment.confidence ?? '—' }} ·
                  {{ item.evidence.assessment.band || '—' }}
                </template>
                <template v-else>—</template>
              </dd>
            </div>
            <div>
              <dt>Review attestation</dt>
              <dd>
                <template v-if="item.evidence.attestation">
                  {{ item.evidence.attestation.approved ? 'approved' : 'not approved' }} ·
                  {{ item.evidence.attestation.state || '—' }}
                  <span v-if="item.evidence.attestation.reason">
                    · {{ item.evidence.attestation.reason }}
                  </span>
                </template>
                <template v-else>—</template>
              </dd>
            </div>
            <div>
              <dt>Checks</dt>
              <dd>
                <template v-if="item.evidence.checks">
                  {{ item.evidence.checks.state || '—' }} ·
                  {{ item.evidence.checks.requiredChecksOk ? 'required checks ok' : 'required checks blocked' }}
                </template>
                <template v-else>—</template>
              </dd>
            </div>
            <div>
              <dt>Diff</dt>
              <dd>
                <template v-if="item.evidence.diff">
                  {{ item.evidence.diff.changedFiles ?? '—' }} files /
                  {{ item.evidence.diff.changedLines ?? '—' }} lines ·
                  tests {{ item.evidence.diff.testsChanged ? 'changed' : 'unchanged' }}
                  <span v-if="item.evidence.diff.paths?.length">
                    · {{ item.evidence.diff.paths.join(', ') }}
                  </span>
                </template>
                <template v-else>—</template>
              </dd>
            </div>
            <div>
              <dt>Merge commit</dt>
              <dd class="mono">
                {{ item.evidence.merge?.mergeCommitSha || '—' }}
                <span v-if="item.evidence.merge?.provider"> · {{ item.evidence.merge.provider }}</span>
              </dd>
            </div>
            <div>
              <dt>Post-merge verification</dt>
              <dd>
                <template v-if="item.evidence.verification">
                  {{ item.evidence.verification.status || '—' }}
                  <span v-if="item.evidence.verification.errorCode">
                    · {{ item.evidence.verification.errorCode }}
                  </span>
                </template>
                <template v-else>—</template>
              </dd>
            </div>
          </dl>
          <ul v-if="item.evidence.reasons?.length" class="evidence-reasons">
            <li v-for="(reason, index) in item.evidence.reasons" :key="index">
              <strong>{{ reason.code || 'reason' }}</strong>
              <span v-if="reason.message"> · {{ reason.message }}</span>
            </li>
          </ul>
        </details>
        <div class="item-actions">
          <router-link
            :to="item.link"
            class="item-link"
            data-testid="attention-link"
          >
            Open
          </router-link>

          <template v-if="itemState(item) === 'dismissed'">
            <button
              type="button"
              class="state-action"
              :disabled="submittingStateId === item.id"
              :data-testid="`attention-restore-${item.id}`"
              @click="updateState(item, 'unread')"
            >
              Restore
            </button>
          </template>
          <template v-else>
            <button
              v-if="itemState(item) === 'unread'"
              type="button"
              class="state-action"
              :disabled="submittingStateId === item.id"
              :data-testid="`attention-mark-read-${item.id}`"
              @click="updateState(item, 'read')"
            >
              Mark read
            </button>
            <button
              v-else
              type="button"
              class="state-action"
              :disabled="submittingStateId === item.id"
              :data-testid="`attention-mark-unread-${item.id}`"
              @click="updateState(item, 'unread')"
            >
              Mark unread
            </button>
            <button
              type="button"
              class="state-action"
              :disabled="submittingStateId === item.id"
              :data-testid="`attention-dismiss-${item.id}`"
              @click="updateState(item, 'dismissed')"
            >
              Dismiss
            </button>
          </template>

          <template v-if="item.action?.type === 'approval'">
            <template v-if="canApprove">
              <button
                type="button"
                class="approve"
                :disabled="submittingId === item.id"
                @click="runApproval(item, 'approve')"
              >
                {{ submittingId === item.id ? 'Approving…' : 'Approve' }}
              </button>
            </template>
            <template v-if="canReject">
              <button
                type="button"
                class="reject"
                :disabled="submittingId === item.id"
                @click="runApproval(item, 'reject')"
              >
                {{ submittingId === item.id ? 'Rejecting…' : 'Reject' }}
              </button>
            </template>
          </template>

          <template v-else-if="item.action?.type === 'autonomy_sample' && canReviewSample(item)">
            <form class="sample-review-form" @submit.prevent>
              <textarea
                v-model="sampleDrafts[item.id]"
                rows="2"
                placeholder="Audit rationale (required)…"
                :disabled="submittingId === item.id"
                :data-testid="`sample-rationale-${item.id}`"
              />
              <button
                type="button"
                :disabled="submittingId === item.id || !(sampleDrafts[item.id] || '').trim()"
                :data-testid="`sample-confirm-${item.id}`"
                @click="runSample(item, 'confirm')"
              >
                {{ submittingId === item.id ? 'Saving…' : 'Confirm sample' }}
              </button>
              <button
                type="button"
                class="reject"
                :disabled="submittingId === item.id || !(sampleDrafts[item.id] || '').trim()"
                :data-testid="`sample-veto-${item.id}`"
                @click="runSample(item, 'veto')"
              >
                Veto sample
              </button>
            </form>
          </template>

          <template v-else-if="item.action?.type === 'question' && canAnswerQuestions">
            <template v-if="item.action.questionKind === 'permission'">
              <button
                type="button"
                :disabled="submittingId === item.id"
                @click="runQuestion(item, 'allow')"
              >
                Allow once
              </button>
              <button
                type="button"
                :disabled="submittingId === item.id"
                @click="runQuestion(item, 'always')"
              >
                Always allow
              </button>
              <button
                type="button"
                class="reject"
                :disabled="submittingId === item.id"
                @click="runQuestion(item, 'reject')"
              >
                Reject
              </button>
            </template>
            <template v-else-if="item.action.questionKind === 'doom_loop'">
              <button
                type="button"
                :disabled="submittingId === item.id"
                @click="runQuestion(item, 'continue')"
              >
                Continue
              </button>
              <button
                type="button"
                class="reject"
                :disabled="submittingId === item.id"
                @click="runQuestion(item, 'abort')"
              >
                Abort run
              </button>
            </template>
            <form v-else class="answer-form" @submit.prevent="runQuestion(item)">
              <textarea
                v-model="drafts[item.id]"
                rows="2"
                placeholder="Answer the harness…"
                :disabled="submittingId === item.id"
              />
              <button
                type="submit"
                :disabled="submittingId === item.id || !(drafts[item.id] || '').trim()"
              >
                {{ submittingId === item.id ? 'Sending…' : 'Answer' }}
              </button>
            </form>
          </template>
        </div>
      </li>
    </ul>
    <p
      v-if="actionError"
      class="action-error"
      data-testid="portfolio-action-error"
    >
      {{ actionError }}
    </p>
  </section>
</template>

<style scoped>
.attention-inbox {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.inbox-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}

.inbox-header h2 {
  margin: 0 0 4px;
  font-size: 20px;
}

.subtitle {
  margin: 0;
  color: var(--color-text-secondary, #64748b);
  font-size: 14px;
}

.filters {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.filters label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.filters select {
  min-width: 130px;
  padding: 6px 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  background: var(--color-bg, #fff);
}

.inbox-status,
.inbox-empty {
  padding: 20px;
  text-align: center;
  color: var(--color-text-secondary, #64748b);
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 10px;
  background: var(--color-bg, #fff);
}

.inbox-error,
.action-error {
  color: var(--color-danger, #dc2626);
}

.attention-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.attention-item {
  background: var(--color-bg, #fff);
  border: 1px solid var(--color-border, #e2e8f0);
  border-left-width: 4px;
  border-radius: 10px;
  padding: 14px 16px;
}

.attention-item.severity-critical {
  border-left-color: #b91c1c;
}

.attention-item.severity-high {
  border-left-color: #dc2626;
}

.attention-item.severity-normal {
  border-left-color: #d97706;
}

.attention-item.severity-info {
  border-left-color: #2563eb;
}

.item-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.severity-badge {
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 1px 7px;
  text-transform: uppercase;
  font-weight: 600;
}

.type-label {
  text-transform: capitalize;
}

.project-name {
  margin-left: auto;
}

.attention-item h3 {
  margin: 8px 0 4px;
  font-size: 16px;
}

.item-summary {
  margin: 0 0 10px;
  color: var(--color-text-secondary, #64748b);
  font-size: 14px;
}

.item-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.item-actions button {
  padding: 6px 12px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  background: var(--color-surface, #f8fafc);
  cursor: pointer;
  font-size: 13px;
}

.item-actions button.approve {
  background: #10b981;
  border-color: #10b981;
  color: white;
}

.item-actions button.reject {
  background: #ef4444;
  border-color: #ef4444;
  color: white;
}

.item-actions button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.item-link {
  color: var(--color-primary, #2563eb);
  font-size: 13px;
  text-decoration: none;
  margin-right: 4px;
}

.answer-form {
  display: flex;
  gap: 8px;
  align-items: center;
  flex: 1;
  min-width: 240px;
}

.answer-form textarea {
  flex: 1;
  min-width: 160px;
  padding: 6px 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
}

.sample-evidence {
  margin: 8px 0 12px;
  padding: 8px 12px;
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 8px;
  background: var(--color-bg-subtle, #f8fafc);
  font-size: 13px;
}

.sample-evidence summary {
  cursor: pointer;
  font-weight: 600;
}

.evidence-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 8px 12px;
  margin: 8px 0;
}

.evidence-grid dt {
  font-size: 11px;
  text-transform: uppercase;
  color: var(--color-text-secondary, #64748b);
}

.evidence-grid dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.evidence-grid .mono {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 12px;
}

.evidence-reasons {
  margin: 6px 0 0;
  padding-left: 18px;
}

.sample-review-form {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: flex-start;
  width: 100%;
}

.sample-review-form textarea {
  min-width: 220px;
  flex: 1;
  padding: 6px;
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 6px;
  font: inherit;
}

.action-error {
  margin: 0;
  font-size: 13px;
}

.saved-views {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 8px;
  background: var(--color-bg-subtle, #f8fafc);
}

.saved-views-label {
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.saved-view-list {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.saved-view-item {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 999px;
  overflow: hidden;
}

.view-chip,
.view-delete {
  border: none;
  background: transparent;
  padding: 2px 8px;
  font-size: 12px;
  cursor: pointer;
}

.view-chip.active {
  background: #dbeafe;
  color: #1d4ed8;
  font-weight: 600;
}

.view-delete {
  border-left: 1px solid var(--color-border, #cbd5e1);
  color: var(--color-text-secondary, #64748b);
}

.save-view-form {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-left: auto;
}

.save-view-form input {
  padding: 4px 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  font-size: 12px;
  min-width: 180px;
}

.save-view-form button,
.state-action {
  padding: 4px 8px;
  border: 1px solid var(--color-border, #cbd5e1);
  border-radius: 6px;
  background: var(--color-surface, #f8fafc);
  cursor: pointer;
  font-size: 12px;
}

.save-view-form button:disabled,
.state-action:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.views-error {
  margin: 0;
  font-size: 12px;
  color: var(--color-danger, #dc2626);
}

.state-badge {
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 0 6px;
  text-transform: capitalize;
}

.attention-item.state-read {
  opacity: 0.85;
}

.attention-item.state-dismissed {
  opacity: 0.65;
}
</style>
