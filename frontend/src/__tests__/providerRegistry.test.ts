import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import Providers from '@/views/Providers.vue'
import * as registryApi from '@/api/providerRegistry'

const { authState } = vi.hoisted(() => ({
  authState: { manage: true },
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasAnyPermission: () => authState.manage,
  }),
}))

vi.mock('@/api/providerRegistry', () => ({
  listCredentials: vi.fn(),
  listCredentialModels: vi.fn(),
  createCredential: vi.fn(),
  updateCredential: vi.fn(),
  deleteCredential: vi.fn(),
  discoverModels: vi.fn(),
  listCredentialVersions: vi.fn(),
  rollbackCredentialVersion: vi.fn(),
  addModel: vi.fn(),
  testModel: vi.fn(),
  deleteModel: vi.fn(),
  updateModel: vi.fn(),
}))

const credential = {
  id: 1,
  owner_id: 9,
  project_id: null,
  name: 'Acme production',
  provider_type: 'openai',
  base_url: 'https://api.example.com/v1',
  version: 2,
  status: 'active' as const,
  api_key_masked: 'sk-••••1234',
  created_at: '2026-11-01T10:00:00.000Z',
  updated_at: '2026-11-20T10:00:00.000Z',
  models: [
    {
      id: 10,
      credential_id: 1,
      model: 'gpt-4o',
      display_name: 'GPT-4o',
      source: 'manual' as const,
      status: 'verified' as const,
      roles: ['worker', 'reviewer'] as const,
      max_tokens: 4096,
      context_window: 128000,
      effort: 'high' as const,
      last_verified_at: '2026-11-20T09:00:00.000Z',
      last_verify_error: null,
      created_at: '2026-11-01T10:00:00.000Z',
      updated_at: '2026-11-20T09:00:00.000Z',
    },
    {
      id: 11,
      credential_id: 1,
      model: 'o3-preview',
      display_name: null,
      source: 'discovered' as const,
      status: 'unverified' as const,
      roles: ['reviewer'] as const,
      max_tokens: null,
      context_window: null,
      effort: 'medium' as const,
      last_verified_at: null,
      last_verify_error: 'model not ready',
      created_at: '2026-11-01T10:00:00.000Z',
      updated_at: '2026-11-20T09:00:00.000Z',
    },
    {
      id: 12,
      credential_id: 1,
      model: 'legacy-model',
      display_name: 'Legacy',
      source: 'manual' as const,
      status: 'disabled' as const,
      roles: [] as const,
      max_tokens: 1024,
      context_window: 2048,
      effort: 'low' as const,
      last_verified_at: null,
      last_verify_error: null,
      created_at: '2026-11-01T10:00:00.000Z',
      updated_at: '2026-11-20T09:00:00.000Z',
    },
  ],
}

function getButton(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('button').find(button => button.text() === label)
}

describe('Provider registry view', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    vi.clearAllMocks()
    authState.manage = true
    vi.stubGlobal('confirm', vi.fn(() => true))
    ;(registryApi.listCredentials as ReturnType<typeof vi.fn>).mockResolvedValue([credential])
    ;(registryApi.listCredentialModels as ReturnType<typeof vi.fn>).mockResolvedValue(credential.models)
    ;(registryApi.createCredential as ReturnType<typeof vi.fn>).mockResolvedValue(credential)
    ;(registryApi.updateCredential as ReturnType<typeof vi.fn>).mockResolvedValue(credential)
    ;(registryApi.discoverModels as ReturnType<typeof vi.fn>).mockResolvedValue(
      credential.models.slice(0, 2)
    )
    ;(registryApi.listCredentialVersions as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(registryApi.rollbackCredentialVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
      credential,
      version: {
        id: 101,
        credential_id: 1,
        version_number: 1,
        label: 'Initial version',
        provider_type: 'openai',
        base_url: 'https://api.example.com/v1',
        api_key_masked: '***1111',
        model_info: [],
        metadata: {},
        created_by: 9,
        actor_name: 'Owner',
        is_active: true,
        created_at: '2026-11-01T10:00:00.000Z',
      },
      changed: true,
    })
    ;(registryApi.addModel as ReturnType<typeof vi.fn>).mockResolvedValue(credential.models[0])
    ;(registryApi.testModel as ReturnType<typeof vi.fn>).mockResolvedValue({
      verified: true,
      latencyMs: 42,
    })
    ;(registryApi.updateModel as ReturnType<typeof vi.fn>).mockResolvedValue(credential.models[0])
    ;(registryApi.deleteModel as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.unstubAllGlobals()
  })

  async function mountView(): Promise<VueWrapper> {
    const mounted = mount(Providers)
    await flushPromises()
    return mounted
  }

  it('renders credentials masked with status, role and effort tags (FR15)', async () => {
    wrapper = await mountView()

    expect(registryApi.listCredentials).toHaveBeenCalled()
    const text = wrapper.text()
    expect(text).toContain('Acme production')
    expect(text).toContain('sk-••••1234')
    expect(text).toContain('verified')
    expect(text).toContain('unverified')
    expect(text).toContain('disabled')
    expect(text).toContain('worker')
    expect(text).toContain('reviewer')
    expect(text).toContain('high')
    expect(text).toContain('medium')
    expect(text).toContain('low')
    expect(text).toContain('manual')
    expect(text).toContain('discovered')
    expect(wrapper.find('.model-status-verified').exists()).toBe(true)
    expect(wrapper.find('.model-status-unverified').exists()).toBe(true)
    expect(wrapper.find('.model-status-disabled').exists()).toBe(true)
    expect(wrapper.find('.verify-error').text()).toContain('model not ready')
  })

  it('adds a credential with project scope', async () => {
    wrapper = await mountView()

    const add = getButton(wrapper, 'Add credential')
    expect(add).toBeTruthy()
    await add!.trigger('click')
    await flushPromises()

    await wrapper.find('#credential-name').setValue('Acme staging')
    await wrapper.find('#credential-type').setValue('anthropic')
    await wrapper.find('#credential-key').setValue('sk-new-secret')
    await wrapper.find('#credential-base-url').setValue('https://staging.example.com/v1')
    await wrapper.find('#credential-project').setValue('5')

    const submit = wrapper.find('.add-form').findAll('button')
      .find(button => button.text() === 'Add credential')
    expect(submit).toBeTruthy()
    await submit!.trigger('click')
    await flushPromises()

    expect(registryApi.createCredential).toHaveBeenCalledWith({
      name: 'Acme staging',
      providerType: 'anthropic',
      apiKey: 'sk-new-secret',
      baseUrl: 'https://staging.example.com/v1',
      projectId: '5',
    })
  })

  it('discovers models and refreshes the list', async () => {
    wrapper = await mountView()

    const discover = getButton(wrapper, 'Discover')
    expect(discover).toBeTruthy()
    await discover!.trigger('click')
    await flushPromises()

    expect(registryApi.discoverModels).toHaveBeenCalledWith(1)
    expect(wrapper.text()).toContain('2 models found')
    expect(registryApi.listCredentials).toHaveBeenCalledTimes(2)
  })

  it('adds a model manually with roles, effort and token metadata', async () => {
    wrapper = await mountView()

    const openForm = wrapper.find('.card-actions').findAll('button')
      .find(button => button.text() === 'Add model')
    expect(openForm).toBeTruthy()
    await openForm!.trigger('click')
    await flushPromises()

    await wrapper.find('#new-model-id-1').setValue('gpt-5')
    await wrapper.find('#new-model-name-1').setValue('GPT-5')
    await wrapper.find('#new-model-effort-1').setValue('high')
    await wrapper.find('#new-model-max-1').setValue('8192')
    await wrapper.find('#new-model-context-1').setValue('200000')
    await wrapper.find('.model-form input[value="planner"]').setValue(true)

    const submit = wrapper.find('.model-form').findAll('button')
      .find(button => button.text() === 'Add model')
    expect(submit).toBeTruthy()
    await submit!.trigger('click')
    await flushPromises()

    expect(registryApi.addModel).toHaveBeenCalledWith(1, {
      model: 'gpt-5',
      displayName: 'GPT-5',
      roles: ['planner'],
      effort: 'high',
      maxTokens: 8192,
      contextWindow: 200000,
    })
  })

  it('tests a model and shows verified latency', async () => {
    wrapper = await mountView()

    const firstRow = wrapper.findAll('.model-table tbody tr')[0]
    const test = firstRow.findAll('button').find(button => button.text() === 'Test')
    expect(test).toBeTruthy()
    await test!.trigger('click')
    await flushPromises()

    expect(registryApi.testModel).toHaveBeenCalledWith(10)
    expect(wrapper.text()).toContain('Verified in 42 ms')
  })

  it('deletes a model through the model endpoint', async () => {
    wrapper = await mountView()

    const firstRow = wrapper.findAll('.model-table tbody tr')[0]
    const remove = firstRow.findAll('button').find(button => button.text() === 'Delete')
    expect(remove).toBeTruthy()
    await remove!.trigger('click')
    await flushPromises()

    expect(registryApi.deleteModel).toHaveBeenCalledWith(10)
  })

  it('shows a stored verification error when a test fails', async () => {
    ;(registryApi.testModel as ReturnType<typeof vi.fn>).mockResolvedValue({
      verified: false,
      latencyMs: 12,
      error: 'invalid model',
    })

    wrapper = await mountView()

    const secondRow = wrapper.findAll('.model-table tbody tr')[1]
    const test = secondRow.findAll('button').find(button => button.text() === 'Test')
    await test!.trigger('click')
    await flushPromises()

    expect(registryApi.testModel).toHaveBeenCalledWith(11)
    expect(wrapper.text()).toContain('invalid model')
  })

  it('keeps the row when delete returns 409 with references', async () => {
    const inUse = Object.assign(new Error('Credential is still referenced'), {
      status: 409,
      referencingRuntimes: [{ id: 1, name: 'worker-1' }],
      referencingModels: [{ id: 10, model: 'gpt-4o' }],
    })
    ;(registryApi.deleteCredential as ReturnType<typeof vi.fn>).mockRejectedValue(inUse)

    wrapper = await mountView()

    const remove = getButton(wrapper, 'Delete')
    expect(remove).toBeTruthy()
    await remove!.trigger('click')
    await flushPromises()

    expect(registryApi.deleteCredential).toHaveBeenCalledWith(1)
    const conflict = wrapper.find('.delete-conflict')
    expect(conflict.exists()).toBe(true)
    expect(conflict.text()).toContain('Credential is still referenced')
    expect(conflict.text()).toContain('worker-1')
    expect(conflict.text()).toContain('gpt-4o')
    expect(wrapper.text()).toContain('Acme production')
    expect(registryApi.listCredentials).toHaveBeenCalledTimes(1)
  })

  it('disables and re-enables a model', async () => {
    wrapper = await mountView()

    const verifiedRow = wrapper.findAll('.model-table tbody tr')[0]
    const disable = verifiedRow.findAll('button').find(button => button.text() === 'Disable')
    expect(disable).toBeTruthy()
    await disable!.trigger('click')
    await flushPromises()
    expect(registryApi.updateModel).toHaveBeenCalledWith(10, { status: 'disabled' })

    const disabledRow = wrapper.findAll('.model-table tbody tr')[2]
    const enable = disabledRow.findAll('button').find(button => button.text() === 'Enable')
    expect(enable).toBeTruthy()
    await enable!.trigger('click')
    await flushPromises()
    expect(registryApi.updateModel).toHaveBeenCalledWith(12, { status: 'unverified' })
  })

  it('edits roles, effort and max tokens on a model', async () => {
    wrapper = await mountView()

    const firstRow = wrapper.findAll('.model-table tbody tr')[0]
    const edit = firstRow.findAll('button').find(button => button.text() === 'Edit')
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.model-edit-form').exists()).toBe(true)
    await wrapper.find('#edit-model-effort-10').setValue('max')
    await wrapper.find('#edit-model-max-10').setValue('2048')
    await wrapper.find('.model-edit-form input[value="planner"]').setValue(true)

    const save = wrapper.find('.model-edit-form').findAll('button')
      .find(button => button.text() === 'Save model')
    expect(save).toBeTruthy()
    await save!.trigger('click')
    await flushPromises()

    const call = (registryApi.updateModel as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(call[0]).toBe(10)
    expect(call[1]).toEqual(expect.objectContaining({ effort: 'max', maxTokens: 2048 }))
    expect(call[1].roles).toEqual(expect.arrayContaining(['worker', 'reviewer', 'planner']))
  })

  it('rotates a credential key through PATCH', async () => {
    wrapper = await mountView()

    const edit = wrapper.find('.card-actions').findAll('button')
      .find(button => button.text() === 'Edit')
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    await flushPromises()

    await wrapper.find('#edit-credential-key-1').setValue('sk-rotated')
    const save = wrapper.find('.edit-form').findAll('button')
      .find(button => button.text() === 'Save credential')
    await save!.trigger('click')
    await flushPromises()

    expect(registryApi.updateCredential).toHaveBeenCalledWith(1, {
      providerType: 'openai',
      baseUrl: 'https://api.example.com/v1',
      status: 'active',
      apiKey: 'sk-rotated',
    })
  })

  it('edits a credential provider type without deleting its models', async () => {
    wrapper = await mountView()

    const edit = wrapper.find('.card-actions').findAll('button')
      .find(button => button.text() === 'Edit')
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    await flushPromises()

    const select = wrapper.find('#edit-credential-type-1')
    expect(select.exists()).toBe(true)
    expect((select.element as HTMLSelectElement).value).toBe('openai')
    await select.setValue('opencode-go')

    const save = wrapper.find('.edit-form').findAll('button')
      .find(button => button.text() === 'Save credential')
    await save!.trigger('click')
    await flushPromises()

    expect(registryApi.updateCredential).toHaveBeenCalledWith(1, {
      providerType: 'opencode-go',
      baseUrl: 'https://api.example.com/v1',
      status: 'active',
    })
    expect(registryApi.deleteCredential).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Credential updated.')
  })

  it('shows sanitized upstream verification diagnostics with retry hints', async () => {
    ;(registryApi.testModel as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Provider returned 429: Rate limit exceeded; retry after 12s')
    )

    wrapper = await mountView()

    const firstRow = wrapper.findAll('.model-table tbody tr')[0]
    const test = firstRow.findAll('button').find(button => button.text() === 'Test')
    await test!.trigger('click')
    await flushPromises()

    const result = wrapper.find('.model-test-result.error')
    expect(result.exists()).toBe(true)
    expect(result.text()).toBe('Provider returned 429: Rate limit exceeded; retry after 12s')
  })

  it('hides untested or unassigned models when the filter is enabled', async () => {
    wrapper = await mountView()

    expect(wrapper.findAll('.model-table tbody tr')).toHaveLength(3)
    await wrapper.get('[data-testid="hide-unused-models"]').setValue(true)

    const rows = wrapper.findAll('.model-table tbody tr')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('gpt-4o')
    expect(wrapper.text()).not.toContain('o3-preview')
    expect(wrapper.text()).not.toContain('legacy-model')
    expect(wrapper.find('.count').text()).toBe('1 / 3')
  })

  it('hides a verified model that has no assigned roles', async () => {
    const verifiedUnassigned = {
      ...credential.models[0],
      id: 13,
      model: 'verified-unassigned',
      display_name: 'Verified but unassigned',
      roles: [] as const,
    }
    ;(registryApi.listCredentialModels as ReturnType<typeof vi.fn>).mockResolvedValue([
      verifiedUnassigned,
      credential.models[0],
    ])

    wrapper = await mountView()
    await wrapper.get('[data-testid="hide-unused-models"]').setValue(true)

    const rows = wrapper.findAll('.model-table tbody tr')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('gpt-4o')
    expect(wrapper.text()).not.toContain('verified-unassigned')
  })

  it('shows a filter empty state when all models are hidden', async () => {
    ;(registryApi.listCredentialModels as ReturnType<typeof vi.fn>).mockResolvedValue([
      credential.models[1],
      credential.models[2],
    ])

    wrapper = await mountView()
    await wrapper.get('[data-testid="hide-unused-models"]').setValue(true)

    expect(wrapper.find('.model-table').exists()).toBe(false)
    expect(wrapper.text()).toContain('No models match the current filter')
    expect(wrapper.find('.count').text()).toBe('0 / 2')
  })

  it('deletes selected models in bulk and reloads the list', async () => {
    wrapper = await mountView()

    const rows = wrapper.findAll('.model-table tbody tr')
    await rows[0].get('input[type="checkbox"]').setValue(true)
    await rows[1].get('input[type="checkbox"]').setValue(true)

    const bulkDelete = wrapper.findAll('button')
      .find(button => button.text() === 'Delete selected (2)')
    expect(bulkDelete).toBeTruthy()
    await bulkDelete!.trigger('click')
    await flushPromises()

    expect(registryApi.deleteModel).toHaveBeenCalledTimes(2)
    expect(registryApi.deleteModel).toHaveBeenNthCalledWith(1, 10)
    expect(registryApi.deleteModel).toHaveBeenNthCalledWith(2, 11)
    expect(registryApi.listCredentials).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Deleted 2 models')
  })

  it('select-all only selects visible models when the filter is enabled', async () => {
    wrapper = await mountView()
    await wrapper.get('[data-testid="hide-unused-models"]').setValue(true)

    await wrapper.get('.model-table thead input[type="checkbox"]').setValue(true)
    const bulkDelete = wrapper.findAll('button')
      .find(button => button.text() === 'Delete selected (1)')
    expect(bulkDelete).toBeTruthy()
    await bulkDelete!.trigger('click')
    await flushPromises()

    expect(registryApi.deleteModel).toHaveBeenCalledTimes(1)
    expect(registryApi.deleteModel).toHaveBeenCalledWith(10)
  })

  it('clears selected models when the visibility filter changes', async () => {
    wrapper = await mountView()

    const rows = wrapper.findAll('.model-table tbody tr')
    await rows[1].get('input[type="checkbox"]').setValue(true)
    expect(wrapper.text()).toContain('Delete selected (1)')

    await wrapper.get('[data-testid="hide-unused-models"]').setValue(true)
    const bulkDelete = wrapper.get('.section-actions button')
    expect(bulkDelete.text()).toBe('Delete selected')
    expect(bulkDelete.attributes('disabled')).toBeDefined()
  })

  it('keeps failed bulk deletions selected and shows the conflict', async () => {
    const inUse = Object.assign(new Error('Model is attached to runtimes'), {
      status: 409,
      details: { runtimes: [{ id: 1, name: 'worker-1' }] },
    })
    ;(registryApi.deleteModel as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(inUse)

    wrapper = await mountView()
    const rows = wrapper.findAll('.model-table tbody tr')
    await rows[0].get('input[type="checkbox"]').setValue(true)
    await rows[1].get('input[type="checkbox"]').setValue(true)

    const bulkDelete = wrapper.findAll('button')
      .find(button => button.text() === 'Delete selected (2)')
    await bulkDelete!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Deleted 1 model; 1 could not be deleted')
    expect(wrapper.text()).toContain('Model is attached to runtimes')
    expect(wrapper.text()).toContain('used by worker-1')
    expect(wrapper.text()).toContain('Delete selected (1)')
  })

  it('checks role coverage from active credentials and verified models', async () => {
    wrapper = await mountView()

    const checkCoverage = getButton(wrapper, 'Check role coverage')
    expect(checkCoverage).toBeTruthy()
    await checkCoverage!.trigger('click')

    const panel = wrapper.get('.role-coverage')
    expect(panel.classes()).toContain('role-coverage-warning')
    expect(panel.text()).toContain('Role coverage incomplete')
    expect(panel.text()).toContain('1 active credential')
    expect(panel.text()).not.toContain('o3-preview')
    expect(panel.text()).not.toContain('legacy-model')

    const items = panel.findAll('li')
    expect(items[0].text()).toContain('worker')
    expect(items[0].text()).toContain('1 verified model: GPT-4o (Acme production)')
    expect(items[1].text()).toContain('reviewer')
    expect(items[1].text()).toContain('1 verified model: GPT-4o (Acme production)')
    expect(items[2].text()).toContain('planner')
    expect(items[2].text()).toContain('Missing — assign planner')
  })

  it('reports complete role coverage when every role has a verified model', async () => {
    const plannerModel = {
      ...credential.models[0],
      id: 14,
      model: 'planner-model',
      display_name: 'Planner',
      roles: ['planner'] as const,
    }
    ;(registryApi.listCredentialModels as ReturnType<typeof vi.fn>).mockResolvedValue([
      credential.models[0],
      plannerModel,
    ])

    wrapper = await mountView()
    const checkCoverage = getButton(wrapper, 'Check role coverage')
    await checkCoverage!.trigger('click')

    const panel = wrapper.get('.role-coverage')
    expect(panel.classes()).toContain('role-coverage-ok')
    expect(panel.text()).toContain('Role coverage OK')
    expect(panel.text()).not.toContain('Missing —')
  })

  it('ignores disabled credentials when checking role coverage', async () => {
    const disabledCredential = {
      ...credential,
      id: 2,
      name: 'Disabled key',
      status: 'disabled' as const,
    }
    const plannerModel = {
      ...credential.models[0],
      id: 14,
      credential_id: 2,
      model: 'planner-model',
      display_name: 'Planner',
      roles: ['planner'] as const,
    }
    ;(registryApi.listCredentials as ReturnType<typeof vi.fn>)
      .mockResolvedValue([credential, disabledCredential])
    ;(registryApi.listCredentialModels as ReturnType<typeof vi.fn>)
      .mockImplementation(async (id: number | string) =>
        String(id) === '2' ? [plannerModel] : credential.models
      )

    wrapper = await mountView()
    const checkCoverage = getButton(wrapper, 'Check role coverage')
    await checkCoverage!.trigger('click')

    const panel = wrapper.get('.role-coverage')
    expect(panel.text()).toContain('Role coverage incomplete')
    expect(panel.text()).toContain('1 active credential')
    expect(panel.text()).toContain('Missing — assign planner')
  })

  it('hides management controls without PROJECT_MANAGE_MEMBERS', async () => {
    authState.manage = false
    wrapper = await mountView()

    expect(wrapper.text()).toContain('Acme production')
    const labels = wrapper.findAll('button').map(button => button.text())
    expect(labels).not.toContain('Add credential')
    expect(labels).not.toContain('History')
    expect(labels).not.toContain('Hide history')
    expect(labels).not.toContain('Discover')
    expect(labels).not.toContain('Delete')
    expect(labels).not.toContain('Test')
    expect(wrapper.find('[data-testid="version-history"]').exists()).toBe(false)
    expect(wrapper.find('.model-table input[type="checkbox"]').exists()).toBe(false)

    const checkCoverage = getButton(wrapper, 'Check role coverage')
    expect(checkCoverage).toBeTruthy()
    await checkCoverage!.trigger('click')
    expect(wrapper.find('.role-coverage').exists()).toBe(true)
  })

  const versionRows = [
    {
      id: 102,
      credential_id: 1,
      version_number: 2,
      label: 'Q4 rotation',
      provider_type: 'openai',
      base_url: 'https://api.example.com/v1',
      api_key_masked: '***2222',
      model_info: [{ model: 'gpt-4o', display_name: 'GPT-4o' }],
      metadata: { action: 'rotated', previous_version: 1 },
      created_by: 9,
      actor_name: 'Owner',
      actor_email: 'owner@example.test',
      is_active: true,
      created_at: '2026-11-20T10:00:00.000Z',
    },
    {
      id: 101,
      credential_id: 1,
      version_number: 1,
      label: 'Initial version',
      provider_type: 'openai',
      base_url: 'https://api.example.com/v1',
      api_key_masked: '***1111',
      model_info: [],
      metadata: { action: 'created' },
      created_by: null,
      actor_name: null,
      actor_email: null,
      is_active: false,
      created_at: '2026-11-01T10:00:00.000Z',
    },
  ]

  it('FR5 loads credential version history metadata without exposing secrets', async () => {
    ;(registryApi.listCredentialVersions as ReturnType<typeof vi.fn>)
      .mockResolvedValue(versionRows)
    wrapper = await mountView()

    const history = getButton(wrapper, 'History')
    expect(history).toBeTruthy()
    await history!.trigger('click')
    await flushPromises()

    expect(registryApi.listCredentialVersions).toHaveBeenCalledWith(1)
    const panel = wrapper.get('[data-testid="version-history"]')
    expect(panel.text()).toContain('Version history')
    expect(panel.text()).toContain('Metadata only')
    expect(panel.text()).toContain('v2')
    expect(panel.text()).toContain('active')
    expect(panel.text()).toContain('Q4 rotation')
    expect(panel.text()).toContain('Owner')
    expect(panel.text()).toContain('GPT-4o')
    expect(panel.text()).toContain('v1')
    expect(panel.text()).toContain('Initial version')
    expect(panel.text()).toContain('System')
    expect(panel.text()).toContain('***1111')
    expect(panel.text()).not.toContain('api_key_encrypted')
    const rows = panel.findAll('.version-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].findAll('button').some((button) => button.text().includes('Roll back'))).toBe(false)
    expect(rows[1].findAll('button').some((button) => button.text() === 'Roll back to v1')).toBe(true)
  })

  it('FR5 shows version history loading, error, retry and empty states', async () => {
    let resolveHistory: ((rows: unknown[]) => void) | undefined
    ;(registryApi.listCredentialVersions as ReturnType<typeof vi.fn>)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveHistory = resolve }))
      .mockRejectedValueOnce(new Error('history unavailable'))
      .mockResolvedValueOnce([])
    wrapper = await mountView()

    await getButton(wrapper, 'History')!.trigger('click')
    expect(wrapper.text()).toContain('Loading version history...')
    resolveHistory!([])
    await flushPromises()
    expect(wrapper.text()).toContain('No version history recorded for this credential.')

    const hide = getButton(wrapper, 'Hide history')
    await hide!.trigger('click')
    await getButton(wrapper, 'History')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.history-error').text()).toContain('history unavailable')

    const retry = wrapper.findAll('button').find((button) => button.text() === 'Retry')
    expect(retry).toBeTruthy()
    await retry!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('No version history recorded for this credential.')
  })

  it('FR5 confirms before rollback and refreshes credentials and history', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    ;(registryApi.listCredentialVersions as ReturnType<typeof vi.fn>)
      .mockResolvedValue(versionRows)
    wrapper = await mountView()

    await getButton(wrapper, 'History')!.trigger('click')
    await flushPromises()
    const rollback = wrapper.findAll('button')
      .find((button) => button.text() === 'Roll back to v1')
    expect(rollback).toBeTruthy()
    await rollback!.trigger('click')
    await flushPromises()

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Acme production'))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('v1'))
    expect(registryApi.rollbackCredentialVersion).toHaveBeenCalledWith(1, 101)
    expect(wrapper.text()).toContain('Credential rolled back to version v1.')
    expect(registryApi.listCredentials).toHaveBeenCalledTimes(2)
    expect(registryApi.listCredentialVersions).toHaveBeenCalledTimes(2)
  })

  it('FR5 cancels rollback when confirmation is declined and surfaces rollback errors', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    ;(registryApi.listCredentialVersions as ReturnType<typeof vi.fn>)
      .mockResolvedValue(versionRows)
    wrapper = await mountView()

    await getButton(wrapper, 'History')!.trigger('click')
    await flushPromises()
    await wrapper.findAll('button')
      .find((button) => button.text() === 'Roll back to v1')!.trigger('click')
    await flushPromises()
    expect(registryApi.rollbackCredentialVersion).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    ;(registryApi.rollbackCredentialVersion as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('rollback failed'))
    await wrapper.findAll('button')
      .find((button) => button.text() === 'Roll back to v1')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.history-error').text()).toContain('rollback failed')
    expect(wrapper.text()).toContain('Q4 rotation')
  })

  it('FR5 sends an optional version label only when rotating the key', async () => {
    wrapper = await mountView()
    await wrapper.find('.card-actions').findAll('button')
      .find((button) => button.text() === 'Edit')!.trigger('click')
    await flushPromises()

    await wrapper.find('#edit-credential-label-1').setValue('Emergency rotation')
    const save = wrapper.find('.edit-form').findAll('button')
      .find((button) => button.text() === 'Save credential')
    await save!.trigger('click')
    await flushPromises()

    expect(registryApi.updateCredential).toHaveBeenCalledWith(1, {
      providerType: 'openai',
      baseUrl: 'https://api.example.com/v1',
      status: 'active',
    })

    await wrapper.find('.card-actions').findAll('button')
      .find((button) => button.text() === 'Edit')!.trigger('click')
    await flushPromises()
    await wrapper.find('#edit-credential-key-1').setValue('sk-rotated')
    await wrapper.find('#edit-credential-label-1').setValue('Emergency rotation')
    const saveWithKey = wrapper.find('.edit-form').findAll('button')
      .find((button) => button.text() === 'Save credential')
    await saveWithKey!.trigger('click')
    await flushPromises()
    expect(registryApi.updateCredential).toHaveBeenLastCalledWith(1, {
      providerType: 'openai',
      baseUrl: 'https://api.example.com/v1',
      status: 'active',
      apiKey: 'sk-rotated',
      label: 'Emergency rotation',
    })
  })
})
