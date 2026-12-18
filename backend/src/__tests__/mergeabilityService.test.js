jest.mock('../services/GitProjectService', () => ({
  getReviewRequest: jest.fn(),
}));
jest.mock('../services/ReviewGateService', () => ({
  evaluate: jest.fn(),
}));

const GitProjectService = require('../services/GitProjectService');
const ReviewGateService = require('../services/ReviewGateService');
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
    ReviewGateService.evaluate.mockResolvedValue({
      mode: 'enforce',
      state: 'approved',
      approved: true,
      reason: null,
    });
  });

  it.each([
    // GitHub
    ['github', 'clean', true, 'clean'],
    ['github', 'dirty', false, 'conflict'],
    ['github', 'behind', true, 'behind'],
    ['github', 'blocked', false, 'blocked'],
    ['github', 'unstable', true, 'unstable'],
    ['github', 'draft', true, 'draft'],
    ['github', 'has_hooks', false, 'blocked'],
    ['github', 'unknown', null, 'unknown'],
    // GitLab detailed_merge_status / legacy merge_status
    ['gitlab', 'mergeable', true, 'clean'],
    ['gitlab', 'can_be_merged', true, 'clean'],
    ['gitlab', 'conflict', false, 'conflict'],
    ['gitlab', 'need_rebase', true, 'behind'],
    ['gitlab', 'behind', true, 'behind'],
    ['gitlab', 'ci_must_pass', true, 'blocked'],
    ['gitlab', 'ci_still_running', true, 'unstable'],
    ['gitlab', 'external_status_checks', true, 'unstable'],
    ['gitlab', 'status_checks_must_pass', true, 'blocked'],
    ['gitlab', 'blocked_status', true, 'blocked'],
    ['gitlab', 'merge_request_blocked', true, 'blocked'],
    ['gitlab', 'not_approved', true, 'blocked'],
    ['gitlab', 'discussions_not_resolved', true, 'blocked'],
    ['gitlab', 'requested_changes', true, 'blocked'],
    ['gitlab', 'security_policy', true, 'blocked'],
    ['gitlab', 'policies_denied', true, 'blocked'],
    ['gitlab', 'jira_association_missing', true, 'blocked'],
    ['gitlab', 'title_regex', true, 'blocked'],
    ['gitlab', 'merge_time', true, 'blocked'],
    ['gitlab', 'commits_status', true, 'unstable'],
    ['gitlab', 'draft_status', true, 'draft'],
    ['gitlab', 'checking', true, 'unknown'],
    ['gitlab', 'unchecked', true, 'unknown'],
    ['gitlab', 'preparing', true, 'unknown'],
    ['gitlab', 'waiting_for_mergeability', true, 'unknown'],
    // Generic cannot-merge states use has_conflicts and never become clean
    ['gitlab', 'not_mergeable', false, 'conflict'],
    ['gitlab', 'not_mergeable', true, 'blocked'],
    ['gitlab', 'cannot_be_merged', false, 'conflict'],
    ['gitlab', 'cannot_be_merged', true, 'blocked'],
    ['gitlab', 'cannot_be_merged_recheck', false, 'conflict'],
    ['gitlab', 'cannot_be_merged_recheck', true, 'blocked'],
  ])('maps %s %s to %s', (provider, raw, mergeable, expected) => {
    const normalized = service.normalize(review({
      provider,
      mergeableState: raw,
      mergeable,
    }));
    expect(normalized.state).toBe(expected);
  });

  it('reports an already-merged review as merged, not unknown', () => {
    // GitHub: a closed PR with merged=true. GitLab: state=merged.
    expect(service.normalize(review({ state: 'closed', merged: true })))
      .toMatchObject({ state: 'merged', merged: true });
    expect(service.normalize(review({ provider: 'gitlab', state: 'merged' })))
      .toMatchObject({ state: 'merged', merged: true });
    expect(service.normalize(review({
      state: 'closed', merged: false, mergeableState: 'unknown',
    }))).toMatchObject({ state: 'unknown', merged: false });
  });

  it('never treats an unrecognized GitLab state as clean', () => {
    expect(service.normalize(review({
      provider: 'gitlab',
      mergeableState: 'brand_new_state',
      mergeable: true,
    })).state).toBe('unknown');

    expect(service.normalize(review({
      provider: 'gitlab',
      mergeableState: null,
      mergeable: true,
    })).state).toBe('unknown');
  });

  it('never treats an unrecognized state as clean', () => {
    expect(service.normalize(review({
      mergeableState: 'brand_new_state',
      mergeable: true,
    })).state).toBe('unknown');
  });

  it('falls back to the mergeable boolean only when the state is missing', () => {
    expect(service.normalize(review({
      provider: 'github', mergeableState: null, mergeable: true,
    })).state).toBe('clean');
    expect(service.normalize(review({
      provider: 'github', mergeableState: null, mergeable: false,
    })).state).toBe('conflict');
    expect(service.normalize(review({
      provider: 'github', mergeableState: null, mergeable: null,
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
      headRef: 'feat/x',
      headSha: 'a'.repeat(40),
    });
    expect(normalized.checkedAt).toEqual(expect.any(String));

    expect(service.normalize(null)).toMatchObject({
      state: 'unsupported',
      mergeable: null,
      headRef: null,
      ticketId: null,
    });
  });

  it('asks the project service for the ticket review', async () => {
    GitProjectService.getReviewRequest.mockResolvedValue(review());

    const result = await service.check(1, 42, { provider: 'github' });

    expect(GitProjectService.getReviewRequest).toHaveBeenCalledWith(
      1, 42, { provider: 'github' });
    expect(result.state).toBe('clean');
    expect(result.reviewGate).toMatchObject({ state: 'approved' });
    expect(ReviewGateService.evaluate).toHaveBeenCalledWith(1, 42, 'a'.repeat(40));
  });

  it('exposes the blocked review gate status and supports skipping it', async () => {
    GitProjectService.getReviewRequest.mockResolvedValue(review());
    ReviewGateService.evaluate.mockResolvedValueOnce({
      mode: 'enforce',
      state: 'blocked',
      approved: false,
      reason: 'review_required',
    });

    const blocked = await service.check(1, 42);
    expect(blocked.reviewGate).toMatchObject({
      state: 'blocked',
      reason: 'review_required',
    });

    ReviewGateService.evaluate.mockClear();
    const skipped = await service.check(1, 42, { includeReviewGate: false });
    expect(skipped.reviewGate).toBeUndefined();
    expect(ReviewGateService.evaluate).not.toHaveBeenCalled();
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
