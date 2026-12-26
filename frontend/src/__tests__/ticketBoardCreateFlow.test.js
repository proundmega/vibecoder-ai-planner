import { mount, flushPromises } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockRoute, mockRouter } = vi.hoisted(() => ({
  mockRoute: { params: { id: 'p1' } },
  mockRouter: { push: vi.fn() },
}))

vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => mockRouter,
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { value: { id: 'u1', role: 'project_admin' } },
    canCreateTicket: () => true,
    canUpdateTicket: () => true,
    canDeleteTicket: () => true,
  }),
}))

vi.mock('@/api/projects', () => ({
  fetchProjects: vi.fn(),
}))

vi.mock('@/api/tickets', () => ({
  fetchTickets: vi.fn(),
  fetchArchivedTickets: vi.fn(),
  fetchTicket: vi.fn(),
  updateTicket: vi.fn(),
  createTicket: vi.fn(),
  restoreTicket: vi.fn(),
  blockerSummary: () => null,
  dependencyBlockedMessage: () => null,
  readinessIssueSummary: () => null,
}))

import TicketBoard from '@/views/TicketBoard.vue'
import * as projectsApi from '@/api/projects'
import * as ticketsApi from '@/api/tickets'

async function openCreateModalAndSubmit(wrapper) {
  await wrapper.find('.btn-primary').trigger('click')
  await wrapper.find('input[type="text"]').setValue('New ticket')
  await wrapper.find('textarea').setValue('Details')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

describe('TicketBoard create flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projectsApi.fetchProjects.mockResolvedValue([{ id: 'p1', name: 'Project' }])
    ticketsApi.fetchTickets.mockResolvedValue([])
    ticketsApi.fetchArchivedTickets.mockResolvedValue([])
  })

  it('opens the new ticket in the Edit Ticket view after saving', async () => {
    ticketsApi.createTicket.mockResolvedValue({
      id: 't1',
      projectId: 'p1',
      title: 'New ticket',
      status: 'backlog',
    })

    const wrapper = mount(TicketBoard)
    await flushPromises()
    await openCreateModalAndSubmit(wrapper)

    expect(ticketsApi.createTicket).toHaveBeenCalledWith('p1', 'New ticket', 'Details')
    expect(mockRouter.push).toHaveBeenCalledWith({
      name: 'TicketDetail',
      params: { id: 'p1', ticketId: 't1' },
      query: { edit: '1' },
    })
  })

  it('renders ticket cards with the ticket-content wrapper', async () => {
    ticketsApi.fetchTickets.mockResolvedValue([
      { id: 't1', title: 'Styled ticket', status: 'backlog', priority: 'high' },
    ])

    const wrapper = mount(TicketBoard)
    await flushPromises()

    const content = wrapper.find('.ticket-content')
    expect(content.exists()).toBe(true)
    expect(content.find('.ticket-title').text()).toBe('Styled ticket')
  })

  it('keeps the modal open and surfaces the error when creation fails', async () => {
    ticketsApi.createTicket.mockRejectedValue(new Error('Creation failed'))

    const wrapper = mount(TicketBoard)
    await flushPromises()
    await openCreateModalAndSubmit(wrapper)

    expect(mockRouter.push).not.toHaveBeenCalled()
    expect(wrapper.find('.creation-error').exists()).toBe(true)
    expect(wrapper.text()).toContain('Create New Ticket')
  })

  it('loads archived tickets and restores one from the archived view', async () => {
    ticketsApi.fetchTickets.mockResolvedValue([
      { id: 't1', title: 'Active ticket', status: 'backlog', priority: 'medium' },
    ])
    ticketsApi.fetchArchivedTickets
      .mockResolvedValueOnce([
        { id: 't2', title: 'Old done ticket', status: 'done', priority: 'medium', archivedAt: '2026-01-03T04:05:06Z' },
      ])
      .mockResolvedValueOnce([])
    ticketsApi.restoreTicket.mockResolvedValue({ message: 'Ticket restored' })

    const wrapper = mount(TicketBoard)
    await flushPromises()

    await wrapper.findAll('button').find(button => button.text() === 'Archived').trigger('click')
    await flushPromises()

    expect(ticketsApi.fetchArchivedTickets).toHaveBeenCalledWith('p1')
    expect(wrapper.find('.archived-card').text()).toContain('Old done ticket')
    expect(wrapper.find('.archived-card').text()).toContain('Archived')

    await wrapper.find('.archived-card .btn-restore').trigger('click')
    await flushPromises()

    expect(ticketsApi.restoreTicket).toHaveBeenCalledWith('t2')
    expect(ticketsApi.fetchArchivedTickets).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('No archived tickets.')
  })
})
