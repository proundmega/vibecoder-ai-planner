// fg-173 FR4: project work navigation entry.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

const gitState = vi.hoisted(() => ({
  load: vi.fn(),
  repo: null as Record<string, unknown> | null,
  capabilities: null as Record<string, unknown> | null,
  branches: [] as Array<Record<string, unknown>>,
  reviews: [] as Array<Record<string, unknown>>,
}))
const gitLoad = gitState.load

vi.mock('@/composables/useGit', async () => {
  const { computed, ref } = await import('vue')
  return {
    useGit: () => ({
      repo: computed(() => gitState.repo),
      repos: computed(() => (gitState.repo ? [gitState.repo] : [])),
      providers: ref([]),
      registeredProviders: computed(() => []),
      activeProvider: computed(() => gitState.repo?.provider ?? ''),
      activeRepo: computed(() => gitState.repo),
      activeCapabilities: computed(() => gitState.capabilities),
      formCapabilities: computed(() => null),
      loading: ref(false), error: ref(null), success: ref(null),
      showConnectForm: ref(false), form: ref({}),
      branches: computed(() => gitState.branches),
      reviews: computed(() => gitState.reviews),
      actionLoading: ref(null), providerLabel: (id: string) => id,
      applyProviderDefaults: vi.fn(), load: gitState.load, connect: vi.fn(), disconnect: vi.fn(),
      createBranch: vi.fn(), deleteBranch: vi.fn(), createReview: vi.fn(),
      loadBranches: vi.fn(), loadReviews: vi.fn(),
    }),
  }
})

vi.mock('@/composables/useUsage', async () => {
  const { ref } = await import('vue')
  return {
    useUsage: () => ({
      usage: ref(null), usageLoading: ref(false), usageError: ref(null),
      billing: ref(null), billingLoading: ref(false), billingError: ref(null),
      loadUsage: vi.fn(), loadBilling: vi.fn(),
    }),
  }
})

vi.mock('@/composables/useMemory', async () => {
  const { ref } = await import('vue')
  return {
    useMemory: () => ({
      memories: ref([]), memoryLoading: ref(false), memoryError: ref(null),
      showAddMemory: ref(false), searchQuery: ref(''), searchResults: ref([]),
      isSearching: ref(false), editingMemory: ref(null), editMemoryContent: ref(''),
      memorySaving: ref(false), memoryDeleting: ref(null),
      load: vi.fn(), handleSearch: vi.fn(), clearSearch: vi.fn(),
      handleAdd: vi.fn(), handleUpdate: vi.fn(), handleDelete: vi.fn(),
    }),
  }
})

const mergeQueueApi = vi.hoisted(() => ({
  fetchMergeQueue: vi.fn(),
  fetchMergeForceLimit: vi.fn(),
  forceMergeQueueEntry: vi.fn(),
}))

const harnessApi = vi.hoisted(() => ({
  getHarnessProjectEvents: vi.fn(),
}))

vi.mock('@/api/mergeQueue', () => mergeQueueApi)
vi.mock('@/api/harnessObservability', () => harnessApi)

const autonomyApi = vi.hoisted(() => ({
  fetchProjectAutonomyPolicy: vi.fn(),
  updateProjectAutonomyPolicy: vi.fn(),
  fetchGlobalAutonomyControl: vi.fn(),
  updateGlobalAutonomyControl: vi.fn(),
  fetchProjectCanaryState: vi.fn(),
  fetchPlatformCanaryEvidence: vi.fn(),
  updateGlobalRolloutStage: vi.fn(),
  updateCanaryProject: vi.fn(),
}))
vi.mock('@/api/autonomy', () => autonomyApi)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: () => true,
    isSuperAdmin: () => false,
  }),
}))

import ProjectDetail from '@/views/ProjectDetail.vue'

const GitChild = { template: '<div class="git-child">Git child</div>' }
const TicketsChild = { template: '<div class="tickets-child">Tickets child</div>' }

async function makeRouter(path: string): Promise<Router> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/projects/:id',
        name: 'ProjectDetail',
        component: ProjectDetail,
        children: [
          { path: 'git', name: 'ProjectGit', component: GitChild },
          { path: 'tickets', name: 'ProjectTickets', component: TicketsChild },
          { path: 'templates', name: 'ProjectTemplates', component: { template: '<div />' } },
          { path: 'harness', name: 'ProjectHarness', component: { template: '<div />' } },
          { path: 'work', name: 'ProjectWork', component: { template: '<div class="work-child" />' } },
        ],
      },
    ],
  })
  await router.push(path)
  await router.isReady()
  return router
}

async function mountAt(path: string) {
  const router = await makeRouter(path)
  const wrapper = mount({ template: '<router-view />' }, { global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper }
}

describe('ProjectDetail child routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gitState.repo = null
    gitState.capabilities = null
    gitState.branches = []
    gitState.reviews = []
    mergeQueueApi.fetchMergeQueue.mockResolvedValue([])
    mergeQueueApi.fetchMergeForceLimit.mockResolvedValue({ maxRequests: 10, windowSeconds: 60 })
    harnessApi.getHarnessProjectEvents.mockResolvedValue([])
    autonomyApi.fetchProjectAutonomyPolicy.mockResolvedValue({
      projectId: 1, mode: 'off', killSwitch: false, additionalDenyPaths: [],
    })
    autonomyApi.fetchProjectCanaryState.mockResolvedValue({
      projectId: 1,
      rolloutStage: 'off',
      allowlisted: false,
      killSwitch: false,
      evidence: {},
      missingEvidence: ['shadow_smoke', 'calibration', 'security_review'],
      keysAllowed: { auto_approve: false, auto_merge_low_risk: false },
      allowed: { auto_approve: false, auto_merge_low_risk: false },
    })
  })

  it('renders the Git child route when Manage Git is clicked', async () => {
    const { router, wrapper } = await mountAt('/projects/1')

    const gitTab = wrapper.findAll('button').find(button => button.text() === 'Git')
    expect(gitTab).toBeTruthy()
    await gitTab!.trigger('click')
    await flushPromises()

    const manageLink = wrapper.findAll('a').find(link => link.text() === 'Manage Git')
    expect(manageLink).toBeTruthy()
    await manageLink!.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/projects/1/git')
    expect(wrapper.find('.git-child').exists()).toBe(true)
  })

  it('links to the project multi-agent work page', async () => {
    const { wrapper } = await mountAt('/projects/1')
    expect(wrapper.find('[data-testid="project-work-link"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="project-work-link"]').attributes('href')).toBe('/projects/1/work')
  })

  it('renders a directly loaded child route and highlights its tab', async () => {
    const { wrapper } = await mountAt('/projects/1/git')

    expect(wrapper.find('.git-child').exists()).toBe(true)
    const gitTab = wrapper.findAll('button').find(button => button.text() === 'Git')
    expect(gitTab?.classes()).toContain('active')
  })

  it('hides manual Git controls for a local repository in the project tab', async () => {
    gitState.repo = {
      id: 1,
      projectId: 1,
      provider: 'local',
      repoUrl: 'ssh://git@git.example.com/group/repo.git',
      defaultBranch: 'main',
      isActive: true,
      connected: true,
    }
    const { wrapper } = await mountAt('/projects/1')

    await wrapper.findAll('button').find(button => button.text() === 'Git')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Local bare/SSH repositories are agent-managed')
    expect(wrapper.text()).not.toContain('Create Branch')
    expect(wrapper.text()).not.toContain('Reviews')
  })

  it('keeps Git controls when capabilities are unavailable but the repo is not local', async () => {
    gitState.repo = {
      id: 1,
      projectId: 1,
      provider: 'forgejo',
      repoUrl: 'https://git.example.com/group/repo.git',
      defaultBranch: 'main',
      isActive: true,
      connected: true,
    }
    const { wrapper } = await mountAt('/projects/1')

    await wrapper.findAll('button').find(button => button.text() === 'Git')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('Local bare/SSH repositories are agent-managed')
    expect(wrapper.text()).toContain('Branches')
    expect(wrapper.text()).toContain('Create Branch')
    expect(wrapper.text()).toContain('Reviews')
  })

  it('renders the autonomy panel on the Autonomy tab', async () => {
    const { wrapper } = await mountAt('/projects/1')
    const autonomyTab = wrapper.findAll('button').find(button => button.text() === 'Autonomy')
    expect(autonomyTab).toBeTruthy()
    await autonomyTab!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.autonomy-policy').exists()).toBe(true)
    expect(wrapper.text()).toContain('Autonomy policy')
  })

  it('renders the merge queue panel on the Merge Queue tab', async () => {
    const { wrapper } = await mountAt('/projects/1')

    const queueTab = wrapper.findAll('button').find(button => button.text() === 'Merge Queue')
    expect(queueTab).toBeTruthy()
    await queueTab!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.merge-queue-panel').exists()).toBe(true)
    expect(wrapper.text()).toContain('No merge queue entries.')
  })

  it('FG-135 FR4 re-reads the merge queue when the project id changes', async () => {
    const { router, wrapper } = await mountAt('/projects/1')

    await wrapper.findAll('button').find(button => button.text() === 'Merge Queue')!.trigger('click')
    await flushPromises()
    expect(mergeQueueApi.fetchMergeQueue).toHaveBeenLastCalledWith('1', {})

    await router.push('/projects/2')
    await flushPromises()

    expect(mergeQueueApi.fetchMergeQueue).toHaveBeenLastCalledWith('2', {})
    expect(harnessApi.getHarnessProjectEvents).toHaveBeenLastCalledWith('2', {
      type: 'merge_queue.forced',
      limit: '10',
    })
  })

  it('loads the active tab after returning from a directly loaded child route', async () => {
    const router = await makeRouter('/projects/1')
    await router.push('/projects/1/git')
    mount({ template: '<router-view />' }, { global: { plugins: [router] } })
    await flushPromises()

    expect(gitLoad).not.toHaveBeenCalled()

    await router.back()
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/projects/1')
    expect(gitLoad).toHaveBeenCalledTimes(1)
  })
})
