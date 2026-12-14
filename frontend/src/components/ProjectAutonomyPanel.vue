<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import {
  fetchGlobalAutonomyControl,
  fetchProjectAutonomyPolicy,
  updateGlobalAutonomyControl,
  updateProjectAutonomyPolicy,
  type AutonomyMode,
  type GlobalAutonomyControl,
} from '@/api/autonomy'

const props = defineProps<{ projectId: string }>()
const authStore = useAuthStore()

const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const globalError = ref<string | null>(null)
const notice = ref<string | null>(null)

const mode = ref<AutonomyMode>('off')
const killSwitch = ref(false)
const denyPaths = ref('')
const globalControl = ref<GlobalAutonomyControl | null>(null)
const globalBusy = ref(false)

const canEdit = computed(() => authStore.hasPermission('PROJECT_UPDATE') || authStore.isSuperAdmin())
const isSuperAdmin = computed(() => authStore.isSuperAdmin())

async function load() {
  if (!props.projectId) return
  loading.value = true
  error.value = null
  try {
    const policy = await fetchProjectAutonomyPolicy(props.projectId)
    mode.value = policy.mode
    killSwitch.value = policy.killSwitch
    denyPaths.value = (policy.additionalDenyPaths || []).join('\n')
  } catch (err) {
    error.value = (err as Error)?.message || 'Could not load the autonomy policy'
  } finally {
    loading.value = false
  }
  if (isSuperAdmin.value) {
    globalError.value = null
    try {
      globalControl.value = await fetchGlobalAutonomyControl()
    } catch (err) {
      globalError.value = (err as Error)?.message || 'Could not load the global control'
    }
  }
}

async function save() {
  saving.value = true
  error.value = null
  notice.value = null
  try {
    await updateProjectAutonomyPolicy(props.projectId, {
      mode: mode.value,
      killSwitch: killSwitch.value,
      additionalDenyPaths: denyPaths.value
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean),
    })
    notice.value = 'Autonomy policy saved.'
    await load()
  } catch (err) {
    error.value = (err as Error)?.message || 'Could not save the autonomy policy'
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
  } catch (err) {
    globalError.value = (err as Error)?.message || 'Could not update the global kill switch'
  } finally {
    globalBusy.value = false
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
      <p class="description">
        The first delivery supports <strong>off</strong> and <strong>shadow</strong>.
        Shadow records “would merge” decisions without merging. Thresholds, quotas and
        per-project gate overrides are deferred.
      </p>

      <form class="policy-form" @submit.prevent="save">
        <label>
          Tier
          <select v-model="mode" :disabled="!canEdit || saving">
            <option value="off">Human only (off)</option>
            <option value="shadow">Shadow (record only)</option>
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

      <div v-if="isSuperAdmin" class="global-control">
        <h4>Platform-global kill switch</h4>
        <p class="muted">
          This stops autonomy for every project before its own policy is evaluated.
        </p>
        <p v-if="globalError" class="error">{{ globalError }}</p>
        <template v-else-if="globalControl">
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
        </template>
        <p v-else class="muted">Loading global control…</p>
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
.policy-form select, .policy-form textarea { padding: 0.45rem; border: 1px solid var(--border-color, #ccc); border-radius: 4px; font: inherit; }
.description, .muted { color: var(--text-muted, #666); font-size: 0.9rem; }
.global-control { margin-top: 1.25rem; border-top: 1px solid var(--border-color, #eee); padding-top: 0.75rem; }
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
