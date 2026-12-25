import { describe, it, expect } from 'vitest'

// Importing the generated index transforms every generated service on a cold
// workspace. That can take longer than Vitest's 5s default on a fresh CI
// agent, so give the index imports an explicit budget.
const GENERATED_INDEX_TIMEOUT_MS = 30000

describe('Generated types import', () => {
  it('can import all generated model types from index', async () => {
    // Type-only exports — import succeeds if the module resolves correctly
    await expect(import('@/api/generated/index')).resolves.toBeDefined()
  }, GENERATED_INDEX_TIMEOUT_MS)

  it('can import all generated core types from index', async () => {
    const gen = await import('@/api/generated/index')
    expect(gen.ApiError).toBeDefined()
    expect(gen.CancelablePromise).toBeDefined()
    expect(gen.OpenAPI).toBeDefined()
  }, GENERATED_INDEX_TIMEOUT_MS)

  it('can import all generated services from index', async () => {
    const gen = await import('@/api/generated/index')
    expect(gen.ApprovalsService).toBeDefined()
    expect(gen.AttachmentsService).toBeDefined()
    expect(gen.AuthService).toBeDefined()
    expect(gen.BillingService).toBeDefined()
    expect(gen.CredentialsService).toBeDefined()
    expect(gen.CspService).toBeDefined()
    expect(gen.GitHubService).toBeDefined()
    expect(gen.HarnessService).toBeDefined()
    expect(gen.MemoryService).toBeDefined()
    expect(gen.PermissionsService).toBeDefined()
    expect(gen.PlanningService).toBeDefined()
    expect(gen.ProjectsService).toBeDefined()
    expect(gen.ProvidersService).toBeDefined()
    expect(gen.RepoProfilesService).toBeDefined()
    expect(gen.SystemService).toBeDefined()
    expect(gen.TicketsService).toBeDefined()
    expect(gen.UsageService).toBeDefined()
    expect(gen.UsersService).toBeDefined()
  })

  it('does not export legacy agent/provider CRUD services', async () => {
    const gen = await import('@/api/generated/index')
    expect((gen as unknown as Record<string, unknown>).AgentsService).toBeUndefined()
    expect(gen.ProvidersService.postProvidersResolve).toBeDefined()
  }, GENERATED_INDEX_TIMEOUT_MS)

  it('can import generated types from individual modules', async () => {
    // Type-only exports — import succeeds if the module resolves correctly
    await expect(import('@/api/generated/models/User')).resolves.toBeDefined()
    await expect(import('@/api/generated/models/Ticket')).resolves.toBeDefined()
    await expect(import('@/api/generated/models/Project')).resolves.toBeDefined()
    await expect(import('@/api/generated/models/NumericId')).resolves.toBeDefined()
    await expect(import('@/api/generated/models/ApiResponse')).resolves.toBeDefined()
    await expect(import('@/api/generated/models/Error')).resolves.toBeDefined()
    await expect(import('@/api/generated/models/ResolvedProviderConfig')).resolves.toBeDefined()
  })

  it('can import generated services from individual modules', async () => {
    const { AuthService } = await import('@/api/generated/services/AuthService')
    expect(AuthService).toBeDefined()

    const { ProjectsService } = await import('@/api/generated/services/ProjectsService')
    expect(ProjectsService).toBeDefined()

    const { TicketsService } = await import('@/api/generated/services/TicketsService')
    expect(TicketsService).toBeDefined()
  })

  it('OpenAPI config type is exported', async () => {
    const gen = await import('@/api/generated/index')
    // OpenAPIConfig is a type export — verify the namespace exists
    expect(gen).toHaveProperty('OpenAPI')
  })
})
