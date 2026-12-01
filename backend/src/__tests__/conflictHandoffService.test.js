jest.mock('../services/MergeabilityService', () => ({
  check: jest.fn(),
}));
jest.mock('../services/FixRequestService', () => ({
  createOrEnsure: jest.fn(),
}));
jest.mock('../services/FixDispatchService', () => ({
  assertCanCreate: jest.fn(),
}));

const MergeabilityService = require('../services/MergeabilityService');
const FixRequestService = require('../services/FixRequestService');
const FixDispatchService = require('../services/FixDispatchService');
const { ConflictHandoffService, ACTIONS } = require('../services/ConflictHandoffService');
const { ConflictError, ValidationError } = require('../errors/HttpError');

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const REQUEST = { id: 'req-1', state: 'queued', reviewed_sha: HEAD };

function merge(overrides = {}) {
  return {
    ticketId: 42,
    reviewNumber: 7,
    provider: 'github',
    state: 'conflict',
    headSha: HEAD,
    baseSha: OTHER,
    ...overrides,
  };
}

describe('ConflictHandoffService (fg-36b2)', () => {
  const service = new ConflictHandoffService();

  beforeEach(() => {
    jest.clearAllMocks();
    MergeabilityService.check.mockResolvedValue(merge());
    FixDispatchService.assertCanCreate.mockResolvedValue('auto');
  });

  it('asks for regeneration when only lockfiles conflict', async () => {
    const result = await service.report(1, 42, {
      headSha: HEAD,
      files: ['package-lock.json', 'frontend/yarn.lock'],
    });

    expect(result).toMatchObject({
      state: 'lockfile',
      action: ACTIONS.REGENERATE,
      headSha: HEAD,
      baseSha: OTHER,
      lockfiles: ['package-lock.json', 'frontend/yarn.lock'],
      sources: [],
    });
    expect(FixDispatchService.assertCanCreate).not.toHaveBeenCalled();
    expect(FixRequestService.createOrEnsure).not.toHaveBeenCalled();
  });

  it('hands a source conflict to the fixer with the conflicting paths', async () => {
    FixRequestService.createOrEnsure.mockResolvedValue({
      request: REQUEST,
      created: true,
    });

    const result = await service.report(1, 42, {
      headSha: HEAD,
      files: ['package-lock.json', 'src/app.js', 'docs/readme.md'],
      provider: 'forgejo',
      actorId: 5,
    });

    expect(result).toMatchObject({
      state: 'source',
      action: ACTIONS.FIXER,
      created: true,
      request: REQUEST,
      sources: ['src/app.js', 'docs/readme.md'],
    });
    expect(FixDispatchService.assertCanCreate).toHaveBeenCalledWith(42, 'reviewer');
    const [ticketId, input, options] = FixRequestService.createOrEnsure.mock.calls[0];
    expect(ticketId).toBe(42);
    expect(input.feedback).toContain('src/app.js');
    expect(input.feedback).toContain('docs/readme.md');
    // The lockfile is regenerated, so it is not a fixer instruction.
    expect(input.feedback).not.toContain('package-lock.json');
    expect(input.feedback.length).toBeLessThanOrEqual(4000);
    expect(options).toMatchObject({
      actorId: 5,
      phaseMetadata: { conflict: { headSha: HEAD, files: 2 } },
    });
  });

  it('reports an escalation instead of a request when the round cap is hit', async () => {
    FixRequestService.createOrEnsure.mockResolvedValue({
      escalated: true,
      reason: 'max_rounds',
      round: 2,
    });

    const result = await service.report(1, 42, { files: ['src/app.js'] });

    expect(result).toMatchObject({
      state: 'source',
      action: ACTIONS.ESCALATE,
      reason: 'max_rounds',
      round: 2,
    });
    expect(result.request).toBeUndefined();
  });

  it('is idempotent while a fix request is active', async () => {
    FixRequestService.createOrEnsure.mockResolvedValue({
      request: REQUEST,
      created: false,
    });

    const result = await service.report(1, 42, { files: ['src/app.js'] });

    expect(result).toMatchObject({ action: ACTIONS.FIXER, created: false });
  });

  it('refuses a report for a head that already moved', async () => {
    await expect(service.report(1, 42, {
      headSha: OTHER,
      files: ['src/app.js'],
    })).rejects.toBeInstanceOf(ConflictError);
    expect(FixRequestService.createOrEnsure).not.toHaveBeenCalled();
  });

  it('refuses a source hand-off when no head is known yet', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ headSha: null }));

    await expect(service.report(1, 42, { files: ['src/app.js'] }))
      .rejects.toBeInstanceOf(ConflictError);
    expect(FixRequestService.createOrEnsure).not.toHaveBeenCalled();
  });

  it('rejects a provider without a review request', async () => {
    MergeabilityService.check.mockResolvedValue(merge({ state: 'unsupported' }));

    await expect(service.report(1, 42, { files: ['src/app.js'] }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('keeps the dispatch-mode refusal', async () => {
    FixDispatchService.assertCanCreate.mockRejectedValue(
      new ConflictError('Automatic fix dispatch requires FIX_LOOP_MODE=auto'));

    await expect(service.report(1, 42, { files: ['src/app.js'] }))
      .rejects.toThrow(/FIX_LOOP_MODE=auto/);
    expect(FixRequestService.createOrEnsure).not.toHaveBeenCalled();
  });

  it('falls back to manual when the report has no usable path', async () => {
    const result = await service.report(1, 42, { files: [] });

    expect(result).toMatchObject({
      state: 'unknown',
      action: ACTIONS.MANUAL,
      reason: 'no_conflict_files',
    });
    expect(FixRequestService.createOrEnsure).not.toHaveBeenCalled();
  });
});
