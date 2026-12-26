import { mount, flushPromises } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import PhaseInProgress from '@/views/phases/PhaseInProgress.vue'
import { fetchTicketMessages } from '@/api/tickets'

vi.mock('@/api/tickets', () => ({
  fetchTicketMessages: vi.fn(),
}))

describe('PhaseInProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchTicketMessages.mockResolvedValue([])
  })

  it('loads real ticket activity from the messages API', async () => {
    fetchTicketMessages.mockResolvedValue([
      {
        id: 'm1',
        userId: '7',
        userName: 'Agent',
        messageType: 'status',
        content: 'Opened pull request #12',
        createdAt: '2026-01-02T10:30:00Z',
      },
    ])

    const wrapper = mount(PhaseInProgress, {
      props: {
        phaseData: { allowedTransitions: ['review', 'blocked'] },
        ticketId: '1',
        projectId: 'proj-1',
      },
    })
    await flushPromises()

    expect(fetchTicketMessages).toHaveBeenCalledWith('1')
    expect(wrapper.text()).toContain('Opened pull request #12')
    expect(wrapper.text()).toContain('Agent')
    expect(wrapper.text()).not.toContain('Cloning repository')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('shows an empty state when no activity is recorded', async () => {
    const wrapper = mount(PhaseInProgress, {
      props: {
        phaseData: { allowedTransitions: ['review'] },
        ticketId: '1',
        projectId: 'proj-1',
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('No ticket activity has been recorded yet.')
    expect(wrapper.text()).not.toContain('Agent started working on this ticket')
  })

  it('marks the ticket blocked with an optional reason', async () => {
    const wrapper = mount(PhaseInProgress, {
      props: {
        phaseData: { allowedTransitions: ['review', 'blocked'] },
        ticketId: '1',
        projectId: 'proj-1',
      },
    })
    await flushPromises()

    await wrapper.find('#block-reason').setValue('Waiting for an API key')
    const block = wrapper.findAll('button').find(button => button.text() === 'Mark Blocked')
    await block.trigger('click')

    expect(wrapper.emitted('transition')).toEqual([['blocked', { reason: 'Waiting for an API key' }]])
  })

  it('requests review when the transition is available', async () => {
    const wrapper = mount(PhaseInProgress, {
      props: {
        phaseData: { allowedTransitions: ['review', 'blocked'] },
        ticketId: '1',
        projectId: 'proj-1',
      },
    })
    await flushPromises()

    const requestReview = wrapper.findAll('button').find(button => button.text() === 'Request Review')
    await requestReview.trigger('click')

    expect(wrapper.emitted('transition')).toEqual([['review']])
  })

  it('hides the block action when blocked is not an allowed transition', async () => {
    const wrapper = mount(PhaseInProgress, {
      props: {
        phaseData: { allowedTransitions: ['review'] },
        ticketId: '1',
        projectId: 'proj-1',
      },
    })
    await flushPromises()

    expect(wrapper.find('#block-reason').exists()).toBe(false)
    expect(wrapper.findAll('button').some(button => button.text() === 'Mark Blocked')).toBe(false)
  })
})
