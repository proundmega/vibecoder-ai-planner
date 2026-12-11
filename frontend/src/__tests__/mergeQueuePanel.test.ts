import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  fetchMergeQueue: vi.fn(),
  fetchMergeForceLimit: vi.fn(),
  forceMergeQueueEntry: vi.fn(),
}))

const harnessApi = vi.hoisted(() => ({
  getHarnessProjectEvents: vi.fn(),
}))

vi.mock('@/api/mergeQueue', () => api)
vi.mock('@/api/harnessObservability', () => harnessApi)

import MergeQueuePanel from '@/components/MergeQueuePanel.vue'
import type { VueWrapper } from '@vue/test-utils'

enableAutoUnmount(afterEach)

// A fake clock must never leak into the next case: several tests install one,
// and an early failure would otherwise leave setTimeout/Date faked.
afterEach(() => {
  vi.useRealTimers()
})

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'q1',
    projectId: 1,
    ticketId: 42,
    prNumber: 7,
    provider: 'github',
    headSha: 'a'.repeat(40),
    baseBranch: 'main',
    baseSha: 'b'.repeat(40),
    mergeMethod: 'squash',
    priority: 0,
    status: 'queued',
    retryable: false,
    attempts: 1,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    enqueuedAt: '2026-12-09T00:00:00Z',
    updatedAt: '2026-12-09T00:00:00Z',
    mergedAt: null,
    ...overrides,
  }
}

function mountPanel() {
  return mount(MergeQueuePanel, { props: { projectId: '1' } })
}

function forcedEvent(overrides: Record<string, unknown> = {}) {
  return {
    event_id: 'evt-1',
    trace_id: 'trace-1',
    run_id: null,
    ticket_id: 42,
    project_id: 1,
    agent_id: null,
    session_id: null,
    type: 'merge_queue.forced',
    version: 1,
    payload: {
      mergeQueueId: 'q1',
      provider: 'github',
      prNumber: 7,
      headSha: 'a'.repeat(40),
      attempts: 1,
      actorId: '5',
    },
    created_at: '2026-12-10T12:00:00Z',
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

async function forceConfirm(wrapper: VueWrapper) {
  await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
  await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
  await flushPromises()
}

describe('MergeQueuePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchMergeForceLimit.mockResolvedValue({ maxRequests: 10, windowSeconds: 60 })
    harnessApi.getHarnessProjectEvents.mockResolvedValue([])
  })

  it('FG-125 FR1 lists entries and only offers force for queued rows', async () => {
    api.fetchMergeQueue.mockResolvedValue([
      entry({ error: 'checks pending', nextAttemptAt: '2026-12-09T12:00:00Z' }),
      entry({ id: 'q2', ticketId: 43, status: 'merged', error: null }),
    ])

    const wrapper = mountPanel()
    await flushPromises()

    expect(api.fetchMergeQueue).toHaveBeenCalledWith('1', {})
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    expect(wrapper.findAll('button').filter(b => b.text() === 'Force now')).toHaveLength(1)
    expect(wrapper.text()).toContain('#42')
    expect(wrapper.text()).toContain('#43')
    expect(wrapper.text()).toContain('merged')
    expect(wrapper.text()).toContain('checks pending')
  })

  it('FG-125 FR2 forces a queued entry after confirmation and refreshes', async () => {
    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry({ status: 'merging' })])
    api.forceMergeQueueEntry.mockResolvedValue({ processed: true })

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    expect(api.forceMergeQueueEntry).not.toHaveBeenCalled()

    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    expect(api.forceMergeQueueEntry).toHaveBeenCalledWith('1', 'q1')
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Merge queue entry #42 was forced.')
    expect(wrapper.text()).toContain('merging')
  })

  it('FG-125 FR2 surfaces a force error without refreshing', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockRejectedValue(Object.assign(
      new Error('Only the project owner or a super admin can force the merge queue'),
      { status: 403 },
    ))

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain(
      'Only the project owner or a super admin can force the merge queue',
    )
    expect(wrapper.text()).not.toContain('Force limit reached')
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(1)
  })

  it('FG-125 FR2 shows the rate-limit cooldown on 429', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockRejectedValue(Object.assign(
      new Error('Too many requests. Please try again in 30 seconds.'),
      { status: 429, rateLimitInfo: { retryAfter: 30, retryAt: '2026-12-09T12:00:30Z' } },
    ))

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Force limit reached; try again in 30s.')
    expect(wrapper.find('.error').exists()).toBe(false)
    expect(
      wrapper.findAll('button').find(b => b.text() === 'Force now')!.attributes('disabled'),
    ).toBeDefined()
  })

  it('FG-129 FR2 ticks the cooldown and re-enables force with no timer left', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockRejectedValue(Object.assign(
      new Error('Too many requests. Please try again in 5 seconds.'),
      { status: 429, rateLimitInfo: { retryAfter: 5, retryAt: '2026-12-10T00:00:05Z' } },
    ))

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'))
    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    const forceButton = () => wrapper.findAll('button').find(b => b.text() === 'Force now')
    expect(wrapper.text()).toContain('Force limit reached; try again in 5s.')
    expect(forceButton()!.attributes('disabled')).toBeDefined()
    expect(api.forceMergeQueueEntry).toHaveBeenCalledWith('1', 'q1')
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(3000)
    expect(wrapper.text()).toContain('try again in 2s')

    await vi.advanceTimersByTimeAsync(2000)
    expect(wrapper.text()).not.toContain('Force limit reached')
    expect(forceButton()!.attributes('disabled')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('FG-129 FR2 restarts the countdown from a second 429 with one timer', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry
      .mockRejectedValueOnce(Object.assign(
        new Error('Too many requests. Please try again in 1 seconds.'),
        { status: 429, rateLimitInfo: { retryAfter: 1, retryAt: '2026-12-10T00:00:01Z' } },
      ))
      .mockRejectedValueOnce(Object.assign(
        new Error('Too many requests. Please try again in 4 seconds.'),
        { status: 429, rateLimitInfo: { retryAfter: 4, retryAt: '2026-12-10T00:00:09Z' } },
      ))

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'))
    const wrapper = mountPanel()
    await flushPromises()

    const forceButton = () => wrapper.findAll('button').find(b => b.text() === 'Force now')
    const confirmForce = async () => {
      await forceButton()!.trigger('click')
      await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
      await flushPromises()
    }

    await confirmForce()
    expect(wrapper.text()).toContain('try again in 1s')
    await vi.advanceTimersByTimeAsync(1000)
    expect(forceButton()!.attributes('disabled')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(5000)
    await confirmForce()
    expect(wrapper.text()).toContain('try again in 4s')
    expect(vi.getTimerCount()).toBe(1)
    expect(api.forceMergeQueueEntry).toHaveBeenCalledTimes(2)
  })

  it('FG-129 FR1 ignores a 429 that settles after unmount', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    let rejectForce: (reason: unknown) => void = () => {}
    api.forceMergeQueueEntry.mockReturnValue(
      new Promise((_resolve, reject) => { rejectForce = reject }),
    )

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')

    vi.useFakeTimers()
    wrapper.unmount()
    rejectForce(Object.assign(new Error('Too many requests.'), {
      status: 429,
      rateLimitInfo: { retryAfter: 30, retryAt: '2026-12-10T00:00:30Z' },
    }))
    await flushPromises()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('FG-125 FR1 shows a load error and retries', async () => {
    api.fetchMergeQueue
      .mockRejectedValueOnce(new Error('queue unavailable'))
      .mockResolvedValueOnce([])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('queue unavailable')
    expect(wrapper.text()).not.toContain('No merge queue entries.')
    await wrapper.findAll('button').find(b => b.text() === 'Retry')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('No merge queue entries.')
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(2)
  })

  it('FG-125 FR2 reports a busy result as not forced and refreshes', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockResolvedValue({ processed: false, reason: 'busy' })

    const wrapper = mountPanel()
    await flushPromises()
    await forceConfirm(wrapper)

    expect(wrapper.text()).toContain('Another merge is in progress; the entry was not forced.')
    expect(wrapper.text()).not.toContain('was forced.')
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(2)
  })

  it('FG-125 FR2 surfaces a merge-gate error result', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockResolvedValue({
      processed: true,
      entry: entry({ status: 'failed' }),
      error: { code: 'MERGE_FAILED', message: 'Required checks are failing' },
    })

    const wrapper = mountPanel()
    await flushPromises()
    await forceConfirm(wrapper)

    expect(wrapper.text()).toContain('Required checks are failing')
    expect(wrapper.text()).not.toContain('was forced.')
  })

  it.each([
    [404, 'Merge queue entry not found'],
    [409, 'The merge queue entry is merged and cannot be forced'],
  ])('FG-125 FR2 surfaces a %i force error', async (status, message) => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockRejectedValue(
      Object.assign(new Error(message), { status }),
    )

    const wrapper = mountPanel()
    await flushPromises()
    await forceConfirm(wrapper)

    expect(wrapper.text()).toContain(message)
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(1)
  })

  it('FG-125 FR1 refreshes on demand', async () => {
    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([])

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text() === 'Refresh')!.trigger('click')
    await flushPromises()

    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(2)
    expect(api.fetchMergeForceLimit).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('No merge queue entries.')
  })

  it('FG-125 FR1 keeps existing rows when a refresh fails', async () => {
    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockRejectedValueOnce(new Error('refresh failed'))

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text() === 'Refresh')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('refresh failed')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
  })

  it('FG-126 FR2 shows the effective force limit', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.fetchMergeForceLimit.mockResolvedValue({ maxRequests: 25, windowSeconds: 120 })

    const wrapper = mountPanel()
    await flushPromises()

    expect(api.fetchMergeForceLimit).toHaveBeenCalledWith('1')
    expect(wrapper.text()).toContain('Force limit: 25 per 120s')
  })

  it('FG-126 FR2 tolerates a policy read failure', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.fetchMergeForceLimit.mockRejectedValue(new Error('policy unavailable'))

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).not.toContain('Force limit:')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
  })

  it('FG-127 FR1 filters by status and keeps the filter on refresh', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])

    const wrapper = mountPanel()
    await flushPromises()
    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('1', {})

    await wrapper.find('select').setValue('failed')
    await flushPromises()
    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('1', { status: 'failed' })

    await wrapper.findAll('button').find(b => b.text() === 'Refresh')!.trigger('click')
    await flushPromises()
    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('1', { status: 'failed' })
  })

  it('FG-127 FR1 clears the filter back to all entries', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.find('select').setValue('failed')
    await flushPromises()
    await wrapper.find('select').setValue('')
    await flushPromises()

    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('1', {})
  })

  it('FG-132 FR1/FR2 ignores an older read that resolves after the force reload', async () => {
    const forceGate = deferred<{ processed: boolean }>()
    const filterRead = deferred<ReturnType<typeof entry>[]>()
    const forceRead = deferred<ReturnType<typeof entry>[]>()

    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockReturnValueOnce(filterRead.promise)
      .mockReturnValueOnce(forceRead.promise)
    api.forceMergeQueueEntry.mockReturnValue(forceGate.promise)

    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.text()).toContain('#42')

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    // The select is enabled while the force is in flight, so this read overlaps
    // the reload the force will start once its result arrives.
    await wrapper.find('select').setValue('failed')
    await flushPromises()
    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('1', { status: 'failed' })

    forceGate.resolve({ processed: true })
    await flushPromises()
    expect(wrapper.find('select').attributes('disabled')).toBeDefined()

    // The older filtered read settles first: it must not touch the panel.
    filterRead.resolve([entry({ ticketId: 7, status: 'queued' })])
    await flushPromises()
    expect(wrapper.text()).toContain('#42')
    expect(wrapper.text()).not.toContain('#7')
    expect(wrapper.find('select').attributes('disabled')).toBeDefined()

    forceRead.resolve([entry({ ticketId: 99, status: 'failed' })])
    await flushPromises()
    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('#99')
    expect(wrapper.text()).toContain('Merge queue entry #42 was forced.')
    expect(wrapper.find('select').attributes('disabled')).toBeUndefined()
  })

  it('FG-132 FR1 ignores a stale read that rejects after the force reload', async () => {
    const forceGate = deferred<{ processed: boolean }>()
    const filterRead = deferred<ReturnType<typeof entry>[]>()
    const forceRead = deferred<ReturnType<typeof entry>[]>()

    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockReturnValueOnce(filterRead.promise)
      .mockReturnValueOnce(forceRead.promise)
    api.forceMergeQueueEntry.mockReturnValue(forceGate.promise)

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    await wrapper.find('select').setValue('queued')
    await flushPromises()

    forceGate.resolve({ processed: true })
    await flushPromises()
    forceRead.resolve([entry({ ticketId: 5, status: 'queued' })])
    await flushPromises()

    filterRead.reject(Object.assign(new Error('stale failure'), { status: 500 }))
    await flushPromises()

    expect(wrapper.text()).toContain('#5')
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('queued')
    expect(wrapper.find('.error').exists()).toBe(false)
  })

  it('FG-133 FR1 lists recent forced merges newest first', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    harnessApi.getHarnessProjectEvents.mockResolvedValue([
      forcedEvent({
        event_id: 'evt-2',
        ticket_id: 44,
        created_at: '2026-12-10T12:05:00Z',
        payload: {
          mergeQueueId: 'q2',
          provider: 'forgejo',
          prNumber: 9,
          headSha: 'b'.repeat(40),
          attempts: 2,
          actorId: '7',
        },
      }),
      forcedEvent(),
    ])

    const wrapper = mountPanel()
    await flushPromises()

    expect(harnessApi.getHarnessProjectEvents).toHaveBeenCalledWith('1', {
      type: 'merge_queue.forced',
      limit: '10',
    })
    expect(wrapper.find('.forced-timeline h3').text()).toBe('Recent forced merges')

    const rows = wrapper.findAll('.forced-timeline li')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ticket #44')
    expect(rows[0].text()).toContain('PR #9 (forgejo)')
    expect(rows[0].text()).toContain('bbbbbbbb')
    expect(rows[0].text()).toContain('by user 7')
    expect(rows[0].text()).toContain('attempt 2')
    expect(rows[0].find('.forced-at').text()).not.toBe('')

    expect(rows[1].text()).toContain('ticket #42')
    expect(rows[1].text()).toContain('PR #7 (github)')
    expect(rows[1].text()).toContain('by user 5')
  })

  it('FG-133 FR2 renders a partial payload without the missing fields', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    harnessApi.getHarnessProjectEvents.mockResolvedValue([
      forcedEvent({ ticket_id: 45, payload: { mergeQueueId: 'q3' } }),
    ])

    const wrapper = mountPanel()
    await flushPromises()

    const row = wrapper.find('.forced-timeline li')
    expect(row.text()).toContain('ticket #45')
    expect(row.text()).not.toContain('PR #')
    expect(row.text()).not.toContain('by user')
    expect(row.text()).not.toContain('attempt')
  })

  it('FG-133 FR2 keeps the queue when the timeline read fails', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    harnessApi.getHarnessProjectEvents.mockRejectedValue(
      Object.assign(new Error('forbidden'), { status: 403 }),
    )

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('#42')
    expect(wrapper.find('.error').exists()).toBe(false)
    expect(wrapper.find('.forced-timeline').exists()).toBe(false)
  })

  it('FG-133 FR2 hides the timeline when there are no forced events', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.find('.forced-timeline').exists()).toBe(false)
  })

  it('FG-133 FR3 reloads the timeline after a successful force', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockResolvedValue({ processed: true })
    harnessApi.getHarnessProjectEvents
      .mockResolvedValueOnce([forcedEvent({ event_id: 'evt-old', ticket_id: 7 })])
      .mockResolvedValueOnce([
        forcedEvent({ event_id: 'evt-new', ticket_id: 42 }),
        forcedEvent({ event_id: 'evt-old', ticket_id: 7 }),
      ])

    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.findAll('.forced-timeline li')).toHaveLength(1)

    await forceConfirm(wrapper)

    expect(harnessApi.getHarnessProjectEvents).toHaveBeenCalledTimes(2)
    const rows = wrapper.findAll('.forced-timeline li')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ticket #42')
    expect(rows[1].text()).toContain('ticket #7')
  })

  it('FG-135 FR1/FR2 reloads for a new project and ignores the old read', async () => {
    const oldRead = deferred<ReturnType<typeof entry>[]>()
    const newRead = deferred<ReturnType<typeof entry>[]>()

    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(newRead.promise)
    harnessApi.getHarnessProjectEvents
      .mockResolvedValueOnce([forcedEvent({ event_id: 'evt-1', ticket_id: 42 })])
      .mockResolvedValueOnce([forcedEvent({ event_id: 'evt-2', ticket_id: 99 })])

    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.text()).toContain('#42')

    // A filtered read for project 1 is still in flight when the route changes.
    await wrapper.find('select').setValue('failed')
    await flushPromises()

    await wrapper.setProps({ projectId: '2' })
    await flushPromises()

    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('2', {})
    expect(harnessApi.getHarnessProjectEvents).toHaveBeenLastCalledWith('2', {
      type: 'merge_queue.forced',
      limit: '10',
    })
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('')

    newRead.resolve([entry({ ticketId: 99 })])
    await flushPromises()
    expect(wrapper.text()).toContain('#99')
    expect(wrapper.text()).not.toContain('#42')
    expect(wrapper.find('.forced-timeline li').text()).toContain('ticket #99')

    oldRead.resolve([entry({ ticketId: 7, status: 'failed' })])
    await flushPromises()
    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('#99')
  })

  it('FG-135 FR1 clears the cooldown when the project changes', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockRejectedValue(Object.assign(
      new Error('Too many requests. Please try again in 30 seconds.'),
      { status: 429, rateLimitInfo: { retryAfter: 30, retryAt: '2026-12-10T00:00:30Z' } },
    ))

    const wrapper = mountPanel()
    await flushPromises()
    await forceConfirm(wrapper)
    expect(wrapper.text()).toContain('Force limit reached; try again in 30s.')

    await wrapper.setProps({ projectId: '2' })
    await flushPromises()

    expect(wrapper.text()).not.toContain('Force limit reached')
  })

  it('FG-135 FR3 ignores a force result that arrives after a project switch', async () => {
    const forceGate = deferred<{ processed: boolean }>()
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockReturnValue(forceGate.promise)

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    await wrapper.setProps({ projectId: '2' })
    await flushPromises()

    forceGate.resolve({ processed: true })
    await flushPromises()

    expect(wrapper.text()).not.toContain('was forced')
    expect(wrapper.text()).not.toContain('Forcing...')
  })

  it('FG-135 FR3 ignores a late force 429 after a project switch', async () => {
    const forceGate = deferred<never>()
    api.fetchMergeQueue.mockResolvedValue([entry()])
    api.forceMergeQueueEntry.mockReturnValue(forceGate.promise)

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    await wrapper.setProps({ projectId: '2' })
    await flushPromises()

    forceGate.reject(Object.assign(new Error('Too many requests.'), {
      status: 429,
      rateLimitInfo: { retryAfter: 30, retryAt: '2026-12-10T00:00:30Z' },
    }))
    await flushPromises()

    expect(wrapper.text()).not.toContain('Force limit reached')
  })

  it('FG-136 FR1 drops the force notice when the project changes during its reload', async () => {
    const forceGate = deferred<{ processed: boolean }>()
    const forceRead = deferred<ReturnType<typeof entry>[]>()

    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockReturnValueOnce(forceRead.promise)
      .mockResolvedValueOnce([entry({ ticketId: 99 })])
    api.forceMergeQueueEntry.mockReturnValue(forceGate.promise)

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text() === 'Force now')!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Confirm force')!.trigger('click')
    await flushPromises()

    forceGate.resolve({ processed: true })
    await flushPromises()
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(2)

    // Switch while the force's own reload is still in flight.
    await wrapper.setProps({ projectId: '2' })
    await flushPromises()
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(3)

    forceRead.resolve([entry({ ticketId: 7 })])
    await flushPromises()

    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('#99')
    expect(wrapper.text()).not.toContain('was forced')
    expect(wrapper.find('.error').exists()).toBe(false)
  })

  it('FG-134 FR1 reloads the timeline on Refresh', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])
    harnessApi.getHarnessProjectEvents
      .mockResolvedValueOnce([forcedEvent({ event_id: 'evt-old', ticket_id: 7 })])
      .mockResolvedValueOnce([
        forcedEvent({ event_id: 'evt-new', ticket_id: 42 }),
        forcedEvent({ event_id: 'evt-old', ticket_id: 7 }),
      ])

    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.findAll('.forced-timeline li')).toHaveLength(1)
    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(1)

    await wrapper.findAll('button').find(b => b.text() === 'Refresh')!.trigger('click')
    await flushPromises()

    expect(api.fetchMergeQueue).toHaveBeenCalledTimes(2)
    expect(harnessApi.getHarnessProjectEvents).toHaveBeenCalledTimes(2)
    const rows = wrapper.findAll('.forced-timeline li')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('ticket #42')
    expect(rows[1].text()).toContain('ticket #7')
  })

  it('FG-125 FR1 renders the empty state', async () => {
    api.fetchMergeQueue.mockResolvedValue([])

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('No merge queue entries.')
    expect(wrapper.findAll('tbody tr')).toHaveLength(0)
  })

  it('FG-131 FR1 reverts the filter and keeps the rows when a filtered read fails', async () => {
    api.fetchMergeQueue
      .mockResolvedValueOnce([entry()])
      .mockRejectedValueOnce(new Error('Could not reach the merge queue'))

    const wrapper = mountPanel()
    await flushPromises()
    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('1', {})

    await wrapper.find('select').setValue('failed')
    await flushPromises()

    expect(api.fetchMergeQueue).toHaveBeenLastCalledWith('1', { status: 'failed' })
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.text()).toContain('Could not reach the merge queue')
    expect(wrapper.text()).not.toContain('No merge queue entries.')
  })

  it('FG-131 FR1 keeps the filter and rows when a refresh fails', async () => {
    api.fetchMergeQueue.mockResolvedValue([entry()])

    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.find('select').setValue('queued')
    await flushPromises()

    api.fetchMergeQueue.mockRejectedValueOnce(new Error('Could not reach the merge queue'))
    await wrapper.findAll('button').find(b => b.text() === 'Refresh')!.trigger('click')
    await flushPromises()

    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('queued')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.text()).toContain('Could not reach the merge queue')
  })

  it('FG-130 FR1 leaves real timers installed for the next case', () => {
    expect(vi.isFakeTimers()).toBe(false)
  })
})
