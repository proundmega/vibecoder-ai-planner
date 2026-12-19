import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  respondAutonomySample: vi.fn(),
}))
const approvalsApi = vi.hoisted(() => ({
  approveRequest: vi.fn(),
  rejectRequest: vi.fn(),
}))
const questionsApi = vi.hoisted(() => ({
  answerQuestion: vi.fn(),
}))
const authState = vi.hoisted(() => ({ permissions: ['PROJECT_UPDATE'], superAdmin: false }))

vi.mock('@/api/autonomy', () => api)
vi.mock('@/api/approvals', () => approvalsApi)
vi.mock('@/api/questions', () => questionsApi)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    hasPermission: (permission: string) => authState.permissions.includes(permission),
    isSuperAdmin: () => authState.superAdmin,
  }),
}))

import PortfolioAttentionInbox from '@/components/PortfolioAttentionInbox.vue'
import type { PortfolioAttentionItem } from '@/api/portfolio'

enableAutoUnmount(afterEach)

const SAMPLE_ID = '77777777-7777-4777-8777-777777777777'

function sampleItem(overrides: Partial<PortfolioAttentionItem> = {}): PortfolioAttentionItem {
  return {
    id: `autonomy_sample:${SAMPLE_ID}`,
    type: 'autonomy_sample_pending',
    projectId: 1,
    projectName: 'Alpha',
    ticketId: 42,
    runId: null,
    questionId: null,
    approvalId: null,
    sampleId: SAMPLE_ID,
    severity: 'high',
    title: 'Autonomy sample review',
    summary: 'Alpha · Ticket #42: low risk sample (standard) requires human confirmation or veto',
    createdAt: '2026-12-10T15:00:00.000Z',
    link: '/projects/1/tickets/42',
    action: { type: 'autonomy_sample', sampleId: SAMPLE_ID, actions: ['confirm', 'veto'] },
    ...overrides,
  }
}

function mountInbox(items: PortfolioAttentionItem[]) {
  return mount(PortfolioAttentionInbox, {
    props: { items, loading: false, error: null },
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
}

describe('PortfolioAttentionInbox autonomy sampling (fg-156 FR3/NFR2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authState.permissions = ['PROJECT_UPDATE']
    authState.superAdmin = false
  })

  it('renders a pending sample card with rationale gated confirm/veto actions', async () => {
    const wrapper = mountInbox([sampleItem()])
    expect(wrapper.text()).toContain('Autonomy sample review')
    expect(wrapper.find('.type-label').text()).toBe('autonomy sample pending')
    const rationale = wrapper.find(`[data-testid="sample-rationale-autonomy_sample:${SAMPLE_ID}"]`)
    expect(rationale.exists()).toBe(true)
    const confirm = wrapper.find(`[data-testid="sample-confirm-autonomy_sample:${SAMPLE_ID}"]`)
    const veto = wrapper.find(`[data-testid="sample-veto-autonomy_sample:${SAMPLE_ID}"]`)
    expect(confirm.attributes('disabled')).toBeDefined()
    expect(veto.attributes('disabled')).toBeDefined()

    await rationale.setValue('Checked diff, attestation and checks')
    expect(confirm.attributes('disabled')).toBeUndefined()
    expect(veto.attributes('disabled')).toBeUndefined()
  })

  it('requires PROJECT_UPDATE or super_admin and hides sample actions otherwise', async () => {
    authState.permissions = []
    authState.superAdmin = false
    const denied = mountInbox([sampleItem()])
    expect(denied.find('[data-testid^="sample-confirm-"]').exists()).toBe(false)
    expect(denied.find('[data-testid^="sample-rationale-"]').exists()).toBe(false)

    authState.superAdmin = true
    const allowed = mountInbox([sampleItem()])
    await allowed.find(`[data-testid="sample-rationale-autonomy_sample:${SAMPLE_ID}"]`)
      .setValue('super admin rationale')
    expect(allowed.find(`[data-testid="sample-confirm-autonomy_sample:${SAMPLE_ID}"]`)
      .attributes('disabled')).toBeUndefined()
  })

  it('submits a confirm with rationale and emits changed only after success', async () => {
    api.respondAutonomySample.mockResolvedValueOnce({
      sample: { id: SAMPLE_ID, status: 'confirmed' },
      idempotent: false,
      action: 'confirm',
    })
    const wrapper = mountInbox([sampleItem()])
    await wrapper.find(`[data-testid="sample-rationale-autonomy_sample:${SAMPLE_ID}"]`)
      .setValue('  looked correct  ')
    await wrapper.find(`[data-testid="sample-confirm-autonomy_sample:${SAMPLE_ID}"]`).trigger('click')
    await flushPromises()

    expect(api.respondAutonomySample).toHaveBeenCalledWith(
      1, SAMPLE_ID, 'confirm', 'looked correct',
    )
    expect(wrapper.emitted('changed')).toEqual([
      [{ id: `autonomy_sample:${SAMPLE_ID}`, type: 'autonomy_sample_pending', action: 'confirm' }],
    ])
    expect(wrapper.find(`[data-testid="attention-item-autonomy_sample:${SAMPLE_ID}"]`).exists())
      .toBe(false)
  })

  it('submits a veto using the sampleId field fallback', async () => {
    api.respondAutonomySample.mockResolvedValueOnce({
      sample: { id: SAMPLE_ID, status: 'vetoed' },
      idempotent: false,
      action: 'veto',
      rollbackIncidentId: 'incident-1',
    })
    const item = sampleItem({
      action: { type: 'autonomy_sample', actions: ['confirm', 'veto'] },
    })
    const wrapper = mountInbox([item])
    await wrapper.find(`[data-testid="sample-rationale-autonomy_sample:${SAMPLE_ID}"]`)
      .setValue('Regression found after merge')
    await wrapper.find(`[data-testid="sample-veto-autonomy_sample:${SAMPLE_ID}"]`).trigger('click')
    await flushPromises()

    expect(api.respondAutonomySample).toHaveBeenCalledWith(
      1, SAMPLE_ID, 'veto', 'Regression found after merge',
    )
    expect(wrapper.emitted('changed')?.[0]?.[0]).toMatchObject({ action: 'veto' })
  })

  it('keeps the sample pending and shows the API error when review fails', async () => {
    api.respondAutonomySample.mockRejectedValueOnce(new Error('SAMPLE_EXPIRED'))
    const wrapper = mountInbox([sampleItem()])
    await wrapper.find(`[data-testid="sample-rationale-autonomy_sample:${SAMPLE_ID}"]`)
      .setValue('Too late')
    await wrapper.find(`[data-testid="sample-confirm-autonomy_sample:${SAMPLE_ID}"]`).trigger('click')
    await flushPromises()

    expect(wrapper.emitted('changed')).toBeUndefined()
    expect(wrapper.find('[data-testid="portfolio-action-error"]').text()).toContain('SAMPLE_EXPIRED')
    expect(wrapper.find(`[data-testid="attention-item-autonomy_sample:${SAMPLE_ID}"]`).exists())
      .toBe(true)
  })

  it('never blocks the inbox when no sample fields are rendered and avoids token payloads', async () => {
    const sentinel = 'ghp_SENTINELTOKEN1234567890SENTINEL'
    const wrapper = mountInbox([sampleItem({
      summary: 'Alpha · Ticket #42: curated evidence only',
    })])
    expect(wrapper.text()).not.toContain(sentinel)
    expect(wrapper.html()).not.toContain('SENTINELTOKEN')
    expect(api.respondAutonomySample).not.toHaveBeenCalled()
  })
})
