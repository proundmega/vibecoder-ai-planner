import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

const approvalsApi = vi.hoisted(() => ({
  approveRequest: vi.fn(),
  rejectRequest: vi.fn(),
}))

const questionsApi = vi.hoisted(() => ({
  answerQuestion: vi.fn(),
}))

const portfolioApi = vi.hoisted(() => ({
  fetchPortfolioViews: vi.fn(),
  savePortfolioView: vi.fn(),
  deletePortfolioView: vi.fn(),
  setPortfolioAttentionState: vi.fn(),
}))

const authState = vi.hoisted(() => ({
  permissions: ['APPROVAL_APPROVE', 'APPROVAL_REJECT', 'AGENT_READ'],
}))

vi.mock('@/api/approvals', () => approvalsApi)
vi.mock('@/api/questions', () => questionsApi)
vi.mock('@/api/portfolio', () => portfolioApi)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: (permission: string) => authState.permissions.includes(permission),
  }),
}))

import PortfolioProjectCard from '@/components/PortfolioProjectCard.vue'
import PortfolioAttentionInbox from '@/components/PortfolioAttentionInbox.vue'
import type {
  PortfolioAttentionItem,
  PortfolioOverviewProject,
} from '@/api/portfolio'

enableAutoUnmount(afterEach)

const RouterLinkStub = {
  props: ['to'],
  template: `<a :data-to="typeof to === 'string' ? to : JSON.stringify(to)"><slot /></a>`,
}

afterEach(() => {
  vi.useRealTimers()
})

function projectOverview(overrides: Partial<PortfolioOverviewProject> = {}): PortfolioOverviewProject {
  return {
    id: 1,
    name: 'Alpha',
    description: 'Alpha project',
    lastActivityAt: '2026-12-10T10:00:00.000Z',
    ticketCounts: {
      total: 5,
      backlog: 1,
      inProgress: 2,
      review: 1,
      done: 1,
      blocked: 1,
      humanApproval: 1,
    },
    runs: { active: 2, stale: 1 },
    pendingActions: { approvals: 1, questions: 2 },
    mergeQueue: { active: 1, failed: 1 },
    ci: { recentFailures: 1, lastFailureAt: '2026-12-09T09:00:00.000Z' },
    budget: { spendUsd: 5.5, capUsd: 20, utilization: 0.275 },
    autonomy: {
      mode: 'shadow',
      rolloutStage: 'auto_approve',
      canaryReady: true,
      killSwitch: false,
    },
    repo: { connected: true, provider: 'github', ciConfigured: true },
    pool: { active: 1, queued: 1, cleanup: 0, recentFailed: 0 },
    ...overrides,
  }
}

function attentionItem(overrides: Partial<PortfolioAttentionItem> = {}): PortfolioAttentionItem {
  return {
    id: 'approval:10',
    type: 'approval_pending',
    projectId: 1,
    projectName: 'Alpha',
    ticketId: 42,
    runId: null,
    questionId: null,
    approvalId: 10,
    severity: 'high',
    title: 'Approval requested',
    summary: 'Alpha · Ticket #42: Add filtering',
    createdAt: '2026-12-10T10:00:00.000Z',
    link: '/projects/1/tickets/42',
    action: { type: 'approval', actions: ['approve', 'reject'] },
    ...overrides,
  }
}

function mountCard(project = projectOverview()) {
  return mount(PortfolioProjectCard, {
    props: { project },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

function mountInbox(
  items: PortfolioAttentionItem[],
  options: { loading?: boolean; error?: string | null } = {},
) {
  return mount(PortfolioAttentionInbox, {
    props: {
      items,
      loading: options.loading ?? false,
      error: options.error ?? null,
    },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

describe('PortfolioProjectCard fg-153', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.permissions = ['APPROVAL_APPROVE', 'APPROVAL_REJECT', 'AGENT_READ']
  })

  it('FR4 renders every health metric and deep links', () => {
    const wrapper = mountCard()
    const text = wrapper.text()

    expect(text).toContain('Alpha')
    expect(text).toContain('Alpha project')
    expect(text).toContain('Backlog 1')
    expect(text).toContain('Blocked 1')
    expect(text).toContain('Human approval 1')
    expect(text).toContain('Active runs · Stale 1')
    expect(text).toContain('Approvals 1 · Questions 2')
    expect(text).toContain('Active · Failed 1')
    expect(text).toContain('Recent failures')
    expect(text).toContain('$5.50 / $20.00 daily')
    expect(text).toContain('28%')
    expect(text).toContain('auto_approve')
    expect(text).toContain('Canary ready')
    expect(text).toContain('Kill switch off')
    expect(text).toContain('Active leases · Queued 1')
    expect(text).toContain('github')
    expect(text).toContain('Connected')
    expect(text).toContain('CI configured')

    const links = wrapper.findAll('a').map(link => link.attributes('data-to'))
    expect(links).toEqual([
      '/projects/1/tickets',
      '/projects/1/harness',
      '/projects/1/approvals',
      '/projects/1/git',
    ])
  })

  it('FR4/NFR1 renders missing optional data safely and omits unknown secret fields', () => {
    const project = projectOverview({
      description: null,
      lastActivityAt: null,
      ci: { recentFailures: 0, lastFailureAt: null },
      budget: { spendUsd: 0, capUsd: 20, utilization: null },
      autonomy: {
        mode: 'off',
        rolloutStage: 'off',
        canaryReady: false,
        killSwitch: true,
        killSwitchSources: ['env', 'harness_project'],
      },
      repo: { connected: false, provider: null, ciConfigured: false },
    })
    ;(project as unknown as Record<string, unknown>).apiToken = 'ghp_SENTINELSECRET1234567890'

    const wrapper = mountCard(project)
    const text = wrapper.text()
    expect(text).toContain('No description')
    expect(text).toContain('No activity')
    expect(text).toContain('None')
    expect(text).toContain('Not connected')
    expect(text).toContain('Canary not ready')
    expect(text).toContain('Kill switch active (env, harness_project)')
    expect(wrapper.html()).not.toContain('SENTINELSECRET')
  })
})

describe('PortfolioAttentionInbox fg-153', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.permissions = ['APPROVAL_APPROVE', 'APPROVAL_REJECT', 'AGENT_READ']
    approvalsApi.approveRequest.mockResolvedValue({ id: '10', status: 'approved' })
    approvalsApi.rejectRequest.mockResolvedValue({ id: '10', status: 'rejected' })
    questionsApi.answerQuestion.mockResolvedValue({ id: '7', status: 'answered' })
    portfolioApi.fetchPortfolioViews.mockResolvedValue({ views: [] })
    portfolioApi.savePortfolioView.mockResolvedValue({
      view: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Critical Alpha',
        filters: { projectId: 1, severity: 'critical', state: 'active' },
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
    })
    portfolioApi.deletePortfolioView.mockResolvedValue({ deleted: true })
    portfolioApi.setPortfolioAttentionState.mockResolvedValue({ state: {} })
  })

  it('FR3 renders items in backend order and filters by project, type and severity', async () => {
    const items = [
      attentionItem(),
      attentionItem({
        id: 'ticket_blocked:43',
        type: 'ticket_blocked',
        projectId: 2,
        projectName: 'Beta',
        ticketId: 43,
        approvalId: null,
        severity: 'normal',
        title: 'Ticket blocked',
        summary: 'Beta · Ticket #43: Blocked work',
        link: '/projects/2/tickets/43',
        action: null,
      }),
    ]
    const wrapper = mountInbox(items)
    expect(wrapper.findAll('[data-testid^="attention-item-"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('Approval requested')

    await wrapper.find('[data-testid="attention-project-filter"]').setValue('2')
    expect(wrapper.text()).toContain('Ticket blocked')
    expect(wrapper.text()).not.toContain('Approval requested')

    await wrapper.find('[data-testid="attention-project-filter"]').setValue('')
    await wrapper.find('[data-testid="attention-type-filter"]').setValue('approval_pending')
    expect(wrapper.text()).toContain('Approval requested')
    expect(wrapper.text()).not.toContain('Ticket blocked')

    await wrapper.find('[data-testid="attention-type-filter"]').setValue('')
    await wrapper.find('[data-testid="attention-severity-filter"]').setValue('normal')
    expect(wrapper.text()).toContain('Ticket blocked')
    expect(wrapper.text()).not.toContain('Approval requested')

    const links = wrapper.findAll('[data-testid="attention-link"]')
    expect(links[0].attributes('data-to')).toBe('/projects/2/tickets/43')
  })

  it('FR3/NFR1 quick approval calls the existing endpoint, hides resolved item and emits changed', async () => {
    const wrapper = mountInbox([attentionItem()])
    const approve = wrapper.findAll('button').find(button => button.text() === 'Approve')
    expect(approve).toBeDefined()
    ;(approve as NonNullable<typeof approve>).trigger('click')
    await flushPromises()

    expect(approvalsApi.approveRequest).toHaveBeenCalledWith('10')
    expect(wrapper.text()).not.toContain('Approval requested')
    expect(wrapper.emitted('changed')).toEqual([
      [{ id: 'approval:10', type: 'approval_pending', action: 'approve' }],
    ])
  })

  it('FR3 rejection failure shows an inline error and keeps the item', async () => {
    approvalsApi.rejectRequest.mockRejectedValueOnce(new Error('approval failed'))
    const wrapper = mountInbox([attentionItem()])
    const reject = wrapper.findAll('button').find(button => button.text() === 'Reject')
    ;(reject as NonNullable<typeof reject>).trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="portfolio-action-error"]').text()).toContain('approval failed')
    expect(wrapper.text()).toContain('Approval requested')
  })

  it('FR3 permission-hidden actions are not rendered', () => {
    authState.permissions = []
    const wrapper = mountInbox([attentionItem()])
    expect(wrapper.text()).toContain('Approval requested')
    const actionButtons = wrapper.findAll('button').filter(button => (
      ['Approve', 'Reject', 'Answer'].includes(button.text())
    ))
    expect(actionButtons).toHaveLength(0)
    expect(wrapper.find('[data-testid="attention-link"]').exists()).toBe(true)
    // Presentation state controls remain available to the human viewer.
    expect(wrapper.find('[data-testid="attention-mark-read-approval:10"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="attention-dismiss-approval:10"]').exists()).toBe(true)
  })

  it('FR3 question actions cover permission, doom_loop and free-form answers', async () => {
    const permission = attentionItem({
      id: 'question:7',
      type: 'question_pending',
      ticketId: 42,
      approvalId: null,
      questionId: 7,
      runId: '11111111-1111-4111-8111-111111111111',
      action: { type: 'question', questionKind: 'permission', actions: ['allow', 'always', 'reject'] },
      title: 'Human question pending',
      summary: 'Alpha · Permission question',
      link: '/projects/1/harness?run=11111111-1111-4111-8111-111111111111',
    })
    const wrapper = mountInbox([permission])
    const allow = wrapper.findAll('button').find(button => button.text() === 'Allow once')
    ;(allow as NonNullable<typeof allow>).trigger('click')
    await flushPromises()
    expect(questionsApi.answerQuestion).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111', 7, 'allow')

    const doom = attentionItem({
      id: 'question:8',
      type: 'question_pending',
      questionId: 8,
      runId: '22222222-2222-4222-8222-222222222222',
      action: { type: 'question', questionKind: 'doom_loop', actions: ['continue', 'abort'] },
      title: 'Doom loop',
    })
    const doomWrapper = mountInbox([doom])
    const abort = doomWrapper.findAll('button').find(button => button.text() === 'Abort run')
    ;(abort as NonNullable<typeof abort>).trigger('click')
    await flushPromises()
    expect(questionsApi.answerQuestion).toHaveBeenLastCalledWith(
      '22222222-2222-4222-8222-222222222222', 8, 'abort')

    const freeform = attentionItem({
      id: 'question:9',
      type: 'question_pending',
      questionId: 9,
      runId: '33333333-3333-4333-8333-333333333333',
      action: { type: 'question', questionKind: 'question', actions: ['answer'] },
      title: 'Free-form question',
    })
    const freeformWrapper = mountInbox([freeform])
    await freeformWrapper.find('textarea').setValue('Use the helper.')
    await freeformWrapper.find('.answer-form').trigger('submit')
    await flushPromises()
    expect(questionsApi.answerQuestion).toHaveBeenLastCalledWith(
      '33333333-3333-4333-8333-333333333333', 9, 'Use the helper.')
  })

  it('FR3/NFR1 renders loading, error, empty states and token-free DOM', () => {
    const loading = mountInbox([], { loading: true })
    expect(loading.find('[data-testid="portfolio-attention-loading"]').exists()).toBe(true)

    const failed = mountInbox([], { error: 'Could not load attention' })
    expect(failed.find('[data-testid="portfolio-attention-error"]').text()).toContain('Could not load attention')

    const empty = mountInbox([])
    expect(empty.find('[data-testid="portfolio-attention-empty"]').exists()).toBe(true)

    const noActions = attentionItem({ action: null })
    ;(noActions as unknown as Record<string, unknown>).apiToken = 'ghp_SENTINELSECRET1234567890'
    const dom = mountInbox([noActions])
    expect(dom.html()).not.toContain('SENTINELSECRET')
  })

  it('FR4 mark-read, dismiss, restore and state filters update presentation state only', async () => {
    const wrapper = mountInbox([attentionItem({ state: 'unread' })])
    await flushPromises()

    await wrapper.find('[data-testid="attention-mark-read-approval:10"]').trigger('click')
    await flushPromises()
    expect(portfolioApi.setPortfolioAttentionState).toHaveBeenCalledWith({
      itemId: 'approval:10',
      projectId: 1,
      state: 'read',
    })
    expect(wrapper.find('[data-testid="attention-state-badge-approval:10"]').text()).toBe('read')
    expect(wrapper.emitted('state-changed')).toEqual([
      [{ id: 'approval:10', state: 'read' }],
    ])

    await wrapper.find('[data-testid="attention-mark-unread-approval:10"]').trigger('click')
    await flushPromises()
    expect(portfolioApi.setPortfolioAttentionState).toHaveBeenLastCalledWith({
      itemId: 'approval:10',
      projectId: 1,
      state: 'unread',
    })

    await wrapper.find('[data-testid="attention-dismiss-approval:10"]').trigger('click')
    await flushPromises()
    expect(portfolioApi.setPortfolioAttentionState).toHaveBeenLastCalledWith({
      itemId: 'approval:10',
      projectId: 1,
      state: 'dismissed',
    })
    expect(wrapper.find('[data-testid="attention-item-approval:10"]').exists()).toBe(false)

    const dismissedWrapper = mountInbox([attentionItem({ state: 'dismissed' })])
    await flushPromises()
    expect(dismissedWrapper.find('[data-testid="attention-item-approval:10"]').exists()).toBe(false)
    await dismissedWrapper.find('[data-testid="attention-state-filter"]').setValue('dismissed')
    expect(dismissedWrapper.find('[data-testid="attention-item-approval:10"]').exists()).toBe(true)
    await dismissedWrapper.find('[data-testid="attention-restore-approval:10"]').trigger('click')
    await flushPromises()
    expect(portfolioApi.setPortfolioAttentionState).toHaveBeenLastCalledWith({
      itemId: 'approval:10',
      projectId: 1,
      state: 'unread',
    })
    expect(dismissedWrapper.find('[data-testid="attention-item-approval:10"]').exists()).toBe(false)
  })

  it('FR4 state mutation failure shows an error and keeps the item state', async () => {
    portfolioApi.setPortfolioAttentionState.mockRejectedValueOnce(new Error('state failed'))
    const wrapper = mountInbox([attentionItem({ state: 'unread' })])
    await flushPromises()
    await wrapper.find('[data-testid="attention-dismiss-approval:10"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="portfolio-action-error"]').text()).toContain('state failed')
    expect(wrapper.find('[data-testid="attention-state-badge-approval:10"]').text()).toBe('unread')
    expect(wrapper.find('[data-testid="attention-item-approval:10"]').exists()).toBe(true)
  })

  it('FR5 saved views render, apply filters, save current filters and delete', async () => {
    const view = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Blocked Beta',
      filters: { projectId: 2, type: 'ticket_blocked', severity: 'normal', state: 'read' },
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
    }
    portfolioApi.fetchPortfolioViews.mockResolvedValue({ views: [view] })
    const items = [
      attentionItem(),
      attentionItem({
        id: 'ticket_blocked:43',
        type: 'ticket_blocked',
        projectId: 2,
        projectName: 'Beta',
        ticketId: 43,
        approvalId: null,
        severity: 'normal',
        title: 'Ticket blocked',
        summary: 'Beta blocked',
        link: '/projects/2/tickets/43',
        action: null,
        state: 'read',
      }),
    ]
    const wrapper = mountInbox(items)
    await flushPromises()
    expect(portfolioApi.fetchPortfolioViews).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="saved-view-Blocked Beta"]').exists()).toBe(true)

    await wrapper.find('[data-testid="saved-view-Blocked Beta"]').trigger('click')
    expect((wrapper.find('[data-testid="attention-project-filter"]').element as HTMLSelectElement).value).toBe('2')
    expect((wrapper.find('[data-testid="attention-type-filter"]').element as HTMLSelectElement).value).toBe('ticket_blocked')
    expect((wrapper.find('[data-testid="attention-severity-filter"]').element as HTMLSelectElement).value).toBe('normal')
    expect((wrapper.find('[data-testid="attention-state-filter"]').element as HTMLSelectElement).value).toBe('read')
    expect(wrapper.text()).toContain('Ticket blocked')
    expect(wrapper.text()).not.toContain('Approval requested')

    await wrapper.find('[data-testid="saved-view-name"]').setValue('Critical All')
    await wrapper.find('.save-view-form').trigger('submit')
    await flushPromises()
    expect(portfolioApi.savePortfolioView).toHaveBeenCalledWith({
      name: 'Critical All',
      filters: {
        projectId: 2,
        type: 'ticket_blocked',
        severity: 'normal',
        state: 'read',
      },
    })

    await wrapper.find('[data-testid="saved-view-delete-Blocked Beta"]').trigger('click')
    await flushPromises()
    expect(portfolioApi.deletePortfolioView).toHaveBeenCalledWith(view.id)
    expect(portfolioApi.fetchPortfolioViews).toHaveBeenCalledTimes(3)
  })

  it('FR5 saved view errors are shown without blocking the attention feed', async () => {
    portfolioApi.fetchPortfolioViews.mockRejectedValueOnce(new Error('views unavailable'))
    const wrapper = mountInbox([attentionItem()])
    await flushPromises()
    expect(wrapper.find('[data-testid="saved-views-error"]').text()).toContain('views unavailable')
    expect(wrapper.text()).toContain('Approval requested')
  })
})
