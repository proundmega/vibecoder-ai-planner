const { ReviewerIdentityService } = require('../services/ReviewerIdentityService');

describe('ReviewerIdentityService (fg-151 FR1)', () => {
  it('derives the configured model/provider from the authenticated runtime and keeps session id', async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rows: [{ model: 'reviewer-model', provider_type: 'opencode-go' }],
      }),
    };
    const service = new ReviewerIdentityService({ db });

    const identity = await service.resolve(
      { runtime: { id: 3 }, agent: { id: 9 } },
      { provider: 'request-provider', model: 'request-model', sessionId: 'ses-review-1' }
    );

    expect(identity).toEqual({
      reviewerRuntimeId: 3,
      reviewerSessionId: 'ses-review-1',
      reviewerKind: 'agent',
      provider: 'opencode-go',
      model: 'reviewer-model',
    });
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM agent_runtimes r'),
      [3]
    );
  });

  it('keeps body fallbacks for legacy test callers and marks humans as human', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const service = new ReviewerIdentityService({ db });

    await expect(service.resolve({ agent: { id: 7 } }, {
      provider: 'opencode', model: 'legacy-model',
    })).resolves.toMatchObject({
      reviewerRuntimeId: null,
      reviewerKind: 'agent',
      provider: 'opencode',
      model: 'legacy-model',
    });
    await expect(service.resolve({}, { provider: 'opencode', model: 'm' })).resolves.toMatchObject({
      reviewerRuntimeId: null,
      reviewerKind: 'human',
      provider: 'opencode',
      model: 'm',
    });
  });

  it('validates the optional session id and bounds text fields', async () => {
    const db = { query: jest.fn() };
    const service = new ReviewerIdentityService({ db });

    await expect(service.resolve({}, { sessionId: 'x'.repeat(256) }))
      .rejects.toThrow('sessionId exceeds 255 characters');
    await expect(service.resolve({}, { sessionId: 12 }))
      .rejects.toThrow('sessionId must be a non-empty string');
    expect(db.query).not.toHaveBeenCalled();
  });
});
