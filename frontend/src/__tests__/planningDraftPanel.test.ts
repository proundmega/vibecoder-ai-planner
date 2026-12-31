import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

const draftApi = vi.hoisted(() => ({
  generatePlanningDraft: vi.fn(),
  fetchPlanningDraft: vi.fn(),
  applyPlanningDraft: vi.fn(),
  discardPlanningDraft: vi.fn(),
}))

vi.mock('@/api/planningDraft', () => draftApi)

import PlanningDraftPanel from '@/components/PlanningDraftPanel.vue'
import type { PlanningDraft } from '@/api/planningDraft'

enableAutoUnmount(afterEach)

const DRAFT_ID = '33333333-3333-4333-8333-000000000001'
const CONTENT = `# Requirement

## Assumptions
| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Provider configured | Draft fails closed | Tests |

## Failure modes and recovery
| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Provider down | Timeout | 504 | Retry | Retry |
`

function draft(overrides: Partial<PlanningDraft> = {}): PlanningDraft {
  return {
    id: DRAFT_ID,
    ticketId: 11,
    projectId: 5,
    fileKey: '01_ARCHITECT_REQUIREMENT.md',
    templateName: 'architecture',
    status: 'draft',
    content: CONTENT,
    diff: {
      changed: true,
      added: 10,
      removed: 2,
      baseLines: 3,
      newLines: 11,
      preview: '--- current\n+++ draft\n+# Requirement',
    },
    baseVersion: 1,
    baseContentHash: 'a'.repeat(64),
    provider: 'openai',
    model: 'gpt-4o-mini',
    metadata: {
      schemaVersion: 1,
      tokensIn: 100,
      tokensOut: 50,
      costUsd: 0.0001,
      requiredSections: ['Assumptions', 'Failure modes and recovery'],
    },
    createdBy: 7,
    createdAt: '2026-12-30T00:00:00.000Z',
    appliedBy: null,
    appliedAt: null,
    appliedFileVersion: null,
    discardedAt: null,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mountPanel() {
  return mount(PlanningDraftPanel, {
    props: { ticketId: '11', fileKey: '01_ARCHITECT_REQUIREMENT.md' },
  })
}

describe('PlanningDraftPanel fg-182 (FR6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    draftApi.generatePlanningDraft.mockResolvedValue(draft())
    draftApi.applyPlanningDraft.mockResolvedValue({
      draft: draft({ status: 'applied', appliedFileVersion: 2 }),
      file: { key: '01_ARCHITECT_REQUIREMENT.md', content: CONTENT, version: 2 },
    })
    draftApi.discardPlanningDraft.mockResolvedValue(draft({ status: 'discarded' }))
  })

  it('FR1 generates a bounded preview with diff, provenance and guidance', async () => {
    const wrapper = mountPanel()
    await wrapper.find('[data-testid="planning-draft-guidance"]').setValue('Focus on rollback')
    await wrapper.find('[data-testid="planning-draft-generate"]').trigger('click')
    await flushPromises()

    expect(draftApi.generatePlanningDraft).toHaveBeenCalledWith('11', {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      guidance: 'Focus on rollback',
    })
    expect(wrapper.find('[data-testid="planning-draft-preview"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="planning-draft-provenance"]').text())
      .toContain('openai/gpt-4o-mini')
    expect(wrapper.find('[data-testid="planning-draft-diff-summary"]').text())
      .toContain('+10 / -2')
    expect(wrapper.find('[data-testid="planning-draft-diff"]').text()).toContain('+++ draft')
    expect(wrapper.find('[data-testid="planning-draft-content"]').text()).toContain('## Failure modes')
    expect(draftApi.applyPlanningDraft).not.toHaveBeenCalled()
  })

  it('FR1 shows generating/error states and validates oversized guidance locally', async () => {
    const pending = deferred<PlanningDraft>()
    draftApi.generatePlanningDraft.mockReturnValueOnce(pending.promise)
    const wrapper = mountPanel()
    await wrapper.find('[data-testid="planning-draft-generate"]').trigger('click')
    expect(wrapper.find('[data-testid="planning-draft-generating"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="planning-draft-generate"]').attributes('disabled')).toBeDefined()
    pending.resolve(draft())
    await flushPromises()
    expect(wrapper.find('[data-testid="planning-draft-generating"]').exists()).toBe(false)

    draftApi.generatePlanningDraft.mockRejectedValueOnce(new Error('PLANNING_MODEL_UNAVAILABLE'))
    await wrapper.find('[data-testid="planning-draft-generate"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="planning-draft-error"]').text())
      .toContain('PLANNING_MODEL_UNAVAILABLE')
    expect(wrapper.find('[data-testid="planning-draft-preview"]').exists()).toBe(true)

    await wrapper.find('[data-testid="planning-draft-guidance"]').setValue('x'.repeat(4001))
    await wrapper.find('[data-testid="planning-draft-generate"]').trigger('click')
    expect(wrapper.find('[data-testid="planning-draft-error"]').text())
      .toContain('at most 4000')
  })

  it('FR3 applies a draft only on explicit click with expectedVersion and emits the result', async () => {
    const wrapper = mountPanel()
    await wrapper.find('[data-testid="planning-draft-generate"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-testid="planning-draft-apply"]').trigger('click')
    await flushPromises()

    expect(draftApi.applyPlanningDraft).toHaveBeenCalledWith('11', DRAFT_ID, 1)
    expect(wrapper.emitted('applied')).toBeTruthy()
    expect(wrapper.emitted('applied')?.[0]?.[0]).toMatchObject({
      file: { key: '01_ARCHITECT_REQUIREMENT.md', version: 2 },
      draft: { status: 'applied' },
    })
    expect(wrapper.find('[data-testid="planning-draft-success"]').text())
      .toContain('version 2')
    expect(wrapper.find('[data-testid="planning-draft-apply"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="planning-draft-closed"]').text()).toContain('applied')
  })

  it('FR3 discards drafts without applying and surfaces apply/discard errors', async () => {
    const wrapper = mountPanel()
    await wrapper.find('[data-testid="planning-draft-generate"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-testid="planning-draft-discard"]').trigger('click')
    await flushPromises()
    expect(draftApi.discardPlanningDraft).toHaveBeenCalledWith('11', DRAFT_ID)
    expect(draftApi.applyPlanningDraft).not.toHaveBeenCalled()
    expect(wrapper.emitted('applied')).toBeFalsy()
    expect(wrapper.find('[data-testid="planning-draft-success"]').text())
      .toContain('not changed')

    draftApi.generatePlanningDraft.mockResolvedValueOnce(draft({ id: '33333333-3333-4333-8333-000000000002' }))
    draftApi.applyPlanningDraft.mockRejectedValueOnce(new Error('PLANNING_DRAFT_STALE'))
    const applyWrapper = mountPanel()
    await applyWrapper.find('[data-testid="planning-draft-generate"]').trigger('click')
    await flushPromises()
    await applyWrapper.find('[data-testid="planning-draft-apply"]').trigger('click')
    await flushPromises()
    expect(applyWrapper.find('[data-testid="planning-draft-error"]').text())
      .toContain('PLANNING_DRAFT_STALE')
    expect(applyWrapper.emitted('applied')).toBeFalsy()
    expect(draftApi.applyPlanningDraft).toHaveBeenLastCalledWith(
      '11', '33333333-3333-4333-8333-000000000002', 1,
    )
  })
})
