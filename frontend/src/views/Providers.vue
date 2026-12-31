<template>
  <div class="providers-page">
    <div class="page-header">
      <div>
        <h1>Model Registry</h1>
        <p class="page-subtitle">
          Provider credentials and the models the fleet may attach to a runtime.
        </p>
      </div>
      <div class="page-actions">
        <VButton
          v-if="canManage"
          variant="primary"
          full-width
          @click="showAddForm = !showAddForm"
        >
          Add credential
        </VButton>
        <VButton
          variant="secondary"
          full-width
          :disabled="loading"
          @click="showRoleCoverage = !showRoleCoverage"
        >
          {{ showRoleCoverage ? 'Hide role coverage' : 'Check role coverage' }}
        </VButton>
      </div>
    </div>

    <div v-if="loading" class="loading">Loading credentials...</div>

    <div v-else>
      <div v-if="error" class="error-message">{{ error }}</div>
      <div v-if="notice" class="notice">{{ notice }}</div>

      <div
        v-if="showRoleCoverage"
        :class="[
          'role-coverage',
          roleCoverage.missing.length === 0 ? 'role-coverage-ok' : 'role-coverage-warning',
        ]"
        role="status"
        aria-live="polite"
      >
        <div class="role-coverage-header">
          <strong>
            {{ roleCoverage.missing.length === 0 ? 'Role coverage OK' : 'Role coverage incomplete' }}
          </strong>
          <span class="role-coverage-hint">
            {{ roleCoverage.activeCredentials }} active credential{{ roleCoverage.activeCredentials === 1 ? '' : 's' }}
            · verified models only
          </span>
        </div>
        <ul class="role-coverage-list">
          <li
            v-for="role in ROLE_OPTIONS"
            :key="role"
            :class="{ missing: roleCoverage.entries[role].length === 0 }"
          >
            <span class="role-tag">{{ role }}</span>
            <span v-if="roleCoverage.entries[role].length === 0" class="coverage-missing">
              Missing — assign {{ role }} to a verified model
            </span>
            <span v-else>{{ coverageModelsLabel(role) }}</span>
          </li>
        </ul>
      </div>

      <div v-if="credentials.length > 0" class="registry-toolbar">
        <label class="filter-toggle">
          <input
            v-model="hideUnusedModels"
            type="checkbox"
            data-testid="hide-unused-models"
            @change="handleHideUnusedChange"
          />
          <span>Hide untested or unassigned models</span>
        </label>
        <span class="filter-hint">
          Shows only verified models with at least one role assigned.
        </span>
      </div>

      <div v-if="showAddForm && canManage" class="add-form">
        <h3>Add provider credential</h3>
        <div class="form-row">
          <div class="form-group">
            <label for="credential-name">Name</label>
            <input
              id="credential-name"
              v-model="newCredential.name"
              type="text"
              placeholder="Acme production"
            />
          </div>
          <div class="form-group">
            <label for="credential-type">Provider type</label>
            <select id="credential-type" v-model="newCredential.providerType">
              <option v-for="pt in providerTypes" :key="pt.value" :value="pt.value">
                {{ pt.label }}
              </option>
            </select>
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="credential-key">
              API key <span class="optional">(stored encrypted, never shown again)</span>
            </label>
            <input
              id="credential-key"
              v-model="newCredential.apiKey"
              type="password"
              placeholder="sk-..."
              autocomplete="new-password"
            />
          </div>
          <div class="form-group">
            <label for="credential-base-url">Base URL <span class="optional">(optional)</span></label>
            <input
              id="credential-base-url"
              v-model="newCredential.baseUrl"
              type="text"
              placeholder="https://api.example.com/v1"
            />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="credential-project">
              Project scope <span class="optional">(optional; blank = owner-global)</span>
            </label>
            <input
              id="credential-project"
              v-model="newCredential.projectId"
              type="text"
              placeholder="Project ID"
            />
          </div>
        </div>
        <div class="form-actions">
          <VButton
            variant="primary"
            :loading="savingCredential"
            :disabled="!newCredential.name.trim() || !newCredential.apiKey.trim()"
            @click="handleAddCredential"
          >
            Add credential
          </VButton>
          <VButton variant="ghost" @click="showAddForm = false">Cancel</VButton>
        </div>
      </div>

      <div v-if="credentials.length === 0 && !showAddForm" class="empty-state">
        <p>No provider credentials configured.</p>
        <p class="hint">
          Add a credential, discover its models, and verify the models before a runtime can attach them.
        </p>
      </div>

      <div class="credential-list">
        <section
          v-for="credential in credentials"
          :key="credential.id"
          class="credential-card"
        >
          <div class="card-header">
            <div class="card-title">
              <h2>{{ credential.name }}</h2>
              <span class="provider-type-badge">{{ credential.provider_type }}</span>
              <span :class="['status-badge', `credential-${credential.status}`]">
                {{ credential.status }}
              </span>
            </div>
            <div v-if="canManage" class="card-actions">
              <VButton
                variant="ghost"
                size="small"
                @click="toggleHistory(credential)"
              >
                {{ historyCredentialId === String(credential.id) ? 'Hide history' : 'History' }}
              </VButton>
              <VButton
                variant="ghost"
                size="small"
                @click="startEditCredential(credential)"
              >
                Edit
              </VButton>
              <VButton
                variant="ghost"
                size="small"
                :loading="discoveringId === String(credential.id)"
                @click="handleDiscover(credential)"
              >
                Discover
              </VButton>
              <VButton
                variant="ghost"
                size="small"
                @click="startAddModel(credential)"
              >
                Add model
              </VButton>
              <VButton
                variant="danger"
                size="small"
                :loading="deletingId === String(credential.id)"
                @click="handleDeleteCredential(credential)"
              >
                Delete
              </VButton>
            </div>
          </div>

          <div class="card-body">
            <div class="detail-row">
              <span class="label">Credential:</span>
              <span class="value key-masked">{{ maskedCredential(credential) }}</span>
            </div>
            <div v-if="credential.base_url" class="detail-row">
              <span class="label">Base URL:</span>
              <span class="value">{{ credential.base_url }}</span>
            </div>
            <div class="detail-row">
              <span class="label">Version:</span>
              <span class="value">{{ credential.version }}</span>
            </div>
            <div class="detail-row">
              <span class="label">Scope:</span>
              <span class="value">
                {{ credential.project_id ? `Project ${credential.project_id}` : 'Owner-global' }}
              </span>
            </div>
          </div>

          <div
            v-if="editingCredentialId === String(credential.id) && canManage"
            class="edit-form"
          >
            <h3>Edit credential</h3>
            <div class="form-row">
              <div class="form-group">
                <label :for="`edit-credential-name-${credential.id}`">Name</label>
                <input
                  :id="`edit-credential-name-${credential.id}`"
                  v-model="editCredential.name"
                  type="text"
                  disabled
                />
              </div>
              <div class="form-group">
                <label :for="`edit-credential-status-${credential.id}`">Status</label>
                <select
                  :id="`edit-credential-status-${credential.id}`"
                  v-model="editCredential.status"
                >
                  <option value="active">active</option>
                  <option value="disabled">disabled</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label :for="`edit-credential-type-${credential.id}`">Provider type</label>
                <select
                  :id="`edit-credential-type-${credential.id}`"
                  v-model="editCredential.providerType"
                >
                  <option
                    v-for="pt in providerTypeOptions(credential.provider_type)"
                    :key="pt.value"
                    :value="pt.value"
                  >
                    {{ pt.label }}
                  </option>
                </select>
              </div>
              <div class="form-group">
                <label :for="`edit-credential-url-${credential.id}`">Base URL</label>
                <input
                  :id="`edit-credential-url-${credential.id}`"
                  v-model="editCredential.baseUrl"
                  type="text"
                />
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label :for="`edit-credential-key-${credential.id}`">
                  Rotate API key <span class="optional">(leave blank to keep the current key)</span>
                </label>
                <input
                  :id="`edit-credential-key-${credential.id}`"
                  v-model="editCredential.apiKey"
                  type="password"
                  placeholder="New API key"
                  autocomplete="new-password"
                />
              </div>
              <div class="form-group">
                <label :for="`edit-credential-label-${credential.id}`">
                  Version label <span class="optional">(optional, for the rotated version)</span>
                </label>
                <input
                  :id="`edit-credential-label-${credential.id}`"
                  v-model="editCredential.label"
                  type="text"
                  maxlength="100"
                  placeholder="Quarterly rotation"
                />
              </div>
            </div>
            <div class="form-actions">
              <VButton
                variant="primary"
                :loading="savingCredential"
                @click="handleUpdateCredential(credential)"
              >
                Save credential
              </VButton>
              <VButton variant="ghost" @click="editingCredentialId = null">Cancel</VButton>
            </div>
          </div>

          <div
            v-if="deleteConflict && deleteConflict.credentialId === String(credential.id)"
            class="delete-conflict"
            role="alert"
          >
            <p class="delete-conflict-title">Cannot delete this credential.</p>
            <p>{{ deleteConflict.message }}</p>
            <p v-if="deleteConflict.runtimes.length > 0">
              Referenced runtimes: {{ deleteConflict.runtimes.join(', ') }}
            </p>
            <p v-if="deleteConflict.models.length > 0">
              Referenced models: {{ deleteConflict.models.join(', ') }}
            </p>
            <p class="hint">Detach the references, or disable the credential instead.</p>
          </div>

          <div
            v-if="canManage && historyCredentialId === String(credential.id)"
            class="version-history"
            data-testid="version-history"
          >
            <div class="section-header">
              <h3>Version history</h3>
              <div class="section-actions">
                <VButton
                  variant="ghost"
                  size="small"
                  :loading="historyLoading"
                  @click="loadHistory(credential)"
                >
                  Refresh
                </VButton>
              </div>
            </div>
            <p class="history-hint">
              Metadata only. Secrets stay encrypted and are never shown.
            </p>
            <div v-if="historyLoading" class="history-loading">Loading version history...</div>
            <div v-if="historyError" class="history-error" role="alert">
              <span>{{ historyError }}</span>
              <VButton variant="ghost" size="small" @click="loadHistory(credential)">
                Retry
              </VButton>
            </div>
            <p
              v-if="!historyLoading && !historyError && historyVersions.length === 0"
              class="empty-inline"
            >
              No version history recorded for this credential.
            </p>
            <ul v-if="!historyLoading && historyVersions.length > 0" class="version-list">
              <li
                v-for="version in historyVersions"
                :key="version.id"
                class="version-row"
                :data-version-id="version.id"
              >
                <div class="version-summary">
                  <span class="version-number">v{{ version.version_number }}</span>
                  <span v-if="version.is_active" class="status-badge version-active">active</span>
                  <span class="version-label">{{ version.label || 'Unnamed version' }}</span>
                  <span class="version-masked key-masked">
                    {{ version.api_key_masked || '••••••••' }}
                  </span>
                </div>
                <div class="version-meta">
                  <span>Created {{ formatDate(version.created_at) }}</span>
                  <span>Actor: {{ versionActor(version) }}</span>
                  <span>Provider: {{ version.provider_type || credential.provider_type }}</span>
                  <span>Models: {{ versionModels(version) }}</span>
                </div>
                <div class="version-actions">
                  <VButton
                    v-if="!version.is_active"
                    variant="secondary"
                    size="small"
                    :loading="rollingBackVersionId === String(version.id)"
                    :disabled="rollingBackVersionId !== ''"
                    @click="handleRollback(credential, version)"
                  >
                    Roll back to v{{ version.version_number }}
                  </VButton>
                  <span v-else class="version-active-note">Current active version</span>
                </div>
              </li>
            </ul>
          </div>

          <div class="models-section">
            <div class="section-header">
              <h3>Models</h3>
              <span class="count">{{ modelCountLabel(credential) }}</span>
              <div v-if="canManage" class="section-actions">
                <VButton
                  variant="danger"
                  size="small"
                  :loading="isBulkDeleting(credential)"
                  :disabled="selectedVisibleModelsFor(credential).length === 0 || bulkDeletingCredentialId !== ''"
                  @click="handleDeleteSelectedModels(credential)"
                >
                  {{ bulkDeleteLabel(credential) }}
                </VButton>
              </div>
            </div>

            <table v-if="visibleModelsFor(credential).length > 0" class="model-table">
              <thead>
                <tr>
                  <th v-if="canManage" class="select-cell">
                    <input
                      type="checkbox"
                      aria-label="Select all visible models"
                      :checked="allVisibleSelected(credential)"
                      :indeterminate.prop="someVisibleSelected(credential)"
                      :disabled="bulkDeletingCredentialId !== ''"
                      @change="toggleSelectAllVisible(credential, $event)"
                    />
                  </th>
                  <th>Status</th>
                  <th>Model</th>
                  <th>Source</th>
                  <th>Roles</th>
                  <th>Effort</th>
                  <th>Verified</th>
                  <th v-if="canManage">Actions</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="model in visibleModelsFor(credential)" :key="model.id">
                  <td v-if="canManage" class="select-cell">
                    <input
                      type="checkbox"
                      :aria-label="`Select model ${model.model}`"
                      :checked="isModelSelected(model)"
                      :disabled="bulkDeletingCredentialId !== ''"
                      @change="toggleModelSelection(model, $event)"
                    />
                  </td>
                  <td>
                    <span :class="['model-status', `model-status-${model.status}`]">
                      {{ model.status }}
                    </span>
                  </td>
                  <td>
                    <span class="model-name">{{ model.display_name || model.model }}</span>
                    <div v-if="model.display_name" class="model-id">{{ model.model }}</div>
                  </td>
                  <td>{{ model.source }}</td>
                  <td>
                    <span v-for="role in model.roles" :key="role" class="role-tag">
                      {{ role }}
                    </span>
                    <span v-if="model.roles.length === 0" class="none">—</span>
                  </td>
                  <td><span class="effort-tag">{{ model.effort }}</span></td>
                  <td>
                    <span v-if="model.last_verified_at">{{ formatDate(model.last_verified_at) }}</span>
                    <span v-else class="none">Never</span>
                    <div v-if="model.last_verify_error" class="verify-error">
                      {{ model.last_verify_error }}
                    </div>
                  </td>
                  <td v-if="canManage" class="model-actions">
                    <VButton
                      variant="ghost"
                      size="small"
                      :loading="testingId === String(model.id)"
                      @click="handleTestModel(model)"
                    >
                      Test
                    </VButton>
                    <VButton
                      variant="ghost"
                      size="small"
                      @click="startEditModel(model)"
                    >
                      Edit
                    </VButton>
                    <VButton
                      variant="ghost"
                      size="small"
                      @click="handleToggleModel(model)"
                    >
                      {{ model.status === 'disabled' ? 'Enable' : 'Disable' }}
                    </VButton>
                    <VButton
                      variant="danger"
                      size="small"
                      :loading="deletingModelId === String(model.id)"
                      :disabled="bulkDeletingCredentialId !== ''"
                      @click="handleDeleteModel(model)"
                    >
                      Delete
                    </VButton>
                    <div
                      v-if="testResults[String(model.id)]"
                      :class="[
                        'model-test-result',
                        testResults[String(model.id)].verified ? 'success' : 'error',
                      ]"
                    >
                      <template v-if="testResults[String(model.id)].verified">
                        <template v-if="testResults[String(model.id)].latencyMs != null">
                          Verified in {{ testResults[String(model.id)].latencyMs }} ms
                        </template>
                        <template v-else>Verified</template>
                      </template>
                      <template v-else>
                        {{ testResults[String(model.id)].error || 'Verification failed' }}
                      </template>
                    </div>
                    <div
                      v-if="modelDeleteConflicts[String(model.id)]"
                      class="verify-error"
                      role="alert"
                    >
                      {{ modelDeleteConflicts[String(model.id)].message }}
                      <span v-if="modelDeleteConflicts[String(model.id)].runtimes.length">
                        (used by {{ modelDeleteConflicts[String(model.id)].runtimes.join(', ') }})
                      </span>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-else-if="modelsFor(credential).length > 0" class="empty-inline">
              No models match the current filter. Turn off “Hide untested or unassigned models”
              to see all {{ modelsFor(credential).length }} model{{ modelsFor(credential).length === 1 ? '' : 's' }}.
            </p>
            <p v-else class="empty-inline">
              No models yet. Discover the provider or add a model manually.
            </p>

            <div
              v-if="editingModel && String(editingModel.credential_id) === String(credential.id) && canManage"
              class="model-edit-form"
            >
              <h4>Edit model {{ editingModel.model }}</h4>
              <div class="form-row">
                <fieldset class="form-group role-fieldset">
                  <legend>Roles</legend>
                  <label v-for="role in ROLE_OPTIONS" :key="role" class="role-checkbox">
                    <input v-model="editModel.roles" type="checkbox" :value="role" />
                    {{ role }}
                  </label>
                </fieldset>
                <div class="form-group">
                  <label :for="`edit-model-effort-${editingModel.id}`">Effort</label>
                  <select :id="`edit-model-effort-${editingModel.id}`" v-model="editModel.effort">
                    <option v-for="effort in EFFORT_OPTIONS" :key="effort" :value="effort">
                      {{ effort }}
                    </option>
                  </select>
                </div>
                <div class="form-group">
                  <label :for="`edit-model-max-${editingModel.id}`">Max tokens</label>
                  <input
                    :id="`edit-model-max-${editingModel.id}`"
                    v-model="editModel.maxTokens"
                    type="number"
                    min="1"
                  />
                </div>
              </div>
              <div class="form-actions">
                <VButton variant="primary" :loading="savingModel" @click="handleSaveModel">
                  Save model
                </VButton>
                <VButton variant="ghost" @click="editingModel = null">Cancel</VButton>
              </div>
            </div>

            <div
              v-if="addingModelCredentialId === String(credential.id) && canManage"
              class="model-form"
            >
              <h4>Add model manually</h4>
              <div class="form-row">
                <div class="form-group">
                  <label :for="`new-model-id-${credential.id}`">Model ID</label>
                  <input
                    :id="`new-model-id-${credential.id}`"
                    v-model="newModel.model"
                    type="text"
                    placeholder="gpt-4o, claude-sonnet, ..."
                  />
                </div>
                <div class="form-group">
                  <label :for="`new-model-name-${credential.id}`">
                    Display name <span class="optional">(optional)</span>
                  </label>
                  <input
                    :id="`new-model-name-${credential.id}`"
                    v-model="newModel.displayName"
                    type="text"
                  />
                </div>
              </div>
              <div class="form-row">
                <fieldset class="form-group role-fieldset">
                  <legend>Roles</legend>
                  <label v-for="role in ROLE_OPTIONS" :key="role" class="role-checkbox">
                    <input v-model="newModel.roles" type="checkbox" :value="role" />
                    {{ role }}
                  </label>
                </fieldset>
                <div class="form-group">
                  <label :for="`new-model-effort-${credential.id}`">Effort</label>
                  <select :id="`new-model-effort-${credential.id}`" v-model="newModel.effort">
                    <option v-for="effort in EFFORT_OPTIONS" :key="effort" :value="effort">
                      {{ effort }}
                    </option>
                  </select>
                </div>
              </div>
              <div class="form-row">
                <div class="form-group">
                  <label :for="`new-model-max-${credential.id}`">
                    Max tokens <span class="optional">(optional)</span>
                  </label>
                  <input
                    :id="`new-model-max-${credential.id}`"
                    v-model="newModel.maxTokens"
                    type="number"
                    min="1"
                  />
                </div>
                <div class="form-group">
                  <label :for="`new-model-context-${credential.id}`">
                    Context window <span class="optional">(optional)</span>
                  </label>
                  <input
                    :id="`new-model-context-${credential.id}`"
                    v-model="newModel.contextWindow"
                    type="number"
                    min="1"
                  />
                </div>
              </div>
              <div class="form-actions">
                <VButton
                  variant="primary"
                  :loading="savingModel"
                  :disabled="!newModel.model.trim()"
                  @click="handleAddModel(credential)"
                >
                  Add model
                </VButton>
                <VButton variant="ghost" @click="addingModelCredentialId = null">
                  Cancel
                </VButton>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  addModel,
  createCredential,
  deleteCredential,
  deleteModel,
  discoverModels,
  listCredentialModels,
  listCredentials,
  listCredentialVersions,
  rollbackCredentialVersion,
  testModel,
  updateCredential,
  updateModel,
  type CreateCredentialInput,
  type ProviderCredential,
  type ProviderCredentialStatus,
  type ProviderCredentialVersion,
  type ProviderModel,
  type ProviderModelStatus,
  type ProviderModelTestResult,
  type UpdateCredentialInput,
  type UpdateModelInput,
} from '@/api/providerRegistry'
import type {
  AgentRuntimeRole,
  ReasoningEffort,
} from '@/api/agentNodes'
import { useAuthStore } from '@/stores/auth'
import VButton from '@/components/VButton.vue'

interface DeleteConflict {
  credentialId: string
  message: string
  runtimes: string[]
  models: string[]
}

interface EditableCredential {
  name: string
  providerType: string
  apiKey: string
  baseUrl: string
  status: ProviderCredentialStatus
  label: string
}

interface ModelDeleteConflict {
  message: string
  runtimes: string[]
}

interface CoverageModel {
  credentialName: string
  model: string
}

interface EditableModel {
  roles: AgentRuntimeRole[]
  effort: ReasoningEffort
  maxTokens: number | string
}

interface NewModelForm {
  model: string
  displayName: string
  roles: AgentRuntimeRole[]
  effort: ReasoningEffort
  maxTokens: number | string
  contextWindow: number | string
}

const authStore = useAuthStore()

const BASE_PROVIDER_TYPES = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'opencode', label: 'OpenCode (Console)' },
  { value: 'opencode-go', label: 'OpenCode Go' },
  { value: 'claude', label: 'Claude' },
  { value: 'ollama', label: 'Ollama' },
  { value: 'vllm', label: 'vLLM' },
  { value: 'llamacpp', label: 'llama.cpp' },
  { value: 'generic', label: 'Generic (OpenAI-compatible)' },
  { value: 'custom', label: 'Custom' },
]

const ROLE_OPTIONS: AgentRuntimeRole[] = ['worker', 'reviewer', 'planner']
const EFFORT_OPTIONS: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'max']

const providerTypes = computed(() => BASE_PROVIDER_TYPES)

function providerTypeOptions(current: string): Array<{ value: string; label: string }> {
  if (!current || BASE_PROVIDER_TYPES.some((providerType) => providerType.value === current)) {
    return BASE_PROVIDER_TYPES
  }
  return [...BASE_PROVIDER_TYPES, { value: current, label: current }]
}
const canManage = computed(() => authStore.hasAnyPermission(['PROJECT_MANAGE_MEMBERS']))

const credentials = ref<ProviderCredential[]>([])
const loading = ref(true)
const error = ref('')
const notice = ref('')
const showAddForm = ref(false)
const showRoleCoverage = ref(false)
const savingCredential = ref(false)
const deletingId = ref('')
const deletingModelId = ref('')
const modelDeleteConflicts = ref<Record<string, ModelDeleteConflict>>({})
const hideUnusedModels = ref(false)
const selectedModelIds = ref<string[]>([])
const bulkDeletingCredentialId = ref('')
const bulkDeleteProgress = ref({ done: 0, total: 0 })
const discoveringId = ref('')
const testingId = ref('')
const savingModel = ref(false)
const deleteConflict = ref<DeleteConflict | null>(null)
const testResults = ref<Record<string, ProviderModelTestResult>>({})
const historyCredentialId = ref<string | null>(null)
const historyVersions = ref<ProviderCredentialVersion[]>([])
const historyLoading = ref(false)
const historyError = ref('')
const rollingBackVersionId = ref('')
let historyRequestSeq = 0

const newCredential = ref({
  name: '',
  providerType: 'openai',
  apiKey: '',
  baseUrl: '',
  projectId: '',
})

const editingCredentialId = ref<string | null>(null)
const editCredential = ref<EditableCredential>({
  name: '',
  providerType: 'openai',
  apiKey: '',
  baseUrl: '',
  status: 'active',
  label: '',
})

const addingModelCredentialId = ref<string | null>(null)
const newModel = ref<NewModelForm>({
  model: '',
  displayName: '',
  roles: [],
  effort: 'medium',
  maxTokens: '',
  contextWindow: '',
})

const editingModel = ref<ProviderModel | null>(null)
const editModel = ref<EditableModel>({
  roles: [],
  effort: 'medium',
  maxTokens: '',
})

function maskedCredential(credential: ProviderCredential): string {
  return credential.api_key_masked || '••••••••'
}

function versionActor(version: ProviderCredentialVersion): string {
  if (version.actor_name) return version.actor_name
  if (version.actor_email) return version.actor_email
  return version.created_by ? `User ${version.created_by}` : 'System'
}

function versionModels(version: ProviderCredentialVersion): string {
  const models = Array.isArray(version.model_info) ? version.model_info : []
  if (models.length === 0) return '—'
  return models
    .map((entry) => entry.display_name || entry.model)
    .filter(Boolean)
    .join(', ')
}

function modelsFor(credential: ProviderCredential): ProviderModel[] {
  return credential.models ?? []
}

const roleCoverage = computed(() => {
  const entries: Record<AgentRuntimeRole, CoverageModel[]> = {
    worker: [],
    reviewer: [],
    planner: [],
  }
  let activeCredentials = 0
  for (const credential of credentials.value) {
    if (credential.status !== 'active') continue
    activeCredentials += 1
    for (const model of modelsFor(credential)) {
      if (model.status !== 'verified') continue
      for (const role of ROLE_OPTIONS) {
        if (Array.isArray(model.roles) && model.roles.includes(role)) {
          entries[role].push({
            credentialName: credential.name,
            model: model.display_name || model.model,
          })
        }
      }
    }
  }
  const missing = ROLE_OPTIONS.filter((role) => entries[role].length === 0)
  return { entries, missing, activeCredentials }
})

function coverageModelsLabel(role: AgentRuntimeRole): string {
  const models = roleCoverage.value.entries[role]
  const labels = models.slice(0, 3).map(
    (entry) => `${entry.model} (${entry.credentialName})`
  )
  const suffix = models.length > 3 ? ` +${models.length - 3} more` : ''
  return `${models.length} verified ${models.length === 1 ? 'model' : 'models'}: ${labels.join(', ')}${suffix}`
}

function isModelUseful(model: ProviderModel): boolean {
  return model.status === 'verified' && Array.isArray(model.roles) && model.roles.length > 0
}

function visibleModelsFor(credential: ProviderCredential): ProviderModel[] {
  const models = modelsFor(credential)
  if (!hideUnusedModels.value) return models
  return models.filter(isModelUseful)
}

function modelCountLabel(credential: ProviderCredential): string {
  const total = modelsFor(credential).length
  if (!hideUnusedModels.value || total === 0) return String(total)
  return `${visibleModelsFor(credential).length} / ${total}`
}

function isModelSelected(model: ProviderModel): boolean {
  return selectedModelIds.value.includes(String(model.id))
}

function selectedVisibleModelsFor(credential: ProviderCredential): ProviderModel[] {
  return visibleModelsFor(credential).filter(isModelSelected)
}

function allVisibleSelected(credential: ProviderCredential): boolean {
  const visible = visibleModelsFor(credential)
  return visible.length > 0 && visible.every(isModelSelected)
}

function someVisibleSelected(credential: ProviderCredential): boolean {
  const visible = visibleModelsFor(credential)
  return !allVisibleSelected(credential) && visible.some(isModelSelected)
}

function isBulkDeleting(credential: ProviderCredential): boolean {
  return bulkDeletingCredentialId.value === String(credential.id)
}

function bulkDeleteLabel(credential: ProviderCredential): string {
  if (isBulkDeleting(credential)) {
    const total = bulkDeleteProgress.value.total
    const current = Math.min(bulkDeleteProgress.value.done + 1, total)
    return `Deleting ${current}/${total}...`
  }
  const count = selectedVisibleModelsFor(credential).length
  return count > 0 ? `Delete selected (${count})` : 'Delete selected'
}

function handleHideUnusedChange(): void {
  selectedModelIds.value = []
}

function toggleModelSelection(model: ProviderModel, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked
  const id = String(model.id)
  const next = new Set(selectedModelIds.value)
  if (checked) next.add(id)
  else next.delete(id)
  selectedModelIds.value = [...next]
}

function toggleSelectAllVisible(credential: ProviderCredential, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked
  const next = new Set(selectedModelIds.value)
  for (const model of visibleModelsFor(credential)) {
    const id = String(model.id)
    if (checked) next.add(id)
    else next.delete(id)
  }
  selectedModelIds.value = [...next]
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString() : '—'
}

function parseInteger(value: string | number): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (!value.trim()) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function referenceLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item: unknown) => {
      if (item === null || item === undefined) return ''
      if (typeof item === 'string' || typeof item === 'number') return String(item)
      if (typeof item === 'object') {
        const record = item as { name?: unknown; model?: unknown; id?: unknown }
        return String(record.name ?? record.model ?? record.id ?? '')
      }
      return String(item)
    })
    .filter(Boolean)
}

function conflictReferences(err: unknown): { runtimes: string[]; models: string[] } {
  const error = err as {
    runtimes?: unknown
    models?: unknown
    referencingRuntimes?: unknown
    referencingModels?: unknown
    details?: {
      runtimes?: unknown
      models?: unknown
      referencingRuntimes?: unknown
      referencingModels?: unknown
    }
  }
  return {
    runtimes: referenceLabels(
      error.referencingRuntimes
        ?? error.details?.referencingRuntimes
        ?? error.runtimes
        ?? error.details?.runtimes),
    models: referenceLabels(
      error.referencingModels
        ?? error.details?.referencingModels
        ?? error.models
        ?? error.details?.models),
  }
}

async function loadCredentials(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const rows = (await listCredentials()) || []
    credentials.value = await Promise.all(rows.map(async (credential) => ({
      ...credential,
      models: await listCredentialModels(credential.id).catch(() => credential.models ?? []),
    })))
    const loadedIds = new Set(
      credentials.value.flatMap((credential) => modelsFor(credential).map((model) => String(model.id)))
    )
    selectedModelIds.value = selectedModelIds.value.filter((id) => loadedIds.has(id))
  } catch (err) {
    error.value = (err as Error).message || 'Failed to load credentials'
  } finally {
    loading.value = false
  }
}

async function handleAddCredential(): Promise<void> {
  if (!newCredential.value.name.trim() || !newCredential.value.apiKey.trim()) return
  savingCredential.value = true
  error.value = ''
  notice.value = ''
  try {
    const payload: CreateCredentialInput = {
      name: newCredential.value.name.trim(),
      providerType: newCredential.value.providerType,
      apiKey: newCredential.value.apiKey.trim(),
      baseUrl: newCredential.value.baseUrl.trim() || undefined,
      projectId: newCredential.value.projectId.trim() || undefined,
    }
    await createCredential(payload)
    showAddForm.value = false
    newCredential.value = {
      name: '',
      providerType: 'openai',
      apiKey: '',
      baseUrl: '',
      projectId: '',
    }
    notice.value = 'Credential added. Discover or add models to make it usable.'
    await loadCredentials()
  } catch (err) {
    error.value = (err as Error).message || 'Failed to add the credential'
  } finally {
    savingCredential.value = false
  }
}

function startEditCredential(credential: ProviderCredential): void {
  editingCredentialId.value = String(credential.id)
  editCredential.value = {
    name: credential.name,
    providerType: credential.provider_type,
    apiKey: '',
    baseUrl: credential.base_url ?? '',
    status: credential.status,
    label: '',
  }
}

async function handleUpdateCredential(credential: ProviderCredential): Promise<void> {
  savingCredential.value = true
  error.value = ''
  notice.value = ''
  try {
    const updates: UpdateCredentialInput = {
      providerType: editCredential.value.providerType,
      baseUrl: editCredential.value.baseUrl.trim(),
      status: editCredential.value.status,
    }
    if (editCredential.value.apiKey.trim()) {
      updates.apiKey = editCredential.value.apiKey.trim()
      if (editCredential.value.label.trim()) {
        updates.label = editCredential.value.label.trim()
      }
    }
    await updateCredential(credential.id, updates)
    editingCredentialId.value = null
    notice.value = updates.apiKey
      ? 'Credential updated and the key rotated.'
      : 'Credential updated.'
    await loadCredentials()
  } catch (err) {
    error.value = (err as Error).message || 'Failed to update the credential'
  } finally {
    savingCredential.value = false
  }
}

function closeHistory(): void {
  historyRequestSeq += 1
  historyCredentialId.value = null
  historyVersions.value = []
  historyLoading.value = false
  historyError.value = ''
  rollingBackVersionId.value = ''
}

async function loadHistory(credential: ProviderCredential): Promise<void> {
  const requestSeq = ++historyRequestSeq
  const credentialKey = String(credential.id)
  historyLoading.value = true
  historyError.value = ''
  try {
    const rows = await listCredentialVersions(credential.id)
    if (requestSeq !== historyRequestSeq || historyCredentialId.value !== credentialKey) return
    historyVersions.value = Array.isArray(rows) ? rows : []
  } catch (err) {
    if (requestSeq !== historyRequestSeq || historyCredentialId.value !== credentialKey) return
    historyError.value = (err as Error).message || 'Failed to load version history'
  } finally {
    if (requestSeq === historyRequestSeq && historyCredentialId.value === credentialKey) {
      historyLoading.value = false
    }
  }
}

async function toggleHistory(credential: ProviderCredential): Promise<void> {
  if (historyCredentialId.value === String(credential.id)) {
    closeHistory()
    return
  }
  historyCredentialId.value = String(credential.id)
  historyVersions.value = []
  historyError.value = ''
  await loadHistory(credential)
}

async function handleRollback(
  credential: ProviderCredential,
  version: ProviderCredentialVersion
): Promise<void> {
  if (rollingBackVersionId.value) return
  const versionLabel = `v${version.version_number}`
  if (!window.confirm(
    `Roll back credential "${credential.name}" to ${versionLabel}? `
    + 'The current API key will be replaced with this earlier version. History and audit are preserved.'
  )) return
  rollingBackVersionId.value = String(version.id)
  error.value = ''
  notice.value = ''
  try {
    const result = await rollbackCredentialVersion(credential.id, version.id)
    notice.value = result.changed
      ? `Credential rolled back to version ${versionLabel}.`
      : `Version ${versionLabel} is already active.`
    await loadCredentials()
    await loadHistory(credential)
  } catch (err) {
    historyError.value = (err as Error).message || 'Failed to roll back the credential'
  } finally {
    rollingBackVersionId.value = ''
  }
}

async function handleDeleteCredential(credential: ProviderCredential): Promise<void> {
  if (!confirm(`Delete credential "${credential.name}"?`)) return
  deletingId.value = String(credential.id)
  deleteConflict.value = null
  error.value = ''
  notice.value = ''
  try {
    await deleteCredential(credential.id)
    notice.value = 'Credential deleted.'
    await loadCredentials()
  } catch (err) {
    const errorWithStatus = err as { status?: number }
    if (errorWithStatus.status === 409) {
      const references = conflictReferences(err)
      deleteConflict.value = {
        credentialId: String(credential.id),
        message: (err as Error).message || 'The credential is still referenced.',
        runtimes: references.runtimes,
        models: references.models,
      }
    } else {
      error.value = (err as Error).message || 'Failed to delete the credential'
    }
  } finally {
    deletingId.value = ''
  }
}

async function handleDiscover(credential: ProviderCredential): Promise<void> {
  discoveringId.value = String(credential.id)
  error.value = ''
  notice.value = ''
  try {
    const discovered = await discoverModels(credential.id)
    const count = Array.isArray(discovered) ? discovered.length : 0
    notice.value = `Discovery finished: ${count} model${count === 1 ? '' : 's'} found (unverified).`
    await loadCredentials()
  } catch (err) {
    error.value = (err as Error).message || 'Model discovery failed'
  } finally {
    discoveringId.value = ''
  }
}

function startAddModel(credential: ProviderCredential): void {
  addingModelCredentialId.value = String(credential.id)
  newModel.value = {
    model: '',
    displayName: '',
    roles: [],
    effort: 'medium',
    maxTokens: '',
    contextWindow: '',
  }
}

async function handleAddModel(credential: ProviderCredential): Promise<void> {
  if (!newModel.value.model.trim()) return
  savingModel.value = true
  error.value = ''
  notice.value = ''
  try {
    await addModel(credential.id, {
      model: newModel.value.model.trim(),
      displayName: newModel.value.displayName.trim() || undefined,
      roles: [...newModel.value.roles],
      effort: newModel.value.effort,
      maxTokens: parseInteger(newModel.value.maxTokens),
      contextWindow: parseInteger(newModel.value.contextWindow),
    })
    addingModelCredentialId.value = null
    notice.value = 'Model added. Test it before a runtime can attach it.'
    await loadCredentials()
  } catch (err) {
    error.value = (err as Error).message || 'Failed to add the model'
  } finally {
    savingModel.value = false
  }
}

function startEditModel(model: ProviderModel): void {
  editingModel.value = model
  editModel.value = {
    roles: [...model.roles],
    effort: model.effort,
    maxTokens: model.max_tokens === null ? '' : String(model.max_tokens),
  }
}

async function handleSaveModel(): Promise<void> {
  const model = editingModel.value
  if (!model) return
  savingModel.value = true
  error.value = ''
  notice.value = ''
  try {
    const updates: UpdateModelInput = {
      roles: [...editModel.value.roles],
      effort: editModel.value.effort,
      maxTokens: parseInteger(editModel.value.maxTokens) ?? null,
    }
    await updateModel(model.id, updates)
    editingModel.value = null
    notice.value = 'Model updated.'
    await loadCredentials()
  } catch (err) {
    error.value = (err as Error).message || 'Failed to update the model'
  } finally {
    savingModel.value = false
  }
}

async function handleDeleteModel(model: ProviderModel): Promise<void> {
  if (!window.confirm(`Delete model ${model.model}?`)) return
  const id = String(model.id)
  deletingModelId.value = id
  error.value = ''
  notice.value = ''
  const nextConflicts = { ...modelDeleteConflicts.value }
  delete nextConflicts[id]
  modelDeleteConflicts.value = nextConflicts
  try {
    await deleteModel(model.id)
    selectedModelIds.value = selectedModelIds.value.filter((selectedId) => selectedId !== id)
    notice.value = `Model ${model.model} deleted.`
    await loadCredentials()
  } catch (err) {
    const refs = conflictReferences(err)
    modelDeleteConflicts.value = {
      ...modelDeleteConflicts.value,
      [id]: {
        message: (err as Error).message || 'Failed to delete the model',
        runtimes: refs.runtimes,
      },
    }
  } finally {
    deletingModelId.value = ''
  }
}

async function handleDeleteSelectedModels(credential: ProviderCredential): Promise<void> {
  if (bulkDeletingCredentialId.value) return
  const targets = selectedVisibleModelsFor(credential)
  if (targets.length === 0) return
  const noun = targets.length === 1 ? 'model' : 'models'
  if (!window.confirm(`Delete ${targets.length} selected ${noun}? This cannot be undone.`)) return
  bulkDeletingCredentialId.value = String(credential.id)
  bulkDeleteProgress.value = { done: 0, total: targets.length }
  error.value = ''
  notice.value = ''
  modelDeleteConflicts.value = {}
  let deleted = 0
  let failed = 0
  try {
    for (const model of targets) {
      const id = String(model.id)
      try {
        await deleteModel(model.id)
        deleted += 1
        selectedModelIds.value = selectedModelIds.value.filter((selectedId) => selectedId !== id)
      } catch (err) {
        failed += 1
        const refs = conflictReferences(err)
        modelDeleteConflicts.value = {
          ...modelDeleteConflicts.value,
          [id]: {
            message: (err as Error).message || 'Failed to delete the model',
            runtimes: refs.runtimes,
          },
        }
      } finally {
        bulkDeleteProgress.value = {
          done: bulkDeleteProgress.value.done + 1,
          total: targets.length,
        }
      }
    }
    if (deleted > 0) await loadCredentials()
    if (failed === 0) {
      notice.value = `Deleted ${deleted} ${deleted === 1 ? 'model' : 'models'}.`
    } else if (deleted > 0) {
      error.value = `Deleted ${deleted} ${deleted === 1 ? 'model' : 'models'}; ${failed} could not be deleted.`
    } else {
      error.value = `Could not delete ${failed} selected ${failed === 1 ? 'model' : 'models'}.`
    }
  } finally {
    bulkDeletingCredentialId.value = ''
    bulkDeleteProgress.value = { done: 0, total: 0 }
  }
}

async function handleToggleModel(model: ProviderModel): Promise<void> {
  const nextStatus: ProviderModelStatus =
    model.status === 'disabled'
      ? model.last_verified_at
        ? 'verified'
        : 'unverified'
      : 'disabled'
  error.value = ''
  notice.value = ''
  try {
    await updateModel(model.id, { status: nextStatus })
    notice.value = `Model ${nextStatus}.`
    await loadCredentials()
  } catch (err) {
    error.value = (err as Error).message || 'Failed to change the model status'
  }
}

async function handleTestModel(model: ProviderModel): Promise<void> {
  const key = String(model.id)
  testingId.value = key
  error.value = ''
  notice.value = ''
  try {
    const result = await testModel(model.id)
    testResults.value = { ...testResults.value, [key]: result }
    await loadCredentials()
  } catch (err) {
    testResults.value = {
      ...testResults.value,
      [key]: { verified: false, latencyMs: 0, error: (err as Error).message || 'Verification failed' },
    }
  } finally {
    testingId.value = ''
  }
}

onMounted(() => {
  loadCredentials()
})
</script>

<style scoped>
.providers-page {
  max-width: 1100px;
  margin: 0 auto;
  padding: 20px;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 24px;
  flex-wrap: wrap;
}

.page-header h1 {
  margin: 0 0 4px;
  font-size: var(--font-size-2xl);
}

.page-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 170px;
}

.page-subtitle {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.loading {
  text-align: center;
  padding: 40px;
  color: var(--color-text-muted);
}

.empty-state {
  text-align: center;
  padding: 60px 20px;
  color: var(--color-text-muted);
}

.empty-state .hint {
  font-size: var(--font-size-sm);
  margin-top: 8px;
}

.error-message {
  background: var(--color-error-bg);
  color: var(--color-error);
  padding: 12px 16px;
  border-radius: var(--radius-md);
  margin-bottom: 16px;
}

.notice {
  background: var(--color-primary-bg);
  color: var(--color-primary);
  padding: 12px 16px;
  border-radius: var(--radius-md);
  margin-bottom: 16px;
}

.registry-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  margin-bottom: 16px;
}

.role-coverage {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 12px 16px;
  margin-bottom: 16px;
}

.role-coverage-ok {
  background: var(--color-success-bg);
  border-color: var(--color-success);
}

.role-coverage-warning {
  background: var(--color-warning-bg);
  border-color: var(--color-warning);
}

.role-coverage-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.role-coverage-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.role-coverage-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 6px;
  font-size: var(--font-size-sm);
}

.role-coverage-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.role-coverage-list li.missing .role-tag {
  background: var(--color-error-bg);
  color: var(--color-error);
}

.coverage-missing {
  color: var(--color-error);
  font-weight: 500;
}

.filter-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 500;
  color: var(--color-text);
  cursor: pointer;
}

.filter-toggle input,
.select-cell input {
  width: auto;
  cursor: pointer;
}

.filter-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.credential-list {
  display: grid;
  gap: 16px;
}

.credential-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  padding: 16px;
  transition: box-shadow var(--transition-fast);
}

.credential-card:hover {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.card-title h2 {
  margin: 0;
  font-size: var(--font-size-lg);
}

.card-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.provider-type-badge {
  background: var(--color-primary-bg);
  color: var(--color-primary);
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.status-badge,
.model-status,
.role-tag,
.effort-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: var(--font-size-sm);
  font-weight: 500;
  line-height: 1.5;
}

.credential-active {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.credential-disabled {
  background: var(--color-bg-secondary);
  color: var(--color-text-muted);
}

.model-status-verified {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.model-status-unverified {
  background: var(--color-warning-bg);
  color: var(--color-warning);
}

.model-status-disabled {
  background: var(--color-error-bg);
  color: var(--color-error);
}

.role-tag {
  background: var(--color-primary-bg);
  color: var(--color-primary);
  margin: 0 4px 2px 0;
}

.effort-tag {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.card-body {
  margin-bottom: 12px;
}

.detail-row {
  display: flex;
  gap: 8px;
  margin-bottom: 4px;
  font-size: var(--font-size-sm);
}

.detail-row .label {
  color: var(--color-text-muted);
  min-width: 90px;
}

.detail-row .value {
  color: var(--color-text);
}

.key-masked {
  font-family: monospace;
  color: var(--color-text-muted);
}

.add-form,
.edit-form,
.model-form,
.model-edit-form {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  padding: 20px;
  margin-bottom: 20px;
}

.add-form h3,
.edit-form h3,
.model-form h4,
.model-edit-form h4 {
  margin-top: 0;
  margin-bottom: 16px;
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-bottom: 16px;
}

.form-group {
  margin-bottom: 8px;
  min-width: 0;
}

.form-group label,
.form-group legend {
  display: block;
  margin-bottom: 4px;
  font-size: var(--font-size-sm);
  font-weight: 500;
  color: var(--color-text-muted);
}

.form-group input,
.form-group select {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  font-size: var(--font-size-base);
  background: var(--color-bg);
  color: var(--color-text);
}

.form-group input:focus,
.form-group select:focus {
  outline: none;
  border-color: var(--color-primary);
  box-shadow: 0 0 0 2px var(--color-primary-bg);
}

.role-fieldset {
  border: none;
  padding: 0;
  margin: 0;
}

.role-checkbox {
  display: inline-flex !important;
  align-items: center;
  gap: 4px;
  margin-right: 12px;
  color: var(--color-text) !important;
  font-weight: normal !important;
}

.role-checkbox input {
  width: auto;
}

.optional {
  color: var(--color-text-muted);
  font-weight: normal;
}

.form-actions {
  display: flex;
  gap: 8px;
  margin-top: 16px;
  flex-wrap: wrap;
}

.models-section {
  border-top: 1px solid var(--color-border);
  padding-top: 12px;
}

.section-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.section-header h3 {
  margin: 0;
  font-size: var(--font-size-base);
}

.section-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.select-cell {
  width: 28px;
}

.count {
  padding: 1px 8px;
  background: var(--color-bg-secondary);
  color: var(--color-text-muted);
  border-radius: 10px;
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.model-table {
  width: 100%;
  border-collapse: collapse;
  display: block;
  overflow-x: auto;
}

.model-table th,
.model-table td {
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--color-border);
  font-size: var(--font-size-sm);
  vertical-align: top;
  white-space: nowrap;
}

.model-table th {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.model-name {
  font-weight: 600;
}

.model-id {
  font-family: monospace;
  font-size: 12px;
  color: var(--color-text-muted);
}

.model-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}

.verify-error {
  color: var(--color-error);
  font-size: 12px;
  margin-top: 2px;
  white-space: normal;
}

.model-test-result {
  width: 100%;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  margin-top: 4px;
  white-space: normal;
}

.model-test-result.success {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.model-test-result.error {
  background: var(--color-error-bg);
  color: var(--color-error);
}

.delete-conflict {
  background: var(--color-error-bg);
  color: var(--color-error);
  border: 1px solid var(--color-error);
  border-radius: var(--radius-md);
  padding: 12px 16px;
  margin-bottom: 12px;
  font-size: var(--font-size-sm);
}

.delete-conflict p {
  margin: 0 0 4px;
}

.delete-conflict .delete-conflict-title {
  font-weight: 600;
}

.delete-conflict .hint {
  color: var(--color-text-muted);
}

.empty-inline {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  margin: 8px 0;
}

.none {
  color: var(--color-text-muted);
}

.version-history {
  border-top: 1px solid var(--color-border);
  padding-top: 12px;
  margin-bottom: 12px;
}

.history-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  margin: 0 0 8px;
}

.history-loading {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  padding: 8px 0;
}

.history-error {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  background: var(--color-error-bg);
  color: var(--color-error);
  border-radius: var(--radius-md);
  padding: 8px 12px;
  font-size: var(--font-size-sm);
  margin-bottom: 8px;
}

.version-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 8px;
}

.version-row {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 10px 12px;
}

.version-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.version-number {
  font-weight: 600;
  font-family: monospace;
}

.version-label {
  font-weight: 500;
}

.version-active {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.version-meta {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  margin-top: 4px;
}

.version-actions {
  margin-top: 8px;
}

.version-active-note {
  color: var(--color-success);
  font-size: var(--font-size-sm);
  font-weight: 500;
}

@media (max-width: 640px) {
  .providers-page {
    padding: 12px;
  }

  .form-row {
    grid-template-columns: 1fr;
  }

  .card-header {
    flex-direction: column;
  }
}
</style>
