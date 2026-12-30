const { ReviewGateService } = require('../services/ReviewGateService');

const HEAD = 'a'.repeat(40);

function attempt(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    ticket_id: 28,
    reviewed_sha: HEAD,
    status: 'completed',
    review_pass: 'primary',
    verdict: 'approve',
    provider: 'opencode-go',
    model: 'review-model',
    reviewer_kind: 'agent',
    reviewer_runtime_id: 2,
    reviewer_session_id: null,
    ...overrides,
  };
}

function writer(overrides = {}) {
  return {
    runtime_id: 1,
    session_id: 'ses-writer',
    provider: 'opencode-go',
    model: 'writer-model',
    ...overrides,
  };
}

function settings(overrides = {}) {
  return {
    review_gate_mode: 'enforce',
    review_require_distinct_session: true,
    review_require_distinct_model: false,
    review_require_agent_reviewer: true,
    ...overrides,
  };
}

function fakeDb({
  projectRow = settings(),
  primary = attempt(),
  finalized = [],
  second = [],
  writers = [writer()],
  qaProfile = null,
  qaRows = [],
} = {}) {
  return {
    query: jest.fn(async (sql) => {
      if (sql.includes('FROM projects')) return { rows: projectRow ? [projectRow] : [] };
      if (sql.includes('FROM tickets t')) {
        return { rows: qaProfile ? [{ project_id: 28, profile_id: 'p', profile: qaProfile }] : [] };
      }
      if (sql.includes('FROM qa_verifications')) return { rows: qaRows };
      if (sql.includes("review_pass = 'primary'")) return { rows: primary ? [primary] : [] };
      if (sql.includes("review_pass = 'second'")) return { rows: second };
      if (sql.includes('FROM ticket_review_pass_events')) return { rows: finalized };
      if (sql.includes('FROM harness_runs')) return { rows: writers };
      return { rows: [] };
    }),
  };
}

describe('ReviewGateService (fg-151 FR2)', () => {
  it('approves a completed agent review with a distinct runtime session and same account', async () => {
    const service = new ReviewGateService({ db: fakeDb() });

    const result = await service.assertMergeable(28, 28, HEAD);

    expect(result).toMatchObject({
      mode: 'enforce',
      state: 'approved',
      approved: true,
      reason: null,
      reviewedSha: HEAD,
      attemptId: attempt().id,
      reviewer: {
        kind: 'agent',
        runtimeId: 2,
        provider: 'opencode-go',
        model: 'review-model',
      },
      writer: {
        runtimeIds: ['1'],
        sessionIds: ['ses-writer'],
        models: ['writer-model'],
      },
    });
  });

  it('blocks missing, unapproved, human and identity-less reviewers', async () => {
    const cases = [
      [{ primary: null }, 'review_required'],
      [{ primary: attempt({ verdict: 'request_changes' }) }, 'review_not_approved'],
      [{ primary: attempt({ reviewer_kind: 'human' }) }, 'reviewer_not_agent'],
      [{ primary: attempt({ reviewer_kind: null }) }, 'reviewer_identity_missing'],
      [{ primary: attempt({ reviewer_runtime_id: null }) }, 'reviewer_identity_missing'],
    ];
    for (const [options, reason] of cases) {
      const service = new ReviewGateService({ db: fakeDb(options) });
      await expect(service.assertMergeable(28, 28, HEAD))
        .rejects.toMatchObject({
          statusCode: 409,
          details: { reason, reviewGate: { state: 'blocked', reason } },
        });
    }
  });

  it('blocks a reviewer session that matches a writer runtime or explicit session id', async () => {
    const sameRuntime = new ReviewGateService({
      db: fakeDb({ primary: attempt({ reviewer_runtime_id: 1 }) }),
    });
    await expect(sameRuntime.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({
        state: 'blocked',
        reason: 'reviewer_session_not_distinct',
      });

    const sameSession = new ReviewGateService({
      db: fakeDb({ primary: attempt({ reviewer_session_id: 'ses-writer' }) }),
    });
    await expect(sameSession.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({
        state: 'blocked',
        reason: 'reviewer_session_not_distinct',
      });
  });

  it('enforces distinct model only when configured and fails closed on unknown models', async () => {
    const sameModel = new ReviewGateService({
      db: fakeDb({
        projectRow: settings({ review_require_distinct_model: true }),
        primary: attempt({ model: 'writer-model' }),
      }),
    });
    await expect(sameModel.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({ reason: 'reviewer_model_not_distinct' });

    const differentModel = new ReviewGateService({
      db: fakeDb({
        projectRow: settings({ review_require_distinct_model: true }),
        primary: attempt({ model: 'review-model' }),
      }),
    });
    await expect(differentModel.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({ state: 'approved' });

    const unknown = new ReviewGateService({
      db: fakeDb({
        projectRow: settings({ review_require_distinct_model: true }),
        primary: attempt({ model: null }),
      }),
    });
    await expect(unknown.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({ reason: 'reviewer_model_unverifiable' });

    const defaultPolicy = new ReviewGateService({
      db: fakeDb({ primary: attempt({ model: 'writer-model' }) }),
    });
    await expect(defaultPolicy.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({ state: 'approved' });
  });

  it('blocks non-approved finalized or second-pass reviews', async () => {
    const finalized = new ReviewGateService({
      db: fakeDb({ finalized: [{ reason: 'blocked', mode: 'blocking' }] }),
    });
    await expect(finalized.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({ reason: 'review_second_pass_blocked' });

    const second = new ReviewGateService({
      db: fakeDb({ second: [{ verdict: 'request_changes' }] }),
    });
    await expect(second.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({ reason: 'review_second_pass_blocked' });

    const approvedFinal = new ReviewGateService({
      db: fakeDb({
        finalized: [{ reason: 'approve', mode: 'advisory' }],
        second: [{ verdict: 'request_changes' }],
      }),
    });
    await expect(approvedFinal.evaluate(28, 28, HEAD))
      .resolves.toMatchObject({ state: 'approved' });
  });

  it('supports off, warn and enforce modes', async () => {
    const off = new ReviewGateService({ db: fakeDb({ projectRow: settings({ review_gate_mode: 'off' }) }) });
    const offResult = await off.assertMergeable(28, 28, HEAD);
    expect(offResult).toMatchObject({ mode: 'off', state: 'disabled', required: false });

    const warnLog = { warn: jest.fn() };
    const warn = new ReviewGateService({
      db: fakeDb({ projectRow: settings({ review_gate_mode: 'warn' }), primary: null }),
      log: warnLog,
    });
    const warnResult = await warn.assertMergeable(28, 28, HEAD);
    expect(warnResult).toMatchObject({ mode: 'warn', state: 'blocked', reason: 'review_required' });
    expect(warnLog.warn).toHaveBeenCalledWith(expect.stringContaining('review_required'));

    const enforce = new ReviewGateService({ db: fakeDb({ primary: null }) });
    await expect(enforce.assertMergeable(28, 28, HEAD))
      .rejects.toMatchObject({ statusCode: 409, details: { reason: 'review_required' } });
  });

  it('enforces required behavioral QA only when the active profile requires it', async () => {
    const requiredProfile = { qa: { enabled: true, required: true } };

    const missing = new ReviewGateService({
      db: fakeDb({ qaProfile: requiredProfile, qaRows: [] }),
    });
    await expect(missing.evaluate(28, 28, HEAD)).resolves.toMatchObject({
      state: 'blocked',
      reason: 'qa_required',
      qa: { required: true, passed: false, reason: 'qa_required' },
    });

    const passed = new ReviewGateService({
      db: fakeDb({
        qaProfile: requiredProfile,
        qaRows: [{ id: 'qa-1', status: 'completed', verdict: 'pass' }],
      }),
    });
    const passedResult = await passed.evaluate(28, 28, HEAD);
    expect(passedResult).toMatchObject({
      state: 'approved',
      approved: true,
      qa: { required: true, passed: true, verdict: 'pass' },
    });
    expect(passedResult.qa.required).toBe(true);

    const failed = new ReviewGateService({
      db: fakeDb({
        qaProfile: requiredProfile,
        qaRows: [{ id: 'qa-1', status: 'completed', verdict: 'fail' }],
      }),
    });
    await expect(failed.evaluate(28, 28, HEAD)).resolves.toMatchObject({
      state: 'blocked',
      reason: 'qa_not_passed',
    });

    const disabled = new ReviewGateService({
      db: fakeDb({ qaProfile: { qa: { enabled: false, required: false } }, primary: null }),
    });
    await expect(disabled.evaluate(28, 28, HEAD)).resolves.toMatchObject({
      reason: 'review_required',
      qa: { required: false, passed: true },
    });
  });

  it('uses strict policy defaults when a project row is absent', async () => {
    const service = new ReviewGateService({ db: fakeDb({ projectRow: null }) });
    await expect(service.settings(28)).resolves.toEqual({
      mode: 'enforce',
      requireDistinctSession: true,
      requireDistinctModel: false,
      requireAgentReviewer: true,
    });
  });
});
