// fg-173 FR4: ticket work panel visibility.
import { mount, flushPromises } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockRoute, mockRouter, authState } = vi.hoisted(() => ({
  mockRoute: { params: { id: 'p1', ticketId: 't1' }, query: {} },
  mockRouter: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
  authState: { canUpdate: true },
}))

vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => mockRouter,
  createRouter: vi.fn(() => ({})),
  createWebHistory: vi.fn(() => ({})),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { value: { id: 'u1', role: 'project_admin' } },
    canUpdateTicket: () => authState.canUpdate,
    canDeleteTicket: () => true,
    hasPermission: () => true,
    hasRole: () => false,
  }),
}))

vi.mock('@/api/tickets', () => ({
  fetchTicket: vi.fn(),
  updateTicket: vi.fn(),
  addComment: vi.fn(),
  fetchComments: vi.fn(),
  deleteTicket: vi.fn(),
  archiveTicket: vi.fn(),
  restoreTicket: vi.fn(),
  dependencyBlockedMessage: () => null,
  readinessIssueSummary: () => null,
  fetchReadiness: vi.fn(() => Promise.resolve(null)),
  fetchProjectUsers: vi.fn(),
}))

vi.mock('@/api/approvals', () => ({
  getTicketApprovals: vi.fn(),
  createApproval: vi.fn(),
}))

vi.mock('@/api/ticketAttachments', () => ({
  fetchAttachments: vi.fn(),
  uploadAttachment: vi.fn(),
  deleteAttachment: vi.fn(),
}))

vi.mock('@/api/ticketPlanning', () => ({
  listPlanningFiles: vi.fn(),
  getPlanningFile: vi.fn(),
  upsertPlanningFile: vi.fn(),
  applyTemplate: vi.fn(),
  updatePlanningStatus: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  getTicketPlanningUsage: vi.fn(),
  getPlanningFileUsage: vi.fn(),
}))

vi.mock('@/api/templates', () => ({
  listTemplates: vi.fn(),
}))

vi.mock('@/api/ci', () => ({
  fetchTicketCiBuilds: vi.fn(() => Promise.resolve({
    configured: true,
    enabled: true,
    builds: [],
    limit: 10,
    offset: 0,
  })),
  fetchTicketReviewChecks: vi.fn(() => Promise.resolve({
    ticketId: 't1',
    headSha: null,
    state: 'none',
    checks: [],
    gate: { state: 'skipped', reason: null, missing: [] },
  })),
}))

vi.mock('@/api/git', () => ({
  mergeTicketReview: vi.fn(() => Promise.resolve({
    merged: true,
    mergeCommitSha: 'c'.repeat(40),
  })),
  fetchReviewMergeability: vi.fn(() => Promise.resolve({
    state: 'clean',
    reviewGate: { mode: 'enforce', state: 'approved', approved: true, reason: null },
  })),
}))

vi.mock('@/api/autonomy', () => ({
  fetchTicketAutonomy: vi.fn(() => Promise.resolve({
    specRevision: null,
    review: null,
    assessment: null,
    policy: { projectId: 'p1', mode: 'off', killSwitch: false, additionalDenyPaths: [] },
    decisions: [],
  })),
  decideTicketAutonomy: vi.fn(),
  vetoTicketAutonomy: vi.fn(),
}))

vi.mock('@/api/traceability', () => ({
  fetchTraceability: vi.fn(() => Promise.resolve({
    ticketId: 't1',
    evidenceSha: null,
    computedAt: null,
    counts: { verified: 0, partial: 0, missing: 0, waived: 0 },
    requirements: [],
  })),
  fetchTraceabilityEvents: vi.fn(() => Promise.resolve([])),
}))

vi.mock('@/api/work', () => ({
  approveWorkPlan: vi.fn(),
  fetchTicketWorkApprovals: vi.fn(() => Promise.resolve([])),
  fetchTicketWorkHandoffs: vi.fn(() => Promise.resolve([])),
  fetchTicketWorkPlanDetail: vi.fn(() => Promise.resolve({ plan: null, tasks: [] })),
  fetchTicketWorkPlans: vi.fn(() => Promise.resolve([])),
  fetchTicketWorkStatus: vi.fn(() => Promise.resolve({
    enabled: false,
    plan: null,
    tasks: [],
    summary: { total: 0, completed: 0, failed: 0, running: 0, pending: 0, cancelled: 0 },
    pendingApproval: null,
  })),
  rejectWorkPlan: vi.fn(),
  submitWorkIntegrationApproval: vi.fn(),
  submitWorkTaskApproval: vi.fn(),
}))

import TicketDetail from '@/views/TicketDetail.vue'
import TicketEditModal from '@/components/TicketEditModal.vue'
import * as ticketsApi from '@/api/tickets'
import * as approvalsApi from '@/api/approvals'
import * as attachmentsApi from '@/api/ticketAttachments'
import * as planningApi from '@/api/ticketPlanning'
import * as clientApi from '@/api/client'
import * as templatesApi from '@/api/templates'
import * as gitApi from '@/api/git'

function baseTicket(overrides = {}) {
  return {
    id: 't1',
    title: 'Test ticket',
    description: 'Description',
    status: 'backlog',
    priority: 'medium',
    projectId: 'p1',
    ownerId: 'u1',
    ...overrides,
  }
}

async function mountDetail(ticket) {
  ticketsApi.fetchTicket.mockResolvedValue(ticket)
  const wrapper = mount(TicketDetail)
  await flushPromises()
  return wrapper
}

function findButton(wrapper, label) {
  return wrapper.findAll('button').find(button => button.text().includes(label))
}

describe('TicketDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.canUpdate = true
    mockRoute.query = {}
    ticketsApi.fetchComments.mockResolvedValue([])
    approvalsApi.getTicketApprovals.mockResolvedValue([])
    attachmentsApi.fetchAttachments.mockResolvedValue([])
    planningApi.listPlanningFiles.mockResolvedValue([])
    clientApi.getTicketPlanningUsage.mockResolvedValue(null)
    templatesApi.listTemplates.mockResolvedValue([])
  })

  it('disables Delete Ticket while the ticket is in progress', async () => {
    const wrapper = await mountDetail(baseTicket({ status: 'in_progress' }))
    const deleteButton = findButton(wrapper, 'Delete Ticket')

    expect(deleteButton).toBeTruthy()
    expect(deleteButton.attributes('disabled')).toBeDefined()
    expect(wrapper.find('.delete-ticket-action').attributes('title')).toContain('Backlog')
    expect(wrapper.find('.delete-hint').text()).toContain('Move this ticket to Backlog')
  })

  it('offers Archive instead of Delete for a done ticket and archives on confirm', async () => {
    ticketsApi.archiveTicket.mockResolvedValue({ message: 'Ticket archived' })
    const wrapper = await mountDetail(baseTicket({ status: 'done', phase: 'done' }))

    expect(findButton(wrapper, 'Delete Ticket')).toBeUndefined()
    const archive = findButton(wrapper, 'Archive Ticket')
    expect(archive).toBeTruthy()

    await archive.trigger('click')
    await flushPromises()
    expect(wrapper.find('.archive-confirm').exists()).toBe(true)

    await wrapper.find('.archive-confirm .btn-submit').trigger('click')
    await flushPromises()

    expect(ticketsApi.archiveTicket).toHaveBeenCalledWith('t1')
    expect(mockRouter.push).toHaveBeenCalledWith('/projects/p1/tickets')
  })

  it('shows an archived banner and restores an archived ticket', async () => {
    ticketsApi.fetchTicket
      .mockResolvedValueOnce(baseTicket({ status: 'done', phase: 'done', archivedAt: '2026-01-03T04:05:06Z' }))
      .mockResolvedValueOnce(baseTicket({ status: 'done', phase: 'done', archivedAt: null }))
    ticketsApi.restoreTicket.mockResolvedValue({ message: 'Ticket restored' })

    const wrapper = await mountDetail(baseTicket({ status: 'done', archivedAt: '2026-01-03T04:05:06Z' }))
    expect(wrapper.find('.archived-banner').text()).toContain('Restore this ticket')
    expect(findButton(wrapper, 'Delete Ticket')).toBeUndefined()
    expect(findButton(wrapper, 'Edit Ticket')).toBeUndefined()
    expect(findButton(wrapper, 'Apply Template')).toBeUndefined()
    expect(wrapper.find('.actions').exists()).toBe(false)
    expect(wrapper.find('.comment-input').exists()).toBe(false)
    expect(wrapper.find('.upload-area').exists()).toBe(false)
    expect(wrapper.find('.planning-editor').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'ReadinessPanel' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'TicketAutonomyPanel' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'WorkOperationsPanel' }).exists()).toBe(false)

    const restore = findButton(wrapper, 'Restore Ticket')
    expect(restore).toBeTruthy()
    await restore.trigger('click')
    await flushPromises()

    expect(ticketsApi.restoreTicket).toHaveBeenCalledWith('t1')
    expect(ticketsApi.fetchTicket).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.archived-banner').exists()).toBe(false)
    expect(wrapper.find('.success[role="status"]').text()).toContain('Ticket restored')
  })

  it('renders the autonomy panel on the ticket', async () => {
    const wrapper = await mountDetail(baseTicket())
    await flushPromises()

    expect(wrapper.find('.autonomy-panel').exists()).toBe(true)
    expect(wrapper.text()).toContain('Autonomy')
  })

  it('renders the multi-agent work panel and links to project work', async () => {
    const wrapper = await mountDetail(baseTicket())
    await flushPromises()

    expect(wrapper.find('[data-testid="work-panel"]').exists()).toBe(true)
    expect(wrapper.find('#work-operations').exists()).toBe(true)
    expect(wrapper.text()).toContain('Multi-Agent Work')
    expect(wrapper.find('[data-testid="work-project-link"]').exists()).toBe(true)
  })

  it('FR3 renders the Merge action for an approved review ticket and refreshes after merge', async () => {
    const sha = 'a'.repeat(40)
    const wrapper = await mountDetail(baseTicket({
      status: 'review',
      phase: 'human_approval',
      reviewedSha: sha,
    }))
    await flushPromises()

    const merge = wrapper.findComponent({ name: 'TicketMergeAction' })
    expect(merge.exists()).toBe(true)
    const button = findButton(wrapper, 'Merge pull request')
    expect(button).toBeTruthy()
    await button.trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text().includes('Confirm merge')).trigger('click')
    await flushPromises()

    expect(gitApi.mergeTicketReview).toHaveBeenCalledWith('t1', sha)
    expect(ticketsApi.fetchTicket).toHaveBeenCalledTimes(2)
  })

  it('FR3 hides the Merge action outside human_approval', async () => {
    const wrapper = await mountDetail(baseTicket({
      status: 'review',
      phase: 'implementation',
      reviewedSha: 'a'.repeat(40),
    }))
    await flushPromises()

    expect(wrapper.findComponent({ name: 'TicketMergeAction' }).exists()).toBe(true)
    expect(findButton(wrapper, 'Merge pull request')).toBeUndefined()
  })

  it('FR4 keeps the external merge notice after the ticket refreshes to done', async () => {
    const sha = 'a'.repeat(40)
    const approved = baseTicket({
      status: 'review',
      phase: 'human_approval',
      reviewedSha: sha,
    })
    ticketsApi.fetchTicket
      .mockResolvedValueOnce(approved)
      .mockResolvedValueOnce(baseTicket({ status: 'done', phase: 'done', reviewedSha: sha }))
    gitApi.mergeTicketReview.mockResolvedValueOnce({
      merged: true,
      alreadyMerged: true,
      externalMerge: true,
      mergeCommitSha: 'c'.repeat(40),
    })
    const wrapper = mount(TicketDetail)
    await flushPromises()
    await findButton(wrapper, 'Merge pull request').trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text().includes('Confirm merge')).trigger('click')
    await flushPromises()

    expect(wrapper.find('.merge-external-notice').text()).toBe('This was merged externally.')
    expect(wrapper.find('.badge.status').text()).toContain('done')
  })

  it('FR4 renders the external merge notice from persisted ticket state on a fresh mount', async () => {
    const wrapper = await mountDetail(baseTicket({
      status: 'done',
      phase: 'done',
      externalMerge: true,
    }))
    await flushPromises()

    expect(wrapper.find('.merge-external-notice').text()).toBe('This was merged externally.')
  })

  it('renders the Jenkins CI ticket panel on the ticket', async () => {
    const wrapper = await mountDetail(baseTicket())
    await flushPromises()

    expect(wrapper.find('.ticket-ci-panel').exists()).toBe(true)
    expect(wrapper.text()).toContain('Jenkins CI')
    expect(wrapper.text()).toContain('Review checks')
    expect(wrapper.text()).toContain('No review request linked yet.')
  })

  it('allows deleting a backlog ticket', async () => {
    const wrapper = await mountDetail(baseTicket({ status: 'backlog' }))
    const deleteButton = findButton(wrapper, 'Delete Ticket')

    expect(deleteButton).toBeTruthy()
    expect(deleteButton.attributes('disabled')).toBeUndefined()
    expect(wrapper.find('.delete-hint').exists()).toBe(false)
  })

  it('shows the delete failure without reopening the confirmation modal', async () => {
    ticketsApi.deleteTicket.mockRejectedValue(
      new Error('Cannot delete a ticket that is in progress. Move it to backlog first.')
    )

    const wrapper = await mountDetail(baseTicket())
    await findButton(wrapper, 'Delete Ticket').trigger('click')
    await flushPromises()

    expect(wrapper.find('.delete-confirm').exists()).toBe(true)
    await wrapper.find('.delete-confirm .btn-submit').trigger('click')
    await flushPromises()

    expect(ticketsApi.deleteTicket).toHaveBeenCalledWith('t1')
    expect(wrapper.find('.delete-confirm').exists()).toBe(false)
    expect(wrapper.find('.error-banner').text()).toContain('Move it to backlog first')
  })

  it('renders the planning file Edit action with the styled VButton and shows the saved message', async () => {
    planningApi.listPlanningFiles.mockResolvedValue([
      { key: 'planning.md', status: 'draft', last_cost_usd: 0 },
    ])
    planningApi.getPlanningFile.mockResolvedValue({ content: 'existing plan' })
    planningApi.upsertPlanningFile.mockResolvedValue({})

    const wrapper = await mountDetail(baseTicket())
    expect(wrapper.find('[data-testid="planning-draft-panel"]').exists()).toBe(true)

    // loadPlanning() opens the main file in the editor; cancel back to the list
    // to reach the row-level Edit action.
    const cancelButton = findButton(wrapper, 'Cancel')
    await cancelButton.trigger('click')
    await flushPromises()

    const planningFile = wrapper.find('.planning-file')

    expect(planningFile.exists()).toBe(true)
    const editButton = planningFile.find('button.v-btn')
    expect(editButton.exists()).toBe(true)
    expect(editButton.text()).toBe('Edit')

    await editButton.trigger('click')
    await flushPromises()

    await wrapper.find('.editor-textarea').setValue('updated plan')
    await wrapper.find('.btn-submit').trigger('click')
    await flushPromises()

    expect(planningApi.upsertPlanningFile).toHaveBeenCalledWith('t1', 'planning.md', 'updated plan')
    expect(wrapper.find('.success').exists()).toBe(true)
    expect(wrapper.find('.success').text()).toBe('Planning file saved')
  })

  it('refreshes planning files, readiness and usage after a planning draft is applied', async () => {
    planningApi.listPlanningFiles.mockResolvedValue([
      { key: 'planning.md', status: 'draft', last_cost_usd: 0 },
    ])
    planningApi.getPlanningFile.mockResolvedValue({ content: 'existing plan' })
    clientApi.getTicketPlanningUsage.mockResolvedValue({ total_cost: 0, total_calls: 0 })

    const wrapper = await mountDetail(baseTicket())
    await flushPromises()
    expect(wrapper.find('[data-testid="planning-draft-panel"]').exists()).toBe(true)

    planningApi.listPlanningFiles.mockClear()
    clientApi.getTicketPlanningUsage.mockClear()
    ticketsApi.fetchReadiness.mockClear()
    planningApi.listPlanningFiles.mockResolvedValue([
      { key: 'planning.md', status: 'in_progress', last_cost_usd: 0 },
    ])

    const panel = wrapper.findComponent({ name: 'PlanningDraftPanel' })
    expect(panel.exists()).toBe(true)
    panel.vm.$emit('applied', {
      draft: { id: 'draft-1', status: 'applied' },
      file: { key: 'planning.md', content: 'draft applied content', version: 2 },
    })
    await flushPromises()

    expect(planningApi.listPlanningFiles).toHaveBeenCalledWith('t1')
    expect(clientApi.getTicketPlanningUsage).toHaveBeenCalledWith('t1')
    expect(ticketsApi.fetchReadiness).toHaveBeenCalledWith('t1')
    expect(wrapper.find('.editor-textarea').element.value).toBe('draft applied content')
  })

  it('opens the Edit Ticket modal by default when the board navigates with ?edit=1', async () => {
    mockRoute.query = { edit: '1' }

    const wrapper = await mountDetail(baseTicket())

    expect(wrapper.findComponent(TicketEditModal).exists()).toBe(true)
  })

  it('keeps the Edit Ticket modal closed without the query flag', async () => {
    const wrapper = await mountDetail(baseTicket())

    expect(wrapper.findComponent(TicketEditModal).exists()).toBe(false)
  })

  it('does not auto-open the edit modal without update permission and strips the query', async () => {
    mockRoute.query = { edit: '1' }
    authState.canUpdate = false

    const wrapper = await mountDetail(baseTicket())

    expect(wrapper.findComponent(TicketEditModal).exists()).toBe(false)
    expect(mockRouter.replace).toHaveBeenCalledWith({ query: {} })
  })

  it('auto-opens the edit modal even when unrelated data fetches fail', async () => {
    mockRoute.query = { edit: '1' }
    ticketsApi.fetchComments.mockRejectedValue(new Error('comments unavailable'))

    const wrapper = await mountDetail(baseTicket())

    expect(wrapper.findComponent(TicketEditModal).exists()).toBe(true)
  })

  it('strips the edit query when the edit modal is closed', async () => {
    mockRoute.query = { edit: '1' }

    const wrapper = await mountDetail(baseTicket())
    const modal = wrapper.findComponent(TicketEditModal)
    expect(modal.exists()).toBe(true)

    modal.vm.$emit('close')
    await flushPromises()

    expect(mockRouter.replace).toHaveBeenCalledWith({ query: {} })
    expect(wrapper.findComponent(TicketEditModal).exists()).toBe(false)
  })

  it('shows a status transition failure on the loaded ticket', async () => {
    ticketsApi.updateTicket.mockRejectedValue(new Error('dependencies incomplete'))

    const wrapper = await mountDetail(baseTicket({ status: 'in_progress' }))
    await findButton(wrapper, 'Submit Review').trigger('click')
    await flushPromises()

    expect(ticketsApi.updateTicket).toHaveBeenCalledWith('t1', { status: 'review' })
    expect(wrapper.find('.ticket-header').exists()).toBe(true)
    const banner = wrapper.find('.error-banner[role="alert"]')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('Failed to update status: dependencies incomplete')
  })

  it('shows approval success as a status notice, not an error', async () => {
    approvalsApi.createApproval.mockResolvedValue({ id: 'a1', status: 'pending' })

    const wrapper = await mountDetail(baseTicket({ status: 'review' }))
    await findButton(wrapper, 'Request Approval to Done').trigger('click')
    await flushPromises()

    expect(approvalsApi.createApproval).toHaveBeenCalledWith('t1')
    const notice = wrapper.find('.success[role="status"]')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toBe('Approval request submitted. Awaiting review.')
    expect(wrapper.find('.error-banner[role="alert"]').exists()).toBe(false)
  })

  it('clears the approval success notice when an unrelated action starts', async () => {
    approvalsApi.createApproval.mockResolvedValue({ id: 'a1', status: 'pending' })
    ticketsApi.addComment.mockResolvedValue({ id: 'c1', content: 'hello' })

    const wrapper = await mountDetail(baseTicket({ status: 'review' }))
    await findButton(wrapper, 'Request Approval to Done').trigger('click')
    await flushPromises()
    expect(wrapper.find('.success[role="status"]').exists()).toBe(true)

    await wrapper.find('input[placeholder="Add a comment..."]').setValue('hello')
    await findButton(wrapper, 'Add').trigger('click')
    await flushPromises()

    expect(ticketsApi.addComment).toHaveBeenCalledWith('t1', 'hello')
    expect(wrapper.find('.success[role="status"]').exists()).toBe(false)
  })

  it('shows approval request failures on the loaded ticket', async () => {
    approvalsApi.createApproval.mockRejectedValue(new Error('approval failed'))

    const wrapper = await mountDetail(baseTicket({ status: 'review' }))
    await findButton(wrapper, 'Request Approval to Done').trigger('click')
    await flushPromises()

    const banner = wrapper.find('.error-banner[role="alert"]')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('approval failed')
    expect(wrapper.find('.success[role="status"]').exists()).toBe(false)
  })

  it('refetches the ticket after a 409 delete conflict', async () => {
    ticketsApi.fetchTicket
      .mockResolvedValueOnce(baseTicket())
      .mockResolvedValueOnce(baseTicket({ status: 'in_progress' }))
    ticketsApi.deleteTicket.mockRejectedValue(
      Object.assign(new Error('Cannot delete a ticket that is in progress.'), { status: 409 })
    )

    const wrapper = mount(TicketDetail)
    await flushPromises()

    await findButton(wrapper, 'Delete Ticket').trigger('click')
    await flushPromises()
    await wrapper.find('.delete-confirm .btn-submit').trigger('click')
    await flushPromises()

    expect(ticketsApi.fetchTicket).toHaveBeenCalledTimes(2)
    const deleteButton = findButton(wrapper, 'Delete Ticket')
    expect(deleteButton.attributes('disabled')).toBeDefined()
    expect(wrapper.find('.delete-hint').exists()).toBe(true)
  })
})
