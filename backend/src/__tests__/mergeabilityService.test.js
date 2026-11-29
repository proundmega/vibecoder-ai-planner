jest.mock('../services/GitProjectService', () => ({
  getReviewRequest: jest.fn(),
}));

const GitProjectService = require('../services/GitProjectService');
const {
  MergeabilityService,
} = require('../services/MergeabilityService');

function review(overrides = {}) {
  return {
    ticketId: 42,
    number: 7,
    provider: 'github',
    branch: 'feat/x',
    headSha: 'a'.repeat(40),
    baseBranch: 'main',
    baseSha: 'b'.repeat(40),
    mergeable: true,
    mergeableState: 'clean',
    ...overrides,
  };
}

describe('MergeabilityService (fg-36a2)', () => {
  const service = new MergeabilityService();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['clean', 'clean'],
    ['dirty', 'conflict'],
    ['behind', 'behind'],
    ['blocked', 'blocked'],
    ['unstable', 'unstable'],
    ['draft', 'draft'],
    ['unknown', 'unknown'],
    ['has_hooks', 'blocked'],
    ['mergeable', 'clean'],
    ['can_be_merged', 'clean'],
    ['not_mergeable', 'conflict'],
    ['conflict', 'conflict'],
    ['need_rebase', 'behind'],
    ['ci_must_pass', 'blocked'],
    ['discussions_not_resolved', 'blocked'],
    ['draft_status', 'draft'],
    ['checking', 'unknown'],
  ])('maps provider state %s to %s', (raw, expected) => {
    expect(service.normalize(review({ mergeableState: raw })).state)
      .toBe(expected);
  });

  it('falls back to the mergeable boolean when the state is missing', () => {
    expect(service.normalize(review({
      mergeableState: null, mergeable: true,
    })).state).toBe('clean');
    expect(service.normalize(review({
      mergeableState: null, mergeable: false,
    })).state).toBe('conflict');
    expect(service.normalize(review({
      mergeableState: null, mergeable: null,
    })).state).toBe('unknown');
  });

  it('keeps the provider fields and marks unsupported providers', () => {
    const normalized = service.normalize(review());
    expect(normalized).toMatchObject({
      ticketId: 42,
      reviewNumber: 7,
      provider: 'github',
      state: 'clean',
      mergeable: true,
      mergeableState: 'clean',
      baseBranch: 'main',
      baseSha: 'b'.repeat(40),
      headSha: 'a'.repeat(40),
    });
    expect(normalized.checkedAt).toEqual(expect.any(String));

    expect(service.normalize(null)).toMatchObject({
      state: 'unsupported',
      mergeable: null,
      ticketId: null,
    });
  });

  it('asks the project service for the ticket review', async () => {
    GitProjectService.getReviewRequest.mockResolvedValue(review());

    const result = await service.check(1, 42, { provider: 'github' });

    expect(GitProjectService.getReviewRequest).toHaveBeenCalledWith(
      1, 42, { provider: 'github' });
    expect(result.state).toBe('clean');
  });

  it('returns unsupported with the ticket id when the provider has no review state', async () => {
    GitProjectService.getReviewRequest.mockResolvedValue(null);

    const result = await service.check(1, 42);

    expect(result).toMatchObject({
      ticketId: 42,
      state: 'unsupported',
      provider: null,
    });
  });
});
