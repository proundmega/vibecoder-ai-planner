import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchProjectCiConfig: vi.fn(),
  updateProjectCiConfig: vi.fn(),
  deleteProjectCiConfig: vi.fn(),
  testProjectCiConfig: vi.fn(),
  generateProjectCiWebhookSecret: vi.fn(),
  clearProjectCiWebhookSecret: vi.fn(),
}))

const authState = vi.hoisted(() => ({
  permissions: ['PROJECT_MANAGE_MEMBERS'],
  superAdmin: false,
}))

vi.mock('@/api/ci', () => api)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: (permission: string) => authState.permissions.includes(permission),
    isSuperAdmin: () => authState.superAdmin,
  }),
}))

import ProjectCiPanel from '@/components/ProjectCiPanel.vue'

enableAutoUnmount(afterEach)

function config(overrides: Record<string, unknown> = {}) {
  return {
    projectId: '1',
    provider: 'jenkins',
    configured: true,
    enabled: true,
    requiredCheck: true,
    tokenConfigured: true,
    webhookConfigured: false,
    allowedJobs: ['build', 'folder/test'],
    defaultJob: 'build',
    checkName: 'jenkins-ci',
    baseUrl: 'https://jenkins.example',
    username: 'ci-user',
    ...overrides,
  }
}

function input(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.find(`[aria-label="${label}"]`)
}

describe('ProjectCiPanel (fg-140 FR8/NFR1/NFR3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.permissions = ['PROJECT_MANAGE_MEMBERS']
    authState.superAdmin = false
    api.fetchProjectCiConfig.mockResolvedValue(config())
    api.updateProjectCiConfig.mockResolvedValue(config({ requiredCheck: false }))
    api.deleteProjectCiConfig.mockResolvedValue(config({
      configured: false,
      enabled: false,
      tokenConfigured: false,
      webhookConfigured: false,
      allowedJobs: [],
      defaultJob: '',
      baseUrl: null,
      username: null,
    }))
    api.testProjectCiConfig.mockResolvedValue({ ok: true, message: 'Jenkins verified' })
    api.generateProjectCiWebhookSecret.mockResolvedValue({
      projectId: '1',
      webhookConfigured: true,
      secret: 'once-secret-value',
    })
    api.clearProjectCiWebhookSecret.mockResolvedValue({
      projectId: '1',
      webhookConfigured: false,
    })
  })

  it('loads masked configuration, keeps token write-only and preserves it on update', async () => {
    const wrapper = mount(ProjectCiPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect(api.fetchProjectCiConfig).toHaveBeenCalledWith('1')
    expect((input(wrapper, 'Jenkins base URL').element as HTMLInputElement).value)
      .toBe('https://jenkins.example')
    expect((input(wrapper, 'Jenkins username').element as HTMLInputElement).value)
      .toBe('ci-user')
    expect((input(wrapper, 'Jenkins API token').element as HTMLInputElement).value).toBe('')
    expect((input(wrapper, 'Allowed jobs').element as HTMLTextAreaElement).value)
      .toContain('folder/test')
    expect(wrapper.text()).toContain('API token configured (hidden)')
    expect(wrapper.text()).not.toContain('top-secret')

    await input(wrapper, 'Check name').setValue('jenkins-ci')
    await input(wrapper, 'Required check').setValue(false)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.updateProjectCiConfig).toHaveBeenCalledWith('1', {
      baseUrl: 'https://jenkins.example',
      username: 'ci-user',
      allowedJobs: ['build', 'folder/test'],
      defaultJob: 'build',
      checkName: 'jenkins-ci',
      requiredCheck: false,
      enabled: true,
    })
    expect(wrapper.text()).toContain('CI configuration saved.')
  })

  it('includes a new token when entered and validates jobs before saving', async () => {
    api.fetchProjectCiConfig.mockResolvedValueOnce(config({
      configured: false,
      tokenConfigured: false,
      allowedJobs: [],
      defaultJob: '',
      baseUrl: null,
      username: null,
    }))
    const wrapper = mount(ProjectCiPanel, { props: { projectId: '1' } })
    await flushPromises()

    await input(wrapper, 'Jenkins base URL').setValue('https://jenkins.example')
    await input(wrapper, 'Jenkins username').setValue('ci-user')
    await input(wrapper, 'Allowed jobs').setValue('build\nfolder/test')
    await input(wrapper, 'Default job').setValue('other')
    await input(wrapper, 'Jenkins API token').setValue('new-secret')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(api.updateProjectCiConfig).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Default job must be listed in allowed jobs')

    await input(wrapper, 'Default job').setValue('build')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(api.updateProjectCiConfig).toHaveBeenCalledWith('1', expect.objectContaining({
      apiToken: 'new-secret',
      allowedJobs: ['build', 'folder/test'],
      defaultJob: 'build',
    }))
  })

  it('tests the connection and surfaces errors without hiding the form', async () => {
    const wrapper = mount(ProjectCiPanel, { props: { projectId: '1' } })
    await flushPromises()
    await input(wrapper, 'Jenkins API token').setValue('candidate-token')
    const testButton = wrapper.findAll('button').find(b => b.text().includes('Test connection'))!
    await testButton.trigger('click')
    await flushPromises()

    expect(api.testProjectCiConfig).toHaveBeenCalledWith('1', expect.objectContaining({
      baseUrl: 'https://jenkins.example',
      username: 'ci-user',
      apiToken: 'candidate-token',
    }))
    expect(wrapper.text()).toContain('Jenkins verified')

    api.testProjectCiConfig.mockRejectedValueOnce(new Error('Jenkins authentication failed'))
    await testButton.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Jenkins authentication failed')
    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('generates/rotates a one-time webhook secret and clears it', async () => {
    const wrapper = mount(ProjectCiPanel, { props: { projectId: '1' } })
    await flushPromises()

    const generateButton = wrapper.findAll('button')
      .find(b => b.text().includes('Generate webhook secret'))!
    await generateButton.trigger('click')
    await flushPromises()
    expect(api.generateProjectCiWebhookSecret).toHaveBeenCalledWith('1')
    expect(wrapper.find('[aria-label="One-time webhook secret"]').text())
      .toBe('once-secret-value')
    expect(wrapper.text()).toContain('shown only once')
    expect(wrapper.text()).toContain('Webhook configured')

    const rotateButton = wrapper.findAll('button')
      .find(b => b.text().includes('Rotate webhook secret'))!
    await rotateButton.trigger('click')
    await flushPromises()
    expect(api.generateProjectCiWebhookSecret).toHaveBeenCalledTimes(2)

    const clearButton = wrapper.findAll('button')
      .find(b => b.text().includes('Clear webhook secret'))!
    await clearButton.trigger('click')
    await flushPromises()
    expect(api.clearProjectCiWebhookSecret).toHaveBeenCalledWith('1')
    expect(wrapper.find('[aria-label="One-time webhook secret"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Webhook off')
  })

  it('is read-only for project members without manage permission even with PROJECT_UPDATE', async () => {
    authState.permissions = ['PROJECT_UPDATE']
    const wrapper = mount(ProjectCiPanel, { props: { projectId: '1' } })
    await flushPromises()

    expect(wrapper.text()).toContain('Read-only view')
    expect(input(wrapper, 'Jenkins base URL').attributes('disabled')).toBeDefined()
    expect(input(wrapper, 'Required check').attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('button').some(b => b.text().includes('Save CI configuration')))
      .toBe(false)
    expect(wrapper.findAll('button').some(b => b.text().includes('webhook secret')))
      .toBe(false)
  })

  it('shows load/delete errors and resets state after delete', async () => {
    const wrapper = mount(ProjectCiPanel, { props: { projectId: '1' } })
    await flushPromises()
    const deleteButton = wrapper.findAll('button')
      .find(b => b.text().includes('Delete CI configuration'))!
    await deleteButton.trigger('click')
    await flushPromises()
    expect(api.deleteProjectCiConfig).toHaveBeenCalledWith('1')
    expect(wrapper.text()).toContain('Not configured')
    expect(wrapper.text()).toContain('CI configuration deleted.')

    api.fetchProjectCiConfig.mockRejectedValueOnce(new Error('Project access denied'))
    const denied = mount(ProjectCiPanel, { props: { projectId: '1' } })
    await flushPromises()
    expect(denied.text()).toContain('Project access denied')
    expect(denied.find('form').exists()).toBe(false)
  })
})
