<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import {
  approveWorkPlan,
  fetchTicketWorkApprovals,
  fetchTicketWorkHandoffs,
  fetchTicketWorkPlanDetail,
  fetchTicketWorkPlans,
  fetchTicketWorkStatus,
  rejectWorkPlan,
  submitWorkIntegrationApproval,
  submitWorkTaskApproval,
  type TicketWorkStatus,
  type WorkApproval,
  type WorkHandoff,
  type WorkPlan,
  type WorkTask,
} from '@/api/work'

const props = withDefaults(defineProps<{
  ticketId: string
  projectId?: string
  canApprove?: boolean
}>(), {
  projectId: '',
  canApprove: false,
})

const PLAN_LIMIT = 20
const HANDOFF_LIMIT = 100
const APPROVAL_LIMIT = 100
const SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/

const authStore = useAuthStore()
const loading = ref(false)
const error = ref<string | null>(null)
const actionError = ref<string | null>(null)
const notice = ref<string | null>(null)
const actionBusy = ref<string | null>(null)
const status = ref<TicketWorkStatus | null>(null)
const plans = ref<WorkPlan[]>([])
const selectedPlanId = ref('')
const selectedDetail = ref<{ plan: WorkPlan | null; tasks: WorkTask[] } | null>(null)
const handoffs = ref<WorkHandoff[]>([])
const approvals = ref<WorkApproval[]>([])
const planReason = ref('')
const taskReasons = ref<Record<string, string>>({})
const taskHeadShas = ref<Record<string, string>>({})
const integrationReason = ref('')
const integrationHeadSha = ref('')

let loadSeq = 0

const enabled = computed(() => status.value?.enabled === true)
const canAct = computed(() => enabled.value && props.canApprove)
const isLatestPlan = computed(() => (
  !selectedPlanId.value || selectedPlanId.value === status.value?.plan?.id
))
const activePlan = computed<WorkPlan | null>(() => {
  if (isLatestPlan.value) return status.value?.plan || null
  if (selectedDetail.value?.plan?.id === selectedPlanId.value) return selectedDetail.value.plan
  return plans.value.find((plan) => plan.id === selectedPlanId.value) || null
})
const activeTasks = computed<WorkTask[]>(() => {
  if (isLatestPlan.value) return status.value?.tasks || []
  if (selectedDetail.value?.plan?.id === selectedPlanId.value) return selectedDetail.value.tasks
  return []
})
const plansTruncated = computed(() => plans.value.length >= PLAN_LIMIT)
const handoffsTruncated = computed(() => handoffs.value.length >= HANDOFF_LIMIT)
const approvalsTruncated = computed(() => approvals.value.length >= APPROVAL_LIMIT)
const pendingApproval = computed(() => (
  isLatestPlan.value ? status.value?.pendingApproval || null : null
))
const awaitingTask = computed(() => (
  activeTasks.value.find((task) => task.status === 'awaiting_approval') || null
))
const integrationApprovalPlan = computed(() => {
  if (!isLatestPlan.value) return false
  const plan = activePlan.value
  if (!plan) return false
  return plan.status === 'integrating' || plan.errorCode === 'INTEGRATION_APPROVAL_REQUIRED'
})
const taskHeadEscalation = computed(() => (
  integrationApprovalPlan.value
  && !pendingApproval.value
  && Boolean(awaitingTask.value)
))
const showIntegrationApproval = computed(() => (
  Boolean(pendingApproval.value)
  && pendingApproval.value?.scopeType === 'integration'
))
const integrationApprovalMissing = computed(() => (
  integrationApprovalPlan.value && !pendingApproval.value && !taskHeadEscalation.value
))
const actorContext = computed(() => {
  const user = authStore.user?.value
  if (!user) return 'current user'
  const label = user.name || user.email || `user #${user.id}`
  return `${label} (${user.role || 'unknown role'})`
})

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function formatDate(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function shortSha(value: string | null | undefined): string {
  if (!value) return ''
  return String(value).slice(0, 12)
}

function safeUrl(value: string | null): string {
  if (!value) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : ''
  } catch {
    return ''
  }
}

function latestHandoffFor(taskId: string): WorkHandoff | null {
  return handoffs.value.find((handoff) => handoff.taskId === taskId) || null
}

function taskHeadSha(task: WorkTask): string {
  if (taskHeadShas.value[task.id] !== undefined) return taskHeadShas.value[task.id] || ''
  return latestHandoffFor(task.id)?.headSha || ''
}

function taskReason(taskId: string): string {
  return taskReasons.value[taskId] || ''
}

function taskLabel(taskId: string | null): string {
  if (!taskId) return 'unknown task'
  const task = activeTasks.value.find((candidate) => candidate.id === taskId)
  return task ? task.taskKey : taskId.slice(0, 8)
}

function taskApprovalAvailable(task: WorkTask): boolean {
  if (['completed', 'cancelled'].includes(task.status)) return false
  if (task.status === 'awaiting_approval') return true
  return ['pending', 'ready', 'blocked'].includes(task.status)
    && ['approved', 'running'].includes(activePlan.value?.status || '')
}

function setTaskHeadSha(taskId: string, value: string): void {
  taskHeadShas.value = { ...taskHeadShas.value, [taskId]: value }
}

function setTaskReason(taskId: string, value: string): void {
  taskReasons.value = { ...taskReasons.value, [taskId]: value }
}

function onTaskHeadInput(taskId: string, event: Event): void {
  const target = event.target as HTMLInputElement | null
  setTaskHeadSha(taskId, target?.value || '')
}

function onTaskReasonInput(taskId: string, event: Event): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | null
  setTaskReason(taskId, target?.value || '')
}

function failAction(text: string): void {
  actionError.value = text
  notice.value = null
}

async function loadDetail(planId: string, seq: number): Promise<void> {
  const detail = await fetchTicketWorkPlanDetail(props.ticketId, planId)
  if (seq !== loadSeq) return
  selectedDetail.value = detail
}

async function load(): Promise<void> {
  if (!props.ticketId) return
  const seq = ++loadSeq
  loading.value = true
  error.value = null
  actionError.value = null
  try {
    const [statusData, planRows, handoffRows, approvalRows] = await Promise.all([
      fetchTicketWorkStatus(props.ticketId),
      fetchTicketWorkPlans(props.ticketId),
      fetchTicketWorkHandoffs(props.ticketId),
      fetchTicketWorkApprovals(props.ticketId, { limit: APPROVAL_LIMIT }),
    ])
    if (seq !== loadSeq) return
    status.value = statusData
    plans.value = planRows
    handoffs.value = handoffRows
    approvals.value = approvalRows
    const available = new Set(planRows.map((plan) => plan.id))
    if (statusData.plan) available.add(statusData.plan.id)
    if (!selectedPlanId.value || !available.has(selectedPlanId.value)) {
      selectedPlanId.value = statusData.plan?.id || planRows[0]?.id || ''
    }
    if (selectedPlanId.value && selectedPlanId.value !== statusData.plan?.id) {
      try {
        await loadDetail(selectedPlanId.value, seq)
      } catch (err) {
        if (seq === loadSeq) {
          selectedDetail.value = null
          actionError.value = message(err, 'Could not load the selected plan version')
        }
      }
    } else {
      selectedDetail.value = null
    }
    const latestPlanId = statusData.plan?.id || ''
    if (selectedPlanId.value === latestPlanId && statusData.pendingApproval?.headSha) {
      integrationHeadSha.value = statusData.pendingApproval.headSha
    } else {
      integrationHeadSha.value = ''
    }
  } catch (err) {
    if (seq !== loadSeq) return
    error.value = message(err, 'Could not load multi-agent work')
    status.value = null
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function selectPlan(planId: string): Promise<void> {
  if (planId === selectedPlanId.value || loading.value) return
  selectedPlanId.value = planId
  actionError.value = null
  notice.value = null
  if (status.value?.plan?.id === planId) {
    selectedDetail.value = null
    integrationHeadSha.value = status.value?.pendingApproval?.headSha || ''
    return
  }
  integrationHeadSha.value = ''
  const seq = loadSeq
  loading.value = true
  try {
    await loadDetail(planId, seq)
  } catch (err) {
    if (seq === loadSeq) {
      selectedDetail.value = null
      failAction(message(err, 'Could not load the selected plan version'))
    }
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function decidePlan(decision: 'approve' | 'reject'): Promise<void> {
  const plan = activePlan.value
  if (!plan || !canAct.value) return
  const reason = planReason.value.trim()
  if (decision === 'reject' && !reason) {
    failAction('A rationale is required to reject a work plan.')
    return
  }
  actionError.value = null
  notice.value = null
  actionBusy.value = `plan-${decision}`
  try {
    if (decision === 'approve') await approveWorkPlan(props.ticketId, plan.id)
    else await rejectWorkPlan(props.ticketId, plan.id, reason)
    planReason.value = ''
    notice.value = decision === 'approve' ? 'Work plan approved.' : 'Work plan rejected.'
    await load()
  } catch (err) {
    failAction(message(err, 'Could not record the plan decision'))
  } finally {
    actionBusy.value = null
  }
}

async function decideTask(task: WorkTask, decision: 'approve' | 'reject'): Promise<void> {
  if (!canAct.value) return
  const reason = taskReason(task.id).trim()
  if (!reason) {
    failAction('A rationale is required to record a task approval decision.')
    return
  }
  const headSha = taskHeadSha(task).trim()
  if (task.status === 'awaiting_approval' && !headSha) {
    failAction('A head SHA is required for this task approval.')
    return
  }
  if (headSha && !SHA_PATTERN.test(headSha)) {
    failAction('Head SHA must be 7-64 hexadecimal characters.')
    return
  }
  const handoff = latestHandoffFor(task.id)
  const attempt = handoff?.attempt ?? (task.attempts > 0 ? task.attempts : undefined)
  actionError.value = null
  notice.value = null
  actionBusy.value = `task-${task.id}-${decision}`
  try {
    await submitWorkTaskApproval(props.ticketId, task.id, {
      decision,
      scopeType: 'task',
      reason,
      ...(headSha ? { headSha } : {}),
      ...(attempt != null ? { attempt } : {}),
    })
    taskReasons.value = { ...taskReasons.value, [task.id]: '' }
    notice.value = decision === 'approve'
      ? `Task ${task.taskKey} approved.`
      : `Task ${task.taskKey} rejected.`
    await load()
  } catch (err) {
    failAction(message(err, 'Could not record the task decision'))
  } finally {
    actionBusy.value = null
  }
}

async function decideIntegration(decision: 'approve' | 'reject'): Promise<void> {
  const plan = activePlan.value
  if (!plan || !canAct.value) return
  const headSha = integrationHeadSha.value.trim()
  if (!headSha || !SHA_PATTERN.test(headSha)) {
    failAction('A valid integration head SHA is required.')
    return
  }
  const reason = integrationReason.value.trim()
  if (!reason) {
    failAction('A rationale is required to record an integration approval decision.')
    return
  }
  actionError.value = null
  notice.value = null
  actionBusy.value = `integration-${decision}`
  try {
    await submitWorkIntegrationApproval(props.ticketId, {
      decision,
      headSha,
      planId: plan.id,
      reason,
    })
    integrationReason.value = ''
    notice.value = decision === 'approve'
      ? 'Integration head approved.'
      : 'Integration head rejected.'
    await load()
  } catch (err) {
    failAction(message(err, 'Could not record the integration decision'))
  } finally {
    actionBusy.value = null
  }
}

onMounted(load)
watch(() => props.ticketId, () => {
  selectedPlanId.value = ''
  selectedDetail.value = null
  planReason.value = ''
  taskReasons.value = {}
  taskHeadShas.value = {}
  integrationReason.value = ''
  integrationHeadSha.value = ''
  load()
})
</script>

<template>
  <section class="work-panel" data-testid="work-panel">
    <header class="work-header">
      <h3>Multi-Agent Work</h3>
      <div class="work-header-actions">
        <router-link
          v-if="projectId"
          :to="`/projects/${projectId}/work`"
          class="work-project-link"
          data-testid="work-project-link"
        >Project work overview</router-link>
        <button type="button" class="btn-small" :disabled="loading" @click="load">Refresh</button>
      </div>
    </header>

    <p v-if="loading" class="muted" data-testid="work-loading">Loading multi-agent work…</p>
    <div v-else-if="error" class="work-error" data-testid="work-error" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="btn-small" @click="load">Retry</button>
    </div>

    <template v-else-if="status">
      <div v-if="!enabled" class="work-disabled" data-testid="work-disabled">
        Multi-agent orchestration is disabled (WORK_ORCHESTRATION_ENABLED=false).
        Read-only view; approval actions are disabled.
      </div>
      <div v-else class="work-enabled" data-testid="work-enabled">
        Multi-agent orchestration is enabled.
      </div>

      <div v-if="notice" class="success" data-testid="work-notice" role="status">{{ notice }}</div>
      <div v-if="actionError" class="error" data-testid="work-action-error" role="alert">
        {{ actionError }}
      </div>

      <p v-if="!canApprove" class="muted" data-testid="work-no-permission">
        Approval actions require TICKET_UPDATE or PROJECT_UPDATE permission.
      </p>
      <p v-else-if="!enabled" class="muted" data-testid="work-actions-disabled">
        Approval actions are disabled while orchestration is off.
      </p>

      <p v-if="plansTruncated" class="muted" data-testid="work-plans-truncated">
        Showing the latest {{ PLAN_LIMIT }} plan versions; older versions are truncated.
      </p>

      <div v-if="plans.length" class="work-plans" data-testid="work-plan-versions">
        <h4>Plan versions</h4>
        <div class="plan-version-list">
          <button
            v-for="version in plans"
            :key="version.id"
            type="button"
            class="plan-version-button"
            :class="{ active: version.id === selectedPlanId }"
            :data-testid="`plan-version-${version.id}`"
            @click="selectPlan(version.id)"
          >
            v{{ version.version }} · {{ version.status }}
          </button>
        </div>
      </div>

      <div v-if="!activePlan" class="work-empty" data-testid="work-empty">
        No multi-agent work plan for this ticket yet.
      </div>

      <template v-else>
        <div class="work-summary" data-testid="work-summary">
          <span class="badge">{{ activePlan.status }}</span>
          <span>Total {{ status.summary.total }}</span>
          <span>Completed {{ status.summary.completed }}</span>
          <span>Running {{ status.summary.running }}</span>
          <span>Failed {{ status.summary.failed }}</span>
          <span>Pending {{ status.summary.pending }}</span>
          <span v-if="status.summary.cancelled">Cancelled {{ status.summary.cancelled }}</span>
        </div>

        <div class="work-plan" data-testid="work-plan">
          <div class="plan-heading">
            <h4>Plan v{{ activePlan.version }}</h4>
            <span class="badge" :class="activePlan.status">{{ activePlan.status }}</span>
            <span class="muted mono" :title="activePlan.checksum">{{ shortSha(activePlan.checksum) }}</span>
          </div>
          <p v-if="activePlan.baseBranch" class="muted">
            Base branch: <span class="mono">{{ activePlan.baseBranch }}</span>
          </p>
          <p v-if="activePlan.integrationBranch" class="muted">
            Integration branch: <span class="mono">{{ activePlan.integrationBranch }}</span>
          </p>
          <p v-if="activePlan.errorCode || activePlan.errorMessage" class="error" data-testid="work-plan-error">
            <span v-if="activePlan.errorCode" class="error-code">{{ activePlan.errorCode }}</span>
            <span v-if="activePlan.errorMessage"> — {{ activePlan.errorMessage }}</span>
          </p>
          <p v-if="activePlan.rejectionReason" class="muted" data-testid="work-plan-rejection">
            Rejection reason: {{ activePlan.rejectionReason }}
          </p>

          <div class="approval-context" data-testid="actor-context">
            Acting as: <strong>{{ actorContext }}</strong>
          </div>

          <div v-if="canAct && ['pending_approval', 'approved'].includes(activePlan.status)" class="plan-actions">
            <button
              v-if="activePlan.status === 'pending_approval'"
              type="button"
              class="btn-approve"
              data-testid="approve-plan"
              :disabled="actionBusy !== null"
              @click="decidePlan('approve')"
            >{{ actionBusy === 'plan-approve' ? 'Approving…' : 'Approve plan' }}</button>
            <label class="reason-label">
              Rationale (required to reject)
              <textarea
                v-model="planReason"
                data-testid="plan-reason"
                maxlength="500"
                rows="2"
                placeholder="Why are you approving or rejecting this plan?"
              />
            </label>
            <button
              type="button"
              class="btn-reject"
              data-testid="reject-plan"
              :disabled="actionBusy !== null"
              @click="decidePlan('reject')"
            >{{ actionBusy === 'plan-reject' ? 'Rejecting…' : 'Reject plan' }}</button>
          </div>
        </div>

        <div class="work-tasks" data-testid="work-tasks">
          <h4>Tasks</h4>
          <p v-if="activeTasks.length === 0" class="muted">No tasks in this plan version.</p>
          <article
            v-for="task in activeTasks"
            :key="task.id"
            class="work-task"
            data-testid="work-task"
          >
            <div class="task-heading">
              <strong class="mono">{{ task.taskKey }}</strong>
              <span>{{ task.title }}</span>
              <span class="badge">{{ task.status }}</span>
              <span class="badge role">{{ task.role }} → {{ task.runtimeRole }}</span>
            </div>
            <div class="task-meta">
              <span>Attempts: {{ task.attempts }} / retries {{ task.maxRetries }}</span>
              <span>Branch: <span class="mono">{{ task.branch }}</span></span>
            </div>
            <div class="task-fields">
              <span>
                Depends on:
                <template v-if="task.dependsOn.length">
                  <span v-for="dep in task.dependsOn" :key="dep" class="chip mono">{{ dep }}</span>
                </template>
                <template v-else>None</template>
              </span>
              <span>
                Write scope:
                <template v-if="task.writeScope.length">
                  <span v-for="scope in task.writeScope" :key="scope" class="chip mono">{{ scope }}</span>
                </template>
                <template v-else>None (read-only)</template>
              </span>
            </div>
            <div v-if="task.acceptanceCheckNames.length" class="task-checks">
              Acceptance checks:
              <span v-for="check in task.acceptanceCheckNames" :key="check" class="chip">{{ check }}</span>
            </div>
            <p v-if="task.errorCode" class="error-code">{{ task.errorCode }}</p>

            <div
              v-if="taskApprovalAvailable(task)"
              class="task-approval"
              :data-testid="`task-approval-${task.id}`"
            >
              <p class="muted">
                Human approval for this task binds the head SHA and attempt.
                Actor: <strong>{{ actorContext }}</strong>
              </p>
              <label>
                Head SHA{{ task.status === 'awaiting_approval' ? ' (required)' : ' (optional for declared-scope approval)' }}
                <input
                  type="text"
                  :value="taskHeadSha(task)"
                  :data-testid="`task-head-sha-${task.id}`"
                  :disabled="!canAct || actionBusy !== null"
                  placeholder="7-64 hex characters"
                  maxlength="64"
                  @input="onTaskHeadInput(task.id, $event)"
                />
              </label>
              <label>
                Rationale (required)
                <textarea
                  :value="taskReason(task.id)"
                  :data-testid="`task-reason-${task.id}`"
                  :disabled="!canAct || actionBusy !== null"
                  maxlength="500"
                  rows="2"
                  @input="onTaskReasonInput(task.id, $event)"
                />
              </label>
              <div v-if="canAct" class="task-approval-actions">
                <button
                  type="button"
                  class="btn-approve"
                  :data-testid="`approve-task-${task.id}`"
                  :disabled="actionBusy !== null"
                  @click="decideTask(task, 'approve')"
                >Approve task</button>
                <button
                  type="button"
                  class="btn-reject"
                  :data-testid="`reject-task-${task.id}`"
                  :disabled="actionBusy !== null"
                  @click="decideTask(task, 'reject')"
                >Reject task</button>
              </div>
              <p v-else class="muted" :data-testid="`task-approval-disabled-${task.id}`">
                Approval actions are unavailable for this account or while orchestration is off.
              </p>
            </div>
          </article>
        </div>

        <div class="work-integration" data-testid="work-integration">
          <h4>Integration</h4>
          <p v-if="activePlan.integration" class="integration-summary">
            <span class="badge" :class="activePlan.integration.verification.passed ? 'good' : 'warn'">
              {{ activePlan.integration.verification.passed ? 'Verification passed' : 'Verification incomplete' }}
            </span>
            <span v-if="activePlan.integration.headSha" class="mono" data-testid="work-integration-head">
              {{ shortSha(activePlan.integration.headSha) }}
            </span>
            <span v-if="activePlan.integration.branch" class="mono">
              {{ activePlan.integration.branch }}
            </span>
            <span v-if="activePlan.integration.integratedAt" class="muted">
              {{ formatDate(activePlan.integration.integratedAt) }}
            </span>
          </p>
          <p v-if="activePlan.integration?.prUrl" class="pr-line">
            Pull request:
            <a
              v-if="safeUrl(activePlan.integration.prUrl)"
              :href="safeUrl(activePlan.integration.prUrl)"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="work-integration-pr"
            >{{ activePlan.integration.prUrl }}</a>
            <span v-else class="mono" data-testid="work-integration-pr-text">{{ activePlan.integration.prUrl }}</span>
          </p>
          <p v-if="activePlan.integration?.reviewRequestError" class="error" data-testid="work-review-error">
            Review request error: {{ activePlan.integration.reviewRequestError }}
          </p>
          <div v-if="activePlan.integration?.verification.checks.length" class="integration-checks">
            <h5>Combined verification</h5>
            <ul>
              <li v-for="check in activePlan.integration.verification.checks" :key="check.name">
                <span class="badge" :class="check.status === 'passed' ? 'good' : 'bad'">{{ check.status }}</span>
                {{ check.name }}
              </li>
            </ul>
          </div>
          <div v-if="activePlan.integration?.diffPaths.length" class="integration-paths">
            <h5>Integrated paths</h5>
            <ul>
              <li v-for="path in activePlan.integration.diffPaths" :key="path" class="mono">{{ path }}</li>
            </ul>
          </div>
          <p v-if="!activePlan.integration && activePlan.status === 'completed'" class="muted">
            Integration completed without recorded evidence.
          </p>

          <div v-if="pendingApproval" class="integration-approval" data-testid="integration-approval-required">
            <p class="error-code">Approval required for integration head</p>
            <ul v-if="pendingApproval.hits.length" class="approval-hits">
              <li v-for="(hit, index) in pendingApproval.hits" :key="index">
                <span class="mono">{{ hit.path || 'unknown path' }}</span>
                <span v-if="hit.category" class="badge">{{ hit.category }}</span>
              </li>
            </ul>
          </div>

          <div v-if="taskHeadEscalation" class="integration-approval" data-testid="task-head-approval-required">
            <p class="error-code">Task head approval required</p>
            <p class="muted">
              Integration is paused for a risky task head
              <template v-if="awaitingTask"> (task <span class="mono">{{ awaitingTask.taskKey }}</span>)</template>.
              Approve or reject the awaiting task in the task list; no integration approval is pending.
            </p>
          </div>

          <div v-else-if="integrationApprovalMissing" class="integration-approval" data-testid="integration-approval-unavailable">
            <p class="muted">
              No event-derived integration approval is pending. Refresh after integration advances,
              or use the task approval form for task-head approvals.
            </p>
          </div>

          <div v-if="showIntegrationApproval" class="integration-approval-form" data-testid="integration-approval-form">
            <p class="muted">
              Integration approval binds the exact integration head SHA.
              Actor: <strong>{{ actorContext }}</strong>
            </p>
            <label>
              Integration head SHA (required)
              <input
                v-model="integrationHeadSha"
                type="text"
                data-testid="integration-head-sha"
                :disabled="!canAct || actionBusy !== null"
                maxlength="64"
                placeholder="7-64 hex characters"
              />
            </label>
            <label>
              Rationale (required)
              <textarea
                v-model="integrationReason"
                data-testid="integration-reason"
                :disabled="!canAct || actionBusy !== null"
                maxlength="500"
                rows="2"
              />
            </label>
            <div v-if="canAct" class="integration-actions">
              <button
                type="button"
                class="btn-approve"
                data-testid="approve-integration"
                :disabled="actionBusy !== null"
                @click="decideIntegration('approve')"
              >Approve integration</button>
              <button
                type="button"
                class="btn-reject"
                data-testid="reject-integration"
                :disabled="actionBusy !== null"
                @click="decideIntegration('reject')"
              >Reject integration</button>
            </div>
            <p v-else class="muted" data-testid="integration-approval-disabled">
              Approval actions are unavailable for this account or while orchestration is off.
            </p>
          </div>
        </div>
      </template>

      <div class="work-handoffs" data-testid="work-handoffs">
        <h4>Handoffs &amp; evidence</h4>
        <p v-if="handoffsTruncated" class="muted" data-testid="work-handoffs-truncated">
          Showing the newest {{ HANDOFF_LIMIT }} handoffs; older handoffs are truncated.
        </p>
        <p v-if="handoffs.length === 0" class="muted" data-testid="work-handoffs-empty">
          No task handoffs recorded yet.
        </p>
        <article
          v-for="handoff in handoffs"
          :key="`${handoff.id || handoff.taskId}-${handoff.attempt}`"
          class="work-handoff"
          data-testid="work-handoff"
        >
          <div class="handoff-heading">
            <strong class="mono">{{ taskLabel(handoff.taskId) }}</strong>
            <span class="badge">{{ handoff.role }}</span>
            <span class="badge" :class="handoff.status">{{ handoff.status }}</span>
            <span class="muted">attempt {{ handoff.attempt }}</span>
            <span class="mono muted">{{ shortSha(handoff.headSha) }}</span>
            <span v-if="handoff.branch" class="mono muted">{{ handoff.branch }}</span>
          </div>
          <p class="muted">
            {{ handoff.diffSummary.filesChanged }} file(s), +{{ handoff.diffSummary.additions }} / -{{ handoff.diffSummary.deletions }}
          </p>
          <ul v-if="handoff.diffSummary.paths.length" class="handoff-paths">
            <li v-for="path in handoff.diffSummary.paths" :key="path" class="mono">{{ path }}</li>
          </ul>
          <p>
            <span class="badge" :class="handoff.verification.passed ? 'good' : 'bad'">
              {{ handoff.verification.passed ? 'Verification passed' : 'Verification failed' }}
            </span>
          </p>
          <ul v-if="handoff.verification.checks.length" class="handoff-checks">
            <li v-for="check in handoff.verification.checks" :key="check.name">
              <span class="badge" :class="check.status === 'passed' ? 'good' : 'bad'">{{ check.status }}</span>
              {{ check.name }}
              <span v-if="check.exitCode != null" class="muted">exit {{ check.exitCode }}</span>
            </li>
          </ul>
          <ul v-if="handoff.findings.length" class="handoff-findings">
            <li v-for="(finding, index) in handoff.findings" :key="index">
              <span class="badge" :class="finding.severity">{{ finding.severity }}</span>
              <span v-if="finding.path" class="mono">{{ finding.path }}<span v-if="finding.line">:{{ finding.line }}</span></span>
              {{ finding.message }}
            </li>
          </ul>
          <div v-if="handoff.decisions.length" class="handoff-list">
            <strong>Decisions</strong>
            <ul><li v-for="item in handoff.decisions" :key="item">{{ item }}</li></ul>
          </div>
          <div v-if="handoff.residualRisks.length" class="handoff-list">
            <strong>Residual risks</strong>
            <ul><li v-for="item in handoff.residualRisks" :key="item">{{ item }}</li></ul>
          </div>
          <div v-if="handoff.openQuestions.length" class="handoff-list">
            <strong>Open questions</strong>
            <ul><li v-for="item in handoff.openQuestions" :key="item">{{ item }}</li></ul>
          </div>
        </article>
      </div>

      <div class="work-approvals" data-testid="work-approvals">
        <h4>Approval history</h4>
        <p v-if="approvalsTruncated" class="muted" data-testid="work-approvals-truncated">
          Showing the newest {{ APPROVAL_LIMIT }} approvals; older rows are truncated.
        </p>
        <p v-if="approvals.length === 0" class="muted" data-testid="work-approvals-empty">
          No approvals recorded yet.
        </p>
        <ul v-else class="approval-list">
          <li
            v-for="approval in approvals"
            :key="approval.id"
            class="work-approval"
            data-testid="work-approval"
          >
            <span class="badge">{{ approval.scopeType }}</span>
            <span class="badge" :class="approval.decision">{{ approval.decision }}</span>
            <span v-if="approval.taskId">task {{ taskLabel(approval.taskId) }}</span>
            <span v-if="approval.planVersion != null">plan v{{ approval.planVersion }}</span>
            <span v-if="approval.attempt != null">attempt {{ approval.attempt }}</span>
            <span v-if="approval.headSha" class="mono" :title="approval.headSha">{{ shortSha(approval.headSha) }}</span>
            <span class="muted">actor #{{ approval.actorId }}</span>
            <span v-if="approval.reason">“{{ approval.reason }}”</span>
            <span v-if="approval.createdAt" class="muted">{{ formatDate(approval.createdAt) }}</span>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style scoped>
.work-panel {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  padding: var(--spacing-lg);
  margin: var(--spacing-lg) 0;
  background: var(--color-bg);
}
.work-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spacing-md);
}
.work-header-actions {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
}
.work-disabled {
  padding: var(--spacing-sm);
  border-radius: var(--radius-sm);
  background: var(--color-warning-bg, #fff7e6);
  color: var(--color-text);
  margin: var(--spacing-sm) 0;
}
.work-enabled {
  color: var(--color-success, #1a7f37);
  margin: var(--spacing-xs) 0;
}
.work-plan,
.work-task,
.work-handoff,
.work-approval {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--spacing-sm);
  margin: var(--spacing-sm) 0;
}
.work-summary,
.task-heading,
.handoff-heading,
.plan-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing-xs);
  margin: var(--spacing-sm) 0;
}
.task-meta,
.task-fields,
.task-checks,
.approval-context {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-sm);
  margin: var(--spacing-xs) 0;
  font-size: var(--font-size-sm);
}
.chip {
  display: inline-block;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-secondary);
  margin: 0 4px 4px 0;
}
.mono {
  font-family: var(--font-family-mono, monospace);
  word-break: break-all;
}
.plan-version-list,
.task-approval-actions,
.integration-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-xs);
  margin: var(--spacing-xs) 0;
}
.plan-version-button.active {
  border-color: var(--color-primary);
  font-weight: 600;
}
.task-approval,
.integration-approval-form {
  margin-top: var(--spacing-sm);
  padding-top: var(--spacing-sm);
  border-top: 1px dashed var(--color-border);
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
}
label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--font-size-sm);
}
input,
textarea {
  width: 100%;
  box-sizing: border-box;
}
.approval-list {
  list-style: none;
  padding-left: 0;
}
.pr-line a {
  word-break: break-all;
}
</style>
