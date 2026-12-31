// FR1 (fg-170)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as tickets from '../api/tickets'

vi.mock('../api/client', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

describe('tickets API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('fetchTickets calls get with correct URL', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([{ id: 't1' }, { id: 't2' }])

    const result = await tickets.fetchTickets('proj-1')

    expect(get).toHaveBeenCalledWith('/api/v1/projects/proj-1/tickets')
    expect(result).toEqual([{ id: 't1' }, { id: 't2' }])
  })

  it('fetchTickets returns empty array on error', async () => {
    const { get } = await import('../api/client')
    get.mockRejectedValue(new Error('Network error'))

    const result = await tickets.fetchTickets('proj-1')

    expect(result).toEqual([])
  })

  it('fetchTicket calls get with correct URL', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({ id: 't1', title: 'Test ticket' })

    const result = await tickets.fetchTicket('t1')

    expect(get).toHaveBeenCalledWith('/api/v1/tickets/t1')
    expect(result).toEqual({ id: 't1', title: 'Test ticket' })
  })

  it('fetchTicket returns null on error', async () => {
    const { get } = await import('../api/client')
    get.mockRejectedValue(new Error('Not found'))

    const result = await tickets.fetchTicket('t1')

    expect(result).toBeNull()
  })

  it('updateTicket calls put with correct URL and body', async () => {
    const { put } = await import('../api/client')
    put.mockResolvedValue({ id: 't1', status: 'in_progress' })

    const result = await tickets.updateTicket('t1', { status: 'in_progress' })

    expect(put).toHaveBeenCalledWith('/api/v1/tickets/t1', { status: 'in_progress' })
    expect(result).toEqual({ id: 't1', status: 'in_progress' })
  })

  it('updateTicket forwards milestone fields to put (bp-124 O1/O6)', async () => {
    const { put } = await import('../api/client')
    put.mockResolvedValue({ id: 't1', milestoneId: null, estimate: 3, dependsOn: ['46'] })

    const result = await tickets.updateTicket('t1', { milestoneId: null, estimate: 3, dependsOn: ['46'] })

    expect(put).toHaveBeenCalledWith('/api/v1/tickets/t1', {
      milestoneId: null,
      estimate: 3,
      dependsOn: ['46'],
    })
    expect(result).toEqual({ id: 't1', milestoneId: null, estimate: 3, dependsOn: ['46'] })
  })

  it('updateTicket propagates errors so readiness 409s reach the view (fg-45)', async () => {
    const { put } = await import('../api/client')
    put.mockRejectedValue(new Error('Update failed'))

    await expect(
      tickets.updateTicket('t1', { status: 'in_progress' })
    ).rejects.toThrow('Update failed')
  })

  it('createTicket calls post with correct URL and body', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ id: 't1', title: 'New ticket' })

    const result = await tickets.createTicket('proj-1', 'New ticket', 'Description')

    expect(post).toHaveBeenCalledWith('/api/v1/tickets', {
      projectId: 'proj-1',
      title: 'New ticket',
      description: 'Description',
    })
    expect(result).toEqual({ id: 't1', title: 'New ticket' })
  })

  it('createTicket forwards explicit bug-fix signals (fg-170)', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ id: 't1', isBugFix: false })

    await tickets.createTicket('proj-1', 'New ticket', 'Description', { isBugFix: false })
    expect(post).toHaveBeenCalledWith('/api/v1/tickets', {
      projectId: 'proj-1',
      title: 'New ticket',
      description: 'Description',
      isBugFix: false,
    })

    post.mockClear()
    await tickets.createTicket('proj-1', 'New ticket', 'Description', { isBugFix: null })
    expect(post).toHaveBeenCalledWith('/api/v1/tickets', {
      projectId: 'proj-1',
      title: 'New ticket',
      description: 'Description',
      isBugFix: null,
    })
  })

  it('createTicket propagates validation errors (fg-45)', async () => {
    const { post } = await import('../api/client')
    post.mockRejectedValue(new Error('Create failed'))

    await expect(
      tickets.createTicket('proj-1', 'New ticket', 'Description')
    ).rejects.toThrow('Create failed')
  })

  it('deleteTicket calls del with correct URL', async () => {
    const { del } = await import('../api/client')
    del.mockResolvedValue({ deleted: true })

    const result = await tickets.deleteTicket('t1')

    expect(del).toHaveBeenCalledWith('/api/v1/tickets/t1')
    expect(result).toEqual({ deleted: true })
  })

  it('fetchArchivedTickets calls get with archived query', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([{ id: 't1', archivedAt: '2026-01-01T00:00:00Z' }])

    const result = await tickets.fetchArchivedTickets('proj-1')

    expect(get).toHaveBeenCalledWith('/api/v1/projects/proj-1/tickets?archived=true')
    expect(result).toEqual([{ id: 't1', archivedAt: '2026-01-01T00:00:00Z' }])
  })

  it('archiveTicket and restoreTicket post to their action routes', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ message: 'ok' })

    await tickets.archiveTicket('t1')
    await tickets.restoreTicket('t1')

    expect(post).toHaveBeenNthCalledWith(1, '/api/v1/tickets/t1/archive', {})
    expect(post).toHaveBeenNthCalledWith(2, '/api/v1/tickets/t1/restore', {})
  })

  it('deleteTicket throws on error (not swallowed)', async () => {
    const { del } = await import('../api/client')
    del.mockRejectedValue(new Error('Delete failed'))

    await expect(tickets.deleteTicket('t1')).rejects.toThrow('Delete failed')
  })

  it('fetchTicketMessages calls get with the messages URL and limit', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([{ id: 'm1', content: 'Agent update' }])

    const result = await tickets.fetchTicketMessages('t1', 25)

    expect(get).toHaveBeenCalledWith('/api/v1/tickets/t1/messages?limit=25')
    expect(result).toEqual([{ id: 'm1', content: 'Agent update' }])
  })

  it('fetchTicketMessages returns an empty array on error', async () => {
    const { get } = await import('../api/client')
    get.mockRejectedValue(new Error('Network error'))

    await expect(tickets.fetchTicketMessages('t1')).resolves.toEqual([])
  })

  it('fetchComments calls get with correct URL', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([{ id: 'c1', content: 'Comment 1' }])

    const result = await tickets.fetchComments('t1')

    expect(get).toHaveBeenCalledWith('/api/v1/tickets/t1/comments')
    expect(result).toEqual([{ id: 'c1', content: 'Comment 1' }])
  })

  it('fetchComments returns empty array on error', async () => {
    const { get } = await import('../api/client')
    get.mockRejectedValue(new Error('Network error'))

    const result = await tickets.fetchComments('t1')

    expect(result).toEqual([])
  })

  it('addComment calls post with correct URL and body', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ id: 'c1', content: 'New comment' })

    const result = await tickets.addComment('t1', 'New comment')

    expect(post).toHaveBeenCalledWith('/api/v1/tickets/t1/comments', { content: 'New comment' })
    expect(result).toEqual({ id: 'c1', content: 'New comment' })
  })

  it('addComment returns null on error', async () => {
    const { post } = await import('../api/client')
    post.mockRejectedValue(new Error('Comment failed'))

    const result = await tickets.addComment('t1', 'New comment')

    expect(result).toBeNull()
  })

  it('fetchProjectUsers calls get with correct URL', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([{ id: 'u1', name: 'User 1' }])

    const result = await tickets.fetchProjectUsers('proj-1')

    expect(get).toHaveBeenCalledWith('/api/v1/projects/proj-1/users')
    expect(result).toEqual([{ id: 'u1', name: 'User 1' }])
  })

  it('fetchProjectUsers returns empty array on error', async () => {
    const { get } = await import('../api/client')
    get.mockRejectedValue(new Error('Network error'))

    const result = await tickets.fetchProjectUsers('proj-1')

    expect(result).toEqual([])
  })
})
