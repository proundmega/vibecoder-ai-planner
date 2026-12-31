<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  fetchProjectAutonomyMetrics,
  type AutonomyMetrics,
  type AutonomyMetricsParams,
} from '@/api/autonomy'

const props = defineProps<{ projectId: string }>()

const TIERS = ['low', 'medium', 'high', 'critical'] as const
const TEMPLATES = ['conservative', 'standard', 'high_throughput'] as const
const MAX_MODEL_LENGTH = 120
const MAX_RANGE_DAYS = 366
const MAX_BREAKDOWN_ENTRIES = 8
const DAY_MS = 24 * 60 * 60 * 1000
const SECRET_PATTERN = new RegExp(
  [
    '\\bgh[pousr]_[A-Za-z0-9]{16,}',
    '\\bgithub_pat_[A-Za-z0-9_]{20,}',
    '\\bsk-[A-Za-z0-9_-]{16,}',
    '\\bxox[baprs]-[A-Za-z0-9-]{10,}',
    '\\bAKIA[0-9A-Z]{16}',
    '\\bBearer\\s+[A-Za-z0-9._-]{10,}',
    '\\b[A-Za-z0-9_-]{40,}',
  ].join('|'),
  'g',
)

interface FilterState {
  from: string
  to: string
  tier: string
  template: string
  model: string
}

interface BreakdownSection {
  key: string
  title: string
  entries: Array<{ label: string; count: number }>
}

const loading = ref(false)
const error = ref<string | null>(null)
const metrics = ref<AutonomyMetrics | null>(null)
const appliedParams = ref<AutonomyMetricsParams>({})
const filters = reactive<FilterState>({
  from: '',
  to: '',
  tier: '',
  template: '',
  model: '',
})
let requestSequence = 0

function safeLabel(value: unknown): string {
  const text = String(value ?? 'unknown')
    .replace(SECRET_PATTERN, '[redacted]')
    .trim()
    .slice(0, 80)
  return text || 'unknown'
}

function normalizeDateInput(value: string): string | null {
  const text = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null
  const date = new Date(`${text}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString().slice(0, 10) === text ? text : null
}

function buildParams(source: FilterState): {
  params: AutonomyMetricsParams
  validationError: string | null
} {
  const fromText = normalizeDateInput(source.from)
  const toText = normalizeDateInput(source.to)
  if (source.from.trim() && !fromText) {
    return { params: {}, validationError: 'from must be a valid date' }
  }
  if (source.to.trim() && !toText) {
    return { params: {}, validationError: 'to must be a valid date' }
  }
  const fromIso = fromText ? `${fromText}T00:00:00.000Z` : null
  const toIso = toText ? `${toText}T23:59:59.999Z` : null
  if (fromIso) {
    const effectiveTo = toIso ? Date.parse(toIso) : Date.now()
    const diff = effectiveTo - Date.parse(fromIso)
    if (diff < 0) {
      return { params: {}, validationError: 'from must not be after to' }
    }
    if (diff > MAX_RANGE_DAYS * DAY_MS) {
      return {
        params: {},
        validationError: `date range must not exceed ${MAX_RANGE_DAYS} days`,
      }
    }
  }
  const params: AutonomyMetricsParams = {}
  if (fromIso) params.from = fromIso
  if (toIso) params.to = toIso
  const tier = source.tier.trim()
  if ((TIERS as readonly string[]).includes(tier)) params.tier = tier
  const template = source.template.trim()
  if ((TEMPLATES as readonly string[]).includes(template)) params.template = template
  const model = source.model.trim().slice(0, MAX_MODEL_LENGTH)
  if (model) params.model = model
  return { params, validationError: null }
}

async function load(params: AutonomyMetricsParams = {}) {
  const sequence = ++requestSequence
  loading.value = true
  error.value = null
  try {
    const data = await fetchProjectAutonomyMetrics(props.projectId, params)
    if (sequence !== requestSequence) return
    metrics.value = data
  } catch (err) {
    if (sequence !== requestSequence) return
    error.value = (err as Error)?.message || 'Could not load autonomy metrics'
    metrics.value = null
  } finally {
    if (sequence === requestSequence) loading.value = false
  }
}

function applyFilters() {
  const { params, validationError } = buildParams(filters)
  if (validationError) {
    error.value = validationError
    return
  }
  appliedParams.value = params
  void load(params)
}

function refresh() {
  void load(appliedParams.value)
}

function resetFilters() {
  filters.from = ''
  filters.to = ''
  filters.tier = ''
  filters.template = ''
  filters.model = ''
  appliedParams.value = {}
  void load({})
}

function formatPercent(value: unknown): string {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? `${Math.round(numeric * 100)}%` : '—'
}

function formatCurrency(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  const numeric = Number(value)
  return Number.isFinite(numeric) ? `$${numeric.toFixed(2)}` : '—'
}

function formatRangeBoundary(value: unknown): string {
  const text = String(value ?? '').trim()
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '—'
}

function rateNumber(
  calibration: Record<string, number>,
  rates: Record<string, number>,
  key: string,
  fallback?: unknown,
): number {
  const candidates = [calibration?.[key], rates?.[key], fallback]
  for (const candidate of candidates) {
    const numeric = Number(candidate)
    if (candidate !== null && candidate !== undefined && Number.isFinite(numeric)) {
      return numeric
    }
  }
  return 0
}

const decisionTotal = computed(() => Number(metrics.value?.decisions?.total) || 0)
const pendingSamples = computed(() => Number(metrics.value?.samples?.pending) || 0)
const totalSamples = computed(() => Number(metrics.value?.samples?.total) || 0)
const resolvedSamples = computed(() => (
  Number(metrics.value?.samples?.resolved)
  || (Number(metrics.value?.samples?.confirmed) || 0)
    + (Number(metrics.value?.samples?.vetoed) || 0)
))
const incidents = computed(() => Number(metrics.value?.merge?.incidents) || 0)
const rollbacks = computed(() => Number(metrics.value?.merge?.rollbacks) || 0)
const costPerMerged = computed(() => metrics.value?.merge?.costPerMergedTicketUsd ?? null)

const calibrationRates = computed(() => {
  const current = metrics.value
  if (!current) return []
  const calibration = current.calibration || {}
  const rates = current.rates || {}
  const samples = current.samples
  const merge = current.merge
  const coverage = current.coverage
  return [
    {
      key: 'sampleVetoRate',
      label: 'Sample veto rate',
      value: rateNumber(calibration, rates, 'sampleVetoRate', samples?.vetoRate),
    },
    {
      key: 'verificationFailureRate',
      label: 'Verification failure rate',
      value: rateNumber(
        calibration,
        rates,
        'verificationFailureRate',
        merge?.verificationFailureRate,
      ),
    },
    {
      key: 'rollbackRate',
      label: 'Rollback rate',
      value: rateNumber(
        calibration,
        rates,
        'rollbackRate',
        (Number(merge?.merged) || 0) > 0
          ? (Number(merge?.rollbacks) || 0) / Number(merge?.merged)
          : 0,
      ),
    },
    {
      key: 'postMergeCiFailureRate',
      label: 'Post-merge CI failure rate',
      value: rateNumber(calibration, rates, 'postMergeCiFailureRate'),
    },
    {
      key: 'queueFailureRate',
      label: 'Queue failure rate',
      value: rateNumber(calibration, rates, 'queueFailureRate'),
    },
    {
      key: 'autoCoverageOfLowRisk',
      label: 'Low-risk auto coverage',
      value: rateNumber(
        calibration,
        rates,
        'autoCoverageOfLowRisk',
        coverage?.autoCoverageOfLowRisk,
      ),
    },
  ]
})

function breakdownEntries(record: Record<string, number> | undefined): Array<{
  label: string
  count: number
}> {
  const merged = new Map<string, number>()
  for (const [rawLabel, rawCount] of Object.entries(record || {})) {
    const count = Number(rawCount) || 0
    if (count <= 0) continue
    const label = safeLabel(rawLabel)
    merged.set(label, (merged.get(label) || 0) + count)
  }
  return Array.from(merged.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => (
      right.count - left.count || left.label.localeCompare(right.label)
    ))
    .slice(0, MAX_BREAKDOWN_ENTRIES)
}

const breakdownSections = computed<BreakdownSection[]>(() => {
  const decisions = metrics.value?.decisions
  return [
    {
      key: 'tier',
      title: 'By risk tier',
      entries: breakdownEntries(decisions?.byTier),
    },
    {
      key: 'template',
      title: 'By policy template',
      entries: breakdownEntries(decisions?.byTemplate),
    },
    {
      key: 'model',
      title: 'By estimator model',
      entries: breakdownEntries(decisions?.byModel),
    },
    {
      key: 'mode',
      title: 'By mode',
      entries: breakdownEntries(decisions?.byMode),
    },
  ]
})

onMounted(() => {
  void load({})
})

watch(() => props.projectId, () => {
  resetFilters()
})
</script>

<template>
  <div class="autonomy-metrics" data-testid="autonomy-metrics">
    <div class="panel-heading">
      <h4>Calibration and outcome dashboard</h4>
      <button
        type="button"
        class="btn-small"
        data-testid="metrics-refresh"
        :disabled="loading"
        @click="refresh"
      >
        Refresh
      </button>
    </div>

    <form class="metrics-filters" data-testid="metrics-filters" @submit.prevent="applyFilters">
      <label>
        From
        <input
          v-model="filters.from"
          type="date"
          data-testid="metrics-from"
          :disabled="loading"
        />
      </label>
      <label>
        To
        <input
          v-model="filters.to"
          type="date"
          data-testid="metrics-to"
          :disabled="loading"
        />
      </label>
      <label>
        Risk tier
        <select v-model="filters.tier" data-testid="metrics-tier" :disabled="loading">
          <option value="">All tiers</option>
          <option v-for="tier in TIERS" :key="tier" :value="tier">{{ tier }}</option>
        </select>
      </label>
      <label>
        Policy template
        <select v-model="filters.template" data-testid="metrics-template" :disabled="loading">
          <option value="">All templates</option>
          <option v-for="template in TEMPLATES" :key="template" :value="template">
            {{ template }}
          </option>
        </select>
      </label>
      <label>
        Estimator model
        <input
          v-model="filters.model"
          type="text"
          maxlength="120"
          placeholder="All models"
          data-testid="metrics-model"
          :disabled="loading"
        />
      </label>
      <div class="filter-actions">
        <button
          type="submit"
          class="btn-primary"
          data-testid="metrics-apply"
          :disabled="loading"
        >
          Apply filters
        </button>
        <button
          type="button"
          class="btn-secondary"
          data-testid="metrics-reset"
          :disabled="loading"
          @click="resetFilters"
        >
          Reset
        </button>
      </div>
    </form>

    <p class="muted">
      Bounded rates and breakdowns from autonomy decisions, audit samples, merge
      verification and merged-ticket outcomes in the selected range.
    </p>

    <p v-if="loading" class="muted" role="status" data-testid="metrics-loading">Loading metrics…</p>
    <p v-else-if="error" class="error" role="alert" data-testid="metrics-error">{{ error }}</p>
    <p v-else-if="!metrics" class="muted">No metrics loaded.</p>
    <template v-else>
      <p v-if="decisionTotal === 0" class="muted" data-testid="metrics-empty">
        No autonomy decisions in the selected range.
      </p>
      <p class="muted" data-testid="metrics-range">
        Range {{ formatRangeBoundary(metrics.range?.from) }} to
        {{ formatRangeBoundary(metrics.range?.to) }}
      </p>

      <div data-testid="metrics-values">
        <dl class="metrics-grid">
          <div>
            <dt>Decisions</dt>
            <dd>{{ decisionTotal }}</dd>
          </div>
          <div>
            <dt>Auto-approved</dt>
            <dd>{{ metrics.decisions.autoApproved }}</dd>
          </div>
          <div>
            <dt>Auto-merged</dt>
            <dd>{{ metrics.decisions.autoMerged }}</dd>
          </div>
          <div>
            <dt>Low-risk auto coverage</dt>
            <dd>{{ formatPercent(metrics.coverage.autoCoverageOfLowRisk) }}</dd>
          </div>
          <div>
            <dt>Sample veto rate</dt>
            <dd>{{ formatPercent(metrics.samples.vetoRate) }}</dd>
          </div>
          <div>
            <dt>Verification failure rate</dt>
            <dd>{{ formatPercent(metrics.merge.verificationFailureRate) }}</dd>
          </div>
          <div>
            <dt>Incidents / rollbacks</dt>
            <dd>{{ incidents }} / {{ rollbacks }}</dd>
          </div>
          <div>
            <dt>Cost per merged ticket</dt>
            <dd>{{ formatCurrency(costPerMerged) }}</dd>
          </div>
          <div>
            <dt>Pending audit samples</dt>
            <dd data-testid="metrics-pending-samples">{{ pendingSamples }}</dd>
          </div>
          <div>
            <dt>Resolved samples</dt>
            <dd>{{ resolvedSamples }} / {{ totalSamples }}</dd>
          </div>
        </dl>

        <section class="calibration-rates" data-testid="metrics-calibration">
          <h5>Calibration rates</h5>
          <dl class="metrics-grid">
            <div v-for="rate in calibrationRates" :key="rate.key">
              <dt>{{ rate.label }}</dt>
              <dd :data-testid="`metric-${rate.key}`">{{ formatPercent(rate.value) }}</dd>
            </div>
          </dl>
        </section>
      </div>

      <section class="metrics-breakdowns" data-testid="metrics-breakdowns">
        <h5>Decision breakdowns</h5>
        <div class="breakdown-grid">
          <div
            v-for="section in breakdownSections"
            :key="section.key"
            class="breakdown-card"
            :data-testid="`metrics-breakdown-${section.key}`"
          >
            <h6>{{ section.title }}</h6>
            <ul v-if="section.entries.length">
              <li v-for="entry in section.entries" :key="entry.label">
                <span class="breakdown-label">{{ entry.label }}</span>
                <span class="breakdown-count">{{ entry.count }}</span>
              </li>
            </ul>
            <p v-else class="muted">No breakdown data.</p>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.panel-heading { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.panel-heading h4 { margin: 0; }
.autonomy-metrics { margin-top: 1.25rem; border-top: 1px solid var(--border-color, #eee); padding-top: 0.75rem; }
.metrics-filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0.5rem;
  align-items: end;
  margin-top: 0.5rem;
}
.metrics-filters label { display: grid; gap: 0.3rem; font-weight: 500; font-size: 0.9rem; }
.metrics-filters input, .metrics-filters select {
  padding: 0.4rem;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  font: inherit;
  min-width: 0;
}
.filter-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.metrics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.5rem; margin: 0.5rem 0; }
.metrics-grid dt { color: var(--text-muted, #666); font-size: 0.75rem; }
.metrics-grid dd { margin: 0; font-weight: 600; }
.calibration-rates { margin-top: 0.75rem; }
.calibration-rates h5, .metrics-breakdowns h5 { margin: 0 0 0.35rem; }
.metrics-breakdowns { margin-top: 0.75rem; border-top: 1px solid var(--border-color, #eee); padding-top: 0.6rem; }
.breakdown-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.5rem; }
.breakdown-card { border: 1px solid var(--border-color, #eee); border-radius: 6px; padding: 0.5rem 0.6rem; }
.breakdown-card h6 { margin: 0 0 0.35rem; font-size: 0.85rem; }
.breakdown-card ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.25rem; }
.breakdown-card li { display: flex; justify-content: space-between; gap: 0.5rem; font-size: 0.85rem; }
.breakdown-label { overflow-wrap: anywhere; }
.breakdown-count { font-weight: 600; }
.muted { color: var(--text-muted, #666); font-size: 0.9rem; }
.error { color: #9b1c1c; }
.btn-primary, .btn-secondary, .btn-small {
  cursor: pointer;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  padding: 0.4rem 0.8rem;
  background: #fff;
  font: inherit;
}
.btn-primary { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
.btn-secondary { background: #f3f4f6; }
.btn-small { font-size: 0.85rem; }
.btn-primary:disabled, .btn-secondary:disabled, .btn-small:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
