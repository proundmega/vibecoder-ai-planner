import { mount, flushPromises } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import PhaseDone from '@/views/phases/PhaseDone.vue'
import PhaseDeployed from '@/views/phases/PhaseDeployed.vue'
import PhaseHumanApproval from '@/views/phases/PhaseHumanApproval.vue'
import PhasePlanApproved from '@/views/phases/PhasePlanApproved.vue'
import { fetchTicketReviewDiff } from '@/api/git'

vi.mock('@/api/git', () => ({
  fetchTicketReviewDiff: vi.fn(),
}))

function mountPhase(component, phaseData = {}) {
  return mount(component, {
    props: {
      phaseData,
      ticketId: 't1',
      projectId: 'p1',
    },
  })
}

describe('PhaseDone', () => {
  it('records manual deployment instead of showing a disabled pipeline stub', async () => {
    const created = '2026-01-02T03:04:05Z'
    const wrapper = mountPhase(PhaseDone, {
      currentPhase: 'done',
      allowedTransitions: ['deployed', 'in_progress'],
      history: [{ to_phase: 'done', actor_type: 'human', created_at: created }],
    })

    expect(wrapper.text()).not.toContain('bp-37')
    expect(wrapper.text()).not.toContain('Deploy to Staging')
    expect(wrapper.text()).toContain(new Date(created).toLocaleString())
    expect(wrapper.find('button.btn-primary').text()).toBe('Mark as Deployed')

    await wrapper.find('button.btn-primary').trigger('click')
    expect(wrapper.emitted('transition')).toEqual([['deployed']])
  })

  it('does not offer Mark as Deployed when the transition is unavailable', () => {
    const wrapper = mountPhase(PhaseDone, {
      currentPhase: 'done',
      allowedTransitions: ['in_progress'],
      history: [],
    })

    expect(wrapper.find('button.btn-primary').exists()).toBe(false)
  })
})

describe('PhaseDeployed', () => {
  it('shows the recorded phase transition without stub or rollback placeholders', () => {
    const created = '2026-02-03T04:05:06Z'
    const wrapper = mountPhase(PhaseDeployed, {
      currentPhase: 'deployed',
      allowedTransitions: ['done'],
      history: [
        { to_phase: 'done', actor_type: 'human', created_at: '2026-02-01T00:00:00Z' },
        { to_phase: 'deployed', actor_type: 'human', created_at: created },
      ],
    })

    expect(wrapper.text()).not.toContain('stub')
    expect(wrapper.text()).not.toContain('bp-37')
    expect(wrapper.find('.btn-rollback').exists()).toBe(false)
    expect(wrapper.text()).toContain(new Date(created).toLocaleString())
    expect(wrapper.text()).toContain('human')
    expect(wrapper.text()).toContain('external deployment pipeline')
  })
})

describe('PhaseHumanApproval', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchTicketReviewDiff.mockResolvedValue([])
  })

  it('rejects a human_approval ticket back to review using the backend-allowed transition', async () => {
    const wrapper = mountPhase(PhaseHumanApproval, {
      allowedTransitions: ['done', 'review'],
    })
    await flushPromises()

    const reject = wrapper.findAll('button').find(button => button.text() === 'Reject')
    expect(reject).toBeTruthy()
    expect(wrapper.find('#rejectReason').exists()).toBe(true)

    await wrapper.find('#rejectReason').setValue('The plan still needs changes')
    await reject.trigger('click')

    expect(wrapper.emitted('transition')).toEqual([
      ['review', { reason: 'The plan still needs changes' }],
    ])
  })

  it('requires a rejection reason and hides reject when review is not allowed', async () => {
    const wrapper = mountPhase(PhaseHumanApproval, {
      allowedTransitions: ['done', 'review'],
    })
    await flushPromises()

    const reject = wrapper.findAll('button').find(button => button.text() === 'Reject')
    await reject.trigger('click')

    expect(wrapper.emitted('transition')).toBeUndefined()
    expect(wrapper.find('.error-banner').text()).toContain('Please provide a reason for rejection')

    const withoutReject = mountPhase(PhaseHumanApproval, { allowedTransitions: ['done'] })
    expect(withoutReject.find('#rejectReason').exists()).toBe(false)
    expect(withoutReject.findAll('button').some(button => button.text() === 'Reject')).toBe(false)
  })

  it('approves human_approval into done', async () => {
    const wrapper = mountPhase(PhaseHumanApproval, {
      allowedTransitions: ['done', 'review'],
    })
    await flushPromises()

    const approve = wrapper.findAll('button').find(button => button.text().includes('Approve'))
    await approve.trigger('click')

    expect(wrapper.emitted('transition')).toEqual([['done']])
  })

  it('loads the live review diff and reports the real file count', async () => {
    fetchTicketReviewDiff.mockResolvedValue([
      { filename: 'src/widget.js', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' },
    ])

    const wrapper = mountPhase(PhaseHumanApproval, { allowedTransitions: ['done', 'review'] })
    await flushPromises()

    expect(fetchTicketReviewDiff).toHaveBeenCalledWith('t1')
    expect(wrapper.text()).not.toContain('bp-34/35')
    const filesRow = wrapper.findAll('.summary-row')[1].text()
    expect(filesRow).toContain('1')
    expect(wrapper.find('.file-name').text()).toBe('src/widget.js')
  })

  it('reports diff errors with a retry action', async () => {
    fetchTicketReviewDiff.mockRejectedValueOnce(new Error('No PR linked'))
    fetchTicketReviewDiff.mockResolvedValueOnce([])

    const wrapper = mountPhase(PhaseHumanApproval, { allowedTransitions: ['done'] })
    await flushPromises()

    expect(wrapper.text()).toContain('Diff unavailable: No PR linked')
    await wrapper.find('.btn-retry').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('No files to review yet')
  })
})

describe('PhasePlanApproved', () => {
  it('shows the template from the plan_approved phase metadata', () => {
    const wrapper = mountPhase(PhasePlanApproved, {
      currentPhase: 'plan_approved',
      allowedTransitions: ['assigned', 'planning'],
      history: [
        {
          to_phase: 'plan_approved',
          actor_type: 'human',
          created_at: '2026-01-01T00:00:00Z',
          metadata: { template: 'simple' },
        },
      ],
    })

    expect(wrapper.text()).toContain('Template: simple')
    expect(wrapper.text()).not.toContain('Template: plan_approved')
  })
})
