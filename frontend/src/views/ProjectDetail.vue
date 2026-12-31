<script setup>
import { onMounted, computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AIAssistant from './AIAssistant.vue'
import MergeQueuePanel from '@/components/MergeQueuePanel.vue'
import ProjectAutonomyPanel from '@/components/ProjectAutonomyPanel.vue'
import ProjectCiPanel from '@/components/ProjectCiPanel.vue'
import RepoProfileEditor from '@/components/RepoProfileEditor.vue'
import { useAuthStore } from '@/stores/auth'
import { useGit } from '@/composables/useGit'
import { useUsage } from '@/composables/useUsage'
import { useMemory } from '@/composables/useMemory'
import { useTabNavigation } from '@/composables/useTabNavigation'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const projectId = route.params.id
// fg-135: a param-only navigation (/projects/1 -> /projects/2) reuses this
// component, so live consumers must read the current id rather than the one
// captured at setup.
const currentProjectId = computed(() => String(route.params.id))

const isChildRoute = computed(() => route.name !== 'ProjectDetail')
const canViewWork = computed(() => {
  if (typeof authStore.isSuperAdmin === 'function' && authStore.isSuperAdmin()) return true
  if (typeof authStore.hasAnyPermission === 'function') {
    return authStore.hasAnyPermission(['PROJECT_READ', 'TICKET_READ'])
  }
  if (typeof authStore.hasPermission === 'function') {
    return Boolean(authStore.hasPermission('PROJECT_READ') || authStore.hasPermission('TICKET_READ'))
  }
  return false
})

const tabs = [
  { id: 'tickets', label: 'Tickets' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'queue', label: 'Merge Queue' },
  { id: 'autonomy', label: 'Autonomy' },
  { id: 'ci', label: 'CI' },
  { id: 'github', label: 'Git' },
  { id: 'repo-profile', label: 'Repository Profile' },
  { id: 'ai', label: 'AI Chat' },
  { id: 'usage', label: 'Usage & Billing' },
  { id: 'memory', label: 'Memory' },
]

const { activeTab } = useTabNavigation(tabs)

const gitObj = useGit(projectId)
const usageObj = useUsage(projectId)
const memoryObj = useMemory(projectId)

const {
  loading: githubLoading, error: githubError, success: githubSuccess,
  activeRepo: githubRepo, activeCapabilities: githubActiveCapabilities,
  branches: githubBranches, reviews: githubReviews,
  actionLoading: githubActionLoading, load: githubLoad,
  disconnect: githubDisconnect, createBranch: githubCreateBranch,
} = gitObj
const githubBranchTicketId = ref('')

// Local bare/SSH is agent-managed. If capabilities are unavailable, only the
// known local provider is gated (a provider list failure must not hide GitHub
// controls).
const gitBranchOnly = computed(() => {
  if (githubRepo.value?.provider === 'local') return true
  if (githubActiveCapabilities.value) {
    return !githubActiveCapabilities.value.supportsReviewRequests
  }
  return false
})

const {
  usage: usageData, usageLoading: usageLoadingState, usageError: usageErrorState,
  billing: usageBilling, billingLoading: billingLoadingState, billingError: billingErrorState,
  loadUsage: usageLoadUsage, loadBilling: usageLoadBilling,
} = usageObj

const {
  memories: memoryMemories, memoryLoading: memoryLoadingState, memoryError: memoryErrorState,
  showAddMemory: memoryShowAddMemory, searchQuery: memorySearchQuery,
  searchResults: memorySearchResults, isSearching: memoryIsSearching,
  editingMemory: memoryEditingMemory, editMemoryContent: memoryEditMemoryContent,
  memorySaving: memoryMemorySaving, memoryDeleting: memoryMemoryDeleting,
  load: memoryLoad, handleSearch: memoryHandleSearch,
  clearSearch: memoryClearSearch, handleAdd: memoryHandleAdd,
  handleUpdate: memoryHandleUpdate, handleDelete: memoryHandleDelete,
} = memoryObj

const ROUTE_TAB_MAP = {
  ProjectTickets: 'tickets',
  TicketDetail: 'tickets',
  PhaseFlow: 'tickets',
  CodeReview: 'tickets',
  ProjectMilestones: 'tickets',
  ProjectTemplates: 'tickets',
  ProjectIntake: 'tickets',
  ProjectHarness: 'tickets',
  ProjectQualityTrends: 'tickets',
  AIAssistant: 'ai',
  ProjectApprovals: 'approvals',
  ProjectWork: 'tickets',
  ProjectGit: 'github',
  ProjectGitHub: 'github',
}

// Keep the selected tab in sync when a child route is opened directly or
// navigated to from a tab.
watch(() => route.name, (name) => {
  const tabId = ROUTE_TAB_MAP[name]
  if (tabId) activeTab.value = tabId
}, { immediate: true })

const loadedTabs = new Set()

function ensureTabData(tabId) {
  if (loadedTabs.has(tabId)) return
  loadedTabs.add(tabId)
  if (tabId === 'github') githubLoad()
  else if (tabId === 'usage') { usageLoadUsage(); usageLoadBilling() }
  else if (tabId === 'memory') memoryLoad()
}

watch(activeTab, (tabId) => {
  if (isChildRoute.value) return
  ensureTabData(tabId)
})

// A direct child load never runs the parent's onMounted data fetch. When the
// user returns to the parent (browser back or a route push), the active inline
// tab is already selected, so load its data now instead of waiting for a click.
watch(isChildRoute, (child) => {
  if (!child) ensureTabData(activeTab.value)
})

onMounted(() => {
  if (isChildRoute.value) return
  ensureTabData('github')
  ensureTabData('usage')
  ensureTabData('memory')
})

async function handleTabSwitch(tabId) {
  if (activeTab.value === tabId && !isChildRoute.value) {
    ensureTabData(tabId)
    return
  }
  activeTab.value = tabId
  if (tabId === 'tickets') {
    router.push(`/projects/${projectId}/tickets`)
  } else if (tabId === 'ai') {
    router.push(`/projects/${projectId}/ai`)
  } else {
    // Inline tabs live on the parent route; leave any child route first.
    if (isChildRoute.value) await router.push(`/projects/${projectId}`)
    ensureTabData(tabId)
  }
}

</script>

<template>
  <div class="project-detail">
    <div class="project-header">
      <h1>Project Settings</h1>
    </div>

    <div class="quick-links">
      <router-link :to="`/projects/${projectId}/intake`" class="quick-link-card" data-testid="project-intake-link">
        <span class="quick-link-icon">🧭</span>
        <div class="quick-link-info">
          <span class="quick-link-title">Project Intake</span>
          <span class="quick-link-desc">Turn an idea into a reviewed roadmap</span>
        </div>
      </router-link>
      <router-link :to="`/projects/${projectId}/templates`" class="quick-link-card">
        <span class="quick-link-icon">📄</span>
        <div class="quick-link-info">
          <span class="quick-link-title">Custom Templates</span>
          <span class="quick-link-desc">Manage document templates</span>
        </div>
      </router-link>
      <router-link :to="`/projects/${projectId}/harness`" class="quick-link-card">
        <span class="quick-link-icon">📈</span>
        <div class="quick-link-info">
          <span class="quick-link-title">Harness Observability</span>
          <span class="quick-link-desc">Budgets, replay, alerts and audit</span>
        </div>
      </router-link>
      <router-link :to="`/flow?projectId=${projectId}`" class="quick-link-card" data-testid="project-flow-link">
        <span class="quick-link-icon">🌊</span>
        <div class="quick-link-info">
          <span class="quick-link-title">Flow Observability</span>
          <span class="quick-link-desc">Stage queues, WIP and bottlenecks</span>
        </div>
      </router-link>
      <router-link
        v-if="canViewWork"
        :to="`/projects/${projectId}/work`"
        class="quick-link-card"
        data-testid="project-work-link"
      >
        <span class="quick-link-icon">🧩</span>
        <div class="quick-link-info">
          <span class="quick-link-title">Multi-Agent Work</span>
          <span class="quick-link-desc">Plans, tasks, handoffs and approvals</span>
        </div>
      </router-link>
      <router-link :to="`/projects/${currentProjectId}/quality`" class="quick-link-card" data-testid="project-quality-link">
        <span class="quick-link-icon">✅</span>
        <div class="quick-link-info">
          <span class="quick-link-title">Quality Trends</span>
          <span class="quick-link-desc">Evaluations, calibration, judge and QA trends</span>
        </div>
      </router-link>
    </div>

    <div class="tabs">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        :class="{ active: activeTab === tab.id }"
        @click="handleTabSwitch(tab.id)"
      >
        {{ tab.label }}
      </button>
    </div>

    <div class="tab-content">
      <!-- Child routes (tickets, GitHub, approvals, templates, ...) render here
           regardless of which tab is selected. -->
      <router-view v-if="isChildRoute" />
      <div v-else class="tab-panels">
      <div v-if="activeTab === 'tickets'" class="tab-panel">
        <router-link :to="`/projects/${projectId}/tickets`" class="btn-primary">
          View Kanban Board
        </router-link>
      </div>

      <div v-if="activeTab === 'approvals'" class="tab-panel">
        <router-link :to="`/projects/${projectId}/approvals`" class="btn-primary">
          View Project Approvals
        </router-link>
      </div>

      <div v-if="activeTab === 'queue'" class="tab-panel">
        <MergeQueuePanel :project-id="currentProjectId" />
      </div>

      <div v-if="activeTab === 'autonomy'" class="tab-panel">
        <ProjectAutonomyPanel :project-id="currentProjectId" />
      </div>

      <div v-if="activeTab === 'ci'" class="tab-panel">
        <ProjectCiPanel :project-id="currentProjectId" />
      </div>

      <div v-if="activeTab === 'ai'" class="tab-panel">
        <AIAssistant />
      </div>

      <div v-if="activeTab === 'github'" class="tab-panel">
        <div class="tab-header">
          <h2>Git</h2>
          <router-link :to="`/projects/${projectId}/git`" class="btn-secondary">Manage Git</router-link>
        </div>
        <div v-if="githubLoading" class="loading">Loading...</div>
        <div v-else>
          <div v-if="githubError" class="error">{{ githubError }}</div>
          <div v-if="githubSuccess" class="success">{{ githubSuccess }}</div>

          <div v-if="!githubRepo?.connected" class="github-section">
            <h3>Connect Repository</h3>
            <p class="description">Link a GitHub, Forgejo/Gitea or local repository to enable branch creation, reviews and ticket tracking.</p>
            <router-link :to="`/projects/${projectId}/git`" class="btn-primary">Manage Git connections</router-link>
          </div>

          <div v-else class="github-connected">
            <div class="repo-info">
              <h3>Connected Repository</h3>
              <div class="repo-badge">
                <span class="repo-url">{{ githubRepo.repoUrl }}</span>
                <span class="repo-branch">{{ githubRepo.defaultBranch }}</span>
              </div>
              <button @click="githubDisconnect(githubRepo.provider)" :disabled="githubLoading" class="btn-danger">Disconnect</button>
            </div>

            <p v-if="gitBranchOnly" class="description">
              Local bare/SSH repositories are agent-managed: the worker pushes the ticket branch and
              there are no manual branch or review controls.
            </p>

            <div v-if="!gitBranchOnly" class="github-panels">
              <div class="panel">
                <h4>Branches</h4>
                <div v-if="githubBranches.length === 0" class="empty">No branches yet</div>
                <ul v-else class="branch-list">
                  <li v-for="branch in githubBranches" :key="branch.name">
                    <span>{{ branch.name }}</span>
                  </li>
                </ul>
                <div class="create-branch">
                  <input v-model="githubBranchTicketId" type="text" placeholder="Ticket ID for branch" />
                  <button @click="githubCreateBranch(githubBranchTicketId)" :disabled="githubActionLoading === 'branch' || !githubBranchTicketId" class="btn-small">
                    {{ githubActionLoading === 'branch' ? 'Creating...' : 'Create Branch' }}
                  </button>
                </div>
              </div>

              <div class="panel">
                <h4>Reviews</h4>
                <div v-if="githubReviews.length === 0" class="empty">No reviews yet</div>
                <ul v-else class="pr-list">
                  <li v-for="review in githubReviews" :key="review.number">
                    <a v-if="review.url" :href="review.url" target="_blank" rel="noopener">{{ review.title || review.head || `#${review.number}` }}</a>
                    <span v-else>{{ review.title || review.head || `#${review.number}` }} (URL unavailable)</span>
                    <span :class="['pr-state', review.state]">{{ review.state }}</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="activeTab === 'repo-profile'" class="tab-panel">
        <RepoProfileEditor :project-id="String(projectId)" />
      </div>

      <div v-if="activeTab === 'usage'" class="tab-panel">
        <div class="usage-billing">
          <div class="section">
            <h3>Usage</h3>
            <div v-if="usageLoadingState" class="loading">Loading...</div>
            <div v-else-if="usageErrorState" class="error">{{ usageErrorState }}</div>
            <div v-else-if="!usageData" class="empty">No usage data available</div>
            <div v-else class="usage-grid">
              <div class="usage-card">
                <div class="usage-value">{{ (usageData.totals?.totalCalls || 0) }}</div>
                <div class="usage-label">Total Calls</div>
              </div>
              <div class="usage-card">
                <div class="usage-value">${{ ((usageData.totals?.totalCost || 0)).toFixed(4) }}</div>
                <div class="usage-label">Total Cost</div>
              </div>
              <div class="usage-card">
                <div class="usage-value">{{ ((usageData.totals?.totalTokensIn || 0) + (usageData.totals?.totalTokensOut || 0)) }}</div>
                <div class="usage-label">Total Tokens</div>
              </div>
            </div>

            <div v-if="usageData?.breakdown && usageData.breakdown.length > 0" class="model-breakdown">
              <h4>Usage by Model</h4>
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>Requests</th>
                    <th>Tokens In</th>
                    <th>Tokens Out</th>
                    <th>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="model in usageData.breakdown" :key="model.model">
                    <td>{{ model.model }}</td>
                    <td>{{ model.total_calls || 0 }}</td>
                    <td>{{ (model.total_in || 0).toLocaleString() }}</td>
                    <td>{{ (model.total_out || 0).toLocaleString() }}</td>
                    <td>${{ (model.total_cost || 0).toFixed(4) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="section">
            <h3>Billing</h3>
            <div v-if="billingLoadingState" class="loading">Loading...</div>
            <div v-else-if="billingErrorState" class="error">{{ billingErrorState }}</div>
            <div v-else-if="!usageBilling || usageBilling.length === 0" class="empty">No billing data available</div>
            <div v-else class="billing-info">
              <div class="billing-card">
                <div class="billing-value">${{ (usageBilling.reduce((sum, r) => sum + (r.total_cost || 0), 0) || 0).toFixed(4) }}</div>
                <div class="billing-label">Total Cost</div>
              </div>
              <div class="billing-card">
                <div class="billing-value">{{ usageBilling.reduce((sum, r) => sum + (r.total_calls || 0), 0) || 0 }}</div>
                <div class="billing-label">Total Calls</div>
              </div>
            </div>

            <div v-if="usageBilling && usageBilling.length > 0" class="daily-costs">
              <h4>Usage by Provider & Model</h4>
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Model</th>
                    <th>Calls</th>
                    <th>Tokens In</th>
                    <th>Tokens Out</th>
                    <th>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in usageBilling" :key="row.provider_type + '-' + row.model">
                    <td>{{ row.provider_type }}</td>
                    <td>{{ row.model }}</td>
                    <td>{{ row.total_calls || 0 }}</td>
                    <td>{{ (row.total_in || 0).toLocaleString() }}</td>
                    <td>{{ (row.total_out || 0).toLocaleString() }}</td>
                    <td>${{ (row.total_cost || 0).toFixed(4) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <div v-if="activeTab === 'memory'" class="tab-panel">
        <div v-if="memoryLoadingState" class="loading">Loading...</div>
        <div v-else>
          <div v-if="memoryErrorState" class="error">{{ memoryErrorState }}</div>
          <div class="panel-header">
            <h3>Agent Memory</h3>
            <button v-if="!memoryShowAddMemory" @click="memoryShowAddMemory = true" class="btn-primary">Add Memory</button>
          </div>

          <div class="memory-search">
            <input
              v-model="memorySearchQuery"
              @keyup.enter="memoryHandleSearch"
              @input="memoryHandleSearch"
              placeholder="Search memories by content..."
              class="search-input"
            />
            <button v-if="memorySearchQuery || memorySearchResults && memorySearchResults.length > 0" @click="memoryClearSearch" class="clear-btn">
              {{ memorySearchResults && memorySearchResults.length > 0 ? 'Clear Search' : 'Clear' }}
            </button>
          </div>

          <div v-if="memoryIsSearching" class="loading">Searching...</div>
          <template v-else>
            <div v-if="memorySearchResults && memorySearchResults.length > 0" class="search-results">
              <p class="search-info">Found {{ memorySearchResults.length }} memory{{ memorySearchResults.length !== 1 ? 'ies' : 'y' }} matching "{{ memorySearchQuery }}"</p>
              <div class="memory-list">
                <div v-for="m in memorySearchResults" :key="m.id" class="memory-card">
                  <div class="memory-content">{{ m.content }}</div>
                  <div class="memory-meta">
                    <span>{{ new Date(m.created_at).toLocaleDateString() }}</span>
                    <span>{{ m.created_by_name || 'Unknown' }}</span>
                  </div>
                  <div class="memory-actions">
                    <button v-if="!memoryEditingMemory || memoryEditingMemory.id !== m.id" @click="memoryEditingMemory = m; memoryEditMemoryContent = m.content" class="btn-small">Edit</button>
                    <button @click="memoryHandleDelete(m.id)" :disabled="memoryMemoryDeleting === m.id" class="btn-small btn-danger">
                      {{ memoryMemoryDeleting === m.id ? 'Deleting...' : 'Delete' }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div v-else-if="!memoryMemories || memoryMemories.length === 0 && !memoryShowAddMemory" class="empty">
              <p>No memories stored yet.</p>
            </div>
            <div v-else class="memory-list">
              <div v-for="m in memoryMemories" :key="m.id" class="memory-card">
                <div class="memory-content">{{ m.content }}</div>
                <div class="memory-meta">
                  <span>{{ new Date(m.created_at).toLocaleDateString() }}</span>
                  <span>{{ m.created_by_name || 'Unknown' }}</span>
                </div>
                <div class="memory-actions">
                  <button v-if="!memoryEditingMemory || memoryEditingMemory.id !== m.id" @click="memoryEditingMemory = m; memoryEditMemoryContent = m.content" class="btn-small">Edit</button>
                  <button @click="memoryHandleDelete(m.id)" :disabled="memoryMemoryDeleting === m.id" class="btn-small btn-danger">
                    {{ memoryMemoryDeleting === m.id ? 'Deleting...' : 'Delete' }}
                  </button>
                </div>
              </div>
            </div>
          </template>

          <div v-if="memoryShowAddMemory" class="add-form">
            <div class="form-group">
              <label>Content</label>
              <textarea v-model="memoryEditMemoryContent" rows="3" placeholder="Enter memory content..."></textarea>
            </div>
            <div class="form-actions">
              <button @click="memoryHandleAdd" :disabled="memoryMemorySaving" class="btn-submit">
                {{ memoryMemorySaving ? 'Adding...' : 'Add' }}
              </button>
              <button @click="memoryShowAddMemory = false" class="btn-cancel">Cancel</button>
            </div>
          </div>

          <div v-if="memoryEditingMemory && memoryEditingMemory.id !== undefined" class="edit-form">
            <div class="form-group">
              <label>Edit Memory</label>
              <textarea v-model="memoryEditMemoryContent" rows="3"></textarea>
            </div>
            <div class="form-actions">
              <button @click="memoryHandleUpdate" :disabled="memoryMemorySaving" class="btn-submit">
                {{ memoryMemorySaving ? 'Saving...' : 'Save' }}
              </button>
              <button @click="memoryEditingMemory = null" class="btn-cancel">Cancel</button>
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.project-detail {
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px;
}

.project-header {
  margin-bottom: 20px;
}

.project-header h1 {
  margin: 0;
  font-size: 24px;
  color: #1f2937;
}

.quick-links {
  margin-bottom: 20px;
}

.quick-link-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  text-decoration: none;
  transition: all 0.2s;
}

.quick-link-card:hover {
  border-color: #3b82f6;
  box-shadow: 0 2px 8px rgba(59, 130, 246, 0.1);
}

.quick-link-icon {
  font-size: 24px;
}

.quick-link-info {
  display: flex;
  flex-direction: column;
}

.quick-link-title {
  font-size: 14px;
  font-weight: 600;
  color: #1f2937;
}

.quick-link-desc {
  font-size: 12px;
  color: #6b7280;
}

.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-bottom: 2px solid #e5e7eb;
  margin-bottom: 24px;
}

.tabs button {
  padding: 10px 20px;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -2px;
  cursor: pointer;
  font-size: 14px;
  color: #6b7280;
  font-weight: 500;
  transition: all 0.2s;
}

.tabs button:hover {
  color: #374151;
}

.tabs button.active {
  color: #3b82f6;
  border-bottom-color: #3b82f6;
}

.tab-content {
  min-height: 400px;
}

.tab-panel {
  animation: fadeIn 0.2s ease;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.loading, .error, .empty {
  padding: 40px;
  text-align: center;
}

.error {
  color: #ef4444;
}

.success {
  color: #10b981;
  padding: 12px 16px;
  background: #d1fae5;
  border-radius: 6px;
  margin-bottom: 16px;
}

.btn-primary {
  padding: 8px 16px;
  background: #3b82f6;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  text-decoration: none;
  display: inline-block;
}

.btn-primary:hover {
  background: #2563eb;
}

.btn-submit {
  padding: 8px 16px;
  background: #3b82f6;
  color: white;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
}

.btn-submit:disabled {
  background: #9ca3af;
}

.btn-cancel {
  padding: 8px 16px;
  background: white;
  color: #6b7280;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
}

.btn-cancel:hover {
  background: #f9fafb;
}

.btn-danger {
  background: #ef4444 !important;
  color: white !important;
  border-color: #ef4444 !important;
}

.btn-danger:hover {
  background: #dc2626 !important;
}

.btn-small {
  padding: 4px 10px;
  background: #f3f4f6;
  color: #374151;
  border: 1px solid #d1d5db;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.btn-small:hover {
  background: #e5e7eb;
}

.btn-small.btn-danger {
  background: white !important;
  color: #dc2626 !important;
  border-color: #fecaca !important;
}

.github-section, .github-connected {
  margin-top: 16px;
}

.github-section .description {
  color: #6b7280;
  margin: 8px 0 16px;
}

.connect-form {
  background: #f9fafb;
  padding: 20px;
  border-radius: 8px;
  margin-top: 16px;
}

.form-group {
  margin-bottom: 12px;
}

.form-group label {
  display: block;
  margin-bottom: 4px;
  font-size: 13px;
  font-weight: 600;
  color: #374151;
}

.form-group label .optional {
  font-weight: 400;
  color: #9ca3af;
  font-size: 12px;
}

.form-group input,
.form-group textarea,
.form-group select {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  font-size: 14px;
  font-family: inherit;
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.form-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.repo-info {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 24px;
}

.repo-badge {
  display: flex;
  align-items: center;
  gap: 12px;
  background: #f3f4f6;
  padding: 8px 16px;
  border-radius: 6px;
  flex: 1;
}

.repo-url {
  font-family: monospace;
  color: #374151;
}

.repo-branch {
  background: #3b82f6;
  color: white;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
}

.github-panels {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}

.panel {
  background: #f9fafb;
  padding: 16px;
  border-radius: 8px;
}

.panel h4, .provider-config-panel h3 {
  margin: 0 0 12px;
  color: #374151;
}

.branch-list, .pr-list {
  list-style: none;
  padding: 0;
  margin: 0;
}

.branch-list li, .pr-list li {
  padding: 8px;
  margin-bottom: 4px;
  background: white;
  border-radius: 4px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
}

.branch-list li.default {
  background: #dbeafe;
}

.branch-list .badge {
  background: #3b82f6;
  color: white;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 10px;
}

.pr-list a {
  color: #3b82f6;
  text-decoration: none;
}

.pr-list a:hover {
  text-decoration: underline;
}

.pr-state {
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: 600;
}

.pr-state.open {
  background: #d1fae5;
  color: #065f46;
}

.pr-state.closed {
  background: #fee2e2;
  color: #991b1b;
}

.create-branch {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.create-branch input {
  flex: 1;
  padding: 6px 10px;
  border: 1px solid #d1d5db;
  border-radius: 4px;
  font-size: 13px;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.add-form, .edit-form {
  background: #f9fafb;
  padding: 20px;
  border-radius: 8px;
  margin-bottom: 16px;
}

.usage-billing {
  display: grid;
  gap: 24px;
}

.usage-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-top: 12px;
}

.usage-card, .billing-card {
  background: #f9fafb;
  padding: 16px;
  border-radius: 8px;
  text-align: center;
}

.usage-value, .billing-value {
  font-size: 24px;
  font-weight: 700;
  color: #1f2937;
}

.usage-label, .billing-label {
  font-size: 12px;
  color: #6b7280;
  margin-top: 4px;
}

.model-breakdown, .daily-costs {
  margin-top: 20px;
}

.model-breakdown h4, .daily-costs h4 {
  margin: 0 0 12px;
  color: #374151;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
}

.data-table th, .data-table td {
  padding: 10px 12px;
  text-align: left;
  border-bottom: 1px solid #e5e7eb;
  font-size: 13px;
}

.data-table th {
  background: #f9fafb;
  font-weight: 600;
  color: #374151;
}

.memory-search {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}

.search-input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  font-size: 14px;
}

.search-input:focus {
  outline: none;
  border-color: #6366f1;
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.1);
}

.clear-btn {
  padding: 8px 16px;
  background: #f3f4f6;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  color: #6b7280;
}

.clear-btn:hover {
  background: #e5e7eb;
}

.search-results {
  margin-bottom: 16px;
}

.search-info {
  font-size: 14px;
  color: #6b7280;
  margin-bottom: 12px;
  padding: 8px 12px;
  background: #f9fafb;
  border-radius: 6px;
}

.memory-list {
  display: grid;
  gap: 12px;
}

.memory-card {
  padding: 16px;
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}

.memory-content {
  color: #374151;
  line-height: 1.5;
  margin-bottom: 8px;
}

.memory-meta {
  display: flex;
  gap: 12px;
  font-size: 12px;
  color: #9ca3af;
  margin-bottom: 8px;
}

.memory-actions {
  display: flex;
  gap: 6px;
}

@media (max-width: 768px) {
  .github-panels,
  .usage-grid {
    grid-template-columns: 1fr;
  }

  .form-row {
    grid-template-columns: 1fr;
  }

}
</style>
