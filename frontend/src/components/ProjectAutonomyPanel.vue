<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import {
  fetchGlobalAutonomyControl,
  fetchPlatformCanaryEvidence,
  fetchProjectAutonomyPolicy,
  fetchProjectCanaryState,
  updateCanaryProject,
  updateGlobalAutonomyControl,
  updateGlobalRolloutStage,
  updateProjectAutonomyPolicy,
  type AutonomyMode,
  type AutonomyPolicyUpdate,
  type AutonomyRolloutStage,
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
  } catch (err) {
    error.value = (err as Error)?.message || 'Could not load the autonomy policy'
  } finally {
    loading.value = false
  }
  await loadCanary()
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
        per-project gate overrides are deferred.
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

        <label class="checkbox">
          <input v-model="killSwitch" type="checkbox" :disabled="!canEdit || saving" />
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
