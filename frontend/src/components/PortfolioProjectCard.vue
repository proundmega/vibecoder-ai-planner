<script setup lang="ts">
import { computed } from 'vue'
import type { PortfolioOverviewProject } from '@/api/portfolio'

const props = defineProps<{
  project: PortfolioOverviewProject
}>()

const counts = computed(() => props.project.ticketCounts)
const runs = computed(() => props.project.runs)
const pending = computed(() => props.project.pendingActions)
const mergeQueue = computed(() => props.project.mergeQueue)
const ci = computed(() => props.project.ci)
const budget = computed(() => props.project.budget)
const autonomy = computed(() => props.project.autonomy)
const repo = computed(() => props.project.repo)
const pool = computed(() => props.project.pool)

function money(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  return `$${Number(value).toFixed(2)}`
}

const budgetUtilization = computed(() => {
  const utilization = budget.value?.utilization
  if (utilization === null || utilization === undefined || !Number.isFinite(Number(utilization))) {
    return '—'
  }
  return `${Math.round(Number(utilization) * 100)}%`
})

const lastActivity = computed(() => {
  if (!props.project.lastActivityAt) return 'No activity'
  const date = new Date(props.project.lastActivityAt)
  return Number.isNaN(date.getTime()) ? 'No activity' : date.toLocaleString()
})

const lastFailure = computed(() => {
  if (!ci.value?.lastFailureAt) return 'None'
  const date = new Date(ci.value.lastFailureAt)
  return Number.isNaN(date.getTime()) ? 'None' : date.toLocaleString()
})

const providerLabel = computed(() => {
  if (!repo.value?.connected) return 'Not connected'
  return repo.value.provider || 'connected'
})

const killSwitchLabel = computed(() => {
  if (!autonomy.value?.killSwitch) return 'off'
  const sources = autonomy.value.killSwitchSources || []
  return sources.length > 0 ? `active (${sources.join(', ')})` : 'active'
})
</script>

<template>
  <article
    class="portfolio-project-card"
    :data-testid="`portfolio-project-card-${project.id}`"
  >
    <header class="card-header">
      <div class="card-title">
        <h3>{{ project.name }}</h3>
        <p class="description">{{ project.description || 'No description' }}</p>
      </div>
      <span class="mode-badge" data-testid="autonomy-mode">{{ autonomy.mode }}</span>
    </header>

    <div class="metric-grid">
      <section class="metric" data-testid="ticket-counts">
        <h4>Tickets</h4>
        <strong class="metric-value">{{ counts.total }}</strong>
        <p class="metric-detail">
          Backlog {{ counts.backlog }} · In progress {{ counts.inProgress }} ·
          Review {{ counts.review }} · Done {{ counts.done }}
        </p>
        <p class="metric-detail">
          Blocked {{ counts.blocked }} · Human approval {{ counts.humanApproval }}
        </p>
      </section>

      <section class="metric" data-testid="run-counts">
        <h4>Harness runs</h4>
        <strong class="metric-value">{{ runs.active }}</strong>
        <p class="metric-detail">Active runs · Stale {{ runs.stale }}</p>
      </section>

      <section class="metric" data-testid="pool-counts">
        <h4>Ephemeral pool</h4>
        <strong class="metric-value">{{ pool?.active ?? 0 }}</strong>
        <p class="metric-detail">
          Active leases · Queued {{ pool?.queued ?? 0 }} ·
          Cleanup {{ pool?.cleanup ?? 0 }} · Recent failed {{ pool?.recentFailed ?? 0 }}
        </p>
      </section>

      <section class="metric" data-testid="pending-actions">
        <h4>Human actions</h4>
        <strong class="metric-value">{{ pending.approvals + pending.questions }}</strong>
        <p class="metric-detail">
          Approvals {{ pending.approvals }} · Questions {{ pending.questions }}
        </p>
      </section>

      <section class="metric" data-testid="merge-queue">
        <h4>Merge queue</h4>
        <strong class="metric-value">{{ mergeQueue.active }}</strong>
        <p class="metric-detail">Active · Failed {{ mergeQueue.failed }}</p>
      </section>

      <section class="metric" data-testid="ci-status">
        <h4>CI</h4>
        <strong class="metric-value">{{ ci.recentFailures }}</strong>
        <p class="metric-detail">Recent failures · Last failure {{ lastFailure }}</p>
      </section>

      <section class="metric" data-testid="budget-status">
        <h4>Budget</h4>
        <strong class="metric-value">{{ budgetUtilization }}</strong>
        <p class="metric-detail">{{ money(budget.spendUsd) }} / {{ money(budget.capUsd) }} daily</p>
      </section>

      <section class="metric" data-testid="autonomy-status">
        <h4>Autonomy</h4>
        <strong class="metric-value">{{ autonomy.rolloutStage }}</strong>
        <p class="metric-detail">
          Canary {{ autonomy.canaryReady ? 'ready' : 'not ready' }} ·
          Kill switch {{ killSwitchLabel }}
        </p>
      </section>

      <section class="metric" data-testid="repo-status">
        <h4>Repository</h4>
        <strong class="metric-value">{{ providerLabel }}</strong>
        <p class="metric-detail">
          {{ repo.connected ? 'Connected' : 'Disconnected' }} ·
          CI {{ repo.ciConfigured ? 'configured' : 'not configured' }}
        </p>
      </section>
    </div>

    <footer class="card-footer">
      <span class="last-activity">Last activity: {{ lastActivity }}</span>
      <nav class="card-links" aria-label="Project links">
        <router-link :to="`/projects/${project.id}/tickets`" data-testid="project-tickets-link">
          Tickets
        </router-link>
        <router-link :to="`/projects/${project.id}/harness`" data-testid="project-harness-link">
          Harness
        </router-link>
        <router-link :to="`/projects/${project.id}/approvals`" data-testid="project-approvals-link">
          Approvals
        </router-link>
        <router-link :to="`/projects/${project.id}/git`" data-testid="project-git-link">
          Git &amp; CI
        </router-link>
      </nav>
    </footer>
  </article>
</template>

<style scoped>
.portfolio-project-card {
  background: var(--color-bg, #fff);
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 10px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.card-title h3 {
  margin: 0 0 4px;
  font-size: 18px;
  color: var(--color-text, #1f2937);
}

.description {
  margin: 0;
  color: var(--color-text-secondary, #64748b);
  font-size: 13px;
}

.mode-badge {
  border-radius: 999px;
  padding: 3px 8px;
  background: #e0f2fe;
  color: #0369a1;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}

.metric {
  border: 1px solid var(--color-border, #e2e8f0);
  border-radius: 8px;
  padding: 10px;
  background: var(--color-surface, #f8fafc);
}

.metric h4 {
  margin: 0 0 4px;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.metric-value {
  font-size: 20px;
  color: var(--color-text, #1f2937);
}

.metric-detail {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.card-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.last-activity {
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}

.card-links {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.card-links a {
  color: var(--color-primary, #2563eb);
  font-size: 13px;
  text-decoration: none;
}

.card-links a:hover {
  text-decoration: underline;
}
</style>
