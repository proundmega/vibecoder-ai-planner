import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchTicketCiBuilds: vi.fn(),
  fetchTicketReviewChecks: vi.fn(),
}))

vi.mock('@/api/ci', () => api)

import TicketCiPanel from '@/components/TicketCiPanel.vue'

enableAutoUnmount(afterEach)

const SHA_FAIL = '8f210e4c64bab88d6e61bf39b3e8b98b68eaab7b'
const SHA_FIX = '3f51a1775a04678c743410d179051714db4f2c02'

function build(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    projectId: '12',
    ticketId: '3',
    provider: 'jenkins',
    jobPath: 'planner-test',
    checkName: 'planner-test',
    headSha: SHA_FAIL,
    refName: null,
    queueId: 1,
    buildNumber: 1,
    buildUrl: 'http://jenkins.example/job/planner-test/1/',
    status: 'failure',
    errorCode: null,
    errorMessage: null,
    ...overrides,
  }
}

function buildList(overrides: Record<string, unknown> = {}) {
  return {
    configured: true,
    enabled: true,
    builds: [build()],
    limit: 10,
    offset: 0,
    ...overrides,
  }
}

function reviewChecks(overrides: Record<string, unknown> = {}) {
  return {
    ticketId: 3,
    reviewNumber: 26,
    provider: 'github',
    headSha: SHA_FIX,
    state: 'none',
    required: true,
    requiredChecks: ['planner-test'],
    checks: [{
      name: 'planner-test',
      state: 'success',
      status: 'success',
      missing: false,
      buildId: 'b2',
      buildNumber: 2,
      headSha: SHA_FIX,
      jobPath: 'planner-test',
    }],
    gate: { state: 'success', reason: null, missing: [] },
    ...overrides,
  }
}

function mountPanel(hasReview = true) {
  return mount(TicketCiPanel, {
    props: { ticketId: '3', hasReview },
  })
}

describe('TicketCiPanel (fg-149 ticket CI review/checks surface)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchTicketCiBuilds.mockResolvedValue(buildList({
      builds: [
        build(),
        build({
          id: 'b2',
          status: 'success',
          buildNumber: 2,
          headSha: SHA_FIX,
          buildUrl: 'http://jenkins.example/job/planner-test/2/',
        }),
      ],
    }))
    api.fetchTicketReviewChecks.mockResolvedValue(reviewChecks())
  })

  it('loads builds, review checks and the exact review head state', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(api.fetchTicketCiBuilds).toHaveBeenCalledWith('3', { limit: 10 })
    expect(api.fetchTicketReviewChecks).toHaveBeenCalledWith('3')
    const text = wrapper.text()
    expect(text).toContain('Jenkins CI')
    expect(text).toContain('Configured')
    expect(text).toContain('Enabled')
    expect(text).toContain('Checks passing')
    expect(text).toContain('planner-test')
    expect(text).toContain('Passing')
    expect(text).toContain('build #2')
    expect(text).toContain('success')
    expect(text).toContain('#2')
    expect(text).toContain(SHA_FIX.slice(0, 12))
    expect(text).toContain('Open build')
    const links = wrapper.findAll('.build-list a')
    expect(links).toHaveLength(2)
    expect(links[0].attributes('href')).toBe('http://jenkins.example/job/planner-test/1/')
  })

  it('reloads builds and review checks when refreshKey changes after a merge', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    expect(api.fetchTicketReviewChecks).toHaveBeenCalledTimes(1)
    expect(api.fetchTicketCiBuilds).toHaveBeenCalledTimes(1)

    await wrapper.setProps({ refreshKey: 1 })
    await flushPromises()

    expect(api.fetchTicketReviewChecks).toHaveBeenCalledTimes(2)
    expect(api.fetchTicketCiBuilds).toHaveBeenCalledTimes(2)
  })

  it('shows failing checks, the gate reason and missing required checks', async () => {
    api.fetchTicketReviewChecks.mockResolvedValue(reviewChecks({
      checks: [{
        name: 'planner-test',
        state: 'failure',
        status: 'missing',
        missing: true,
        buildId: null,
        buildNumber: null,
      }],
      gate: {
        state: 'failure',
        reason: 'required_check_missing',
        missing: ['planner-test'],
      },
    }))

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('Checks failing')
    expect(wrapper.text()).toContain('required_check_missing')
    expect(wrapper.text()).toContain('Missing: planner-test')
    expect(wrapper.text()).toContain('Failing')
    expect(wrapper.text()).toContain('missing')
  })

  it('does not call review checks when no review request is linked', async () => {
    api.fetchTicketCiBuilds.mockResolvedValue(buildList({ builds: [] }))

    const wrapper = mountPanel(false)
    await flushPromises()

    expect(api.fetchTicketReviewChecks).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('No review request linked yet.')
    expect(wrapper.text()).toContain('No CI builds yet.')
  })

  it('renders unconfigured state and surfaces load errors', async () => {
    api.fetchTicketCiBuilds.mockResolvedValueOnce(buildList({
      configured: false,
      enabled: false,
      builds: [],
    }))
    const wrapper = mountPanel(false)
    await flushPromises()
    expect(wrapper.text()).toContain('Not configured')
    expect(wrapper.text()).toContain('Jenkins CI is not configured for this project.')

    api.fetchTicketCiBuilds.mockRejectedValueOnce(new Error('CI unavailable'))
    const refresh = wrapper.findAll('button').find(button => button.text().includes('Refresh'))!
    await refresh.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('CI unavailable')
  })

  it('surfaces review checks errors without hiding the builds', async () => {
    api.fetchTicketReviewChecks.mockRejectedValueOnce(new Error('checks unavailable'))
    const wrapper = mountPanel(true)
    await flushPromises()

    expect(wrapper.text()).not.toContain('CI unavailable')
    expect(wrapper.text()).toContain('checks unavailable')
    expect(wrapper.text()).toContain('Recent builds')
    expect(wrapper.text()).toContain('planner-test')
  })

  it('refresh reloads builds and review checks', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    api.fetchTicketReviewChecks.mockResolvedValueOnce(reviewChecks({
      gate: { state: 'pending', reason: 'check_pending', missing: [] },
      checks: [{ name: 'planner-test', state: 'pending' }],
    }))
    const refresh = wrapper.findAll('button').find(button => button.text().includes('Refresh'))!
    await refresh.trigger('click')
    await flushPromises()

    expect(api.fetchTicketCiBuilds).toHaveBeenCalledTimes(2)
    expect(api.fetchTicketReviewChecks).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Checks pending')
    expect(wrapper.text()).toContain('Pending')
  })
})
