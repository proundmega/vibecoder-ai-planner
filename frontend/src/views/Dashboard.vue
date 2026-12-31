<script setup>
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { fetchProjects } from '@/api/projects'
import { getUserUsage, getModelPricing, getProjectUsage } from '@/api/usage'
import { listAgentNodes } from '@/api/agentNodes'
import {
  fetchPortfolioOverview,
  fetchPortfolioAttention,
  openPortfolioAttentionStream,
} from '@/api/portfolio'
import PortfolioProjectCard from '@/components/PortfolioProjectCard.vue'
import PortfolioAttentionInbox from '@/components/PortfolioAttentionInbox.vue'

const props = defineProps({
  pollIntervalMs: { type: Number, default: 30000 },
})

const authStore = useAuthStore()
const router = useRouter()
const projects = ref([])
const loading = ref(true)
const error = ref(null)
const activeTab = ref('mission')
const tabs = [
  { id: 'mission', label: 'Mission Control' },
  { id: 'projects', label: 'Projects' },
  { id: 'usage', label: 'Usage' },
]

const usageLoading = ref(false)
const usageError = ref(null)
const userUsage = ref(null)
const pricingData = ref([])
const projectUsages = ref([])

const agentSummary = ref({ online: 0, idle: 0, offline: 0, total: 0 })
let agentPollInterval = null

const portfolioLoading = ref(true)
const portfolioRefreshing = ref(false)
const portfolioError = ref(null)
const portfolioProjects = ref([])
const attentionItems = ref([])
const streamStatus = ref('connecting')
let portfolioPollInterval = null
let portfolioInFlight = false
let streamHandle = null
let streamReconnectTimer = null
let streamReconnectAttempts = 0
let portfolioUnmounted = false
const STREAM_BACKOFF_BASE_MS = 2000
const STREAM_BACKOFF_MAX_MS = 30000

async function loadPortfolio({ background = false } = {}) {
  if (portfolioInFlight) return
  portfolioInFlight = true
  if (background) portfolioRefreshing.value = true
  else portfolioLoading.value = true
  try {
    const [overview, attention] = await Promise.all([
      fetchPortfolioOverview({ limit: 50 }),
      fetchPortfolioAttention({ limit: 50, state: 'all' }),
    ])
    portfolioProjects.value = Array.isArray(overview?.projects) ? overview.projects : []
    attentionItems.value = Array.isArray(attention?.items) ? attention.items : []
    portfolioError.value = null
  } catch (err) {
    portfolioError.value = err instanceof Error ? err.message : 'Failed to load portfolio data'
  } finally {
    portfolioLoading.value = false
    portfolioRefreshing.value = false
    portfolioInFlight = false
  }
}

async function refreshPortfolio() {
  await loadPortfolio({ background: true })
}

async function handlePortfolioChanged() {
  await loadPortfolio({ background: true })
}

function portfolioPollTick() {
  if (document.hidden) return
  loadPortfolio({ background: true })
}

function closeAttentionStream() {
  if (!streamHandle) return
  try {
    streamHandle.close()
  } catch {
    // Stream is already closed.
  }
  streamHandle = null
}

function scheduleAttentionReconnect() {
  closeAttentionStream()
  streamStatus.value = 'polling'
  if (portfolioUnmounted || streamReconnectTimer) return
  const exponent = Math.min(streamReconnectAttempts, 4)
  const delay = Math.min(
    STREAM_BACKOFF_MAX_MS,
    STREAM_BACKOFF_BASE_MS * (2 ** exponent),
  )
  streamReconnectAttempts += 1
  streamReconnectTimer = setTimeout(() => {
    streamReconnectTimer = null
    connectAttentionStream()
  }, delay)
}

function connectAttentionStream() {
  if (portfolioUnmounted) return
  if (typeof openPortfolioAttentionStream !== 'function') {
    streamStatus.value = 'polling'
    return
  }
  try {
    streamHandle = openPortfolioAttentionStream(
      { limit: 50, state: 'all' },
      {
        onOpen: () => {
          streamStatus.value = 'connected'
          streamReconnectAttempts = 0
        },
        onEvent: (event) => {
          const data = event && typeof event.data === 'object' && event.data !== null
            ? event.data
            : null
          if (
            (event?.event === 'snapshot' || event?.event === 'attention')
            && data
            && Array.isArray(data.items)
          ) {
            attentionItems.value = data.items
            streamStatus.value = 'connected'
            streamReconnectAttempts = 0
          }
        },
        onError: () => {
          scheduleAttentionReconnect()
        },
      },
    )
  } catch {
    streamStatus.value = 'polling'
  }
}

async function loadAgentSummary() {
  try {
    const nodes = await listAgentNodes()
    if (Array.isArray(nodes)) {
      agentSummary.value = {
        online: nodes.filter((n) => n.status === 'active').length,
        idle: nodes.filter((n) => n.status === 'draining').length,
        offline: nodes.filter((n) => n.status === 'revoked').length,
        total: nodes.length,
      }
    }
  } catch {
    // silently ignore
  }
}

onMounted(async () => {
  portfolioUnmounted = false
  loadPortfolio()
  connectAttentionStream()
  loadAgentSummary()
  agentPollInterval = setInterval(loadAgentSummary, 10000)
  if (props.pollIntervalMs > 0) {
    portfolioPollInterval = setInterval(portfolioPollTick, props.pollIntervalMs)
  }
  try {
    projects.value = await fetchProjects()
  } catch (err) {
    console.error('Failed to load dashboard data:', err)
    error.value = 'Failed to load dashboard data'
  } finally {
    loading.value = false
  }
})

onUnmounted(() => {
  portfolioUnmounted = true
  if (streamReconnectTimer) {
    clearTimeout(streamReconnectTimer)
    streamReconnectTimer = null
  }
  closeAttentionStream()
  if (agentPollInterval) clearInterval(agentPollInterval)
  if (portfolioPollInterval) clearInterval(portfolioPollInterval)
})

async function loadUsageData() {
  usageLoading.value = true
  usageError.value = null
  try {
    const [userUsageData, pricing] = await Promise.all([
      getUserUsage(),
      getModelPricing(),
    ])
    userUsage.value = userUsageData
    pricingData.value = pricing?.models || []
    const projectUsagesData = await Promise.all(
      projects.value.map(async (p) => {
        const usage = await getProjectUsage(p.id)
        return {
          project: p,
          usage: usage?.data || null,
        }
      })
    )
    projectUsages.value = projectUsagesData
  } catch (err) {
    console.error('Failed to load usage data:', err)
    usageError.value = 'Failed to load usage data'
  } finally {
    usageLoading.value = false
  }
}

watch(activeTab, (newTab) => {
  if (newTab === 'usage') {
    loadUsageData()
  }
})
</script>

<template>
  <div class="dashboard">
    <div v-if="loading" class="loading">Loading...</div>
    <div v-else-if="error" class="error">
      <p>{{ error }}</p>
    </div>
    <div v-else>
      <h1>Dashboard</h1>
      <p class="welcome">Welcome back, {{ authStore.user.value?.name || 'User' }}</p>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-value">{{ projects.length }}</div>
          <div class="stat-label">Projects</div>
        </div>
        <div class="stat-card" v-if="agentSummary.total > 0">
          <div class="stat-value agent-summary">
            <span class="agent-online">{{ agentSummary.online }}</span>
            <span class="agent-idle">{{ agentSummary.idle }}</span>
            <span class="agent-offline">{{ agentSummary.offline }}</span>
          </div>
          <div class="stat-label">
            <router-link to="/agents" class="agent-link">Agents</router-link>
          </div>
        </div>
      </div>

      <div class="tabs">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          class="tab"
          :class="{ active: activeTab === tab.id }"
          @click="activeTab = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>

      <div
        v-if="activeTab === 'mission'"
        class="section"
        data-testid="portfolio-mission-control"
      >
        <div class="section-header">
          <div>
            <h2>Mission Control</h2>
            <p class="mission-subtitle">Health and human actions across your projects.</p>
          </div>
          <div class="mission-actions">
            <span
              class="stream-status"
              :class="`stream-${streamStatus}`"
              data-testid="portfolio-stream-status"
            >
              {{ streamStatus === 'connected'
                ? 'Live updates'
                : streamStatus === 'connecting' ? 'Connecting…' : 'Polling fallback' }}
            </span>
            <button
              type="button"
              class="btn-refresh"
              data-testid="portfolio-refresh"
              :disabled="portfolioLoading || portfolioRefreshing"
              @click="refreshPortfolio"
            >
              {{ portfolioRefreshing ? 'Refreshing…' : 'Refresh' }}
            </button>
          </div>
        </div>

        <div v-if="portfolioLoading" class="loading" data-testid="portfolio-loading">
          Loading portfolio...
        </div>
        <div
          v-else-if="portfolioError && portfolioProjects.length === 0"
          class="error"
          data-testid="portfolio-error"
        >
          {{ portfolioError }}
        </div>
        <template v-else>
          <div
            v-if="portfolioProjects.length === 0"
            class="empty-state"
            data-testid="portfolio-empty"
          >
            <p>No visible projects yet</p>
            <router-link to="/projects" class="btn-create">View Projects</router-link>
          </div>
          <div
            v-else
            class="portfolio-grid"
            data-testid="portfolio-project-grid"
          >
            <PortfolioProjectCard
              v-for="project in portfolioProjects"
              :key="project.id"
              :project="project"
            />
          </div>
          <p
            v-if="portfolioError"
            class="portfolio-inline-error"
            data-testid="portfolio-inline-error"
          >
            {{ portfolioError }}
          </p>
          <PortfolioAttentionInbox
            :items="attentionItems"
            :loading="portfolioLoading"
            :error="attentionItems.length === 0 ? portfolioError : null"
            @changed="handlePortfolioChanged"
          />
        </template>
      </div>

      <div v-if="activeTab === 'projects'" class="section">
        <div class="section-header">
          <h2>Your Projects</h2>
          <router-link to="/projects" class="view-all">View All</router-link>
        </div>

        <div v-if="projects.length === 0" class="empty-state">
          <p>No projects yet</p>
          <router-link to="/projects" class="btn-create">Create Your First Project</router-link>
        </div>

        <div v-else class="projects-grid">
          <div
            v-for="project in projects"
            :key="project.id"
            class="project-card"
            @click="router.push(`/projects/${project.id}/tickets`)"
          >
            <div class="project-info">
              <h3>{{ project.name }}</h3>
              <p v-if="project.description">{{ project.description }}</p>
              <p v-else class="no-desc">No description</p>
            </div>
            <div class="project-meta">
              <span>{{ project.createdAt ? new Date(project.createdAt).toLocaleDateString() : '' }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="activeTab === 'usage'" class="section">
        <div v-if="usageLoading" class="loading">Loading usage data...</div>
        <div v-else-if="usageError" class="error">{{ usageError }}</div>
        <template v-else>
          <div class="section-header">
            <h2>Per-Project Usage</h2>
          </div>

          <div v-if="projectUsages.length === 0" class="empty-state">
            <p>No projects to show usage for</p>
          </div>

          <div v-else class="usage-table-container">
            <table class="usage-table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Total Calls</th>
                  <th>Tokens In</th>
                  <th>Tokens Out</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in projectUsages" :key="item.project.id">
                  <td>
                    <router-link
                      :to="`/projects/${item.project.id}/tickets`"
                      class="project-link"
                    >
                      {{ item.project.name }}
                    </router-link>
                  </td>
                  <td>{{ item.usage?.totals?.totalCalls || 0 }}</td>
                  <td>{{ item.usage?.totals?.totalTokensIn?.toLocaleString() || 0 }}</td>
                  <td>{{ item.usage?.totals?.totalTokensOut?.toLocaleString() || 0 }}</td>
                  <td>${{ (item.usage?.totals?.totalCost || 0).toFixed(4) }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="section-header" style="margin-top: 32px;">
            <h2>Model Pricing Reference</h2>
          </div>

          <div v-if="pricingData.length === 0" class="empty-state">
            <p>No pricing data available</p>
          </div>

          <div v-else class="pricing-table-container">
            <table class="pricing-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Input ($/M tokens)</th>
                  <th>Output ($/M tokens)</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in pricingData" :key="item.model">
                  <td class="model-name">{{ item.model }}</td>
                  <td>${{ item.pricing?.input?.toFixed(4) || '0.0000' }}</td>
                  <td>${{ item.pricing?.output?.toFixed(4) || '0.0000' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dashboard {
  padding: 20px;
  max-width: 1200px;
  margin: 0 auto;
}

.dashboard h1 {
  margin: 0 0 8px 0;
  font-size: 28px;
  color: #1f2937;
}

.welcome {
  margin: 0 0 24px 0;
  color: #6b7280;
  font-size: 16px;
}

.loading, .error {
  padding: 60px 20px;
  text-align: center;
}

.error {
  color: #ef4444;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 16px;
  margin-bottom: 32px;
}

.stat-card {
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 20px;
}

.stat-value {
  font-size: 32px;
  font-weight: 700;
  color: #1f2937;
}

.stat-value.agent-summary {
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: 24px;
}

.agent-online {
  color: #155724;
}

.agent-idle {
  color: #856404;
}

.agent-offline {
  color: #721c24;
}

.agent-link {
  color: #3b82f6;
  text-decoration: none;
  font-weight: 500;
}

.agent-link:hover {
  text-decoration: underline;
}

.stat-label {
  font-size: 14px;
  color: #6b7280;
  margin-top: 4px;
}

.section {
  margin-top: 32px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.section-header h2 {
  font-size: 20px;
  color: #1f2937;
  margin: 0;
}

.view-all {
  color: #3b82f6;
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
}

.view-all:hover {
  text-decoration: underline;
}

.empty-state {
  text-align: center;
  padding: 40px 20px;
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}

.empty-state p {
  color: #6b7280;
  margin: 0 0 16px 0;
}

.btn-create {
  display: inline-block;
  padding: 10px 20px;
  background: #3b82f6;
  color: white;
  border: none;
  border-radius: 6px;
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
}

.btn-create:hover {
  background: #2563eb;
}

.projects-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
}

.project-card {
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 20px;
  cursor: pointer;
  transition: box-shadow 0.2s;
}

.project-card:hover {
  box-shadow: 0 4px 12px rgba(0,0,0,0.1);
}

.project-info h3 {
  margin: 0 0 8px 0;
  color: #1f2937;
  font-size: 16px;
}

.project-info p {
  margin: 0;
  color: #6b7280;
  font-size: 14px;
  line-height: 1.4;
}

.no-desc {
  color: #9ca3af;
  font-style: italic;
}

.project-meta {
  display: flex;
  justify-content: space-between;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #f3f4f6;
  font-size: 13px;
  color: #9ca3af;
}

.tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 24px;
  border-bottom: 2px solid #e5e7eb;
  padding-bottom: 0;
}

.tab {
  padding: 10px 20px;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -2px;
  color: #6b7280;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.tab:hover {
  color: #3b82f6;
}

.tab.active {
  color: #3b82f6;
  border-bottom-color: #3b82f6;
}

.usage-table-container,
.pricing-table-container {
  overflow-x: auto;
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}

.usage-table,
.pricing-table {
  width: 100%;
  border-collapse: collapse;
}

.usage-table th,
.usage-table td,
.pricing-table th,
.pricing-table td {
  padding: 12px 16px;
  text-align: left;
  border-bottom: 1px solid #f3f4f6;
}

.usage-table th,
.pricing-table th {
  background: #f9fafb;
  font-weight: 600;
  color: #374151;
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.usage-table td,
.pricing-table td {
  color: #1f2937;
  font-size: 14px;
}

.usage-table tr:last-child td,
.pricing-table tr:last-child td {
  border-bottom: none;
}

.model-name {
  font-weight: 500;
  color: #1f2937;
}

.project-link {
  color: #3b82f6;
  text-decoration: none;
  font-weight: 500;
}

.project-link:hover {
  text-decoration: underline;
}

.mission-subtitle {
  margin: 4px 0 0;
  color: #6b7280;
  font-size: 14px;
}

.mission-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.stream-status {
  font-size: 12px;
  color: #6b7280;
}

.stream-status.stream-connected {
  color: #047857;
}

.btn-refresh {
  padding: 8px 14px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  background: white;
  color: #374151;
  font-size: 14px;
  cursor: pointer;
}

.btn-refresh:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.portfolio-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 16px;
  margin-bottom: 24px;
}

.portfolio-inline-error {
  margin: 0 0 16px;
  color: #dc2626;
  font-size: 14px;
}
</style>
