import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchTraceability: vi.fn(),
  fetchTraceabilityEvents: vi.fn(),
}))

vi.mock('@/api/traceability', () => api)

import TraceabilityPanel from '@/components/TraceabilityPanel.vue'

enableAutoUnmount(afterEach)

function report(overrides = {}) {
  return {
    ticketId: '42',
    evidenceSha: 'a'.repeat(40),
    computedAt: '2026-12-10T00:00:00Z',
    counts: { verified: 1, partial: 1, missing: 1, waived: 0 },
    requirements: [
      {
        id: 'FR1',
        status: 'verified',
        codeRefs: ['backend/src/a.js'],
        testRefs: ['backend/src/__tests__/a.test.js::FR1'],
        verificationRefs: [{ ref: 'npm test -- a (exit 0)', sha: 'a'.repeat(40), passed: true }],
      },
      {
        id: 'FR2',
        status: 'partial',
        codeRefs: ['backend/src/b.js'],
        testRefs: [],
        verificationRefs: [],
      },
      {
        id: 'NFR1',
        status: 'missing',
        codeRefs: [],
        testRefs: [],
        verificationRefs: [],
      },
    ],
    ...overrides,
  }
}

function event(overrides = {}) {
  return {
    id: 'e1',
    action: 'computed',
    runId: 'run-7',
    evidenceSha: 'a'.repeat(40),
    actorType: 'agent',
    actorUserId: null,
    actorAgentId: 3,
    detail: {},
    createdAt: '2026-12-10T00:00:00Z',
    ...overrides,
  }
}

function mountPanel() {
  return mount(TraceabilityPanel, { props: { ticketId: '42' } })
}

describe('TraceabilityPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchTraceability.mockResolvedValue(report())
    api.fetchTraceabilityEvents.mockResolvedValue([event()])
  })

  it('FR10 renders counts, requirement rows and events with ticket/run correlation', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(api.fetchTraceability).toHaveBeenCalledWith('42')
    expect(api.fetchTraceabilityEvents).toHaveBeenCalledWith('42')
    expect(wrapper.text()).toContain('verified: 1')
    expect(wrapper.text()).toContain('partial: 1')
    expect(wrapper.text()).toContain('missing: 1')
    expect(wrapper.text()).toContain('waived: 0')
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)
    expect(wrapper.text()).toContain('FR1')
    expect(wrapper.text()).toContain('backend/src/a.js')
    expect(wrapper.text()).toContain('npm test -- a (exit 0)')
    expect(wrapper.text()).toContain('NFR1')
    expect(wrapper.find('.events').text()).toContain('run-7')
    expect(wrapper.find('.events').text()).toContain('computed')
    expect(wrapper.find('.events').text()).toContain('agent')
  })

  it('FR10 shows an empty state until a snapshot exists', async () => {
    api.fetchTraceability.mockResolvedValue(report({
      evidenceSha: null,
      counts: { verified: 0, partial: 0, missing: 0, waived: 0 },
      requirements: [],
    }))

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('No traceability snapshot has been computed')
    expect(wrapper.find('table').exists()).toBe(false)
  })

  it('FR10 keeps the report when only the event read fails', async () => {
    api.fetchTraceabilityEvents.mockRejectedValue(new Error('events unavailable'))

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('verified: 1')
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)
    expect(wrapper.find('.events').exists()).toBe(false)
  })

  it('FR10 shows the API error instead of a stale report', async () => {
    api.fetchTraceability.mockRejectedValue(new Error('trace unavailable'))

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('trace unavailable')
    expect(wrapper.find('table').exists()).toBe(false)
  })

  it('FR10 ignores a slow response for a previous ticket', async () => {
    const deferred = new Map()
    api.fetchTraceability.mockImplementation(ticketId => new Promise(resolve => {
      deferred.set(ticketId, resolve)
    }))
    api.fetchTraceabilityEvents.mockResolvedValue([])

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.setProps({ ticketId: '99' })
    await flushPromises()

    expect(deferred.has('99')).toBe(true)
    deferred.get('99')(report({
      ticketId: '99',
      counts: { verified: 3, partial: 0, missing: 0, waived: 0 },
      requirements: [],
    }))
    await flushPromises()
    deferred.get('42')(report({
      ticketId: '42',
      counts: { verified: 9, partial: 0, missing: 0, waived: 0 },
      requirements: [],
    }))
    await flushPromises()

    expect(wrapper.text()).toContain('verified: 3')
    expect(wrapper.text()).not.toContain('verified: 9')
  })

  it('FR10 refreshes on demand', async () => {
    api.fetchTraceability
      .mockResolvedValueOnce(report())
      .mockResolvedValueOnce(report({
        counts: { verified: 3, partial: 0, missing: 0, waived: 0 },
        requirements: [],
      }))

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.find('.refresh').trigger('click')
    await flushPromises()

    expect(api.fetchTraceability).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('verified: 3')
  })
})
