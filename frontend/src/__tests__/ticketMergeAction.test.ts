import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  mergeTicketReview: vi.fn(),
  fetchReviewMergeability: vi.fn(),
}))

vi.mock('@/api/git', () => api)

import TicketMergeAction from '@/components/TicketMergeAction.vue'

enableAutoUnmount(afterEach)

const SHA = 'a'.repeat(40)

function mountAction(overrides: Record<string, unknown> = {}) {
  return mount(TicketMergeAction, {
    props: {
      ticketId: '7',
      status: 'review',
      phase: 'human_approval',
      reviewedSha: SHA,
      canMerge: true,
      ...overrides,
    },
  })
}

describe('TicketMergeAction (fg-150 ticket human Merge action)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchReviewMergeability.mockResolvedValue({
      state: 'clean',
      reviewGate: {
        mode: 'enforce',
        state: 'approved',
        approved: true,
        reason: null,
        reviewer: { kind: 'agent', model: 'review-model' },
      },
    })
  })

  it('FR3 is hidden unless the ticket is approved, has a reviewed head and the user may merge', () => {
    expect(mountAction().exists()).toBe(true)
    expect(mountAction({ status: 'in_progress' }).find('.ticket-merge-action').exists()).toBe(false)
    expect(mountAction({ phase: 'implementation' }).find('.ticket-merge-action').exists()).toBe(false)
    expect(mountAction({ reviewedSha: null }).find('.ticket-merge-action').exists()).toBe(false)
    expect(mountAction({ canMerge: false }).find('.ticket-merge-action').exists()).toBe(false)
  })

  it('FR3 confirms and calls the backend merge route with the exact approved head SHA', async () => {
    api.mergeTicketReview.mockResolvedValue({
      merged: true,
      method: 'squash',
      mergeCommitSha: 'c'.repeat(40),
      reviewNumber: 8,
    })
    const wrapper = mountAction()
    await flushPromises()

    expect(api.fetchReviewMergeability).toHaveBeenCalledWith('7')
    expect(wrapper.text()).toContain('Review approved by agent (review-model)')
    expect(wrapper.text()).toContain('Approved head')
    expect(wrapper.text()).toContain(SHA.slice(0, 12))
    await wrapper.find('button.btn-primary').trigger('click')
    expect(wrapper.text()).toContain('Confirm merge')
    expect(api.mergeTicketReview).not.toHaveBeenCalled()

    const confirm = wrapper.findAll('button').find(b => b.text().includes('Confirm merge'))
    await confirm!.trigger('click')
    await flushPromises()

    expect(api.mergeTicketReview).toHaveBeenCalledWith('7', SHA)
    expect(wrapper.text()).toContain(`Merged (${'c'.repeat(12)})`)
    expect(wrapper.emitted('merged')).toHaveLength(1)
  })

  it('FR3 shows queued and already-merged results', async () => {
    api.mergeTicketReview.mockResolvedValueOnce({ queued: true })
    const queued = mountAction()
    await queued.find('button.btn-primary').trigger('click')
    await queued.findAll('button').find(b => b.text().includes('Confirm merge'))!.trigger('click')
    await flushPromises()
    expect(queued.text()).toContain('Merge queued.')
    expect(queued.emitted('merged')).toHaveLength(1)

    api.mergeTicketReview.mockResolvedValueOnce({
      merged: true,
      alreadyMerged: true,
      mergeCommitSha: 'd'.repeat(40),
    })
    const already = mountAction()
    await already.find('button.btn-primary').trigger('click')
    await already.findAll('button').find(b => b.text().includes('Confirm merge'))!.trigger('click')
    await flushPromises()
    expect(already.text()).toContain('already merged')
    expect(already.text()).toContain('d'.repeat(12))
  })

  it('FR3 surfaces a blocked merge reason and does not emit merged', async () => {
    api.mergeTicketReview.mockRejectedValue(Object.assign(new Error('Required checks failed'), {
      status: 409,
      code: 'MERGE_BLOCKED',
      details: { reason: 'check_failed', state: 'failure' },
    }))
    const wrapper = mountAction()

    await wrapper.find('button.btn-primary').trigger('click')
    await wrapper.findAll('button').find(b => b.text().includes('Confirm merge'))!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.error').text()).toContain('Required checks failed')
    expect(wrapper.find('.error').text()).toContain('check_failed')
    expect(wrapper.emitted('merged')).toBeUndefined()
    expect(wrapper.text()).not.toContain('token')
  })

  it('FR4 shows the persistent external merge note for an external result', async () => {
    api.mergeTicketReview.mockResolvedValue({
      merged: true,
      alreadyMerged: true,
      externalMerge: true,
      mergeCommitSha: 'c'.repeat(40),
    })
    const wrapper = mountAction()
    await flushPromises()

    await wrapper.find('button.btn-primary').trigger('click')
    await wrapper.findAll('button').find(b => b.text().includes('Confirm merge'))!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('This was merged externally.')
    expect(wrapper.emitted('merged')).toHaveLength(1)
    expect(wrapper.emitted('merged')![0][0]).toMatchObject({
      alreadyMerged: true,
      externalMerge: true,
    })
  })

  it('FR4 displays a blocked review gate reason from mergeability', async () => {
    api.fetchReviewMergeability.mockResolvedValue({
      state: 'clean',
      reviewGate: {
        mode: 'enforce',
        state: 'blocked',
        approved: false,
        reason: 'review_required',
      },
    })
    const wrapper = mountAction()
    await flushPromises()

    expect(wrapper.text()).toContain('Review gate blocked — review_required')
  })
})
