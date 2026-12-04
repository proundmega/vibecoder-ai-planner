jest.mock('../services/MergeabilityService', () => ({
  check: jest.fn(),
}));
jest.mock('../services/GitProjectService', () => ({
  updateReviewBranch: jest.fn(),
}));

const MergeabilityService = require('../services/MergeabilityService');
const GitProjectService = require('../services/GitProjectService');
const BranchUpdateModule = require('../services/BranchUpdateService');
const { BranchUpdateService } = BranchUpdateModule;
const {
  ReviewConflictError,
  ReviewUpdateError,
  ConflictError,
  ValidationError,
} = require('../errors/HttpError');

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

function merge(overrides = {}) {
  return {
    ticketId: 42,
    reviewNumber: 7,
    provider: 'github',
    state: 'behind',
    headSha: SHA,
    baseSha: OTHER_SHA,
    ...overrides,
  };
}

describe('BranchUpdateService (fg-36b)', () => {
  let service;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new BranchUpdateService({
      sleep: jest.fn().mockResolvedValue(undefined),
    });
  });

  it('does nothing when the review is already clean', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ state: 'clean' }));

    const result = await service.update(1, 42);

    expect(result).toMatchObject({ updated: false, state: 'clean' });
    expect(GitProjectService.updateReviewBranch).not.toHaveBeenCalled();
  });

  it.each(['blocked', 'draft'])('does not update a %s review', async (state) => {
    MergeabilityService.check.mockResolvedValue(merge({ state }));

    const result = await service.update(1, 42);

    expect(result).toMatchObject({ updated: false, state, retryable: false });
    expect(GitProjectService.updateReviewBranch).not.toHaveBeenCalled();
  });

  it('returns a retryable unknown without updating', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ state: 'unknown' }));

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: false, state: 'unknown', retryable: true,
    });
    expect(GitProjectService.updateReviewBranch).not.toHaveBeenCalled();
  });

  it('updates a behind review and re-reads mergeability', async () => {
    MergeabilityService.check
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockResolvedValueOnce(merge({ state: 'clean' }));
    GitProjectService.updateReviewBranch.mockResolvedValue({
      updated: true,
      message: 'Updating branch',
    });

    const result = await service.update(1, 42, { expectedHeadSha: SHA });

    expect(GitProjectService.updateReviewBranch).toHaveBeenCalledWith(1, 42, {
      provider: null,
      expectedHeadSha: SHA,
    });
    expect(result).toMatchObject({
      updated: true,
      state: 'clean',
      previousState: 'behind',
      retryable: false,
      message: 'Updating branch',
    });
  });

  it('returns a structured conflict from the provider', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ state: 'conflict' }));
    GitProjectService.updateReviewBranch.mockRejectedValue(
      new ReviewConflictError('merge conflict'));

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: false,
      state: 'conflict',
      previousState: 'conflict',
      retryable: false,
      error: 'merge conflict',
    });
  });

  it('refuses a stale expected head', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ headSha: OTHER_SHA }));

    await expect(service.update(1, 42, { expectedHeadSha: SHA }))
      .rejects.toThrow(ConflictError);
    expect(GitProjectService.updateReviewBranch).not.toHaveBeenCalled();
  });

  it('rejects providers without branch updates', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ state: 'unsupported' }));

    await expect(service.update(1, 42))
      .rejects.toThrow(ValidationError);
    expect(GitProjectService.updateReviewBranch).not.toHaveBeenCalled();
  });

  it('reports a provider without a safe update as unsupported', async () => {
    MergeabilityService.check.mockResolvedValue(
      merge({ provider: 'gitlab', state: 'behind' }));

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: false,
      state: 'unsupported',
      previousState: 'behind',
      retryable: false,
    });
    expect(result.message).toMatch(/rewriting history/);
    expect(GitProjectService.updateReviewBranch).not.toHaveBeenCalled();
  });

  it('FR1 polls until the async update changes the state', async () => {
    MergeabilityService.check
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockResolvedValueOnce(merge({ state: 'clean' }));
    GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: true,
      state: 'clean',
      previousState: 'behind',
      retryable: false,
      polls: 2,
    });
    expect(service.sleep).toHaveBeenCalledTimes(2);
    expect(service.sleep).toHaveBeenCalledWith(2000);
  });

  it('FR1 resolves when the head changes before the state catches up', async () => {
    MergeabilityService.check
      .mockResolvedValueOnce(merge({ state: 'behind', headSha: SHA }))
      .mockResolvedValueOnce(merge({ state: 'behind', headSha: SHA }))
      .mockResolvedValueOnce(merge({ state: 'behind', headSha: OTHER_SHA }));
    GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: true,
      state: 'behind',
      headSha: OTHER_SHA,
      retryable: false,
      polls: 1,
    });
  });

  it('FR2 exhausts the bounded polls and stays retryable', async () => {
    MergeabilityService.check
      .mockResolvedValue(merge({ state: 'behind' }));
    GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: true,
      state: 'behind',
      previousState: 'behind',
      retryable: true,
      polls: 2,
    });
    expect(service.sleep).toHaveBeenCalledTimes(2);
  });

  it('FR2 stops polling when a re-read fails', async () => {
    MergeabilityService.check
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockRejectedValueOnce(new ReviewUpdateError('rate limited'));
    GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: true,
      state: 'behind',
      retryable: true,
      polls: 1,
      pollError: 'rate limited',
    });
  });

  it('FR2 keeps the update when the first re-read fails', async () => {
    MergeabilityService.check
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockRejectedValueOnce(new ReviewUpdateError('rate limited'));
    GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: true,
      state: 'behind',
      retryable: true,
      polls: 0,
      pollError: 'rate limited',
    });
  });

  it('NFR1 caps the total poll budget below the request timeout', async () => {
    process.env.MERGE_UPDATE_POLL_ATTEMPTS = '10';
    process.env.MERGE_UPDATE_POLL_SECONDS = '10';
    try {
      MergeabilityService.check.mockResolvedValue(merge({ state: 'behind' }));
      GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

      const result = await service.update(1, 42);

      expect(result).toMatchObject({ retryable: true, polls: 2 });
      expect(service.sleep).toHaveBeenCalledTimes(2);
      expect(service.sleep).toHaveBeenCalledWith(10000);
    } finally {
      delete process.env.MERGE_UPDATE_POLL_ATTEMPTS;
      delete process.env.MERGE_UPDATE_POLL_SECONDS;
    }
  });

  it('NFR1 honors a single poll attempt without sleeping', async () => {
    process.env.MERGE_UPDATE_POLL_ATTEMPTS = '1';
    try {
      MergeabilityService.check.mockResolvedValue(merge({ state: 'behind' }));
      GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

      const result = await service.update(1, 42);

      expect(result).toMatchObject({ retryable: true, polls: 0 });
      expect(service.sleep).not.toHaveBeenCalled();
    } finally {
      delete process.env.MERGE_UPDATE_POLL_ATTEMPTS;
    }
  });

  it('NFR1 clamps the poll settings', () => {
    try {
      process.env.MERGE_UPDATE_POLL_ATTEMPTS = '0';
      expect(BranchUpdateModule.pollAttempts()).toBe(1);
      process.env.MERGE_UPDATE_POLL_ATTEMPTS = '99';
      expect(BranchUpdateModule.pollAttempts()).toBe(10);
      process.env.MERGE_UPDATE_POLL_ATTEMPTS = 'abc';
      expect(BranchUpdateModule.pollAttempts()).toBe(3);

      process.env.MERGE_UPDATE_POLL_SECONDS = '0';
      expect(BranchUpdateModule.pollSeconds()).toBe(1);
      process.env.MERGE_UPDATE_POLL_SECONDS = '99';
      expect(BranchUpdateModule.pollSeconds()).toBe(10);
      process.env.MERGE_UPDATE_POLL_SECONDS = 'abc';
      expect(BranchUpdateModule.pollSeconds()).toBe(2);
    } finally {
      delete process.env.MERGE_UPDATE_POLL_ATTEMPTS;
      delete process.env.MERGE_UPDATE_POLL_SECONDS;
    }
  });

  it('does not label a provider failure as a conflict', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ state: 'behind' }));
    GitProjectService.updateReviewBranch.mockRejectedValue(
      new ReviewUpdateError('rate limited', { retryable: true }));

    await expect(service.update(1, 42))
      .rejects.toBeInstanceOf(ReviewUpdateError);
  });

  it('marks an unknown post-update state as retryable', async () => {
    MergeabilityService.check
      .mockResolvedValueOnce(merge({ state: 'behind' }))
      .mockResolvedValueOnce(merge({ state: 'unknown' }));
    GitProjectService.updateReviewBranch.mockResolvedValue({ updated: true });

    const result = await service.update(1, 42);

    expect(result).toMatchObject({
      updated: true, state: 'unknown', retryable: true,
    });
  });
});
