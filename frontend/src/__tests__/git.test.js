import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as git from '../api/git'

vi.mock('../api/client', () => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

describe('git API', () => {
  beforeEach(() => vi.clearAllMocks())

  it('normalizes a provider-neutral repo row', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      id: 3,
      projectId: 42,
      provider: 'forgejo',
      repoUrl: 'https://git.example.com/group/repo.git',
      defaultBranch: 'main',
      isActive: true,
      providerBaseUrl: 'https://git.example.com',
      authMode: 'pat',
    })

    const result = await git.getRepoStatus('42', 'forgejo')

    expect(get).toHaveBeenCalledWith('/api/v1/git/42/repo?provider=forgejo')
    expect(result).toMatchObject({
      provider: 'forgejo',
      repoUrl: 'https://git.example.com/group/repo.git',
      providerBaseUrl: 'https://git.example.com',
      authMode: 'pat',
      connected: true,
    })
  })

  it('lists every active connection', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([
      { projectId: 1, provider: 'github', repoUrl: 'owner/repo', isActive: true },
      { projectId: 1, provider: 'forgejo', repoUrl: 'group/repo', isActive: true },
    ])

    const rows = await git.listRepos('1')

    expect(get).toHaveBeenCalledWith('/api/v1/git/1/repos')
    expect(rows.map((row) => row.provider)).toEqual(['github', 'forgejo'])
  })

  it('connects with the selected provider fields', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ provider: 'gitea', repoUrl: 'group/repo', isActive: true })

    await git.connectRepo('1', {
      provider: 'gitea',
      repoUrl: 'group/repo',
      baseUrl: 'https://git.example.com',
      authMode: 'pat',
      token: 'token',
    })

    expect(post).toHaveBeenCalledWith('/api/v1/git/1/repo/connect', {
      provider: 'gitea',
      repoUrl: 'group/repo',
      baseUrl: 'https://git.example.com',
      authMode: 'pat',
      token: 'token',
    })
  })

  it('scopes disconnect, branches and reviews by provider', async () => {
    const { get, del } = await import('../api/client')
    get.mockResolvedValue([])
    del.mockResolvedValue(undefined)

    await git.disconnectRepo('1', 'forgejo')
    await git.listBranches('1', 'forgejo')
    await git.listReviews('1', 'forgejo')

    expect(del).toHaveBeenCalledWith('/api/v1/git/1/repo?provider=forgejo')
    expect(get).toHaveBeenCalledWith('/api/v1/git/1/branches?provider=forgejo')
    expect(get).toHaveBeenCalledWith('/api/v1/git/1/reviews?provider=forgejo')
  })

  it('parses ticket ids from branch names', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue(['vibecode/ticket-7-fix', 'main'])

    const branches = await git.listBranches('1')

    expect(branches).toEqual([
      { name: 'vibecode/ticket-7-fix', ticketId: '7' },
      { name: 'main', ticketId: null },
    ])
  })

  it('normalizes reviews that carry no title or head', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([{ number: 3, url: 'https://git.example.com/group/repo/pulls/3', state: 'open' }])

    const reviews = await git.listReviews('1')

    expect(reviews).toEqual([{
      id: undefined,
      number: 3,
      title: undefined,
      state: 'open',
      url: 'https://git.example.com/group/repo/pulls/3',
      head: undefined,
      base: undefined,
    }])
  })

  it('drops javascript and data review URLs', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([
      { number: 1, url: 'javascript:alert(document.cookie)', state: 'open' },
      { number: 2, url: 'data:text/html,<script>alert(1)</script>', state: 'open' },
      { number: 3, url: 'https://git.example.com/group/repo/pulls/3', state: 'open' },
    ])

    const reviews = await git.listReviews('1', 'forgejo', 'https://git.example.com')

    expect(reviews.map((review) => review.url)).toEqual([
      '',
      '',
      'https://git.example.com/group/repo/pulls/3',
    ])
  })

  it('drops a review URL on another origin', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue([
      { number: 1, url: 'https://evil.example.com/phish', state: 'open' },
    ])

    const reviews = await git.listReviews('1', 'forgejo', 'https://git.example.com')

    expect(reviews[0].url).toBe('')
  })

  it('does not expose an unsafe URL from the create response', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ number: 9, url: 'javascript:alert(1)', state: 'open' })

    const review = await git.createReview(
      '42', 'body', 'forgejo', 'https://git.example.com',
    )

    expect(review.url).toBe('')
  })

  it('creates a review with the ticket and provider', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ number: 9, url: 'https://git.example.com/group/repo/pulls/9', state: 'open' })

    const review = await git.createReview('42', 'body', 'forgejo')

    expect(post).toHaveBeenCalledWith('/api/v1/git/42/review', {
      description: 'body',
      provider: 'forgejo',
    })
    expect(review.number).toBe(9)
  })

  it('falls back to an empty provider list when the endpoint fails', async () => {
    const { get } = await import('../api/client')
    get.mockRejectedValue(new Error('nope'))

    expect(await git.listProviders()).toEqual([])
  })

  it('reads the webhook state for one provider', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      provider: 'forgejo',
      configured: true,
      webhookUrl: 'https://ci.example.test/api/v1/git/webhooks/42/forgejo',
      createdAt: '2026-12-02T10:30:00.000Z',
    })

    const info = await git.getWebhookInfo('42', 'forgejo')

    expect(get).toHaveBeenCalledWith('/api/v1/git/42/repo/forgejo/webhook')
    expect(info).toMatchObject({
      provider: 'forgejo',
      configured: true,
      webhookUrl: 'https://ci.example.test/api/v1/git/webhooks/42/forgejo',
      createdAt: '2026-12-02T10:30:00.000Z',
    })
  })

  it('normalizes a snake_case webhook row and a null receiver URL', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      provider: 'github',
      configured: false,
      webhook_url: null,
      created_at: null,
      current_secret_usable: false,
      previous_secret_usable: false,
      previous_secret_expires_at: '2026-12-03T12:00:00.000Z',
    })

    expect(await git.getWebhookInfo('42', 'github')).toEqual({
      provider: 'github',
      configured: false,
      webhookUrl: null,
      createdAt: null,
      currentSecretUsable: false,
      previousSecretUsable: false,
      previousSecretExpiresAt: '2026-12-03T12:00:00.000Z',
    })
  })


  it('normalizes a camelCase previous-secret expiry', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      provider: 'github',
      configured: true,
      webhookUrl: null,
      currentSecretUsable: true,
      previousSecretUsable: null,
      previousSecretExpiresAt: '2026-12-03T12:00:00.000Z',
    })

    const info = await git.getWebhookInfo('42', 'github')
    expect(info.previousSecretExpiresAt).toBe('2026-12-03T12:00:00.000Z')
    expect(info.currentSecretUsable).toBe(true)
    expect(info.previousSecretUsable).toBeNull()
  })

  it('defaults missing usability fields to null', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({ provider: 'github', configured: true })

    const info = await git.getWebhookInfo('42', 'github')

    expect(info.currentSecretUsable).toBeNull()
    expect(info.previousSecretUsable).toBeNull()
  })

  it('rotates the webhook secret and returns it once', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({
      provider: 'forgejo',
      secret: 'secret-value',
      webhookUrl: 'https://ci.example.test/api/v1/git/webhooks/42/forgejo',
      createdAt: '2026-12-02T10:30:00.000Z',
    })

    const rotated = await git.rotateWebhookSecret('42', 'forgejo')

    expect(post).toHaveBeenCalledWith(
      '/api/v1/git/42/repo/forgejo/webhook/secret',
      {},
    )
    expect(rotated).toMatchObject({
      provider: 'forgejo',
      configured: true,
      secret: 'secret-value',
    })
  })

  it('rejects a rotation response without a secret', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({ provider: 'forgejo', webhookUrl: null, createdAt: null })

    await expect(git.rotateWebhookSecret('42', 'forgejo'))
      .rejects.toThrow('Webhook secret response was invalid')
  })

  it('lists webhook deliveries with the default limit and a cursor', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [{
        id: '12',
        deliveryId: 'delivery-1',
        event: 'pull_request',
        action: 'opened',
        outcome: 'applied',
        ticketId: '42',
        reviewNumber: null,
        errorCode: null,
        eventAt: null,
        receivedAt: '2026-12-02T10:00:01.120Z',
        processedAt: null,
      }],
      hasMore: true,
    })

    const page = await git.listWebhookDeliveries('42', 'forgejo', { before: '13' })

    expect(get).toHaveBeenCalledWith(
      '/api/v1/git/42/repo/forgejo/webhook/deliveries?limit=20&before=13',
    )
    expect(page).toMatchObject({ provider: 'forgejo', hasMore: true })
    expect(page.deliveries[0]).toMatchObject({ id: '12', ticketId: '42', outcome: 'applied' })
  })

  it('normalizes a snake_case delivery page and defaults hasMore', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      provider: 'github',
      deliveries: [{
        id: '7',
        delivery_id: 'gh-1',
        event: 'pull_request',
        outcome: 'failed',
        ticket_id: null,
        received_at: '2026-12-02T10:00:01.120Z',
        processed_at: null,
      }],
      has_more: true,
    })

    const page = await git.listWebhookDeliveries('42', 'github', { limit: 5 })

    expect(get).toHaveBeenCalledWith(
      '/api/v1/git/42/repo/github/webhook/deliveries?limit=5',
    )
    expect(page.hasMore).toBe(true)
    expect(page.deliveries[0]).toMatchObject({
      id: '7',
      deliveryId: 'gh-1',
      ticketId: null,
      receivedAt: '2026-12-02T10:00:01.120Z',
    })
  })

  it('rejects an unknown delivery outcome instead of coercing it to failed', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      provider: 'forgejo',
      deliveries: [{
        id: '1',
        deliveryId: 'delivery-1',
        event: 'push',
        outcome: 'done',
        receivedAt: '2026-12-02T10:00:01.120Z',
      }],
      hasMore: false,
    })

    await expect(git.listWebhookDeliveries('42', 'forgejo'))
      .rejects.toThrow(/Unknown webhook delivery outcome/)
  })

  it('passes delivery filters and omits empty ones', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({ provider: 'forgejo', deliveries: [], hasMore: false })

    await git.listWebhookDeliveries('42', 'forgejo', {
      limit: 10,
      outcome: 'ignored',
      event: 'pull_request_review',
      ticketId: '42',
    })

    expect(get).toHaveBeenCalledWith(
      '/api/v1/git/42/repo/forgejo/webhook/deliveries'
      + '?limit=10&outcome=ignored&event=pull_request_review&ticketId=42',
    )
  })

  it('fetches the provider-neutral ticket review diff', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      files: [{ filename: 'src/a.js', status: 'removed', patch: '@@ -1 +0,0 @@' }],
      prNumber: 7,
    })

    const files = await git.fetchTicketReviewDiff('7')

    expect(get).toHaveBeenCalledWith('/api/v1/git/7/review/diff')
    expect(files).toEqual([
      { filename: 'src/a.js', status: 'removed', patch: '@@ -1 +0,0 @@' },
    ])
  })

  it('FR4 fetches review mergeability including the review gate status', async () => {
    const { get } = await import('../api/client')
    get.mockResolvedValue({
      ticketId: 7,
      state: 'clean',
      headSha: 'a'.repeat(40),
      reviewGate: {
        mode: 'enforce',
        state: 'blocked',
        reason: 'review_required',
      },
    })

    const result = await git.fetchReviewMergeability('7')

    expect(get).toHaveBeenCalledWith('/api/v1/git/7/review/mergeability')
    expect(result.reviewGate).toMatchObject({
      state: 'blocked',
      reason: 'review_required',
    })
  })

  it('FR3 merges a ticket review with the exact approved head SHA', async () => {
    const { post } = await import('../api/client')
    post.mockResolvedValue({
      merged: true,
      method: 'squash',
      mergeCommitSha: 'c'.repeat(40),
      reviewNumber: 8,
    })

    const result = await git.mergeTicketReview('7', 'a'.repeat(40))

    expect(post).toHaveBeenCalledWith('/api/v1/git/7/review/merge', {
      expectedHeadSha: 'a'.repeat(40),
    })
    expect(result).toMatchObject({
      merged: true,
      mergeCommitSha: 'c'.repeat(40),
    })
  })
})
