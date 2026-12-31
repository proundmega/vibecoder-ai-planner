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
import type { IntakeItem, IntakeProposal } from '@/api/intake'

enableAutoUnmount(afterEach)

const RouterLinkStub = {
  props: ['to'],
  template: `<a :data-to="typeof to === 'string' ? to : JSON.stringify(to)"><slot /></a>`,
}

function validItems(): IntakeItem[] {
  return [
    {
      title: 'Build API',
      description: 'Implement intake endpoints',
      acceptanceCriteria: ['Returns 200', 'Validates input'],
      priority: 'high',
      estimate: 3,
      risk: 'medium',
      rationale: 'Core backend work',
      dependsOn: [],
      template: 'simple',
    },
    {
      title: 'Build UI',
      description: 'Create the intake screen',
      acceptanceCriteria: ['Form works', 'Shows errors'],
      priority: 'medium',
      estimate: 2,
      risk: 'low',
      rationale: 'Depends on the API',
      dependsOn: [0],
      template: 'simple',
    },
  ]
}

function draftProposal(overrides: Partial<IntakeProposal> = {}): IntakeProposal {
  return {
    id: '11111111-1111-4111-8111-000000000001',
    projectId: 5,
    createdBy: 7,
    createdByName: 'Owner',
    idea: 'Build a portfolio intake flow',
    constraints: { maxItems: 20, defaultTemplate: 'simple' },
    status: 'draft',
    revision: 1,
    provider: 'openai',
    model: 'gpt-4o-mini',
    items: validItems(),
    generationMetadata: {
      schemaVersion: 1,
      promptHash: 'a'.repeat(64),
      attempts: 1,
      tokensIn: 100,
      tokensOut: 50,
      costUsd: 0.00025,
      durationMs: 25,
      budgetCapUsd: 2,
    },
    createdTicketIds: [],
    createdTickets: [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  }
}

function mountView() {
  return mount(ProjectIntake, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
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

describe('ProjectIntake view fg-154', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    templatesApi.listTemplates.mockResolvedValue([
      { id: 't1', name: 'custom-roadmap', project_id: '5' },
    ])
    intakeApi.generateIntakeProposal.mockResolvedValue(draftProposal())
    intakeApi.listIntakeRefinements.mockResolvedValue([])
    intakeApi.updateIntakeDraft.mockImplementation(async (_projectId, _id, payload) => (
      draftProposal({ revision: 2, items: payload.items })
    ))
    intakeApi.approveIntakeProposal.mockResolvedValue(draftProposal({
      status: 'approved',
      revision: 2,
      createdTicketIds: [101, 102],
      createdTickets: [
        { index: 0, ticketId: 101, title: 'Build API', template: 'simple' },
        { index: 1, ticketId: 102, title: 'Build UI', template: 'simple' },
      ],
    }))
    intakeApi.rejectIntakeProposal.mockResolvedValue(draftProposal({
      status: 'rejected',
      revision: 2,
      rejectionReason: 'Not the right roadmap',
    }))
  })

  it('FR4 validates and submits the intake form with constraints and custom templates', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('form').trigger('submit')
    expect(wrapper.find('[data-testid="intake-form-error"]').text())
      .toContain('Describe the project idea first')
    expect(intakeApi.generateIntakeProposal).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await wrapper.find('[data-testid="intake-max-items"]').setValue('0')
    await wrapper.find('form').trigger('submit')
    expect(wrapper.find('[data-testid="intake-form-error"]').text())
      .toContain('Max items must be an integer between 1 and 50')

    await wrapper.find('[data-testid="intake-max-items"]').setValue('5')
    await wrapper.find('[data-testid="intake-default-template"]').setValue('custom-roadmap')
    await wrapper.find('[data-testid="intake-base-branch"]').setValue('main')
    await wrapper.find('[data-testid="intake-budget-cap"]').setValue('2')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(intakeApi.generateIntakeProposal).toHaveBeenCalledWith('5', {
      idea: 'Build an intake flow',
      constraints: {
        maxItems: 5,
        defaultTemplate: 'custom-roadmap',
        baseBranch: 'main',
        budgetCapUsd: 2,
      },
    })
    expect(wrapper.find('[data-testid="intake-editor"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Draft roadmap')
    expect(wrapper.find('[data-testid="intake-provenance"]').text()).toContain('openai/gpt-4o-mini')
    expect(wrapper.find('[data-testid="intake-provenance"]').text()).toContain('Cost $0.000250')
    expect(wrapper.find('[data-testid="intake-provenance"]').text()).toContain('cap $2.0000')
  })

  it('FR4 shows generation loading, errors and failed proposal state', async () => {
    const pending = deferred<IntakeProposal>()
    intakeApi.generateIntakeProposal.mockReturnValueOnce(pending.promise)
    const loadingWrapper = mountView()
    await flushPromises()
    await loadingWrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await loadingWrapper.find('form').trigger('submit')
    expect(loadingWrapper.find('[data-testid="intake-generating"]').exists()).toBe(true)
    expect(loadingWrapper.find('[data-testid="intake-generate"]').attributes('disabled')).toBeDefined()
    pending.resolve(draftProposal())
    await flushPromises()
    expect(loadingWrapper.find('[data-testid="intake-generating"]').exists()).toBe(false)

    intakeApi.generateIntakeProposal.mockRejectedValueOnce(new Error('provider down'))
    const errorWrapper = mountView()
    await flushPromises()
    await errorWrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await errorWrapper.find('form').trigger('submit')
    await flushPromises()
    expect(errorWrapper.find('[data-testid="intake-form-error"]').text()).toContain('provider down')
    expect(errorWrapper.find('[data-testid="intake-form"]').exists()).toBe(true)

    intakeApi.generateIntakeProposal.mockResolvedValueOnce(draftProposal({
      status: 'failed',
      items: [],
      generationMetadata: {
        failureCode: 'INTAKE_BUDGET_EXCEEDED',
        failureMessage: 'Intake generation exceeded the configured budget cap',
      },
    }))
    const failedWrapper = mountView()
    await flushPromises()
    await failedWrapper.find('[data-testid="intake-idea"]').setValue('Too expensive')
    await failedWrapper.find('form').trigger('submit')
    await flushPromises()
    expect(failedWrapper.find('[data-testid="intake-generation-failed"]').text())
      .toContain('INTAKE_BUDGET_EXCEEDED')
    expect(failedWrapper.find('[data-testid="intake-editor"]').exists()).toBe(false)
    await failedWrapper.find('[data-testid="intake-reset"]').trigger('click')
    expect(failedWrapper.find('[data-testid="intake-form"]').exists()).toBe(true)
  })

  it('FR4 edits, adds, removes, validates and saves draft items with revision', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('[data-testid="intake-title-0"]').setValue('Build API v2')
    await wrapper.find('[data-testid="intake-criteria-0"]').setValue('Returns 200\nValidates input\nLogs request')
    await wrapper.find('[data-testid="intake-remove-item-1"]').trigger('click')
    expect(wrapper.findAll('[data-testid^="intake-item-"]')).toHaveLength(1)

    await wrapper.find('[data-testid="intake-add-item"]').trigger('click')
    expect(wrapper.findAll('[data-testid^="intake-item-"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="intake-validation-issues"]').text())
      .toContain('title is required')
    expect(wrapper.find('[data-testid="intake-save"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="intake-remove-item-1"]').trigger('click')

    await wrapper.find('[data-testid="intake-save"]').trigger('click')
    await flushPromises()
    expect(intakeApi.updateIntakeDraft).toHaveBeenCalledWith(
      '5',
      draftProposal().id,
      {
        expectedRevision: 1,
        items: [expect.objectContaining({
          title: 'Build API v2',
          acceptanceCriteria: ['Returns 200', 'Validates input', 'Logs request'],
          dependsOn: [],
        })],
      }
    )
    expect(wrapper.find('[data-testid="intake-success"]').text()).toContain('Draft saved')

    intakeApi.updateIntakeDraft.mockRejectedValueOnce(new Error('stale revision'))
    await wrapper.find('[data-testid="intake-title-0"]').setValue('Another title')
    await wrapper.find('[data-testid="intake-save"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="intake-action-error"]').text()).toContain('stale revision')
    expect(wrapper.find('[data-testid="intake-editor"]').exists()).toBe(true)
  })

  it('FR4 shows dependency-cycle warnings and blocks save/approval until resolved', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const cycle = wrapper.find('[data-testid="intake-dependency-0-1"]')
    await cycle.setValue(true)
    expect(wrapper.find('[data-testid="intake-validation-issues"]').text())
      .toContain('Dependency cycle detected')
    expect(wrapper.find('[data-testid="intake-save"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="intake-approve"]').attributes('disabled')).toBeDefined()

    await cycle.setValue(false)
    expect(wrapper.find('[data-testid="intake-validation-issues"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="intake-save"]').attributes('disabled')).toBeUndefined()
  })

  it('FR4 approves after confirmation and renders created-ticket links plus board link', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('[data-testid="intake-approve"]').trigger('click')
    expect(intakeApi.approveIntakeProposal).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="intake-approve-confirm"]').exists()).toBe(true)
    await wrapper.find('[data-testid="intake-confirm-approve"]').trigger('click')
    await flushPromises()

    expect(intakeApi.approveIntakeProposal).toHaveBeenCalledWith(
      '5',
      draftProposal().id,
      1
    )
    const approved = wrapper.find('[data-testid="intake-approved"]')
    expect(approved.exists()).toBe(true)
    const links = wrapper.findAll('[data-testid="intake-approved-links"] a')
    expect(links.map(link => link.attributes('data-to'))).toEqual([
      '/projects/5/tickets/101',
      '/projects/5/tickets/102',
    ])
    expect(wrapper.find('[data-testid="intake-board-link"]').attributes('data-to'))
      .toBe('/projects/5/tickets')
  })

  it('FR4 auto-saves unsaved draft edits before approval', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('[data-testid="intake-title-0"]').setValue('Edited title before approval')
    await wrapper.find('[data-testid="intake-approve"]').trigger('click')
    await wrapper.find('[data-testid="intake-confirm-approve"]').trigger('click')
    await flushPromises()

    expect(intakeApi.updateIntakeDraft).toHaveBeenCalledWith(
      '5',
      draftProposal().id,
      {
        expectedRevision: 1,
        items: [
          expect.objectContaining({ title: 'Edited title before approval' }),
          expect.any(Object),
        ],
      }
    )
    expect(intakeApi.approveIntakeProposal).toHaveBeenCalledWith(
      '5',
      draftProposal().id,
      2
    )
    const draftOrder = intakeApi.updateIntakeDraft.mock.invocationCallOrder[0]
    const approveOrder = intakeApi.approveIntakeProposal.mock.invocationCallOrder[0]
    expect(draftOrder).toBeLessThan(approveOrder)
  })

  it('FR4 rejects with a required reason after confirmation', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('[data-testid="intake-idea"]').setValue('Build an intake flow')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    await wrapper.find('[data-testid="intake-reject"]').trigger('click')
    expect(wrapper.find('[data-testid="intake-confirm-reject"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="intake-reject-reason"]').setValue('Not the right roadmap')
    await wrapper.find('[data-testid="intake-confirm-reject"]').trigger('click')
    await flushPromises()

    expect(intakeApi.rejectIntakeProposal).toHaveBeenCalledWith(
      '5',
      draftProposal().id,
      1,
      'Not the right roadmap'
    )
    expect(wrapper.find('[data-testid="intake-rejected"]').text())
      .toContain('Not the right roadmap')
  })

  it('NFR1 treats proposal text as data and never renders credential or raw prompt fields', async () => {
    const proposal = draftProposal({
      idea: 'Idea with <script>alert(1)</script> text',
    })
    ;(proposal as unknown as Record<string, unknown>).apiKey = 'ghp_SENTINELSECRET1234567890'
    ;(proposal as unknown as Record<string, unknown>).rawPrompt = 'SENTINEL-RAW-PROMPT'
    intakeApi.generateIntakeProposal.mockResolvedValueOnce(proposal)

    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('[data-testid="intake-idea"]').setValue('Idea with <script> text')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('Draft roadmap')
    expect(wrapper.html()).not.toContain('SENTINELSECRET')
    expect(wrapper.html()).not.toContain('SENTINEL-RAW-PROMPT')
    expect(wrapper.find('script').exists()).toBe(false)
  })
})
