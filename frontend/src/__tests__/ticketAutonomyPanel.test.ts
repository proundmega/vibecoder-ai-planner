import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchTicketAutonomy: vi.fn(),
  decideTicketAutonomy: vi.fn(),
  vetoTicketAutonomy: vi.fn(),
}))

vi.mock('@/api/autonomy', () => api)

import TicketAutonomyPanel from '@/components/TicketAutonomyPanel.vue'

enableAutoUnmount(afterEach)

function autonomy(overrides: Record<string, unknown> = {}) {
  return {
    specRevision: 'a'.repeat(64),
    review: {
      id: 'r1',
      spec_revision: 'a'.repeat(64),
      round: 0,
      verdict: 'approve',
      findings: [],
      reviewer_agent: 'reviewer',
    },
    assessment: {
      id: 's1',
      spec_revision: 'a'.repeat(64),
      effort: 12,
      risk: 8,
      confidence: 0.9,
      band: 'low',
      missing_info: [],
      rationale: 'Small bounded change',
    },
    policy: {
      projectId: 1,
      mode: 'shadow',
      killSwitch: false,
      additionalDenyPaths: [],
    },
    decisions: [{
      id: 'd1',
      mode: 'shadow',
      decision: 'would_merge',
      reasons: [],
    }],
    ...overrides,
  }
}

function mountPanel(canVeto = false, canEvaluate = false) {
  return mount(TicketAutonomyPanel, {
    props: { ticketId: '42', canVeto, canEvaluate },
  })
}

describe('TicketAutonomyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchTicketAutonomy.mockResolvedValue(autonomy())
    api.decideTicketAutonomy.mockResolvedValue({ decision: 'would_merge' })
    api.vetoTicketAutonomy.mockResolvedValue({ id: 'v1', decision: 'vetoed' })
  })

  it('renders the spec review, assessment and latest decision', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(api.fetchTicketAutonomy).toHaveBeenCalledWith('42')
    expect(wrapper.text()).toContain('Shadow')
    expect(wrapper.text()).toContain('approve')
    expect(wrapper.text()).toContain('Effort')
    expect(wrapper.text()).toContain('12')
    expect(wrapper.text()).toContain('Would merge')
  })

  it('records a veto and reloads the state', async () => {
    const wrapper = mountPanel(true)
    await flushPromises()
    await wrapper.find('input').setValue('review it myself')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(api.vetoTicketAutonomy).toHaveBeenCalledWith('42', 'review it myself')
    expect(api.fetchTicketAutonomy).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Autonomy vetoed')
  })

  it('evaluates a shadow decision and reports the returned decision', async () => {
    const wrapper = mountPanel(false, true)
    await flushPromises()
    const button = wrapper.findAll('button').find(b => b.text().includes('Evaluate'))
    await button!.trigger('click')
    await flushPromises()

    expect(api.decideTicketAutonomy).toHaveBeenCalledWith('42')
    expect(wrapper.text()).toContain('Decision recorded: Would merge')
  })

  it('shows the effective kill switch', async () => {
    api.fetchTicketAutonomy.mockResolvedValueOnce(autonomy({
      killSwitch: { active: true, env: true, global: false, project: false },
    }))
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('Kill switch on')
  })

  it('hides the evaluate action without TICKET_STATUS_CHANGE', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.text()).not.toContain('Evaluate autonomy decision')
  })

  it('shows a load error instead of stale data', async () => {
    api.fetchTicketAutonomy.mockRejectedValueOnce(new Error('policy unavailable'))
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('policy unavailable')
  })

  it('rejects a malformed autonomy response', async () => {
    api.fetchTicketAutonomy.mockResolvedValueOnce([])
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('Unexpected autonomy response')
  })

  it('shows the merger actor, queue link and merged outcome', async () => {
    api.fetchTicketAutonomy.mockResolvedValueOnce(autonomy({
      decisions: [{
        id: 'd2',
        mode: 'auto_merge_low_risk',
        decision: 'merged',
        reasons: [],
        actor_type: 'agent',
        actor_id: '9',
        reviewed_sha: 'a'.repeat(40),
        merge_queue_id: '11111111-1111-4111-8111-111111111111',
        merge_commit_sha: 'c'.repeat(40),
      }],
    }))
    const wrapper = mountPanel()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('Merged cccccccccccc')
    expect(text).toContain('agent #9')
    expect(text).toContain('Reviewed SHA')
    expect(text).toContain('aaaaaaaaaaaa')
    expect(text).toContain('Queue')
    expect(text).toContain('11111111-111')
    expect(text).toContain('Merge commit')
    expect(text).toContain('cccccccccccc')
  })

  it('shows the revert incident for a rolled-back merge', async () => {
    api.fetchTicketAutonomy.mockResolvedValueOnce(autonomy({
      decisions: [{
        id: 'd3',
        mode: 'auto_merge_low_risk',
        decision: 'merged',
        reasons: [],
        actor_type: 'agent',
        actor_id: '9',
        merge_commit_sha: 'c'.repeat(40),
        revert_incident_id: '22222222-2222-4222-8222-222222222222',
      }],
    }))
    const wrapper = mountPanel()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('Reverted (incident 22222222-222)')
    expect(text).toContain('Revert incident')
    expect(text).toContain('22222222-222')
  })

  it('renders an allow decision and reports it after evaluation', async () => {
    api.fetchTicketAutonomy.mockResolvedValueOnce(autonomy({
      decisions: [{
        id: 'd4',
        mode: 'auto_merge_low_risk',
        decision: 'allow',
        reasons: [],
      }],
    }))
    api.decideTicketAutonomy.mockResolvedValueOnce({ decision: 'allow' })
    const wrapper = mountPanel(false, true)
    await flushPromises()

    expect(wrapper.text()).toContain('Merge allowed')
    const button = wrapper.findAll('button').find(b => b.text().includes('Evaluate'))
    await button!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Decision recorded: Merge allowed')
  })
})
