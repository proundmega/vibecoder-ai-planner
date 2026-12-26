import { mount } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import PhaseBlocked from '@/views/phases/PhaseBlocked.vue'
import TicketQuestionCard from '@/components/TicketQuestionCard.vue'

vi.mock('@/components/TicketQuestionCard.vue', () => ({
  default: {
    name: 'TicketQuestionCard',
    props: ['ticketId'],
    emits: ['answered'],
    template: '<div class="ticket-question-stub">{{ ticketId }}</div>',
  },
}))

describe('PhaseBlocked', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the real harness question card for the ticket', () => {
    const wrapper = mount(PhaseBlocked, {
      props: {
        phaseData: { allowedTransitions: ['in_progress'] },
        ticketId: '42',
        projectId: 'proj-1',
      },
    })

    const card = wrapper.findComponent(TicketQuestionCard)
    expect(card.exists()).toBe(true)
    expect(card.props('ticketId')).toBe('42')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('shows confirmation after the question is answered', async () => {
    const wrapper = mount(PhaseBlocked, {
      props: {
        phaseData: { allowedTransitions: ['in_progress'] },
        ticketId: '42',
        projectId: 'proj-1',
      },
    })

    wrapper.findComponent(TicketQuestionCard).vm.$emit('answered')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('Your answer was sent')
  })

  it('marks the ticket unblocked', async () => {
    const wrapper = mount(PhaseBlocked, {
      props: {
        phaseData: { allowedTransitions: ['in_progress'] },
        ticketId: '42',
        projectId: 'proj-1',
      },
    })

    await wrapper.find('.btn-unblock').trigger('click')

    expect(wrapper.emitted('transition')).toEqual([['in_progress']])
  })

  it('hides the unblock action when the transition is not allowed', () => {
    const wrapper = mount(PhaseBlocked, {
      props: {
        phaseData: { allowedTransitions: [] },
        ticketId: '42',
        projectId: 'proj-1',
      },
    })

    expect(wrapper.find('.btn-unblock').exists()).toBe(false)
  })
})
