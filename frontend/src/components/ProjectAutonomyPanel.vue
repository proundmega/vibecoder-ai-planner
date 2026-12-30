<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import {
  fetchGlobalAutonomyControl,
  fetchPlatformCanaryEvidence,
  fetchProjectAutonomyMetrics,
  fetchProjectAutonomyPolicy,
  fetchProjectAutonomyTemplate,
  fetchProjectCanaryState,
  updateCanaryProject,
  updateGlobalAutonomyControl,
  updateGlobalRolloutStage,
  updateProjectAutonomyPolicy,
  type AutonomyMetrics,
  type AutonomyMode,
  type AutonomyPolicyTemplateName,
  type AutonomyPolicyUpdate,
  type AutonomyRolloutStage,
  type AutonomyTemplateResponse,
  type CanaryEvidenceGate,
  type CanaryEvidenceKind,
  type CanaryState,
  type GlobalAutonomyControl,
} from '@/api/autonomy'

const props = defineProps<{ projectId: string }>()
const authStore = useAuthStore()

const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const saveError = ref<string | null>(null)
const globalError = ref<string | null>(null)
const canaryError = ref<string | null>(null)
const notice = ref<string | null>(null)

const mode = ref<AutonomyMode>('off')
const originalMode = ref<AutonomyMode>('off')
const killSwitch = ref(false)
const denyPaths = ref('')
const maxEffort = ref(30)
const originalMaxEffort = ref(30)
const maxRisk = ref(20)
const originalMaxRisk = ref(20)
const minConfidence = ref(0.8)
const originalMinConfidence = ref(0.8)
const maxReviewRounds = ref(3)
const originalMaxReviewRounds = ref(3)
const maxAutoMergesPerDay = ref(5)
const originalMaxAutoMergesPerDay = ref(5)
const requireTests = ref(true)
const originalRequireTests = ref(true)
const maxFiles = ref(10)
const originalMaxFiles = ref(10)
const maxChangedLines = ref(400)
const originalMaxChangedLines = ref(400)
const requiredGates = ref('')
const originalRequiredGates = ref<string[]>([])
const policyTemplate = ref<AutonomyPolicyTemplateName>('conservative')
const originalPolicyTemplate = ref<AutonomyPolicyTemplateName>('conservative')
const templateEnabled = ref(false)
const originalTemplateEnabled = ref(false)
const sampleRate = ref<number | null>(null)
const originalSampleRate = ref<number | null>(null)
const templateInfo = ref<AutonomyTemplateResponse | null>(null)
const templateError = ref<string | null>(null)
const metrics = ref<AutonomyMetrics | null>(null)
const metricsError = ref<string | null>(null)
const metricsBusy = ref(false)
const globalControl = ref<GlobalAutonomyControl | null>(null)
const globalBusy = ref(false)
const rolloutStage = ref<AutonomyRolloutStage>('off')
const platformEvidence = ref<CanaryEvidenceGate | null>(null)
const platformEvidenceError = ref<string | null>(null)
const canary = ref<CanaryState | null>(null)
const canaryBusy = ref(false)

const evidenceKinds: CanaryEvidenceKind[] = [
  'shadow_smoke',
  'calibration',
  'security_review',
]
const evidenceLabels: Record<CanaryEvidenceKind, string> = {
  shadow_smoke: 'Live shadow smoke',
  calibration: 'Calibration summary',
  security_review: 'Security review',
}
const stageLabels: Record<AutonomyRolloutStage, string> = {
  off: 'off',
  auto_approve: 'auto_approve',
  low_risk: 'low_risk',
}
const stageRank: Record<AutonomyRolloutStage, number> = {
  off: 0,
  auto_approve: 1,
  low_risk: 2,
}

function numberOr(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const canEdit = computed(() => authStore.hasPermission('PROJECT_UPDATE') || authStore.isSuperAdmin())
const isSuperAdmin = computed(() => authStore.isSuperAdmin())
const currentRolloutStage = computed<AutonomyRolloutStage>(
  () => globalControl.value?.rolloutStage || 'off',
)
const stageAdvanceNeedsEvidence = computed(() => (
  stageRank[rolloutStage.value] > stageRank[currentRolloutStage.value]
))
const stageActionDisabled = computed(() => (
  globalBusy.value
  || (stageAdvanceNeedsEvidence.value && !platformEvidence.value?.ok)
))

async function loadPlatformEvidence() {
  if (!isSuperAdmin.value) return
  platformEvidenceError.value = null
  try {
    const data = await fetchPlatformCanaryEvidence()
    platformEvidence.value = data?.gate || null
  } catch (err) {
    platformEvidenceError.value = (err as Error)?.message || 'Could not load platform-wide evidence'
    platformEvidence.value = null
  }
}

function canaryOptionDisabled(value: AutonomyMode): boolean {
  if (value === 'auto_approve' || value === 'auto_merge_low_risk') {
    return !canary.value?.allowed?.[value] && mode.value !== value
  }
  return false
}

async function loadCanary() {
  canaryError.value = null
  try {
    canary.value = await fetchProjectCanaryState(props.projectId)
  } catch (err) {
    canaryError.value = (err as Error)?.message || 'Could not load canary readiness'
    canary.value = null
  }
}

async function loadTemplate() {
  templateError.value = null
  try {
    templateInfo.value = await fetchProjectAutonomyTemplate(props.projectId)
  } catch (err) {
    templateError.value = (err as Error)?.message || 'Could not load the risk template'
    templateInfo.value = null
  }
}

async function loadMetrics() {
  metricsBusy.value = true
  metricsError.value = null
  try {
    metrics.value = await fetchProjectAutonomyMetrics(props.projectId)
  } catch (err) {
    metricsError.value = (err as Error)?.message || 'Could not load autonomy metrics'
    metrics.value = null
  } finally {
    metricsBusy.value = false
  }
}

async function load() {
  if (!props.projectId) return
  loading.value = true
  error.value = null
  saveError.value = null
  try {
    const policy = await fetchProjectAutonomyPolicy(props.projectId)
    mode.value = policy.mode
    originalMode.value = policy.mode
    killSwitch.value = policy.killSwitch
    denyPaths.value = (policy.additionalDenyPaths || []).join('\n')
    maxEffort.value = numberOr(policy.maxEffort, 30)
    originalMaxEffort.value = maxEffort.value
    maxRisk.value = numberOr(policy.maxRisk, 20)
    originalMaxRisk.value = maxRisk.value
    minConfidence.value = numberOr(policy.minConfidence, 0.8)
    originalMinConfidence.value = minConfidence.value
    maxReviewRounds.value = numberOr(policy.maxReviewRounds, 3)
    originalMaxReviewRounds.value = maxReviewRounds.value
    maxAutoMergesPerDay.value = numberOr(policy.maxAutoMergesPerDay, 5)
    originalMaxAutoMergesPerDay.value = maxAutoMergesPerDay.value
    requireTests.value = policy.requireTests !== false
    originalRequireTests.value = requireTests.value
    maxFiles.value = numberOr(policy.maxFiles, 10)
    originalMaxFiles.value = maxFiles.value
    maxChangedLines.value = numberOr(policy.maxChangedLines, 400)
    originalMaxChangedLines.value = maxChangedLines.value
    const gates = (policy.additionalRequiredGates || [])
      .map((gate) => String(gate).trim())
      .filter(Boolean)
    originalRequiredGates.value = gates
    requiredGates.value = gates.join('\n')
    policyTemplate.value = policy.policyTemplate || 'conservative'
    originalPolicyTemplate.value = policyTemplate.value
    templateEnabled.value = policy.templateEnabled === true
    originalTemplateEnabled.value = templateEnabled.value
    sampleRate.value = policy.sampleRate ?? null
    originalSampleRate.value = sampleRate.value
  } catch (err) {
    error.value = (err as Error)?.message || 'Could not load the autonomy policy'
  } finally {
    loading.value = false
  }
  await Promise.all([loadCanary(), loadTemplate(), loadMetrics()])
  if (isSuperAdmin.value) {
    globalError.value = null
    try {
      globalControl.value = await fetchGlobalAutonomyControl()
      rolloutStage.value = globalControl.value.rolloutStage || 'off'
    } catch (err) {
      globalError.value = (err as Error)?.message || 'Could not load the global control'
      globalControl.value = null
    }
    await loadPlatformEvidence()
  }
}

async function save() {
  saving.value = true
  saveError.value = null
  notice.value = null
  try {
    const patch: AutonomyPolicyUpdate = {
      killSwitch: killSwitch.value,
      additionalDenyPaths: denyPaths.value
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean),
    }
    const nextRequiredGates = requiredGates.value
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
    if (JSON.stringify(nextRequiredGates) !== JSON.stringify(originalRequiredGates.value)) {
      patch.additionalRequiredGates = nextRequiredGates
    }
    const numberOverrides: Array<[
      'maxEffort' | 'maxRisk' | 'minConfidence' | 'maxReviewRounds'
        | 'maxAutoMergesPerDay' | 'maxFiles' | 'maxChangedLines',
      number,
      number,
    ]> = [
      ['maxEffort', maxEffort.value, originalMaxEffort.value],
      ['maxRisk', maxRisk.value, originalMaxRisk.value],
      ['minConfidence', minConfidence.value, originalMinConfidence.value],
      ['maxReviewRounds', maxReviewRounds.value, originalMaxReviewRounds.value],
      ['maxAutoMergesPerDay', maxAutoMergesPerDay.value, originalMaxAutoMergesPerDay.value],
      ['maxFiles', maxFiles.value, originalMaxFiles.value],
      ['maxChangedLines', maxChangedLines.value, originalMaxChangedLines.value],
    ]
    for (const [key, value, original] of numberOverrides) {
      const normalized = Number(value)
      if (Number.isFinite(normalized) && normalized !== Number(original)) {
        patch[key] = normalized
      }
    }
    if (requireTests.value !== originalRequireTests.value) {
      patch.requireTests = requireTests.value
    }
    // Omit unchanged template fields so existing callers/API mocks stay
    // compatible while template/tier changes are explicitly persisted.
    if (policyTemplate.value !== originalPolicyTemplate.value) {
      patch.policyTemplate = policyTemplate.value
    }
    if (templateEnabled.value !== originalTemplateEnabled.value) {
      patch.templateEnabled = templateEnabled.value
    }
    const normalizedSampleRate = sampleRate.value === null || sampleRate.value === undefined
      || String(sampleRate.value) === ''
      ? null
      : Number(sampleRate.value)
    if (normalizedSampleRate !== originalSampleRate.value) {
      patch.sampleRate = normalizedSampleRate
    }
    // Omit an unchanged tier: a canary tier can stay selected while its keys
    // are currently blocked, and re-sending it would fail the canary gate.
    if (mode.value !== originalMode.value) patch.mode = mode.value
    await updateProjectAutonomyPolicy(props.projectId, patch)
    notice.value = 'Autonomy policy saved.'
    await load()
  } catch (err) {
    saveError.value = (err as Error)?.message || 'Could not save the autonomy policy'
  } finally {
    saving.value = false
  }
}

async function saveGlobal(kill: boolean) {
  if (!globalControl.value) return
  globalBusy.value = true
  globalError.value = null
  notice.value = null
  try {
    globalControl.value = await updateGlobalAutonomyControl(kill)
    notice.value = `Global kill switch ${kill ? 'enabled' : 'disabled'}.`
    await loadCanary()
  } catch (err) {
    globalError.value = (err as Error)?.message || 'Could not update the global kill switch'
  } finally {
    globalBusy.value = false
  }
}

async function saveStage() {
  if (!isSuperAdmin.value) return
  if (stageAdvanceNeedsEvidence.value && !platformEvidence.value?.ok) {
    globalError.value = 'Platform-wide canary evidence is required before advancing the rollout stage'
    return
  }
  globalBusy.value = true
  globalError.value = null
  notice.value = null
  try {
    globalControl.value = await updateGlobalRolloutStage(rolloutStage.value)
    rolloutStage.value = globalControl.value.rolloutStage || rolloutStage.value
    notice.value = `Rollout stage updated to ${stageLabels[rolloutStage.value]}.`
    await loadCanary()
  } catch (err) {
    globalError.value = (err as Error)?.message || 'Could not update the rollout stage'
  } finally {
    globalBusy.value = false
  }
}

async function toggleCanary() {
  if (!isSuperAdmin.value || !canary.value) return
  const enabled = !canary.value.allowlisted
  canaryBusy.value = true
  canaryError.value = null
  notice.value = null
  try {
    await updateCanaryProject(props.projectId, enabled)
    notice.value = enabled
      ? 'Project added to the canary allowlist.'
      : 'Project removed from the canary allowlist.'
    await loadCanary()
  } catch (err) {
    canaryError.value = (err as Error)?.message || 'Could not update the canary allowlist'
  } finally {
    canaryBusy.value = false
  }
}

onMounted(load)
watch(() => props.projectId, load)
</script>

<template>
  <section class="autonomy-policy">
    <div class="panel-heading">
      <h3>Autonomy policy</h3>
      <button type="button" class="btn-small" :disabled="loading || saving" @click="load">
        Refresh
      </button>
    </div>

    <div v-if="loading" class="muted">Loading policy…</div>
    <div v-else-if="error" class="error">{{ error }}</div>
    <template v-else>
      <div v-if="notice" class="success">{{ notice }}</div>
      <p v-if="saveError" class="error">{{ saveError }}</p>
      <p class="description">
        <strong>Off</strong> is human-only and <strong>shadow</strong> records would-merge
        decisions without merging. The canary tiers (<strong>auto_approve</strong> and
        <strong>auto_merge_low_risk</strong>) require the global rollout stage, the
        super-admin allowlist and current pre-canary evidence. Thresholds, quotas and
        additive project gates are configurable below and remain subject to the fixed
        security baseline and any enabled risk template.
      </p>

      <form class="policy-form" @submit.prevent="save">
        <label>
          Tier
          <select v-model="mode" :disabled="!canEdit || saving">
            <option value="off">Human only (off)</option>
            <option value="shadow">Shadow (record only)</option>
            <option
              value="auto_approve"
              :disabled="canaryOptionDisabled('auto_approve')"
            >
              Auto-approve (canary)
            </option>
            <option
              value="auto_merge_low_risk"
              :disabled="canaryOptionDisabled('auto_merge_low_risk')"
            >
              Low-risk auto-merge (canary)
            </option>
          </select>
        </label>

        <div class="template-controls" data-testid="autonomy-template">
          <label>
            Risk template
            <select
              v-model="policyTemplate"
              :disabled="!canEdit || saving"
              data-testid="autonomy-template-select"
            >
              <option value="conservative">Conservative</option>
              <option value="standard">Standard</option>
              <option value="high_throughput">High-throughput</option>
            </select>
          </label>
          <label class="checkbox">
            <input
              v-model="templateEnabled"
              type="checkbox"
              :disabled="!canEdit || saving"
              data-testid="autonomy-template-enabled"
            />
            Opt in to deterministic risk-template gating
          </label>
          <label>
            Sample rate override (%)
            <input
              v-model="sampleRate"
              type="number"
              min="0"
              max="100"
              step="1"
              :disabled="!canEdit || saving"
              data-testid="autonomy-sample-rate"
              placeholder="Template default"
            />
          </label>
          <p class="muted" data-testid="template-explanation">
            <template v-if="templateInfo">
              {{ templateInfo.template.description }}
              Max tier {{ templateInfo.template.maxTier }} ·
              Effort ≤ {{ templateInfo.template.maxEffort }} ·
              Risk ≤ {{ templateInfo.template.maxRisk }} ·
              Max {{ templateInfo.template.maxFiles }} files /
              {{ templateInfo.template.maxChangedLines }} lines ·
              Action {{ templateInfo.template.allowedAction }} ·
              Daily cap {{ templateInfo.template.dailyCap }} ·
              Sample {{ templateInfo.template.sampleRate }}%
            </template>
            <template v-else>Risk templates are advisory until opted in; fixed baseline paths always require a human.</template>
          </p>
          <p v-if="templateError" class="error">{{ templateError }}</p>
        </div>

        <label class="checkbox">
          <input
            v-model="killSwitch"
            type="checkbox"
            :disabled="!canEdit || saving"
            data-testid="autonomy-kill-switch"
          />
          Project kill switch
        </label>

        <label>
          Additional deny paths (one per line)
          <textarea
            v-model="denyPaths"
            rows="4"
            :disabled="!canEdit || saving"
            placeholder="frontend/src/views/ProjectDetail.vue"
          />
        </label>

        <p class="muted">
          The fixed baseline (auth, billing, migrations, secrets, deployment and
          dependency files) is always human-only and cannot be removed here.
        </p>

        <div class="override-controls" data-testid="autonomy-overrides">
          <h4>Thresholds, gates and quotas</h4>
          <div class="override-grid">
            <label>
              Max effort (0-100)
              <input
                v-model.number="maxEffort"
                type="number"
                min="0"
                max="100"
                :disabled="!canEdit || saving"
                data-testid="autonomy-max-effort"
              />
            </label>
            <label>
              Max risk (0-100)
              <input
                v-model.number="maxRisk"
                type="number"
                min="0"
                max="100"
                :disabled="!canEdit || saving"
                data-testid="autonomy-max-risk"
              />
            </label>
            <label>
              Min confidence (0-1)
              <input
                v-model.number="minConfidence"
                type="number"
                min="0"
                max="1"
                step="0.01"
                :disabled="!canEdit || saving"
                data-testid="autonomy-min-confidence"
              />
            </label>
            <label>
              Max files (1-1000)
              <input
                v-model.number="maxFiles"
                type="number"
                min="1"
                max="1000"
                :disabled="!canEdit || saving"
                data-testid="autonomy-max-files"
              />
            </label>
            <label>
              Max changed lines (1-100000)
              <input
                v-model.number="maxChangedLines"
                type="number"
                min="1"
                max="100000"
                :disabled="!canEdit || saving"
                data-testid="autonomy-max-changed-lines"
              />
            </label>
            <label>
              Max review rounds (0-20)
              <input
                v-model.number="maxReviewRounds"
                type="number"
                min="0"
                max="20"
                :disabled="!canEdit || saving"
                data-testid="autonomy-max-review-rounds"
              />
            </label>
            <label>
              Max auto-merges per day (0-1000)
              <input
                v-model.number="maxAutoMergesPerDay"
                type="number"
                min="0"
                max="1000"
                :disabled="!canEdit || saving"
                data-testid="autonomy-max-auto-merges"
              />
            </label>
          </div>
          <label class="checkbox">
            <input
              v-model="requireTests"
              type="checkbox"
              :disabled="!canEdit || saving"
              data-testid="autonomy-require-tests"
            />
            Require changed tests (test deletion still blocks)
          </label>
          <label>
            Additional required check gates (one per line)
            <textarea
              v-model="requiredGates"
              rows="3"
              :disabled="!canEdit || saving"
              placeholder="lint&#10;unit"
              data-testid="autonomy-required-gates"
            />
          </label>
          <p class="muted">
            Additional gates must be reported by the provider/Jenkins checks and
            succeed; they cannot disable mandatory gates or the fixed baseline.
          </p>
        </div>

        <button type="submit" class="btn-primary" :disabled="!canEdit || saving">
          {{ saving ? 'Saving…' : 'Save policy' }}
        </button>
      </form>

      <div class="canary-state">
        <h4>Canary rollout</h4>
        <p v-if="canaryError" class="error">{{ canaryError }}</p>
        <p v-if="!canary && !canaryError" class="muted">Loading canary readiness…</p>
        <template v-if="canary">
          <dl class="canary-facts">
            <div>
              <dt>Rollout stage</dt>
              <dd>{{ stageLabels[canary.rolloutStage] || 'off' }}</dd>
            </div>
            <div>
              <dt>Allowlist</dt>
              <dd>{{ canary.allowlisted ? 'allowlisted' : 'not allowlisted' }}</dd>
            </div>
            <div>
              <dt>Effective kill switch</dt>
              <dd>{{ canary.killSwitch ? 'on' : 'off' }}</dd>
            </div>
          </dl>

          <div v-if="canary.paused" class="rollout-paused" data-testid="rollout-paused">
            <strong>Rollout paused</strong>
            <span v-if="canary.cohort"> · cohort {{ canary.cohort.name }}</span>
            <p v-if="canary.pauseReasons?.length" class="muted">
              {{ canary.pauseReasons.map(reason => reason.reason || reason.detail || reason.triggerCode || reason.code).filter(Boolean).join('; ') }}
            </p>
          </div>

          <div class="evidence-readiness">
            <h5>Pre-canary evidence</h5>
            <ul>
              <li v-for="kind in evidenceKinds" :key="kind">
                <span>{{ evidenceLabels[kind] }}</span>
                <span
                  class="badge"
                  :class="canary.evidence?.[kind] ? 'good' : 'warn'"
                >
                  {{ canary.evidence?.[kind] ? 'current' : 'missing' }}
                </span>
              </li>
            </ul>
          </div>

          <div class="key-readiness">
            <h5>Canary tiers</h5>
            <ul>
              <li>
                <span>Auto-approve</span>
                <span
                  class="badge"
                  :class="canary.allowed?.auto_approve ? 'good' : 'neutral'"
                >
                  {{ canary.allowed?.auto_approve ? 'allowed' : 'blocked' }}
                </span>
              </li>
              <li>
                <span>Low-risk auto-merge</span>
                <span
                  class="badge"
                  :class="canary.allowed?.auto_merge_low_risk ? 'good' : 'neutral'"
                >
                  {{ canary.allowed?.auto_merge_low_risk ? 'allowed' : 'blocked' }}
                </span>
              </li>
            </ul>
          </div>

          <button
            v-if="isSuperAdmin"
            type="button"
            :class="canary.allowlisted ? 'btn-secondary' : 'btn-primary'"
            :disabled="canaryBusy"
            @click="toggleCanary"
          >
            {{
              canary.allowlisted
                ? 'Remove from canary allowlist'
                : 'Add to canary allowlist'
            }}
          </button>
        </template>
      </div>

      <div class="autonomy-metrics" data-testid="autonomy-metrics">
        <div class="panel-heading">
          <h4>Outcome metrics</h4>
          <button type="button" class="btn-small" :disabled="metricsBusy" @click="loadMetrics">
            Refresh
          </button>
        </div>
        <p v-if="metricsBusy" class="muted">Loading metrics…</p>
        <p v-else-if="metricsError" class="error">{{ metricsError }}</p>
        <p v-else-if="!metrics" class="muted">No metrics loaded.</p>
        <template v-else>
          <p v-if="metrics.decisions.total === 0" class="muted" data-testid="metrics-empty">
            No autonomy decisions in the selected range.
          </p>
          <dl class="metrics-grid" data-testid="metrics-values">
            <div>
              <dt>Decisions</dt>
              <dd>{{ metrics.decisions.total }}</dd>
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
              <dd>{{ Math.round(metrics.coverage.autoCoverageOfLowRisk * 100) }}%</dd>
            </div>
            <div>
              <dt>Sample veto rate</dt>
              <dd>{{ Math.round(metrics.samples.vetoRate * 100) }}%</dd>
            </div>
            <div>
              <dt>Verification failure rate</dt>
              <dd>{{ Math.round(metrics.merge.verificationFailureRate * 100) }}%</dd>
            </div>
            <div>
              <dt>Incidents / rollbacks</dt>
              <dd>{{ metrics.merge.incidents }} / {{ metrics.merge.rollbacks }}</dd>
            </div>
            <div>
              <dt>Cost per merged ticket</dt>
              <dd>
                {{ metrics.merge.costPerMergedTicketUsd === null
                  ? '—'
                  : `$${Number(metrics.merge.costPerMergedTicketUsd).toFixed(2)}` }}
              </dd>
            </div>
          </dl>
        </template>
      </div>

      <div v-if="isSuperAdmin" class="global-control">
        <h4>Platform-global kill switch</h4>
        <p class="muted">
          This stops autonomy for every project before its own policy is evaluated.
        </p>
        <p v-if="globalError" class="error">{{ globalError }}</p>
        <template v-if="globalControl">
          <p>
            Environment default:
            <strong>{{ globalControl?.envKillSwitch ? 'on (fail closed)' : 'off' }}</strong>
            · Database row:
            <strong>{{ globalControl?.killSwitch ? 'on' : 'off' }}</strong>
          </p>
          <button
            type="button"
            :class="globalControl?.killSwitch ? 'btn-secondary' : 'btn-danger'"
            :disabled="globalBusy"
            @click="saveGlobal(!globalControl?.killSwitch)"
          >
            {{ globalControl?.killSwitch ? 'Disable global kill switch' : 'Enable global kill switch' }}
          </button>

          <div class="global-stage">
            <label>
              Rollout stage
              <select v-model="rolloutStage" :disabled="globalBusy">
                <option value="off">Off</option>
                <option value="auto_approve">Auto-approve</option>
                <option value="low_risk">Low risk</option>
              </select>
            </label>
            <button
              type="button"
              class="btn-secondary"
              :disabled="stageActionDisabled"
              @click="saveStage"
            >
              Update rollout stage
            </button>
          </div>
          <p v-if="stageAdvanceNeedsEvidence && !platformEvidence?.ok" class="muted">
            Platform-wide canary evidence is required before advancing the rollout stage.
          </p>

          <div class="platform-evidence">
            <h5>Platform-wide pre-canary evidence</h5>
            <p class="muted">
              Advancing the global rollout stage above off requires current platform-wide records.
            </p>
            <p v-if="platformEvidenceError" class="error">{{ platformEvidenceError }}</p>
            <p v-else-if="!platformEvidence" class="muted">Loading platform-wide evidence…</p>
            <ul v-else>
              <li v-for="kind in evidenceKinds" :key="kind">
                <span>{{ evidenceLabels[kind] }}</span>
                <span
                  class="badge"
                  :class="platformEvidence.evidence?.[kind] ? 'good' : 'warn'"
                >
                  {{ platformEvidence.evidence?.[kind] ? 'current' : 'missing' }}
                </span>
              </li>
            </ul>
          </div>
        </template>
        <p v-else-if="!globalError" class="muted">Loading global control…</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.autonomy-policy { border: 1px solid var(--border-color, #ddd); border-radius: 8px; padding: 1rem; }
.panel-heading { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.panel-heading h3 { margin: 0; }
.policy-form { display: grid; gap: 0.75rem; margin-top: 0.75rem; }
.policy-form label { display: grid; gap: 0.3rem; font-weight: 500; }
.policy-form .checkbox { display: flex; align-items: center; gap: 0.5rem; }
.policy-form select, .policy-form textarea, .global-stage select {
  padding: 0.45rem;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  font: inherit;
}
.description, .muted { color: var(--text-muted, #666); font-size: 0.9rem; }
.canary-state, .global-control {
  margin-top: 1.25rem;
  border-top: 1px solid var(--border-color, #eee);
  padding-top: 0.75rem;
}
.canary-state h4, .global-control h4, .canary-state h5, .platform-evidence h5 { margin: 0 0 0.5rem; }
.canary-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0.5rem; margin: 0.5rem 0; }
.canary-facts dt { color: var(--text-muted, #666); font-size: 0.75rem; }
.canary-facts dd { margin: 0; font-weight: 600; }
.evidence-readiness ul, .key-readiness ul, .platform-evidence ul {
  list-style: none;
  margin: 0.35rem 0 0.75rem;
  padding: 0;
  display: grid;
  gap: 0.3rem;
}
.evidence-readiness li, .key-readiness li, .platform-evidence li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.9rem;
}
.platform-evidence { margin-top: 0.9rem; }
.badge { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.8rem; background: #eee; }
.badge.good { background: #e6f4ea; color: #1e6b35; }
.badge.warn { background: #fde8e8; color: #9b1c1c; }
.template-controls { display: grid; gap: 0.5rem; padding: 0.5rem 0; border-top: 1px solid var(--border-color, #eee); }
.template-controls input[type="number"], .override-controls input[type="number"] {
  max-width: 180px;
  padding: 0.4rem;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  font: inherit;
}
.override-controls { display: grid; gap: 0.6rem; padding: 0.6rem 0; border-top: 1px solid var(--border-color, #eee); }
.override-controls h4 { margin: 0; }
.override-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 0.5rem; }
.rollout-paused { margin: 0.5rem 0; padding: 0.5rem 0.75rem; border: 1px solid #f0c2c2; background: #fdf2f2; border-radius: 6px; color: #9b1c1c; }
.autonomy-metrics { margin-top: 1.25rem; border-top: 1px solid var(--border-color, #eee); padding-top: 0.75rem; }
.metrics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.5rem; margin: 0.5rem 0; }
.metrics-grid dt { color: var(--text-muted, #666); font-size: 0.75rem; }
.metrics-grid dd { margin: 0; font-weight: 600; }
.global-stage { display: flex; align-items: end; gap: 0.5rem; flex-wrap: wrap; margin-top: 0.75rem; }
.global-stage label { display: grid; gap: 0.3rem; font-weight: 500; }
.error { color: #9b1c1c; }
.success { color: #1e6b35; }
.btn-primary, .btn-danger, .btn-secondary, .btn-small {
  cursor: pointer;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  padding: 0.4rem 0.8rem;
  background: #fff;
  font: inherit;
}
.btn-primary { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
.btn-danger { background: #b42318; border-color: #b42318; color: #fff; }
.btn-secondary { background: #f3f4f6; }
.btn-small { font-size: 0.85rem; }
.btn-primary:disabled, .btn-danger:disabled, .btn-secondary:disabled, .btn-small:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
