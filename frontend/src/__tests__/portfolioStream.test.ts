import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const authState = vi.hoisted(() => ({
  token: { value: 'jwt-test-token' },
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => authState,
}))

import {
  openPortfolioAttentionStream,
  parsePortfolioSseBuffer,
} from '@/api/portfolio'
import type { PortfolioAttentionStreamEvent } from '@/api/portfolio'

function sseResponse(chunks: string[], { keepOpen = false } = {}) {
  const encoder = new TextEncoder()
  const queue: string[] = [...chunks]
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller
      for (const chunk of queue) controller.enqueue(encoder.encode(chunk))
      if (!keepOpen) controller.close()
    },
  })
  return {
    response: {
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream; charset=utf-8' },
      body: stream,
    },
    close: () => controllerRef?.close(),
    enqueue: (chunk: string) => controllerRef?.enqueue(encoder.encode(chunk)),
  }
}

async function flush() {
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('Portfolio SSE client fg-181 D1', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    authState.token.value = 'jwt-test-token'
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('FR1 parses SSE frames, ignores comments/malformed frames and buffers partial chunks', () => {
    const parsed = parsePortfolioSseBuffer(
      ': heartbeat\n\n'
      + 'retry: 5000\n\n'
      + 'event: snapshot\ndata: {"items":[{"id":"approval:10"}]}\n\n'
      + 'event: broken\ndata: {not-json}\n\n'
      + 'event: attention\ndata: {"items":[]',
    )
    expect(parsed.events).toEqual([
      { event: 'snapshot', data: { items: [{ id: 'approval:10' }] } },
    ])
    expect(parsed.rest).toBe('event: attention\ndata: {"items":[]')

    const next = parsePortfolioSseBuffer(`${parsed.rest}}\n\n`)
    expect(next.events).toEqual([
      { event: 'attention', data: { items: [] } },
    ])
    expect(next.rest).toBe('')
  })

  it('FR1 opens the authenticated stream with filters and emits parsed events', async () => {
    const stream = sseResponse([
      'retry: 5000\n\n',
      'event: snapshot\ndata: {"items":[{"id":"approval:10"}]}\n\n',
    ], { keepOpen: true })
    const fetchMock = vi.fn().mockResolvedValue(stream.response)
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const events: PortfolioAttentionStreamEvent[] = []
    const onOpen = vi.fn()
    const onError = vi.fn()
    const handle = openPortfolioAttentionStream(
      { projectId: 1, severity: 'high', state: 'all', limit: 50 },
      { onOpen, onEvent: event => events.push(event), onError },
    )
    await flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(
      '/api/v1/portfolio/attention/stream?projectId=1&severity=high&state=all&limit=50'
    )
    expect(init.method).toBe('GET')
    expect(init.headers.Authorization).toBe('Bearer jwt-test-token')
    expect(init.headers.Accept).toBe('text/event-stream')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      { event: 'snapshot', data: { items: [{ id: 'approval:10' }] } },
    ])
    expect(onError).not.toHaveBeenCalled()

    handle.close()
    expect(init.signal.aborted).toBe(true)
    // Closing again is a no-op and does not invoke onError.
    handle.close()
    expect(onError).not.toHaveBeenCalled()
  })

  it('FR1 reports HTTP/auth failures and stream end through onError', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => 'application/json' },
      body: null,
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const onError = vi.fn()
    const handle = openPortfolioAttentionStream({}, {
      onEvent: vi.fn(),
      onError,
    })
    await flush()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0].message).toContain('401')
    handle.close()

    const ended = sseResponse([
      'event: snapshot\ndata: {"items":[]}\n\n',
    ])
    globalThis.fetch = vi.fn().mockResolvedValue(ended.response) as unknown as typeof fetch
    const endedError = vi.fn()
    openPortfolioAttentionStream({}, { onEvent: vi.fn(), onError: endedError })
    await flush()
    expect(endedError).toHaveBeenCalledTimes(1)
    expect(endedError.mock.calls[0][0].message).toContain('ended')
  })

  it('FR1 rejects a non-SSE response so the caller can fall back to polling', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      body: null,
    }) as unknown as typeof fetch
    const onError = vi.fn()
    openPortfolioAttentionStream({}, { onEvent: vi.fn(), onError })
    await flush()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0].message).toContain('unavailable')
  })

  it('FR1 reports network rejection without throwing from the opener', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch
    const onError = vi.fn()
    const handle = openPortfolioAttentionStream({}, { onEvent: vi.fn(), onError })
    await flush()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0].message).toBe('network down')
    handle.close()
  })
})
