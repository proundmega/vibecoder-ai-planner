<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  createUserApiToken,
  listUserApiTokens,
  revokeUserApiToken,
  rotateUserApiToken,
  type ApiTokenScope,
  type UserApiToken,
} from '@/api/userApiTokens'

type PendingAction = { type: 'rotate' | 'revoke'; token: UserApiToken }
type RevealedToken = { id: string; token: string; name: string; kind: 'created' | 'rotated' }

const tokens = ref<UserApiToken[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const actionError = ref<string | null>(null)
const notice = ref<string | null>(null)
const formError = ref<string | null>(null)
const creating = ref(false)
const rotatingId = ref<string | null>(null)
const revokingId = ref<string | null>(null)
const pendingAction = ref<PendingAction | null>(null)
const revealed = ref<RevealedToken | null>(null)
const copyMessage = ref<string | null>(null)

const newName = ref('')
const newScopes = ref<ApiTokenScope[]>(['read'])
const newExpiryDays = ref<number>(30)

const busy = computed(() => (
  loading.value
  || creating.value
  || rotatingId.value !== null
  || revokingId.value !== null
))

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function formatTimestamp(value: string | null): string {
  if (!value) return 'Never'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const iso = date.toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

function tokenStatus(token: UserApiToken): { label: string; tone: string } {
  if (token.revokedAt && token.replacedByTokenId) return { label: 'Rotated', tone: 'neutral' }
  if (token.revokedAt) return { label: 'Revoked', tone: 'danger' }
  if (!token.active) return { label: 'Expired', tone: 'warning' }
  return { label: 'Active', tone: 'success' }
}

function clearRevealed(): void {
  revealed.value = null
  copyMessage.value = null
}

async function loadTokens(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    tokens.value = await listUserApiTokens()
  } catch (err) {
    error.value = errorMessage(err, 'Could not load API tokens')
    tokens.value = []
  } finally {
    loading.value = false
  }
}

async function reloadTokens(): Promise<void> {
  try {
    tokens.value = await listUserApiTokens()
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not refresh API tokens')
  }
}

function validateCreate(): string | null {
  const name = newName.value.trim()
  if (!name) return 'Token name is required'
  if (name.length > 100) return 'Token name must be at most 100 characters'
  if (newScopes.value.length === 0) return 'Select at least one scope'
  const days = Number(newExpiryDays.value)
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    return 'Expiry must be an integer between 1 and 365 days'
  }
  return null
}

async function submitCreate(): Promise<void> {
  formError.value = null
  actionError.value = null
  notice.value = null
  const validation = validateCreate()
  if (validation) {
    formError.value = validation
    return
  }
  const name = newName.value.trim()
  const scopes = [...newScopes.value]
  const expiresInDays = Number(newExpiryDays.value)
  creating.value = true
  try {
    const created = await createUserApiToken({ name, scopes, expiresInDays })
    revealed.value = {
      id: created.apiToken?.id ?? '',
      token: created.token,
      name: created.apiToken?.name || name,
      kind: 'created',
    }
    copyMessage.value = null
    notice.value = 'Token created. Copy it now; it will not be shown again.'
    newName.value = ''
    newScopes.value = ['read']
    newExpiryDays.value = 30
    await reloadTokens()
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not create the API token')
  } finally {
    creating.value = false
  }
}

function requestRotate(token: UserApiToken): void {
  actionError.value = null
  notice.value = null
  pendingAction.value = { type: 'rotate', token }
}

function requestRevoke(token: UserApiToken): void {
  actionError.value = null
  notice.value = null
  pendingAction.value = { type: 'revoke', token }
}

function cancelPending(): void {
  pendingAction.value = null
}

async function confirmPending(): Promise<void> {
  const pending = pendingAction.value
  if (!pending) return
  actionError.value = null
  notice.value = null
  pendingAction.value = null
  if (pending.type === 'rotate') {
    rotatingId.value = pending.token.id
    try {
      const rotated = await rotateUserApiToken(pending.token.id)
      revealed.value = {
        id: rotated.apiToken?.id ?? '',
        token: rotated.token,
        name: rotated.apiToken?.name || pending.token.name,
        kind: 'rotated',
      }
      copyMessage.value = null
      notice.value = 'Token rotated. The previous token was revoked.'
      await reloadTokens()
    } catch (err) {
      actionError.value = errorMessage(err, 'Could not rotate the API token')
    } finally {
      rotatingId.value = null
    }
    return
  }

  revokingId.value = pending.token.id
  try {
    await revokeUserApiToken(pending.token.id)
    notice.value = 'Token revoked.'
    if (revealed.value?.id === pending.token.id) clearRevealed()
    await reloadTokens()
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not revoke the API token')
  } finally {
    revokingId.value = null
  }
}

async function copyToken(): Promise<void> {
  if (!revealed.value) return
  copyMessage.value = null
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
    await navigator.clipboard.writeText(revealed.value.token)
    copyMessage.value = 'Copied to clipboard.'
  } catch {
    copyMessage.value = 'Could not copy automatically. Select the token and copy it manually.'
  }
}

function dismissRevealed(): void {
  clearRevealed()
}

function selectTokenText(event: Event): void {
  const target = event.target as HTMLInputElement | null
  target?.select()
}

function pendingLabel(pending: PendingAction): string {
  if (pending.type === 'rotate') {
    return `Rotate "${pending.token.name}" (${pending.token.prefix}…)? The current token will be revoked immediately.`
  }
  return `Revoke "${pending.token.name}" (${pending.token.prefix}…)? Clients using it will lose access immediately.`
}

onMounted(loadTokens)
onBeforeUnmount(clearRevealed)
</script>

<template>
  <section class="tokens-panel" aria-labelledby="api-tokens-heading">
    <div class="panel-heading">
      <div>
        <h2 id="api-tokens-heading">Personal API tokens</h2>
        <p class="muted">
          Use scoped API tokens for CI and scripts. Tokens are shown once when created or
          rotated; only a hash and short prefix are stored.
        </p>
      </div>
      <button type="button" class="btn-secondary" :disabled="loading" @click="loadTokens">
        Refresh
      </button>
    </div>

    <div aria-live="polite" class="messages">
      <p v-if="notice" class="success" role="status">{{ notice }}</p>
      <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
    </div>

    <div
      v-if="revealed"
      class="token-reveal"
      role="region"
      aria-label="One-time API token"
      data-testid="token-reveal"
    >
      <p class="warning">
        Copy this token now. It is shown only once and cannot be recovered.
      </p>
      <p class="muted">
        {{ revealed.kind === 'rotated' ? 'Replacement for' : 'New token:' }} {{ revealed.name }}
      </p>
      <input
        class="token-value"
        type="text"
        readonly
        aria-label="New API token"
        :value="revealed.token"
        @focus="selectTokenText"
      />
      <div class="actions">
        <button type="button" class="btn-secondary" data-testid="copy-token" @click="copyToken">
          Copy token
        </button>
        <button type="button" class="btn-secondary" data-testid="dismiss-token" @click="dismissRevealed">
          Dismiss
        </button>
      </div>
      <p v-if="copyMessage" class="muted" role="status" data-testid="copy-message">{{ copyMessage }}</p>
    </div>

    <form class="token-form" @submit.prevent="submitCreate">
      <h3>Create a token</h3>
      <label>
        Token name
        <input
          v-model="newName"
          aria-label="Token name"
          type="text"
          maxlength="100"
          placeholder="e.g. CI deploy"
          :disabled="creating"
        />
      </label>
      <fieldset class="scope-fieldset">
        <legend>Scopes</legend>
        <label class="checkbox">
          <input
            v-model="newScopes"
            aria-label="Read scope"
            type="checkbox"
            value="read"
            :disabled="creating"
          />
          Read (GET/HEAD/OPTIONS)
        </label>
        <label class="checkbox">
          <input
            v-model="newScopes"
            aria-label="Write scope"
            type="checkbox"
            value="write"
            :disabled="creating"
          />
          Write (mutating requests)
        </label>
      </fieldset>
      <label>
        Expires in days
        <input
          v-model.number="newExpiryDays"
          aria-label="Expires in days"
          type="number"
          min="1"
          max="365"
          :disabled="creating"
        />
      </label>
      <p v-if="formError" class="error" role="alert" data-testid="form-error">{{ formError }}</p>
      <div class="actions">
        <button type="submit" class="btn-primary" :disabled="creating">
          {{ creating ? 'Creating…' : 'Create token' }}
        </button>
      </div>
    </form>

    <div v-if="pendingAction" class="confirm-box" role="alertdialog" aria-label="Confirm token action">
      <p>{{ pendingLabel(pendingAction) }}</p>
      <div class="actions">
        <button
          type="button"
          class="btn-danger"
          data-testid="confirm-token-action"
          :disabled="busy"
          @click="confirmPending"
        >
          {{ pendingAction.type === 'rotate' ? 'Confirm rotate' : 'Confirm revoke' }}
        </button>
        <button type="button" class="btn-secondary" @click="cancelPending">Cancel</button>
      </div>
    </div>

    <div v-if="loading" class="muted">Loading API tokens…</div>
    <p v-else-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="tokens.length === 0" class="muted empty">
      No API tokens yet. Create one to authenticate scripts or CI.
    </p>
    <div v-else class="token-table-wrap">
      <table class="token-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Prefix</th>
            <th scope="col">Scopes</th>
            <th scope="col">Created</th>
            <th scope="col">Last used</th>
            <th scope="col">Expires</th>
            <th scope="col">Status</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="token in tokens" :key="token.id" :data-testid="`token-row-${token.id}`">
            <td>{{ token.name }}</td>
            <td><code>{{ token.prefix }}…</code></td>
            <td>
              <span v-for="scope in token.scopes" :key="scope" class="scope-badge">
                {{ scope }}
              </span>
            </td>
            <td>{{ formatTimestamp(token.createdAt) }}</td>
            <td>{{ formatTimestamp(token.lastUsedAt) }}</td>
            <td>{{ formatTimestamp(token.expiresAt) }}</td>
            <td>
              <span class="status-badge" :class="tokenStatus(token).tone">
                {{ tokenStatus(token).label }}
              </span>
            </td>
            <td class="row-actions">
              <button
                v-if="token.active && !token.revokedAt"
                type="button"
                class="btn-secondary"
                :data-testid="`rotate-token-${token.id}`"
                :disabled="busy"
                @click="requestRotate(token)"
              >
                {{ rotatingId === token.id ? 'Rotating…' : 'Rotate' }}
              </button>
              <button
                v-if="!token.revokedAt"
                type="button"
                class="btn-danger"
                :data-testid="`revoke-token-${token.id}`"
                :disabled="busy"
                @click="requestRevoke(token)"
              >
                {{ revokingId === token.id ? 'Revoking…' : 'Revoke' }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.tokens-panel { display: grid; gap: 1rem; }
.panel-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.panel-heading h2 { margin: 0 0 0.25rem; }
.panel-heading h3, .token-form h3 { margin: 0; font-size: 1rem; }
.muted { color: var(--color-text-muted, #666); font-size: 0.9rem; margin: 0; }
.error { color: var(--color-danger, #9b1c1c); }
.success { color: var(--color-success, #1e6b35); }
.messages { display: grid; gap: 0.35rem; min-height: 0; }
.token-reveal {
  display: grid;
  gap: 0.5rem;
  padding: 0.75rem;
  border: 1px dashed var(--color-warning, #a15c00);
  border-radius: 6px;
  background: var(--color-warning-bg, #fff8e5);
}
.token-reveal .token-value {
  width: 100%;
  padding: 0.45rem;
  border: 1px solid var(--color-border, #ccc);
  border-radius: 4px;
  font-family: var(--font-mono, monospace);
  font-size: 0.85rem;
}
.warning { color: var(--color-danger, #9b1c1c); font-weight: 600; margin: 0; }
.token-form {
  display: grid;
  gap: 0.75rem;
  max-width: 560px;
  padding: 0.75rem;
  border: 1px solid var(--color-border, #ddd);
  border-radius: 8px;
}
.token-form label { display: grid; gap: 0.3rem; font-weight: 500; }
.token-form .checkbox { display: flex; align-items: center; gap: 0.5rem; font-weight: 400; }
.token-form input[type="text"], .token-form input[type="number"] {
  padding: 0.45rem;
  border: 1px solid var(--color-border, #ccc);
  border-radius: 4px;
  font: inherit;
}
.scope-fieldset { border: 1px solid var(--color-border, #ddd); border-radius: 4px; padding: 0.5rem 0.75rem; display: grid; gap: 0.35rem; }
.scope-fieldset legend { font-weight: 500; padding: 0 0.25rem; }
.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.confirm-box {
  display: grid;
  gap: 0.5rem;
  padding: 0.75rem;
  border: 1px solid var(--color-danger, #b42318);
  border-radius: 6px;
  background: #fff5f5;
  max-width: 640px;
}
.confirm-box p { margin: 0; }
.token-table-wrap { overflow-x: auto; }
.token-table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
.token-table th, .token-table td { text-align: left; padding: 0.5rem; border-bottom: 1px solid var(--color-border, #ddd); vertical-align: middle; }
.token-table th { background: var(--color-bg-secondary, #f7f7f7); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; }
.scope-badge, .status-badge { display: inline-block; padding: 0.1rem 0.45rem; border-radius: 999px; font-size: 0.75rem; background: #eee; margin-right: 0.25rem; }
.status-badge.success { background: #e6f4ea; color: #1e6b35; }
.status-badge.warning { background: #fff4e5; color: #8a4b00; }
.status-badge.danger { background: #fdecea; color: #9b1c1c; }
.row-actions { display: flex; gap: 0.35rem; flex-wrap: wrap; }
.btn-primary, .btn-danger, .btn-secondary {
  cursor: pointer;
  border: 1px solid var(--color-border, #ccc);
  border-radius: 4px;
  padding: 0.35rem 0.7rem;
  background: #fff;
  font: inherit;
  font-size: 0.85rem;
}
.btn-primary { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
.btn-danger { background: #b42318; border-color: #b42318; color: #fff; }
.btn-secondary { background: #f3f4f6; }
button:disabled { opacity: 0.6; cursor: not-allowed; }
</style>
