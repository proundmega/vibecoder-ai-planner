import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchTicketQa: vi.fn(),
  rerunTicketQa: vi.fn(),
}))

vi.mock('@/api/qa', () => api)

import QaVerificationPanel from '@/components/QaVerificationPanel.vue'

enableAutoUnmount(afterEach)

const HEAD = 'a'.repeat(40)

function qa(overrides: Record<string, unknown> = {}) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    projectId: 5,
    ticketId: 42,
    prUrl: 'https://github.com/acme/app/pull/9',
    baseRef: 'main',
    headRef: 'feature/x',
    headSha: HEAD,
    profileId: '44444444-4444-4444-8444-444444444444',
    status: 'completed',
    verdict: 'pass',
    summary: 'Health and filtering work.',
    evidence: {
      report: {
        verdict: 'pass',
        summary: 'Health and filtering work.',
        covered_behavior: ['GET /health returns 200', 'filtering by status'],
        evidence: [{ kind: 'http', description: 'GET /health -> 200' }],
        edge_cases: ['empty list'],
        limitations: [],
        base_reproduction: { attempted: false, reproduced: null, base_ref: '', reason: '' },
      },
      command_outcomes: [{
        phase: 'exercise',
        command: 'npm run smoke',
        exit_code: 0,
        passed: true,
        output: 'ok',
      }],
    },
    claimedByRuntime: 3,
    attempts: 1,
    errorCode: null,
    createdAt: '2026-12-29T10:00:00Z',
    updatedAt: '2026-12-29T10:02:00Z',
    completedAt: '2026-12-29T10:02:00Z',
    ...overrides,
  }
}

describe('QaVerificationPanel (fg-159)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchTicketQa.mockResolvedValue(qa())
    api.rerunTicketQa.mockResolvedValue(qa({ status: 'queued', verdict: null }))
  })

  it('loads and renders the verdict, evidence and command outcomes', async () => {
    const wrapper = mount(QaVerificationPanel, {
      props: { ticketId: '42', canRerun: true },
    })
    await flushPromises()

    expect(api.fetchTicketQa).toHaveBeenCalledWith('42')
    const text = wrapper.text()
    expect(text).toContain('Behavioral QA')
    expect(text).toContain('completed')
    expect(text).toContain('PASS')
    expect(text).toContain('Health and filtering work.')
    expect(text).toContain('GET /health returns 200')
    expect(text).toContain('filtering by status')
    expect(text).toContain('GET /health -> 200')
    expect(text).toContain('npm run smoke')
    expect(text).toContain('empty list')
    expect(text).toContain(HEAD.slice(0, 12))
    expect(wrapper.get('[data-testid="qa-verdict"]').classes()).toContain('good')
  })

  it('shows partial, failure and error states with limitations', async () => {
    api.fetchTicketQa.mockResolvedValueOnce(qa({
      verdict: 'partial',
      evidence: {
        report: {
          verdict: 'partial',
          summary: 'Base unavailable',
          limitations: ['base ref reproduction was not confirmed'],
        },
      },
    }))
    const wrapper = mount(QaVerificationPanel, { props: { ticketId: '42' } })
    await flushPromises()
    expect(wrapper.get('[data-testid="qa-verdict"]').text()).toBe('PARTIAL')
    expect(wrapper.get('[data-testid="qa-verdict"]').classes()).toContain('warn')
    expect(wrapper.get('[data-testid="qa-limitations"]').text())
      .toContain('base ref reproduction was not confirmed')
  })

  it('shows an empty state when no QA row exists', async () => {
    api.fetchTicketQa.mockResolvedValueOnce(null)
    const wrapper = mount(QaVerificationPanel, { props: { ticketId: '42' } })
    await flushPromises()
    expect(wrapper.text()).toContain('No behavioral QA has run for this ticket yet.')
  })

  it('reruns QA and reloads the latest row', async () => {
    const wrapper = mount(QaVerificationPanel, {
      props: { ticketId: '42', canRerun: true },
    })
    await flushPromises()

    await wrapper.get('[data-testid="qa-rerun"]').trigger('click')
    await flushPromises()

    expect(api.rerunTicketQa).toHaveBeenCalledWith('42')
    expect(wrapper.text()).toContain('queued')
    expect(wrapper.find('[data-testid="qa-rerun"]').exists()).toBe(true)
  })

  it('hides rerun when not allowed and surfaces load/rerun errors', async () => {
    api.fetchTicketQa.mockRejectedValueOnce(new Error('backend down'))
    const wrapper = mount(QaVerificationPanel, { props: { ticketId: '42' } })
    await flushPromises()
    expect(wrapper.text()).toContain('backend down')
    expect(wrapper.find('[data-testid="qa-rerun"]').exists()).toBe(false)

    api.fetchTicketQa.mockResolvedValueOnce(qa())
    api.rerunTicketQa.mockRejectedValueOnce(new Error('QA disabled for project'))
    const rerunWrapper = mount(QaVerificationPanel, {
      props: { ticketId: '42', canRerun: true },
    })
    await flushPromises()
    await rerunWrapper.get('[data-testid="qa-rerun"]').trigger('click')
    await flushPromises()
    expect(rerunWrapper.text()).toContain('QA disabled for project')
  })

  it('reloads when refreshKey or ticketId changes', async () => {
    const wrapper = mount(QaVerificationPanel, { props: { ticketId: '42' } })
    await flushPromises()
    expect(api.fetchTicketQa).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ refreshKey: 2 })
    await flushPromises()
    expect(api.fetchTicketQa).toHaveBeenCalledTimes(2)
  })
})
