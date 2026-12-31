<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { fetchProjectsStrict, type Project } from '@/api/projects'
import {
  fetchQualityTrends,
  fetchEvalRunReport,
  type EvaluationRunDetail,
  type QualityTrends,
} from '@/api/qualityTrends'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const canView = computed(
  () => authStore.isSuperAdmin() || authStore.hasPermission('DASHBOARD_READ'),
)

const projects = ref<Project[]>([])
const projectsError = ref<string | null>(null)
const selectedProject = ref(String(route.query.project || route.params.id || ''))
const windowDays = ref(30)

const data = ref<QualityTrends | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const lastLoadedAt = ref<string | null>(null)
const loadSeq = ref(0)

const selectedRunId = ref('')
const reportLoading = ref(false)
const reportError = ref<string | null>(null)
const runReport = ref<EvaluationRunDetail | null>(null)

const projectOptions = computed(() => {
  const options = projects.value.map((project) => ({
    id: String(project.id),
    name: project.name || `Project ${project.id}`,
  }))
  if (selectedProject.value && !options.some((option) => option.id === selectedProject.value)) {
    options.unshift({
      id: selectedProject.value,
      name: `Project ${selectedProject.value}`,
    })
  }
  return options
})

const reportSummary = computed(() => runReport.value?.report?.summary || null)

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9._-]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{20,}/gi,
  /(?<![\w.-])(?=[\w.-]*(?:api[_-]?key|private[_-]?key|secret|token|password|passwd|pwd|authorization))([\w.-]+)(["']?)(\s*[:=]\s*)(?:"[^"]{8,}"|'[^']{8,}'|[^"'\r\n]{8,})/gi,
]

function display(value: unknown, max = 200): string {
  if (value === null || value === undefined || value === '') return '—'
  let text = String(value)
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0
    text = text.replace(pattern, (match) => (
      /^(?:Bearer|Basic)\s+/i.test(match)
        ? `${match.split(/\s+/)[0]} [redacted]`
        : '[redacted]'
    ))
  }
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (!text) return '—'
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return `${Math.round(value * 100)}%`
}

function formatCost(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return `$${value.toFixed(4)}`
}

function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return String(value)
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? display(value) : date.toLocaleString()
}

async function loadProjects(): Promise<void> {
  projectsError.value = null
  try {
    projects.value = await fetchProjectsStrict()
    if (!selectedProject.value && projects.value.length > 0) {
      selectedProject.value = String(projects.value[0].id)
    }
  } catch (err) {
    projects.value = []
    projectsError.value = message(err, 'Could not load projects')
  }
}

async function loadTrends(): Promise<void> {
  const projectId = selectedProject.value
  if (!projectId || !canView.value) {
    data.value = null
    return
  }
  const seq = ++loadSeq.value
  loading.value = true
  error.value = null
  try {
    const result = await fetchQualityTrends(projectId, { days: windowDays.value })
    if (seq !== loadSeq.value) return
    data.value = result
    lastLoadedAt.value = result.generatedAt || new Date().toISOString()
    selectedRunId.value = ''
    runReport.value = null
    reportError.value = null
  } catch (err) {
    if (seq !== loadSeq.value) return
    data.value = null
    error.value = message(err, 'Could not load quality trends')
  } finally {
    if (seq === loadSeq.value) loading.value = false
  }
}

async function refresh(): Promise<void> {
  await loadTrends()
}

async function openReport(runId: string | null): Promise<void> {
  if (!runId || !selectedProject.value) return
  selectedRunId.value = runId
  reportLoading.value = true
  reportError.value = null
  runReport.value = null
  try {
    runReport.value = await fetchEvalRunReport(selectedProject.value, runId)
  } catch (err) {
    reportError.value = message(err, 'Could not load evaluation report')
  } finally {
    reportLoading.value = false
  }
}

watch(selectedProject, (value) => {
  if (!canView.value) return
  const query = { ...route.query }
  if (value) query.project = value
  else delete query.project
  if (String(route.query.project || '') !== String(value || '')) {
    Promise.resolve(router.replace({ query })).catch(() => undefined)
  }
  loadTrends()
})

watch(windowDays, () => {
  if (canView.value) loadTrends()
})

onMounted(async () => {
  if (!canView.value) return
  await loadProjects()
  await loadTrends()
})
</script>

<template>
  <div class="quality-trends" data-testid="quality-trends">
    <header class="qt-header">
      <div>
        <h1>Quality Trends &amp; Evaluations</h1>
        <p class="muted">
          Project-scoped evaluation, reviewer calibration, completion-judge and
          behavioral QA trends. All values come from stored data; unavailable
          signals are shown as not instrumented rather than fabricated.
        </p>
      </div>
      <button
        v-if="canView"
        type="button"
        class="btn-small"
        data-testid="quality-refresh"
        :disabled="loading"
        @click="refresh"
      >{{ loading ? 'Loading…' : 'Refresh' }}</button>
    </header>

    <div v-if="!canView" class="qt-notice" data-testid="quality-forbidden">
      You need the DASHBOARD_READ permission to view quality trends.
    </div>

    <template v-else>
      <div class="qt-controls">
        <label>
          Project
          <select v-model="selectedProject" data-testid="quality-project-select">
            <option v-if="projectOptions.length === 0" value="">No projects</option>
            <option v-for="project in projectOptions" :key="project.id" :value="project.id">
              {{ display(project.name) }}
            </option>
          </select>
        </label>
        <label>
          Window
          <select v-model.number="windowDays" data-testid="quality-window-select">
            <option :value="7">Last 7 days</option>
            <option :value="30">Last 30 days</option>
            <option :value="90">Last 90 days</option>
          </select>
        </label>
        <span v-if="lastLoadedAt" class="muted" data-testid="quality-updated">
          Updated {{ formatTime(lastLoadedAt) }}
        </span>
      </div>

      <p v-if="projectsError" class="error" data-testid="quality-projects-error">
        {{ display(projectsError) }}
      </p>
      <p v-if="loading" class="muted" data-testid="quality-loading">Loading quality trends…</p>
      <p v-else-if="error" class="error" data-testid="quality-error">
        {{ display(error) }}
        <button type="button" class="btn-small" @click="refresh">Retry</button>
      </p>
      <div v-else-if="!selectedProject" class="qt-empty" data-testid="quality-no-project">
        Select a project to view quality trends.
      </div>

      <template v-else-if="data">
        <p v-if="data.range" class="muted" data-testid="quality-range">
          Window {{ formatTime(data.range.from) }} – {{ formatTime(data.range.to) }}
          ({{ data.range.days }} day{{ data.range.days === 1 ? '' : 's' }})
        </p>

        <section class="qt-section" data-testid="quality-evaluation">
          <h2>Evaluation runs</h2>
          <p v-if="!data.evaluation.tableAvailable" class="qt-empty" data-testid="eval-not-instrumented">
            Evaluation storage is not available in this deployment.
          </p>
          <template v-else>
            <div class="qt-cards" data-testid="eval-cards">
              <div class="qt-card">
                <span>Runs in window</span>
                <strong>{{ formatNumber(data.evaluation.totalRuns) }}</strong>
              </div>
              <div class="qt-card">
                <span>Latest pass rate</span>
                <strong>{{ formatRate(data.evaluation.latest?.passRate) }}</strong>
              </div>
              <div class="qt-card">
                <span>Latest verify pass rate</span>
                <strong>{{ formatRate(data.evaluation.latest?.verifyPassRate) }}</strong>
              </div>
              <div class="qt-card">
                <span>Average pass rate</span>
                <strong>{{ formatRate(data.evaluation.averages.passRate) }}</strong>
              </div>
              <div class="qt-card">
                <span>Latest avg cost</span>
                <strong>{{ formatCost(data.evaluation.latest?.avgCostUsd) }}</strong>
              </div>
            </div>
            <p v-if="data.evaluation.runs.length === 0" class="qt-empty" data-testid="eval-empty">
              No evaluation runs in this window.
            </p>
            <template v-else>
              <table class="qt-table" data-testid="eval-table">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Kind</th>
                    <th>Model</th>
                    <th>Pass rate</th>
                    <th>Verify</th>
                    <th>Avg cost</th>
                    <th>Finished</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="run in data.evaluation.runs" :key="run.id || run.runKey || 'run'">
                    <td>{{ display(run.runKey) }}</td>
                    <td>{{ display(run.kind) }}</td>
                    <td>{{ display(run.model || run.provider) }}</td>
                    <td>{{ formatRate(run.passRate) }}</td>
                    <td>{{ formatRate(run.verifyPassRate) }}</td>
                    <td>{{ formatCost(run.avgCostUsd) }}</td>
                    <td>{{ formatTime(run.finishedAt || run.startedAt) }}</td>
                    <td>
                      <button
                        type="button"
                        class="btn-small"
                        data-testid="eval-report-button"
                        :disabled="!run.id"
                        @click="openReport(run.id)"
                      >View report</button>
                    </td>
                  </tr>
                </tbody>
              </table>

              <div v-if="selectedRunId" class="qt-report" data-testid="eval-report">
                <h3>Evaluation report</h3>
                <p v-if="reportLoading" class="muted">Loading report…</p>
                <p v-else-if="reportError" class="error">{{ display(reportError) }}</p>
                <template v-else-if="runReport && reportSummary">
                  <div class="qt-cards">
                    <div class="qt-card">
                      <span>All passed</span>
                      <strong>{{ reportSummary.allPassed ? 'Yes' : 'No' }}</strong>
                    </div>
                    <div class="qt-card">
                      <span>Tasks passed</span>
                      <strong>{{ reportSummary.passedTasks }} / {{ reportSummary.totalTasks }}</strong>
                    </div>
                    <div class="qt-card">
                      <span>Pass rate</span>
                      <strong>{{ formatRate(reportSummary.passRate) }}</strong>
                    </div>
                    <div class="qt-card">
                      <span>Verify pass rate</span>
                      <strong>{{ formatRate(reportSummary.verifyPassRate) }}</strong>
                    </div>
                    <div class="qt-card">
                      <span>Avg cost</span>
                      <strong>{{ formatCost(reportSummary.avgCostUsd) }}</strong>
                    </div>
                  </div>
                  <table v-if="runReport.tasks.length > 0" class="qt-table" data-testid="eval-report-tasks">
                    <thead>
                      <tr>
                        <th>Task</th>
                        <th>Passed</th>
                        <th>Verify</th>
                        <th>Guard blocked</th>
                        <th>Failure reasons</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="task in runReport.tasks" :key="display(task.taskId)">
                        <td>{{ display(task.taskId) }}</td>
                        <td>{{ task.passed ? 'Yes' : 'No' }}</td>
                        <td>{{ task.verifyPassed === null ? '—' : task.verifyPassed ? 'Yes' : 'No' }}</td>
                        <td>{{ task.guardBlocked === null ? '—' : task.guardBlocked ? 'Yes' : 'No' }}</td>
                        <td>{{ task.failureReasons.length ? display(task.failureReasons.join('; '), 300) : '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                </template>
              </div>
            </template>
          </template>
        </section>

        <section class="qt-section" data-testid="quality-calibration">
          <h2>Reviewer calibration</h2>
          <p v-if="!data.calibration.tableAvailable" class="qt-empty" data-testid="calibration-not-instrumented">
            Calibration storage is not available in this deployment.
          </p>
          <template v-else>
            <div class="qt-cards" data-testid="calibration-cards">
              <div class="qt-card">
                <span>Calibration runs</span>
                <strong>{{ formatNumber(data.calibration.runCount) }}</strong>
              </div>
              <div class="qt-card">
                <span>Latest run</span>
                <strong>{{ display(data.calibration.latest?.runKey) }}</strong>
              </div>
              <div class="qt-card">
                <span>Finished</span>
                <strong>{{ formatTime(data.calibration.latest?.finishedAt) }}</strong>
              </div>
            </div>
            <div v-if="!data.calibration.latestMetrics" class="qt-empty" data-testid="calibration-empty">
              No stored reviewer calibration metrics in this window. Calibration runs
              are recorded under <code>eval_runs(kind=calibration)</code>; metrics appear
              only when a run includes structured calibration metadata.
            </div>
            <div v-else data-testid="calibration-metrics">
              <p class="muted">
                Run {{ display(data.calibration.latestMetrics.runKey) }} ·
                samples {{ formatNumber(data.calibration.latestMetrics.metrics.sampleSize) }} ·
                labeled {{ formatNumber(data.calibration.latestMetrics.metrics.labeledSamples) }} ·
                unlabeled {{ formatNumber(data.calibration.latestMetrics.metrics.unlabeledSamples) }}
              </p>
              <table class="qt-table">
                <thead>
                  <tr>
                    <th>Verdict metric</th>
                    <th>Precision</th>
                    <th>Recall</th>
                    <th>F1</th>
                    <th>Accuracy</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Verdict</td>
                    <td>{{ formatRate(data.calibration.latestMetrics.metrics.verdict?.precision) }}</td>
                    <td>{{ formatRate(data.calibration.latestMetrics.metrics.verdict?.recall) }}</td>
                    <td>{{ formatRate(data.calibration.latestMetrics.metrics.verdict?.f1) }}</td>
                    <td>{{ formatRate(data.calibration.latestMetrics.metrics.verdict?.accuracy) }}</td>
                  </tr>
                  <tr>
                    <td>Findings</td>
                    <td>{{ formatRate(data.calibration.latestMetrics.metrics.findings?.precision) }}</td>
                    <td>{{ formatRate(data.calibration.latestMetrics.metrics.findings?.recall) }}</td>
                    <td>{{ formatRate(data.calibration.latestMetrics.metrics.findings?.f1) }}</td>
                    <td>—</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
        </section>

        <section class="qt-section" data-testid="quality-judge">
          <h2>Completion judge</h2>
          <p v-if="!data.judge.tableAvailable" class="qt-empty" data-testid="judge-not-instrumented">
            Completion-judge trend storage is not available in this deployment.
          </p>
          <template v-else>
            <p class="muted" data-testid="judge-note">
              Current stored judge data records incomplete/failed outcomes only;
              complete verdict counts and numeric scores are not stored, so they
              are shown as not recorded.
            </p>
            <p v-if="data.judge.observed === 0" class="qt-empty" data-testid="judge-empty">
              No completion-judge incomplete or failed outcomes were recorded in this window.
            </p>
            <template v-else>
              <div class="qt-cards" data-testid="judge-cards">
                <div class="qt-card">
                  <span>Observed outcomes</span>
                  <strong>{{ formatNumber(data.judge.observed) }}</strong>
                </div>
                <div class="qt-card">
                  <span>Incomplete</span>
                  <strong>{{ formatNumber(data.judge.verdicts.incomplete) }}</strong>
                </div>
                <div class="qt-card">
                  <span>Failed</span>
                  <strong>{{ formatNumber(data.judge.verdicts.failed) }}</strong>
                </div>
                <div class="qt-card">
                  <span>Complete</span>
                  <strong>—</strong>
                </div>
                <div class="qt-card">
                  <span>Score</span>
                  <strong>—</strong>
                </div>
              </div>
              <p v-if="data.judge.phases.length" class="muted" data-testid="judge-phases">
                Phases:
                <span v-for="phase in data.judge.phases" :key="display(phase.phase)">
                  {{ display(phase.phase) }} ({{ phase.count }})
                </span>
              </p>
              <div v-if="data.judge.missingReasons.length" data-testid="judge-missing-reasons">
                <h3>Missing feedback</h3>
                <ul>
                  <li v-for="item in data.judge.missingReasons" :key="display(item.reason)">
                    {{ display(item.reason, 240) }} ({{ item.count }})
                  </li>
                </ul>
              </div>
              <div v-if="data.judge.failureReasons.length" data-testid="judge-failure-reasons">
                <h3>Failure reasons</h3>
                <ul>
                  <li v-for="item in data.judge.failureReasons" :key="display(item.reason)">
                    {{ display(item.reason, 240) }} ({{ item.count }})
                  </li>
                </ul>
              </div>
              <table v-if="data.judge.trend.length" class="qt-table" data-testid="judge-trend-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Observed</th>
                    <th>Incomplete</th>
                    <th>Failed</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="point in data.judge.trend" :key="point.day">
                    <td>{{ display(point.day) }}</td>
                    <td>{{ point.observed }}</td>
                    <td>{{ point.incomplete }}</td>
                    <td>{{ point.failed }}</td>
                  </tr>
                </tbody>
              </table>
            </template>
          </template>
        </section>

        <section class="qt-section" data-testid="quality-qa">
          <h2>Behavioral QA</h2>
          <p v-if="!data.qa.tableAvailable" class="qt-empty" data-testid="qa-not-instrumented">
            Behavioral QA storage is not available in this deployment.
          </p>
          <template v-else>
            <div class="qt-cards" data-testid="qa-cards">
              <div class="qt-card">
                <span>Verifications</span>
                <strong>{{ formatNumber(data.qa.total) }}</strong>
              </div>
              <div class="qt-card">
                <span>Pass rate</span>
                <strong>{{ formatRate(data.qa.rates.pass) }}</strong>
              </div>
              <div class="qt-card">
                <span>Partial rate</span>
                <strong>{{ formatRate(data.qa.rates.partial) }}</strong>
              </div>
              <div class="qt-card">
                <span>Fail rate</span>
                <strong>{{ formatRate(data.qa.rates.fail) }}</strong>
              </div>
              <div class="qt-card">
                <span>Error rate</span>
                <strong>{{ formatRate(data.qa.rates.error) }}</strong>
              </div>
            </div>
            <p v-if="data.qa.total === 0" class="qt-empty" data-testid="qa-empty">
              No behavioral QA verifications in this window.
            </p>
            <template v-else>
              <p class="muted" data-testid="qa-verdict-counts">
                Verdicts: pass {{ data.qa.verdicts.pass }} · partial {{ data.qa.verdicts.partial }} ·
                fail {{ data.qa.verdicts.fail }} · error {{ data.qa.verdicts.error }}
              </p>
              <table v-if="data.qa.byProfile.length" class="qt-table" data-testid="qa-profile-table">
                <thead>
                  <tr>
                    <th>Profile</th>
                    <th>Total</th>
                    <th>Pass</th>
                    <th>Partial</th>
                    <th>Fail</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="profile in data.qa.byProfile" :key="profile.profileId || 'none'">
                    <td>{{ profile.profileId ? display(profile.profileId) : 'Unassigned' }}</td>
                    <td>{{ profile.total }}</td>
                    <td>{{ formatRate(profile.rates.pass) }}</td>
                    <td>{{ formatRate(profile.rates.partial) }}</td>
                    <td>{{ formatRate(profile.rates.fail) }}</td>
                    <td>{{ formatRate(profile.rates.error) }}</td>
                  </tr>
                </tbody>
              </table>
              <table v-if="data.qa.byTicket.length" class="qt-table" data-testid="qa-ticket-table">
                <thead>
                  <tr>
                    <th>Ticket</th>
                    <th>Total</th>
                    <th>Pass</th>
                    <th>Partial</th>
                    <th>Fail</th>
                    <th>Error</th>
                    <th>Last activity</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="ticket in data.qa.byTicket" :key="ticket.ticketId">
                    <td>#{{ ticket.ticketId }}</td>
                    <td>{{ ticket.total }}</td>
                    <td>{{ ticket.verdicts.pass }}</td>
                    <td>{{ ticket.verdicts.partial }}</td>
                    <td>{{ ticket.verdicts.fail }}</td>
                    <td>{{ ticket.verdicts.error }}</td>
                    <td>{{ formatTime(ticket.lastAt) }}</td>
                  </tr>
                </tbody>
              </table>
              <table v-if="data.qa.trend.length" class="qt-table" data-testid="qa-trend-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Total</th>
                    <th>Pass</th>
                    <th>Partial</th>
                    <th>Fail</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="point in data.qa.trend" :key="point.day">
                    <td>{{ display(point.day) }}</td>
                    <td>{{ point.total }}</td>
                    <td>{{ point.pass }}</td>
                    <td>{{ point.partial }}</td>
                    <td>{{ point.fail }}</td>
                    <td>{{ point.error }}</td>
                  </tr>
                </tbody>
              </table>
            </template>
          </template>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.quality-trends {
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px;
}
.qt-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
  margin-bottom: 1rem;
}
.qt-header h1 { margin: 0 0 0.25rem; font-size: 24px; }
.qt-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
  align-items: center;
  margin-bottom: 1rem;
}
.qt-controls label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.85rem;
  color: var(--color-text-secondary);
}
.qt-section {
  border: 1px solid var(--color-border, #ddd);
  border-radius: 8px;
  padding: 1rem;
  margin-bottom: 1rem;
  background: var(--color-bg, white);
}
.qt-section h2 { margin: 0 0 0.75rem; font-size: 18px; }
.qt-cards {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}
.qt-card {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 130px;
  padding: 0.6rem 0.8rem;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 6px;
  background: var(--color-bg-secondary, #f9fafb);
}
.qt-card span { font-size: 0.75rem; color: var(--color-text-secondary); }
.qt-card strong { font-size: 1.1rem; }
.qt-table {
  width: 100%;
  border-collapse: collapse;
  margin-top: 0.5rem;
  font-size: 0.85rem;
}
.qt-table th, .qt-table td {
  text-align: left;
  padding: 0.4rem 0.5rem;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  vertical-align: top;
}
.qt-table th { color: var(--color-text-secondary); font-weight: 600; }
.qt-empty {
  padding: 0.75rem;
  border: 1px dashed var(--color-border, #d1d5db);
  border-radius: 6px;
  color: var(--color-text-secondary);
}
.qt-report {
  margin-top: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--color-border, #e5e7eb);
}
.qt-report h3 { margin: 0 0 0.5rem; font-size: 15px; }
.qt-notice {
  padding: 1rem;
  border: 1px solid #fca5a5;
  border-radius: 8px;
  color: #991b1b;
  background: #fef2f2;
}
.muted { color: var(--color-text-secondary, #666); font-size: 0.85rem; }
.error { color: #b91c1c; }
.btn-small { padding: 0.25rem 0.6rem; cursor: pointer; }
</style>
