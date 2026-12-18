import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as ci from '@/api/ci'
import * as client from '@/api/client'

vi.mock('@/api/client', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

describe('CI API client (fg-140 FR8)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('uses project config, test and webhook-secret routes', async () => {
    await ci.fetchProjectCiConfig('7')
    expect(client.get).toHaveBeenCalledWith('/api/v1/projects/7/ci-config')

    await ci.updateProjectCiConfig('7', { requiredCheck: true })
    expect(client.put).toHaveBeenCalledWith('/api/v1/projects/7/ci-config', {
      requiredCheck: true,
    })

    await ci.testProjectCiConfig('7', { baseUrl: 'https://jenkins.example' })
    expect(client.post).toHaveBeenCalledWith('/api/v1/projects/7/ci-config/test', {
      baseUrl: 'https://jenkins.example',
    })

    await ci.generateProjectCiWebhookSecret('7')
    expect(client.post).toHaveBeenCalledWith(
      '/api/v1/projects/7/ci-config/webhook-secret', {},
    )

    await ci.clearProjectCiWebhookSecret('7')
    expect(client.del).toHaveBeenCalledWith('/api/v1/projects/7/ci-config/webhook-secret')

    await ci.deleteProjectCiConfig('7')
    expect(client.del).toHaveBeenCalledWith('/api/v1/projects/7/ci-config')
  })

  it('uses ticket CI build and bounded log routes', async () => {
    await ci.triggerTicketCiBuild(42, { job: 'build' })
    expect(client.post).toHaveBeenCalledWith('/api/v1/tickets/42/ci/builds', {
      job: 'build',
    })

    await ci.fetchTicketCiBuilds(42, { limit: 10, offset: 20 })
    expect(client.get).toHaveBeenCalledWith(
      '/api/v1/tickets/42/ci/builds?limit=10&offset=20',
    )

    await ci.fetchTicketCiBuild(42, 'build-1')
    expect(client.get).toHaveBeenCalledWith('/api/v1/tickets/42/ci/builds/build-1')

    await ci.fetchTicketReviewChecks(42)
    expect(client.get).toHaveBeenCalledWith('/api/v1/git/42/review/checks')

    await ci.fetchTicketCiBuildLogs(42, 'build-1', { offset: 5, limit: 128 })
    expect(client.get).toHaveBeenCalledWith(
      '/api/v1/tickets/42/ci/builds/build-1/logs?offset=5&limit=128',
    )
  })
})
