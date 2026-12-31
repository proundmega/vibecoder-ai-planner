import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

const intakeApi = vi.hoisted(() => ({
  generateIntakeProposal: vi.fn(),
  listIntakeProposals: vi.fn(),
  fetchIntakeProposal: vi.fn(),
  updateIntakeDraft: vi.fn(),
  approveIntakeProposal: vi.fn(),
  rejectIntakeProposal: vi.fn(),
  refineIntakeProposal: vi.fn(),
  listIntakeRefinements: vi.fn(),
  applyIntakeRefinement: vi.fn(),
  discardIntakeRefinement: vi.fn(),
}))

const templatesApi = vi.hoisted(() => ({
  listTemplates: vi.fn(),
}))

vi.mock('@/api/intake', () => intakeApi)
vi.mock('@/api/templates', () => templatesApi)
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '5' } }),
}))

import ProjectIntake from '@/views/ProjectIntake.vue'
import type { IntakeItem, IntakeProposal, IntakeRefinement } from '@/api/intake'

enableAutoUnmount(afterEach)

const RouterLinkStub = {
  props: ['to'],
  template: '<a :data-to="typeof to === \'string\' ? to : JSON.stringify(to)"><slot /></a>',
}

function items(): IntakeItem[] {
  return [
    {
      title: 'Build API',
      description: 'Implement endpoints',
      acceptanceCriteria: ['Returns 200'],
      priority: 'high',
      estimate: 3,
      risk: 'medium',
      rationale: 'Core work',
      dependsOn: [],
      template: 'simple',
    },
    {
      title: 'Build UI',
      description: 'Create the intake screen',
      acceptanceCriteria: ['Form works'],
      priority: 'medium',
      estimate: 2,
      risk: 'low',
      rationale: 'Depends on API',
      dependsOn: [0],
      template: 'simple',
    },
  ]
}

function proposal(overrides: Partial<IntakeProposal> = {}): IntakeProposal {
  return {
    id: '11111111-1111-4111-8111-000000000001',
    projectId: 5,
    createdBy: 7,
    createdByName: 'Owner',
    idea: 'Build an intake flow',
    constraints: { maxItems: 20, defaultTemplate: 'simple' },
    status: 'draft',
    revision: 1,
    provider: 'openai',
    model: 'gpt-4o-mini',
    items: items(),
    generationMetadata: { schemaVersion: 1 },
    createdTicketIds: [],
    createdTickets: [],
    ...overrides,
  }
}

function refinement(overrides: Partial<IntakeRefinement> = {}): IntakeRefinement {
  return {
    id: '22222222-2222-4222-8222-000000000001',
    proposalId: proposal().id,
    projectId: 5,
    turn: 1,
    baseRevision: 1,
    feedback: 'Split the UI work',
    status: 'proposed',
    summary: 'Split the UI card into two steps',
    critique: {
      summary: 'UI item is too broad',
      issues: [{
        severity: 'warning',
        title: 'Broad UI item',
        detail: 'Split the form and validation work',
        itemIndex: 1,
      }],
    },
    proposedItems: items(),
    diff: {
      summary: { baseCount: 2, proposedCount: 2, added: 0, removed: 0, modified: 1 },
      changes: [{ type: 'modified', index: 1, title: 'Build UI', fields: ['description'] }],
    },
    metadata: {
      schemaVersion: 1, turn: 1, maxTurns: 5, baseRevision: 1,
      tokensIn: 100, tokensOut: 80, costUsd: 0.0002,
    },
    provider: 'openai',
    model: 'gpt-4o-mini',
    failureCode: null,
    failureMessage: null,
    createdBy: 7,
    createdAt: '2026-12-30T00:00:00.000Z',
    appliedBy: null,
    appliedAt: null,
    appliedRevision: null,
    discardedBy: null,
    discardedAt: null,
    ...overrides,
  }
}

function mountView() {
  return mount(ProjectIntake, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

async function openDraft() {
  const wrapper = mountView()
  await flushPromises()
  await wrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  return wrapper
}

describe('ProjectIntake refinement UI fg-182 (FR6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    templatesApi.listTemplates.mockResolvedValue([])
    intakeApi.generateIntakeProposal.mockResolvedValue(proposal())
    intakeApi.listIntakeRefinements.mockResolvedValue([])
    intakeApi.updateIntakeDraft.mockImplementation(async (_p, _id, payload) => (
      proposal({ revision: 2, items: payload.items })
    ))
    intakeApi.refineIntakeProposal.mockResolvedValue(refinement())
    intakeApi.applyIntakeRefinement.mockResolvedValue({
      proposal: proposal({
        revision: 2,
        items: items().map((item, index) => (
          index === 1 ? { ...item, title: 'Build UI form' } : item
        )),
      }),
      refinement: refinement({ status: 'applied', appliedRevision: 2 }),
    })
    intakeApi.discardIntakeRefinement.mockResolvedValue(refinement({ status: 'discarded' }))
  })

  it('FR1 loads history and submits bounded feedback with the current revision', async () => {
    intakeApi.listIntakeRefinements.mockResolvedValue([refinement({ status: 'applied', appliedRevision: 2 })])
    const wrapper = await openDraft()
    expect(wrapper.find('[data-testid="intake-refinement-panel"]').exists()).toBe(true)
    expect(intakeApi.listIntakeRefinements).toHaveBeenCalledWith('5', proposal().id)
    expect(wrapper.find('[data-testid="intake-refinement-count"]').text()).toContain('1 turn')

    await wrapper.find('[data-testid="intake-refinement-feedback"]').setValue('Split the UI work')
    await wrapper.find('[data-testid="intake-refinement-form"]').trigger('submit')
    await flushPromises()

    expect(intakeApi.refineIntakeProposal).toHaveBeenCalledWith(
      '5', proposal().id, 1, 'Split the UI work',
    )
    expect(wrapper.find('[data-testid="intake-refinement-success"]').text())
      .toContain('Refinement suggestion ready for review')
    expect(wrapper.find('[data-testid="intake-refinement-0"]').text())
      .toContain('Broad UI item')
    expect(wrapper.find('[data-testid="intake-refinement-diff-summary"]').text())
      .toContain('~1 modified')
    expect(wrapper.find('[data-testid="intake-refinement-0"]').text())
      .toContain('openai/gpt-4o-mini')
    expect(wrapper.find('[data-testid="intake-refinement-proposed-items"]').text())
      .toContain('Build API')
    expect(wrapper.find('[data-testid="intake-refinement-proposed-items"]').text())
      .toContain('Build UI')
    expect(wrapper.findAll('[data-testid="intake-refinement-proposed-item"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="intake-refinement-diff-changes"]').text())
      .toContain('modified')
    expect(wrapper.find('[data-testid="intake-refinement-diff-changes"]').text())
      .toContain('description')
  })

  it('FR1 validates empty/oversized feedback locally and shows failed turns safely', async () => {
    const wrapper = await openDraft()
    await wrapper.find('[data-testid="intake-refinement-form"]').trigger('submit')
    expect(wrapper.find('[data-testid="intake-refinement-local-error"]').text())
      .toContain('Describe the refinement')
    expect(intakeApi.refineIntakeProposal).not.toHaveBeenCalled()

    intakeApi.refineIntakeProposal.mockResolvedValueOnce(refinement({
      status: 'failed',
      failureCode: 'INTAKE_REFINE_INVALID_OUTPUT',
      failureMessage: 'Model output is malformed or invalid',
      summary: null,
      proposedItems: [],
      critique: {},
    }))
    await wrapper.find('[data-testid="intake-refinement-feedback"]').setValue('Retry')
    await wrapper.find('[data-testid="intake-refinement-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="intake-refinement-error"]').text())
      .toContain('INTAKE_REFINE_INVALID_OUTPUT')
    expect(wrapper.find('[data-testid="intake-refinement-failure"]').text())
      .toContain('malformed')
    expect(wrapper.find('[data-testid="intake-refinement-apply"]').exists()).toBe(false)
  })

  it('FR4 applies and discards revisions explicitly and updates the draft', async () => {
    intakeApi.listIntakeRefinements.mockResolvedValue([refinement()])
    const wrapper = await openDraft()
    await wrapper.find('[data-testid="intake-refinement-apply"]').trigger('click')
    await flushPromises()
    expect(intakeApi.applyIntakeRefinement).toHaveBeenCalledWith(
      '5', proposal().id, refinement().id, 1,
    )
    expect(wrapper.find('[data-testid="intake-refinement-success"]').text())
      .toContain('Applied refinement as revision 2')
    expect((wrapper.find('[data-testid="intake-title-1"]').element as HTMLInputElement).value)
      .toBe('Build UI form')
    expect(intakeApi.approveIntakeProposal).not.toHaveBeenCalled()

    intakeApi.listIntakeRefinements.mockResolvedValue([refinement({ id: '22222222-2222-4222-8222-000000000002' })])
    const discardWrapper = await openDraft()
    await discardWrapper.find('[data-testid="intake-refinement-discard"]').trigger('click')
    await flushPromises()
    expect(intakeApi.discardIntakeRefinement).toHaveBeenCalledWith(
      '5', proposal().id, '22222222-2222-4222-8222-000000000002',
    )
    expect(discardWrapper.find('[data-testid="intake-refinement-success"]').text())
      .toContain('Refinement discarded')
  })

  it('FR4 shows stale-base warning and disables apply, and hides refinement form for non-draft proposals', async () => {
    intakeApi.listIntakeRefinements.mockResolvedValue([refinement({ baseRevision: 1 })])
    const wrapper = await openDraft()
    const stale = refinement({ baseRevision: 0 })
    intakeApi.listIntakeRefinements.mockResolvedValueOnce([stale])
    // Reload panel by applying a manual refresh via new proposal generation.
    intakeApi.generateIntakeProposal.mockResolvedValueOnce(proposal({ revision: 2 }))
    await wrapper.find('[data-testid="intake-new-proposal"]').trigger('click')
    await wrapper.find('[data-testid="intake-idea"]').setValue('Build again')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="intake-refinement-stale"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="intake-refinement-apply"]').attributes('disabled')).toBeDefined()

    intakeApi.generateIntakeProposal.mockResolvedValueOnce(proposal({ status: 'approved', revision: 2 }))
    await wrapper.find('[data-testid="intake-new-proposal"]').trigger('click')
    await wrapper.find('[data-testid="intake-idea"]').setValue('Approved')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="intake-refinement-locked"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="intake-refinement-form"]').exists()).toBe(false)
  })
})
