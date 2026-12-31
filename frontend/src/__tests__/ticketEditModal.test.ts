// FR1 (fg-170)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import TicketEditModal from '@/components/TicketEditModal.vue'
import * as ticketsApi from '@/api/tickets'

vi.mock('@/api/tickets', () => ({
  fetchProjectUsers: vi.fn(),
  updateTicket: vi.fn(),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { value: { id: 100 } },
    canUpdateTicket: () => true,
    hasRole: () => false,
  }),
}))

function mountModal() {
  return mount(TicketEditModal, {
    props: {
      ticket: {
        id: 1,
        title: 'Existing title',
        description: 'Existing description',
        priority: 'high',
        assignee_id: 2,
      },
      projectId: '1',
    },
    global: { stubs: { teleport: true } },
  })
}

describe('TicketEditModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(ticketsApi.fetchProjectUsers as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 2, name: 'Bob' },
    ])
    ;(ticketsApi.updateTicket as ReturnType<typeof vi.fn>).mockResolvedValue({})
  })

  it('sets title and description maxlengths and exposes critical/urgent priorities', async () => {
    const wrapper = mountModal()
    await flushPromises()

    const title = wrapper.find('input[type="text"]')
    const description = wrapper.find('textarea')
    expect(title.attributes('maxlength')).toBe('200')
    expect(description.attributes('maxlength')).toBe('5000')

    const priorityOptions = wrapper.findAll('select')[0].findAll('option').map(o => o.text())
    expect(priorityOptions).toContain('Critical')
    expect(priorityOptions).toContain('Urgent')
    wrapper.unmount()
  })

  it('round-trips the tri-state bug-fix signal true/false/absent (fg-170)', async () => {
    for (const [ticketValue, expectedValue] of [
      [true, true],
      [false, false],
      [null, null],
      [undefined, null],
    ] as const) {
      ;(ticketsApi.fetchProjectUsers as ReturnType<typeof vi.fn>).mockResolvedValue([])
      const wrapper = mount(TicketEditModal, {
        props: {
          ticket: {
            id: 1,
            title: 'Existing title',
            description: 'Existing description',
            priority: 'high',
            isBugFix: ticketValue,
          },
          projectId: '1',
        },
        global: { stubs: { teleport: true } },
      })
      await flushPromises()
      const bugFixSelect = wrapper.findAll('select')[1]
      const expectedInitial = ticketValue === true ? 'true' : ticketValue === false ? 'false' : ''
      expect((bugFixSelect.element as HTMLSelectElement).value).toBe(expectedInitial)
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      expect(ticketsApi.updateTicket).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ isBugFix: expectedValue })
      )
      ;(ticketsApi.updateTicket as ReturnType<typeof vi.fn>).mockClear()
      wrapper.unmount()
    }
  })

  it('loads and sends explicit bug-fix true/false and clears to null', async () => {
    for (const value of [true, false]) {
      ;(ticketsApi.fetchProjectUsers as ReturnType<typeof vi.fn>).mockResolvedValue([])
      const wrapper = mount(TicketEditModal, {
        props: {
          ticket: { id: 1, title: 'T', description: 'D', priority: 'high', isBugFix: value },
          projectId: '1',
        },
        global: { stubs: { teleport: true } },
      })
      await flushPromises()
      const select = wrapper.findAll('select')[1]
      expect((select.element as HTMLSelectElement).value).toBe(String(value))
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      expect(ticketsApi.updateTicket).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ isBugFix: value })
      )
      ;(ticketsApi.updateTicket as ReturnType<typeof vi.fn>).mockClear()
      wrapper.unmount()
    }

    ;(ticketsApi.fetchProjectUsers as ReturnType<typeof vi.fn>).mockResolvedValue([])
    const wrapper = mount(TicketEditModal, {
      props: {
        ticket: { id: 1, title: 'T', description: 'D', priority: 'high', isBugFix: false },
        projectId: '1',
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.findAll('select')[1].setValue('')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(ticketsApi.updateTicket).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ isBugFix: null })
    )
    wrapper.unmount()
  })

  it('sends assigneeId null when Unassigned is selected', async () => {
    const wrapper = mountModal()
    await flushPromises()

    const assigneeSelect = wrapper.findAll('select')[2]
    expect(assigneeSelect.findAll('option')[0].attributes('value')).toBe('')
    await assigneeSelect.setValue('')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(ticketsApi.updateTicket).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ assigneeId: null })
    )
    wrapper.unmount()
  })
})
