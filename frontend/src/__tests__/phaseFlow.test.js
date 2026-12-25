import { mount, flushPromises } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockRoute, mockRouter } = vi.hoisted(() => ({
  mockRoute: { params: { id: 'p1', ticketId: 't1' } },
  mockRouter: { push: vi.fn() },
}))

vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => mockRouter,
  // Phase child components import api/client, which imports the app router.
  createRouter: vi.fn(() => ({
    beforeEach: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    currentRoute: { value: { fullPath: '/' } },
  })),
  createWebHistory: vi.fn(() => ({})),
}))

vi.mock('@/api/phases', () => ({
  fetchPhases: vi.fn(),
  fetchAllowedPhases: vi.fn(),
  fetchPhaseHistory: vi.fn(),
  transitionPhase: vi.fn(),
}))

import PhaseFlow from '@/views/PhaseFlow.vue'
import * as phasesApi from '@/api/phases'

describe('PhaseFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    phasesApi.fetchPhases.mockResolvedValue({ phase: 'draft' })
    phasesApi.fetchAllowedPhases.mockResolvedValue({ allowed: [] })
    phasesApi.fetchPhaseHistory.mockResolvedValue([
      { id: 'h1', to_phase: 'draft', actor_type: 'human', created_at: '2026-01-01T00:00:00Z' },
      { id: 'h2', to_phase: 'planning', actor_type: 'human', created_at: '2026-01-02T00:00:00Z' },
    ])
  })

  it('loads the phase history instead of throwing fetchPhaseHistory is not defined', async () => {
    const wrapper = mount(PhaseFlow)
    await flushPromises()

    expect(phasesApi.fetchPhaseHistory).toHaveBeenCalledWith('t1')
    expect(wrapper.find('.phase-history').exists()).toBe(true)
    expect(wrapper.text()).toContain('Phase History')
    expect(wrapper.find('.error-state').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('fetchPhaseHistory is not defined')
  })

  it('shows bounded metadata details in the phase history timeline', async () => {
    phasesApi.fetchPhaseHistory.mockResolvedValue([
      {
        id: 'h1',
        to_phase: 'human_approval',
        actor_type: 'human',
        created_at: '2026-01-01T00:00:00Z',
        metadata: { action: 'approved', source: 'github-review' },
      },
      {
        id: 'h2',
        to_phase: 'in_progress',
        actor_type: 'human',
        created_at: '2026-01-02T00:00:00Z',
        metadata: {
          feedback: 'Please add regression tests',
          template: 'specification',
          content: 'private planning body that must not be rendered',
          conflict: { files: 2 },
        },
      },
      {
        id: 'h3',
        to_phase: 'done',
        actor_type: 'human',
        created_at: '2026-01-03T00:00:00Z',
        metadata: null,
      },
    ])

    const wrapper = mount(PhaseFlow)
    await flushPromises()

    const details = wrapper.findAll('.history-detail').map(node => node.text())
    expect(details).toEqual([
      'action: approved \u00b7 source: github-review',
      'feedback: Please add regression tests \u00b7 template: specification',
    ])
    expect(wrapper.text()).not.toContain('private planning body')
  })

  it('renders valid JSON-string metadata', async () => {
    phasesApi.fetchPhaseHistory.mockResolvedValue([
      {
        id: 'h1',
        to_phase: 'human_approval',
        actor_type: 'human',
        created_at: '2026-01-01T00:00:00Z',
        metadata: JSON.stringify({ reason: 'from json', template: 'specification' }),
      },
    ])

    const wrapper = mount(PhaseFlow)
    await flushPromises()

    expect(wrapper.find('.history-detail').text())
      .toBe('reason: from json \u00b7 template: specification')
  })

  it('truncates long metadata values and ignores malformed metadata', async () => {
    phasesApi.fetchPhaseHistory.mockResolvedValue([
      {
        id: 'h1',
        to_phase: 'planning',
        actor_type: 'human',
        created_at: '2026-01-01T00:00:00Z',
        metadata: { reason: 'x'.repeat(140) },
      },
      {
        id: 'h2',
        to_phase: 'done',
        actor_type: 'human',
        created_at: '2026-01-02T00:00:00Z',
        metadata: '{not json',
      },
    ])

    const wrapper = mount(PhaseFlow)
    await flushPromises()

    const detail = wrapper.find('.history-detail').text()
    expect(detail.length).toBeLessThanOrEqual(200)
    expect(detail.startsWith('reason: ')).toBe(true)
    expect(detail.endsWith('...')).toBe(true)
    expect(wrapper.findAll('.history-detail')).toHaveLength(1)
  })

  it('truncates the overall detail line after 200 characters', async () => {
    phasesApi.fetchPhaseHistory.mockResolvedValue([
      {
        id: 'h1',
        to_phase: 'planning',
        actor_type: 'human',
        created_at: '2026-01-01T00:00:00Z',
        metadata: {
          reason: 'a'.repeat(80),
          feedback: 'b'.repeat(80),
          action: 'c'.repeat(80),
          template: 'd'.repeat(80),
        },
      },
    ])

    const wrapper = mount(PhaseFlow)
    await flushPromises()

    const detail = wrapper.find('.history-detail').text()
    expect(detail).toHaveLength(200)
    expect(detail.startsWith(`reason: ${'a'.repeat(80)} \u00b7 feedback: ${'b'.repeat(80)}`)).toBe(true)
    expect(detail.endsWith('...')).toBe(true)
    expect(detail).not.toContain('template:')
  })
})
