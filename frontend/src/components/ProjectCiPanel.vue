<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import {
  clearProjectCiWebhookSecret,
  deleteProjectCiConfig,
  fetchProjectCiConfig,
  generateProjectCiWebhookSecret,
  testProjectCiConfig,
  updateProjectCiConfig,
  type ProjectCiConfig,
  type ProjectCiConfigUpdate,
} from '@/api/ci'

const props = defineProps<{ projectId: string }>()
const authStore = useAuthStore()

const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const deleting = ref(false)
const webhookBusy = ref(false)
const error = ref<string | null>(null)
const actionError = ref<string | null>(null)
const notice = ref<string | null>(null)
const webhookSecret = ref<string | null>(null)

const config = ref<ProjectCiConfig | null>(null)
const baseUrl = ref('')
const username = ref('')
const apiToken = ref('')
const allowedJobsText = ref('')
const defaultJob = ref('')
const checkName = ref('jenkins')
const requiredCheck = ref(true)
const enabled = ref(true)

// Keep this in lockstep with CiIntegrationService.assertProjectManager:
// server-side membership/owner checks still gate every mutating route.
const canManage = computed(() => (
  authStore.hasPermission('PROJECT_MANAGE_MEMBERS')
  || authStore.isSuperAdmin()
))

const configured = computed(() => config.value?.configured === true)
const tokenConfigured = computed(() => config.value?.tokenConfigured === true)
const webhookConfigured = computed(() => config.value?.webhookConfigured === true)
const controlsDisabled = computed(() => !canManage.value || loading.value || saving.value)

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function parseJobs(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map(item => item.trim())
    .filter(Boolean)
}

function applyConfig(next: ProjectCiConfig): void {
  config.value = next
  baseUrl.value = next.baseUrl || ''
  username.value = next.username || ''
  allowedJobsText.value = (next.allowedJobs || []).join('\n')
  defaultJob.value = next.defaultJob || ''
  checkName.value = next.checkName || 'jenkins'
  requiredCheck.value = next.requiredCheck !== false
  enabled.value = next.enabled !== false
  apiToken.value = ''
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  actionError.value = null
  webhookSecret.value = null
  try {
    const next = await fetchProjectCiConfig(props.projectId)
    applyConfig(next)
  } catch (err) {
    error.value = errorMessage(err, 'Could not load the CI configuration')
    config.value = null
  } finally {
    loading.value = false
  }
}

function validateForm(): string | null {
  if (!baseUrl.value.trim()) return 'Jenkins base URL is required'
  if (!username.value.trim()) return 'Jenkins username is required'
  if (!configured.value && !apiToken.value.trim()) return 'Jenkins API token is required'
  const jobs = parseJobs(allowedJobsText.value)
  if (jobs.length === 0) return 'At least one allowed job is required'
  if (!defaultJob.value.trim()) return 'Default job is required'
  if (!jobs.includes(defaultJob.value.trim())) {
    return 'Default job must be listed in allowed jobs'
  }
  if (!checkName.value.trim()) return 'Check name is required'
  return null
}

function buildPayload(): ProjectCiConfigUpdate {
  const payload: ProjectCiConfigUpdate = {
    baseUrl: baseUrl.value.trim(),
    username: username.value.trim(),
    allowedJobs: parseJobs(allowedJobsText.value),
    defaultJob: defaultJob.value.trim(),
    checkName: checkName.value.trim(),
    requiredCheck: requiredCheck.value,
    enabled: enabled.value,
  }
  if (apiToken.value.trim()) payload.apiToken = apiToken.value.trim()
  return payload
}

async function save(): Promise<void> {
  actionError.value = null
  notice.value = null
  const validation = validateForm()
  if (validation) {
    actionError.value = validation
    return
  }
  saving.value = true
  try {
    const next = await updateProjectCiConfig(props.projectId, buildPayload())
    applyConfig(next)
    notice.value = 'CI configuration saved.'
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not save the CI configuration')
  } finally {
    saving.value = false
  }
}

async function testConnection(): Promise<void> {
  actionError.value = null
  notice.value = null
  testing.value = true
  try {
    const candidate: ProjectCiConfigUpdate = {
      baseUrl: baseUrl.value.trim() || undefined,
      username: username.value.trim() || undefined,
      allowedJobs: parseJobs(allowedJobsText.value),
      defaultJob: defaultJob.value.trim() || undefined,
      checkName: checkName.value.trim() || undefined,
      requiredCheck: requiredCheck.value,
      enabled: enabled.value,
    }
    if (apiToken.value.trim()) candidate.apiToken = apiToken.value.trim()
    const result = await testProjectCiConfig(props.projectId, candidate)
    notice.value = result?.message || 'Jenkins connection verified.'
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not connect to Jenkins')
  } finally {
    testing.value = false
  }
}

async function remove(): Promise<void> {
  actionError.value = null
  notice.value = null
  deleting.value = true
  try {
    const next = await deleteProjectCiConfig(props.projectId)
    applyConfig(next)
    webhookSecret.value = null
    notice.value = 'CI configuration deleted.'
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not delete the CI configuration')
  } finally {
    deleting.value = false
  }
}

async function generateWebhookSecret(): Promise<void> {
  actionError.value = null
  notice.value = null
  webhookBusy.value = true
  try {
    const result = await generateProjectCiWebhookSecret(props.projectId)
    if (config.value) config.value = { ...config.value, webhookConfigured: true }
    webhookSecret.value = result?.secret || null
    notice.value = result?.secret
      ? 'Webhook secret generated. Copy it now; it will not be shown again.'
      : 'Webhook secret generated.'
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not generate the webhook secret')
  } finally {
    webhookBusy.value = false
  }
}

async function clearWebhookSecret(): Promise<void> {
  actionError.value = null
  notice.value = null
  webhookBusy.value = true
  try {
    await clearProjectCiWebhookSecret(props.projectId)
    if (config.value) config.value = { ...config.value, webhookConfigured: false }
    webhookSecret.value = null
    notice.value = 'Webhook secret cleared; earlier secrets are invalid immediately.'
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not clear the webhook secret')
  } finally {
    webhookBusy.value = false
  }
}

function dismissSecret(): void {
  webhookSecret.value = null
}

onMounted(load)
watch(() => props.projectId, load)
</script>

<template>
  <section class="ci-panel">
    <div class="panel-heading">
      <h3>Jenkins CI</h3>
      <button type="button" class="btn-small" :disabled="loading" @click="load">
        Refresh
      </button>
    </div>

    <div v-if="loading" class="muted">Loading CI configuration…</div>
    <div v-else-if="error" class="error">{{ error }}</div>
    <template v-else>
      <p v-if="!canManage" class="muted">
        Read-only view. Only the project owner or an administrator can change CI settings.
      </p>
      <p v-if="notice" class="success">{{ notice }}</p>
      <p v-if="actionError" class="error">{{ actionError }}</p>

      <div class="status-row">
        <span class="badge" :class="configured ? 'good' : 'neutral'">
          {{ configured ? 'Configured' : 'Not configured' }}
        </span>
        <span class="badge" :class="enabled ? 'good' : 'neutral'">
          {{ enabled ? 'Enabled' : 'Disabled' }}
        </span>
        <span class="badge" :class="requiredCheck ? 'good' : 'neutral'">
          {{ requiredCheck ? 'Required check' : 'Informational' }}
        </span>
        <span class="badge" :class="tokenConfigured ? 'good' : 'neutral'">
          {{ tokenConfigured ? 'API token configured (hidden)' : 'No API token configured' }}
        </span>
        <span class="badge" :class="webhookConfigured ? 'good' : 'neutral'">
          {{ webhookConfigured ? 'Webhook configured' : 'Webhook off' }}
        </span>
      </div>

      <form class="ci-form" @submit.prevent="save">
        <label>
          Jenkins base URL
          <input
            v-model="baseUrl"
            aria-label="Jenkins base URL"
            type="url"
            placeholder="https://jenkins.example"
            :disabled="controlsDisabled"
          />
        </label>

        <label>
          Jenkins username
          <input
            v-model="username"
            aria-label="Jenkins username"
            type="text"
            :disabled="controlsDisabled"
          />
        </label>

        <label>
          API token (write-only)
          <input
            v-model="apiToken"
            aria-label="Jenkins API token"
            type="password"
            autocomplete="new-password"
            :placeholder="tokenConfigured
              ? 'Leave blank to keep the existing token'
              : 'Enter the Jenkins API token'"
            :disabled="controlsDisabled"
          />
        </label>

        <label>
          Allowed jobs (one per line or comma-separated)
          <textarea
            v-model="allowedJobsText"
            aria-label="Allowed jobs"
            rows="3"
            :disabled="controlsDisabled"
          />
        </label>

        <label>
          Default job
          <input
            v-model="defaultJob"
            aria-label="Default job"
            type="text"
            :disabled="controlsDisabled"
          />
        </label>

        <label>
          Check name
          <input
            v-model="checkName"
            aria-label="Check name"
            type="text"
            :disabled="controlsDisabled"
          />
        </label>

        <label class="checkbox">
          <input
            v-model="requiredCheck"
            aria-label="Required check"
            type="checkbox"
            :disabled="controlsDisabled"
          />
          Required check
        </label>

        <label class="checkbox">
          <input
            v-model="enabled"
            aria-label="Enabled"
            type="checkbox"
            :disabled="controlsDisabled"
          />
          Enabled
        </label>

        <div v-if="canManage" class="actions">
          <button type="submit" class="btn-primary" :disabled="controlsDisabled">
            {{ saving ? 'Saving…' : 'Save CI configuration' }}
          </button>
          <button
            type="button"
            class="btn-secondary"
            :disabled="controlsDisabled || testing"
            @click="testConnection"
          >
            {{ testing ? 'Testing…' : 'Test connection' }}
          </button>
          <button
            type="button"
            class="btn-danger"
            :disabled="controlsDisabled || deleting || !configured"
            @click="remove"
          >
            {{ deleting ? 'Deleting…' : 'Delete CI configuration' }}
          </button>
        </div>
      </form>

      <div class="webhook-section">
        <h4>Webhook secret (optional)</h4>
        <p class="muted">
          Rotation reveals the new secret once and invalidates the previous secret
          immediately. Polling reconciles missed webhook events.
        </p>
        <div v-if="canManage" class="actions">
          <button
            type="button"
            class="btn-secondary"
            :disabled="controlsDisabled || webhookBusy || !configured"
            @click="generateWebhookSecret"
          >
            {{
              webhookBusy
                ? 'Working…'
                : webhookConfigured ? 'Rotate webhook secret' : 'Generate webhook secret'
            }}
          </button>
          <button
            type="button"
            class="btn-danger"
            :disabled="controlsDisabled || webhookBusy || !webhookConfigured"
            @click="clearWebhookSecret"
          >
            Clear webhook secret
          </button>
        </div>
        <div v-if="webhookSecret" class="secret-reveal">
          <p class="warning">
            Copy this webhook secret now. It is shown only once and cannot be read again.
          </p>
          <code aria-label="One-time webhook secret">{{ webhookSecret }}</code>
          <button type="button" class="btn-small" @click="dismissSecret">Dismiss</button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.ci-panel { border: 1px solid var(--border-color, #ddd); border-radius: 8px; padding: 1rem; }
.panel-heading { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.panel-heading h3 { margin: 0; }
.ci-form { display: grid; gap: 0.75rem; margin-top: 0.75rem; max-width: 640px; }
.ci-form label { display: grid; gap: 0.3rem; font-weight: 500; }
.ci-form .checkbox { display: flex; align-items: center; gap: 0.5rem; }
.ci-form input, .ci-form textarea {
  padding: 0.45rem;
  border: 1px solid var(--border-color, #ccc);
  border-radius: 4px;
  font: inherit;
}
.status-row { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0.75rem 0; }
.badge { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.8rem; background: #eee; }
.badge.good { background: #e6f4ea; color: #1e6b35; }
.muted { color: var(--text-muted, #666); font-size: 0.9rem; }
.error { color: #9b1c1c; }
.success { color: #1e6b35; }
.webhook-section { margin-top: 1.25rem; border-top: 1px solid var(--border-color, #eee); padding-top: 0.75rem; }
.webhook-section h4 { margin: 0 0 0.4rem; }
.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.secret-reveal { margin-top: 0.75rem; display: grid; gap: 0.4rem; }
.secret-reveal code { display: block; padding: 0.5rem; background: #f3f4f6; border-radius: 4px; word-break: break-all; }
.warning { color: #9b1c1c; font-weight: 600; margin: 0; }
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
button:disabled { opacity: 0.6; cursor: not-allowed; }
</style>
