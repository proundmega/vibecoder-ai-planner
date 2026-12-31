<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import {
  fetchProjectWorkPlans,
  fetchProjectWorkStatus,
  type ProjectWorkStatus,
  type WorkPlan,
} from '@/api/work'

const route = useRoute()
const authStore = useAuthStore()
const projectId = computed(() => String(route.params.id || ''))
const loading = ref(false)
const error = ref<string | null>(null)
const status = ref<ProjectWorkStatus | null>(null)
const plans = ref<WorkPlan[]>([])
const PLAN_LIMIT = 50

let loadSeq = 0

const canView = computed(() => {
  const store = authStore as unknown as {
    hasAnyPermission?: (permissions: string[]) => boolean
    hasPermission?: (permission: string) => boolean
    isSuperAdmin?: () => boolean
  }
  if (store.isSuperAdmin?.()) return true
  if (store.hasAnyPermission) return store.hasAnyPermission(['PROJECT_READ', 'TICKET_READ'])
  return Boolean(store.hasPermission?.('PROJECT_READ') || store.hasPermission?.('TICKET_READ'))
})

const truncated = computed(() => plans.value.length >= PLAN_LIMIT)

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function shortSha(value: string | null | undefined): string {
  return value ? String(value).slice(0, 12) : ''
}

function formatDate(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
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

async function load(): Promise<void> {
  if (!projectId.value || !canView.value) return
  const seq = ++loadSeq
  loading.value = true
  error.value = null
  try {
    const [statusData, planRows] = await Promise.all([
      fetchProjectWorkStatus(projectId.value),
      fetchProjectWorkPlans(projectId.value, { limit: PLAN_LIMIT }),
    ])
    if (seq !== loadSeq) return
    status.value = statusData
    plans.value = planRows
  } catch (err) {
    if (seq !== loadSeq) return
    error.value = message(err, 'Could not load project multi-agent work')
    status.value = null
    plans.value = []
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

onMounted(load)
watch(projectId, () => {
  status.value = null
  plans.value = []
  load()
})
</script>

<template>
  <div class="project-work" data-testid="project-work">
    <header class="work-page-header">
      <div>
        <h1>Multi-Agent Operations</h1>
        <p class="subtitle">Read-only work plans, task status and integration evidence across this project.</p>
      </div>
      <div class="work-page-actions">
        <router-link :to="`/projects/${projectId}/tickets`" class="btn-secondary">Back to tickets</router-link>
        <button type="button" class="btn-small" :disabled="loading || !canView" @click="load">Refresh</button>
      </div>
    </header>

    <p v-if="!canView" class="error" data-testid="project-work-permission">
      Viewing multi-agent work requires PROJECT_READ or TICKET_READ permission.
    </p>
    <p v-else-if="loading" class="muted" data-testid="project-work-loading">Loading multi-agent work…</p>
    <div v-else-if="error" class="error" data-testid="project-work-error" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="btn-small" @click="load">Retry</button>
    </div>
    <template v-else-if="status">
      <div v-if="!status.enabled" class="work-disabled" data-testid="project-work-disabled">
        Multi-agent orchestration is disabled (WORK_ORCHESTRATION_ENABLED=false).
        Existing plans and approvals remain visible read-only.
      </div>
      <div v-else class="work-enabled" data-testid="project-work-enabled">
        Multi-agent orchestration is enabled.
      </div>

      <div class="summary-row" data-testid="project-work-summary">
        <span v-if="status.plan" class="badge">{{ status.plan.status }}</span>
        <span>Total {{ status.summary.total }}</span>
        <span>Completed {{ status.summary.completed }}</span>
        <span>Running {{ status.summary.running }}</span>
        <span>Failed {{ status.summary.failed }}</span>
        <span>Pending {{ status.summary.pending }}</span>
      </div>

      <p v-if="truncated" class="muted" data-testid="project-work-truncated">
        Showing the newest {{ PLAN_LIMIT }} plans; older plans are truncated.
      </p>

      <div v-if="plans.length === 0" class="empty-state" data-testid="project-work-empty">
        No multi-agent work plans in this project yet.
      </div>
      <div v-else class="plans-table-wrap">
        <table class="data-table" data-testid="project-work-plans">
          <thead>
            <tr>
              <th>Ticket</th>
              <th>Version</th>
              <th>Status</th>
              <th>Checksum</th>
              <th>Integration</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="plan in plans" :key="plan.id" data-testid="project-work-plan-row">
              <td>
                <router-link
                  v-if="plan.ticketId"
                  :to="`/projects/${projectId}/tickets/${plan.ticketId}#work-operations`"
                  data-testid="project-work-ticket-link"
                >Ticket #{{ plan.ticketId }}</router-link>
                <span v-else class="muted">Unknown ticket</span>
              </td>
              <td>v{{ plan.version }}</td>
              <td>
                <span class="badge">{{ plan.status }}</span>
                <span v-if="plan.errorCode" class="error-code">{{ plan.errorCode }}</span>
              </td>
              <td class="mono" :title="plan.checksum">{{ shortSha(plan.checksum) }}</td>
              <td>
                <template v-if="plan.integration">
                  <span class="badge" :class="plan.integration.verification.passed ? 'good' : 'warn'">
                    {{ plan.integration.verification.passed ? 'verified' : 'unverified' }}
                  </span>
                  <span v-if="plan.integration.headSha" class="mono" :title="plan.integration.headSha">
                    {{ shortSha(plan.integration.headSha) }}
                  </span>
                  <a
                    v-if="safeUrl(plan.integration.prUrl)"
                    :href="safeUrl(plan.integration.prUrl)"
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="project-work-pr-link"
                  >PR</a>
                  <span v-else-if="plan.integration.prUrl" class="mono">{{ plan.integration.prUrl }}</span>
                </template>
                <span v-else-if="plan.integrationBranch" class="mono">{{ plan.integrationBranch }}</span>
                <span v-else class="muted">—</span>
              </td>
              <td class="muted">{{ formatDate(plan.updatedAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.project-work {
  max-width: 1200px;
  margin: 0 auto;
  padding: var(--spacing-lg);
}
.work-page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--spacing-md);
  margin-bottom: var(--spacing-lg);
}
.work-page-actions {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
}
.subtitle {
  color: var(--color-text-secondary);
  margin: 4px 0 0;
}
.work-disabled {
  padding: var(--spacing-sm);
  border-radius: var(--radius-sm);
  background: var(--color-warning-bg, #fff7e6);
  margin: var(--spacing-sm) 0;
}
.work-enabled {
  color: var(--color-success, #1a7f37);
  margin: var(--spacing-sm) 0;
}
.summary-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-sm);
  margin: var(--spacing-md) 0;
}
.data-table {
  width: 100%;
  border-collapse: collapse;
}
.data-table th,
.data-table td {
  border-bottom: 1px solid var(--color-border);
  padding: var(--spacing-sm);
  text-align: left;
  vertical-align: top;
}
.mono {
  font-family: var(--font-family-mono, monospace);
  word-break: break-all;
}
.error-code {
  color: var(--color-danger);
  margin-left: 4px;
}
</style>
