const { MergeService } = require('../services/MergeService');
const HarnessAuditService = require('../services/HarnessAuditService');
const RequirementTraceService = require('../services/RequirementTraceService');
const { TraceabilityGateError } = require('../errors/HttpError');

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const TICKET_ID = 28;
const PROJECT_ID = 28;

function ticket(overrides = {}) {
  return {
    id: TICKET_ID,
    project_id: PROJECT_ID,
    phase: 'human_approval',
    reviewed_sha: HEAD,
    pr_url: 'https://github.com/acme/gtd/pull/28',
    ...overrides,
  };
}

function review(overrides = {}) {
  return {
    number: 28,
    url: 'https://github.com/acme/gtd/pull/28',
    state: 'open',
    merged: false,
    mergeCommitSha: null,
    headSha: HEAD,
    baseBranch: 'main',
    baseSha: BASE,
    provider: 'github',
    ...overrides,
  };
}

function setup({
  ticketRow = ticket(),
  reviewRow = review(),
  checks = { headSha: HEAD, state: 'success', checks: [{ name: 'test', state: 'success' }] },
  mergeResult = { merged: true, sha: MERGED, method: 'squash' },
  phaseHistory = {
    id: 'ph-1',
    actor_type: 'user',
    actor_id: 'user-2',
    created_at: '2026-12-01T10:00:00.000Z',
  },
  config = {},
  ci = undefined,
  reviewGate = null,
  internalMergeRow = null,
} = {}) {
  const client = {
    query: jest.fn(async (sql) => {
      if (/FROM tickets/.test(sql)) {
        return { rows: ticketRow ? [ticketRow] : [] };
      }
      if (/FROM ticket_phases/.test(sql)) {
        return { rows: phaseHistory ? [phaseHistory] : [] };
      }
      if (/FROM merge_queue/.test(sql)) {
        return { rows: internalMergeRow ? [internalMergeRow] : [] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = {
    connect: jest.fn().mockResolvedValue(client),
    query: jest.fn(async (sql) => {
      if (/FROM tickets/.test(sql)) {
        return { rows: ticketRow ? [{ pr_url: ticketRow.pr_url }] : [] };
      }
      return { rows: [] };
    }),
  };
  const git = {
    getReviewRequest: jest.fn().mockResolvedValue(reviewRow),
    getReviewChecks: jest.fn().mockResolvedValue(checks),
    mergeReview: jest.fn().mockResolvedValue(mergeResult),
  };
  const events = { recordMerge: jest.fn().mockResolvedValue({ event: {} }) };
  const phase = {
    transition: jest.fn().mockResolvedValue({ toPhase: 'done' }),
    reconcileMerged: jest.fn().mockResolvedValue({ toPhase: 'done' }),
  };
  const metrics = { recordMerge: jest.fn() };
  const log = { warn: jest.fn() };
  const gate = reviewGate || {
    assertMergeable: jest.fn().mockResolvedValue({
      mode: 'enforce',
      state: 'approved',
      approved: true,
      reason: null,
      reviewedSha: HEAD,
    }),
    evaluate: jest.fn().mockResolvedValue({
      mode: 'enforce',
      state: 'approved',
      approved: true,
      reason: null,
      reviewedSha: HEAD,
    }),
  };
  const service = new MergeService({
    pool,
    git,
    events,
    phase,
    metrics,
    config: {
      MERGE_REQUIRE_CHECKS: 'true',
      MERGE_METHOD: 'squash',
      ...config,
    },
    log,
    reviewGate: gate,
    ...(ci ? { ci } : {}),
  });
  return { service, client, pool, git, events, phase, metrics, log, reviewGate: gate };
}

describe('MergeService (fg-36c1)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('re-checks the requirement trace gate at the approved head', async () => {
    const spy = jest.spyOn(RequirementTraceService, 'assertGate')
      .mockResolvedValue({ allowed: true, blocked: false, mode: 'warn' });
    const { service, client } = setup();

    await service.merge(PROJECT_ID, TICKET_ID, { actorId: 'user-1' });

    expect(spy).toHaveBeenCalledWith(TICKET_ID, expect.objectContaining({
      sha: HEAD,
      actor: expect.objectContaining({ type: 'user', userId: 'user-1' }),
      db: client,
    }));
  });

  it('an enforced trace gap blocks the merge before the provider call', async () => {
    jest.spyOn(RequirementTraceService, 'assertGate')
      .mockRejectedValue(new TraceabilityGateError('gaps', { gaps: 1 }));
    const { service, git, client } = setup();

    await expect(service.merge(PROJECT_ID, TICKET_ID, { actorId: 'user-1' }))
      .rejects.toMatchObject({ code: 'TRACEABILITY_GATE_BLOCKED' });

    expect(git.mergeReview).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
  });

  it('rejects a stale trace snapshot at the merge head even in warn mode', async () => {
    jest.spyOn(RequirementTraceService, 'assertGate')
      .mockResolvedValue({ allowed: true, blocked: true, stale: true, evidenceSha: 'd'.repeat(40) });
    const { service, git } = setup();

    await expect(service.merge(PROJECT_ID, TICKET_ID, { actorId: 'user-1' }))
      .rejects.toMatchObject({ details: { reason: 'trace_stale' } });

    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('records through the real HarnessAuditService by default', async () => {
    const { client, git, phase, reviewGate } = setup();
    const spy = jest.spyOn(HarnessAuditService, 'recordMerge')
      .mockResolvedValue({ event: {} });
    const service = new MergeService({
      pool: { connect: jest.fn().mockResolvedValue(client) },
      git,
      phase,
      reviewGate,
      config: { MERGE_REQUIRE_CHECKS: 'true', MERGE_METHOD: 'squash' },
      log: { warn: jest.fn() },
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID, { actorId: 'user-1' });

    expect(result.auditRecorded).toBe(true);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      actorType: 'human',
      actorId: 'user-1',
      dedupeKey: `merge:${PROJECT_ID}:28:${MERGED}`,
      payload: expect.objectContaining({ mergeCommitSha: MERGED }),
    }));
  });

  it('FR1 records the merge-queue id when the queue calls the merge', async () => {
    const { service, events } = setup();

    const result = await service.merge(PROJECT_ID, TICKET_ID, {
      actorId: 'user-1',
      mergeQueueId: '11111111-1111-4111-8111-111111111111',
    });

    expect(result.merged).toBe(true);
    expect(events.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      payload: expect.objectContaining({
        mergeQueueId: '11111111-1111-4111-8111-111111111111',
      }),
    }));
  });

  it('merges an approved review, audits it and moves the ticket to done', async () => {
    const { service, client, git, events, phase, metrics } = setup();

    const result = await service.merge(PROJECT_ID, TICKET_ID, {
      expectedHeadSha: HEAD,
      actorId: 'user-1',
    });

    expect(metrics.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'merged',
      provider: 'github',
      durationSeconds: expect.any(Number),
    }));
    expect(result).toMatchObject({
      merged: true,
      alreadyMerged: false,
      method: 'squash',
      headSha: HEAD,
      mergeCommitSha: MERGED,
      checks: { required: true, state: 'success' },
      auditRecorded: true,
      ticketPhase: 'done',
      warning: null,
    });
    expect(client.query).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      [`merge:${PROJECT_ID}`]
    );
    expect(git.mergeReview).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, {
      method: 'squash',
      expectedHeadSha: HEAD,
      provider: null,
    });
    expect(events.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      actorType: 'human',
      actorId: 'user-1',
      beforeSha: BASE,
      afterSha: MERGED,
      prUrl: 'https://github.com/acme/gtd/pull/28',
      dedupeKey: `merge:${PROJECT_ID}:28:${MERGED}`,
      payload: expect.objectContaining({
        prNumber: 28,
        headSha: HEAD,
        mergeCommitSha: MERGED,
        mergeQueueId: null,
        approval: expect.objectContaining({
          phase: 'human_approval',
          reviewedSha: HEAD,
          phaseHistory: {
            id: 'ph-1',
            actorType: 'user',
            actorId: 'user-2',
            at: '2026-12-01T10:00:00.000Z',
          },
          mergeActorId: 'user-1',
        }),
      }),
    }));
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("SET pr_state = 'merged'"),
      [TICKET_ID, false]
    );
    expect(phase.transition).toHaveBeenCalledWith(
      TICKET_ID,
      'done',
      'human',
      'user-1',
      expect.objectContaining({ mergeCommitSha: MERGED }),
      { skipCompletionGate: true }
    );
  });

  it('refuses a ticket that is not in human_approval', async () => {
    const { service, git } = setup({ ticketRow: ticket({ phase: 'review' }) });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { phase: 'review' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('refuses when the review head moved since approval', async () => {
    const { service, git } = setup({
      reviewRow: review({ headSha: 'd'.repeat(40) }),
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { approvedHeadSha: HEAD, currentHeadSha: 'd'.repeat(40) },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('refuses a different expected head pin', async () => {
    const { service, git } = setup();

    await expect(service.merge(PROJECT_ID, TICKET_ID, {
      expectedHeadSha: 'e'.repeat(40),
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('reconciles an already-merged review at the approved head as external', async () => {
    const { service, client, git, phase, metrics, events, reviewGate } = setup({
      reviewRow: review({ merged: true, mergeCommitSha: MERGED }),
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      merged: true,
      alreadyMerged: true,
      externalMerge: true,
      externalMergeDetails: {
        observedHeadSha: HEAD,
        approvedHeadSha: HEAD,
        headMatched: true,
      },
      mergeCommitSha: MERGED,
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
    expect(reviewGate.assertMergeable).not.toHaveBeenCalled();
    expect(phase.reconcileMerged).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({
        actorType: 'human',
        metadata: expect.objectContaining({
          source: 'external_merge_reconcile',
          externalMerge: true,
          headMatched: true,
        }),
      })
    );
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('external_merge'),
      [TICKET_ID, true]
    );
    expect(metrics.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'already_merged',
    }));
    expect(events.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'review was merged externally; ticket reconciled',
      payload: expect.objectContaining({
        alreadyMerged: true,
        externalMerge: true,
        externalMergeDetails: expect.objectContaining({ headMatched: true }),
      }),
    }));
  });

  it('reconciles a provider-merged review at a moved head as external without blocking', async () => {
    const { service, git, phase, events } = setup({
      reviewRow: review({
        merged: true,
        mergeCommitSha: MERGED,
        headSha: 'd'.repeat(40),
      }),
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      merged: true,
      alreadyMerged: true,
      externalMerge: true,
      externalMergeDetails: {
        observedHeadSha: 'd'.repeat(40),
        approvedHeadSha: HEAD,
        headMatched: false,
      },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
    expect(phase.reconcileMerged).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({
        metadata: expect.objectContaining({
          externalMerge: true,
          headMatched: false,
        }),
      })
    );
    expect(events.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({
        externalMergeDetails: expect.objectContaining({ headMatched: false }),
      }),
    }));
  });

  it('reconciles a provider-merged review even with a different expected head pin', async () => {
    const { service, phase } = setup({
      reviewRow: review({ merged: true, mergeCommitSha: MERGED }),
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID, {
      expectedHeadSha: 'e'.repeat(40),
    });

    expect(result).toMatchObject({ merged: true, alreadyMerged: true, externalMerge: true });
    expect(phase.reconcileMerged).toHaveBeenCalled();
  });

  it('marks an internally recorded merged queue row as not external', async () => {
    const { service, events } = setup({
      reviewRow: review({ merged: true, mergeCommitSha: MERGED }),
      internalMergeRow: { id: 'queue-1' },
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      merged: true,
      alreadyMerged: true,
      externalMerge: false,
    });
    expect(events.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'review already merged; ticket reconciled',
      payload: expect.objectContaining({ externalMerge: false }),
    }));
  });

  it('FR3 blocks the merge when the review attestation gate is not approved in enforce mode', async () => {
    const reviewGate = {
      assertMergeable: jest.fn().mockRejectedValue(Object.assign(
        new Error('A completed reviewer approval is required for the current head SHA'),
        {
          statusCode: 409,
          code: 'CONFLICT',
          details: { reason: 'review_required', reviewGate: { state: 'blocked', reason: 'review_required' } },
        }
      )),
    };
    const { service, git, client } = setup({ reviewGate });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'review_required' },
    });
    expect(git.getReviewChecks).not.toHaveBeenCalled();
    expect(git.mergeReview).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
  });

  it('warn mode allows the merge and records the blocked gate evidence', async () => {
    const blockedGate = {
      mode: 'warn',
      state: 'blocked',
      approved: false,
      reason: 'review_required',
      reviewedSha: HEAD,
    };
    const reviewGate = { assertMergeable: jest.fn().mockResolvedValue(blockedGate) };
    const { service, git, events } = setup({ reviewGate });

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result.merged).toBe(true);
    expect(result.reviewGate).toEqual(blockedGate);
    expect(git.mergeReview).toHaveBeenCalled();
    expect(events.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ reviewGate: blockedGate }),
    }));
  });

  it('refuses a closed, unmerged review', async () => {
    const { service, git } = setup({ reviewRow: review({ state: 'closed' }) });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('refuses a provider review that is not the ticket PR', async () => {
    const { service, git, phase, events } = setup({
      ticketRow: ticket({
        pr_url: 'https://gitlab.com/acme/gtd/-/merge_requests/28',
      }),
      reviewRow: review({ provider: 'github' }),
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID, {
      provider: 'github',
    })).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'review_pr_mismatch' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
    expect(phase.transition).not.toHaveBeenCalled();
    expect(events.recordMerge).not.toHaveBeenCalled();
  });

  it('refuses a checks view for another repository PR', async () => {
    const { service } = setup({
      ticketRow: ticket({
        pr_url: 'https://gitlab.com/acme/gtd/-/merge_requests/28',
      }),
      reviewRow: review({ provider: 'github' }),
    });

    await expect(service.checks(PROJECT_ID, TICKET_ID, {
      provider: 'github',
    })).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'review_pr_mismatch' },
    });
  });

  it('refuses a review the provider reports as not mergeable', async () => {
    const { service, git } = setup({
      reviewRow: review({ mergeable: false, mergeableState: 'blocked' }),
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: {
        reason: 'not_mergeable',
        mergeable: false,
        mergeableState: 'blocked',
      },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('refuses a dirty review state before calling the provider', async () => {
    const { service, git } = setup({
      reviewRow: review({ mergeable: true, mergeableState: 'dirty' }),
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'not_mergeable', mergeableState: 'dirty' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('returns the normalized check evidence on a successful merge', async () => {
    const { service } = setup({
      checks: {
        headSha: HEAD,
        state: 'success',
        checks: [{
          name: 'test',
          source: 'check_run',
          state: 'success',
          url: 'https://ci/1',
        }],
      },
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result.checks).toEqual({
      required: true,
      state: 'success',
      names: ['test'],
      evidence: [{
        name: 'test',
        source: 'check_run',
        state: 'success',
        url: 'https://ci/1',
      }],
    });
  });

  it('fails closed when a reported check failed', async () => {
    const { service, git } = setup({
      checks: {
        headSha: HEAD,
        state: 'failure',
        checks: [{ name: 'test', state: 'failure' }],
      },
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'check_failed', state: 'failure' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('fails closed while a check is pending', async () => {
    const { service, git } = setup({
      checks: {
        headSha: HEAD,
        state: 'pending',
        checks: [{ name: 'test', state: 'pending' }],
      },
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'check_pending', state: 'pending' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('fails closed on an unrecognized check state', async () => {
    const { service, git } = setup({
      checks: {
        headSha: HEAD,
        state: 'success',
        checks: [{ name: 'pipeline', state: 'unknown' }],
      },
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'check_unknown', state: 'failure' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('fails closed when no checks are reported', async () => {
    const { service, git } = setup({
      checks: { headSha: HEAD, state: 'none', checks: [] },
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'no_checks_reported' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('requires every explicitly configured check name', async () => {
    const { service, git } = setup({
      config: { MERGE_REQUIRED_CHECKS: 'test, lint' },
      checks: { headSha: HEAD, state: 'success', checks: [{ name: 'test', state: 'success' }] },
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'required_check_missing', missing: ['lint'] },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('accepts a configured check set that is green', async () => {
    const { service, git } = setup({
      config: { MERGE_REQUIRED_CHECKS: 'test, lint' },
      checks: {
        headSha: HEAD,
        state: 'success',
        checks: [
          { name: 'test', state: 'success' },
          { name: 'unrelated', state: 'failure' },
          { name: 'lint', state: 'success' },
        ],
      },
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);
    expect(result.merged).toBe(true);
    expect(git.mergeReview).toHaveBeenCalled();
  });

  it('skips the checks gate when MERGE_REQUIRE_CHECKS is off', async () => {
    const { service, git } = setup({
      config: { MERGE_REQUIRE_CHECKS: 'false' },
      checks: { headSha: HEAD, state: 'failure', checks: [] },
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);
    expect(result.checks).toMatchObject({ required: false, state: 'skipped' });
    expect(git.getReviewChecks).not.toHaveBeenCalled();
    expect(git.mergeReview).toHaveBeenCalled();
  });

  it('FR6 requires the Jenkins check in all-reported-checks mode when requiredCheck is true', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: true,
        required: true,
        check: { name: 'jenkins', state: 'failure', status: 'missing', missing: true },
      }),
    };
    const { service, git } = setup({ ci });
    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'check_failed' },
    });
    expect(ci.getCheckEvidence).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, expect.objectContaining({
      headSha: HEAD,
      requiredChecks: [],
    }));
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('FR6 unions requiredCheck checkName with explicit merge_checks_required names', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: true,
        required: true,
        check: { name: 'jenkins', state: 'failure', status: 'missing', missing: true },
      }),
    };
    const { service, git } = setup({
      ci,
      config: { MERGE_REQUIRED_CHECKS: 'test' },
      checks: {
        headSha: HEAD,
        state: 'success',
        checks: [{ name: 'test', state: 'success' }],
      },
    });
    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'required_check_failed', missing: ['jenkins'] },
    });
    expect(ci.getCheckEvidence).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, expect.objectContaining({
      requiredChecks: ['test'],
    }));
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('FR6 ignores an optional Jenkins check unless named in merge_checks_required', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: false,
        required: false,
        check: { name: 'jenkins', state: 'failure', missing: false },
      }),
    };
    const { service, git } = setup({
      ci,
      config: { MERGE_REQUIRED_CHECKS: 'test' },
      checks: {
        headSha: HEAD,
        state: 'success',
        checks: [{ name: 'test', state: 'success' }],
      },
    });
    const result = await service.merge(PROJECT_ID, TICKET_ID);
    expect(result.merged).toBe(true);
    expect(git.mergeReview).toHaveBeenCalled();
  });

  it('NFR6 does not query Jenkins checks when merge_require_checks is off', async () => {
    const ci = { getCheckEvidence: jest.fn() };
    const { service } = setup({
      ci,
      config: { MERGE_REQUIRE_CHECKS: 'false' },
    });
    await service.merge(PROJECT_ID, TICKET_ID);
    expect(ci.getCheckEvidence).not.toHaveBeenCalled();
  });

  it('fails closed for a provider without a checks API', async () => {
    const { service, git } = setup({
      reviewRow: review({ provider: 'forgejo' }),
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'checks_unsupported' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('FR6 shows required Jenkins check evidence for a provider without native checks', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: true,
        required: true,
        check: { name: 'jenkins', state: 'failure', status: 'failure' },
      }),
    };
    const { service, git } = setup({
      reviewRow: review({ provider: 'gitea' }),
      ci,
    });

    const result = await service.checks(PROJECT_ID, TICKET_ID);

    expect(git.getReviewChecks).not.toHaveBeenCalled();
    expect(ci.getCheckEvidence).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, expect.objectContaining({
      headSha: HEAD,
      requiredChecks: [],
    }));
    expect(result.state).toBe('unsupported');
    expect(result.checks).toEqual([
      { name: 'jenkins', state: 'failure', status: 'failure' },
    ]);
    expect(result.gate).toEqual({
      state: 'failure',
      reason: 'check_failed',
      missing: [],
    });
  });

  it('FR6 passes the checks view when a required Jenkins check is green without native checks', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: true,
        required: true,
        check: { name: 'jenkins', state: 'success', status: 'success' },
      }),
    };
    const { service } = setup({
      reviewRow: review({ provider: 'forgejo' }),
      ci,
    });

    const result = await service.checks(PROJECT_ID, TICKET_ID);

    expect(result.checks).toEqual([
      { name: 'jenkins', state: 'success', status: 'success' },
    ]);
    expect(result.gate).toEqual({
      state: 'success',
      reason: null,
      missing: [],
    });
  });

  it('FR6 blocks merge on a failed Jenkins check before reporting checks_unsupported', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: true,
        required: true,
        check: { name: 'jenkins', state: 'failure', status: 'failure' },
      }),
    };
    const { service, git } = setup({
      reviewRow: review({ provider: 'forgejo' }),
      ci,
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'check_failed', state: 'failure' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('FR2 merges a Gitea review when the required Jenkins check is green', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: true,
        required: true,
        check: { name: 'jenkins', state: 'success', status: 'success' },
      }),
    };
    const { service, git } = setup({
      reviewRow: review({ provider: 'gitea' }),
      ci,
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result.merged).toBe(true);
    expect(result.checks).toMatchObject({ state: 'success' });
    expect(git.mergeReview).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, {
      method: 'squash',
      expectedHeadSha: HEAD,
      provider: null,
    });
  });

  it('FR6 still fails merge_unsupported for a provider without merge API when Jenkins is green', async () => {
    const ci = {
      getCheckEvidence: jest.fn().mockResolvedValue({
        configured: true,
        enabled: true,
        checkName: 'jenkins',
        requiredCheck: true,
        required: true,
        check: { name: 'jenkins', state: 'success', status: 'success' },
      }),
    };
    const { service, git } = setup({
      reviewRow: review({ provider: 'local' }),
      ci,
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'merge_unsupported' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('refuses a provider without a merge API even when checks are off', async () => {
    const { service, git } = setup({
      reviewRow: review({ provider: 'local' }),
      config: { MERGE_REQUIRE_CHECKS: 'false' },
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'merge_unsupported' },
    });
    expect(git.mergeReview).not.toHaveBeenCalled();
  });

  it('rejects an invalid merge method before touching the database', async () => {
    const { service, pool } = setup();

    await expect(service.merge(PROJECT_ID, TICKET_ID, {
      method: 'octopus',
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it('still reports the merge when the audit event fails', async () => {
    const { service, events } = setup();
    events.recordMerge.mockRejectedValue(new Error('event store down'));

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result.merged).toBe(true);
    expect(result.auditRecorded).toBe(false);
    expect(result.warning).toContain('audit not recorded');
    expect(events.recordMerge).toHaveBeenCalledTimes(3);
  });

  it('NFR1 keeps the merge when the metrics append fails', async () => {
    const { service, metrics } = setup();
    metrics.recordMerge.mockImplementation(() => {
      throw new Error('metrics down');
    });

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result.merged).toBe(true);
    expect(service.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Merge metric failed'));
  });

  it('FR1 records a failed attempt when the database connection fails', async () => {
    const metrics = { recordMerge: jest.fn() };
    const service = new MergeService({
      pool: { connect: jest.fn().mockRejectedValue(new Error('no db')) },
      git: { getReviewRequest: jest.fn() },
      events: { recordMerge: jest.fn() },
      phase: { transition: jest.fn() },
      metrics,
      config: { MERGE_REQUIRE_CHECKS: 'true', MERGE_METHOD: 'squash' },
      log: { warn: jest.fn() },
    });

    await expect(service.merge(PROJECT_ID, TICKET_ID))
      .rejects.toThrow('no db');
    expect(metrics.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'failed',
      durationSeconds: expect.any(Number),
    }));
  });

  it('still reports the merge when the ticket transition fails', async () => {
    const { service, phase } = setup();
    phase.transition.mockRejectedValueOnce(new Error('transition refused'));

    const result = await service.merge(PROJECT_ID, TICKET_ID);

    expect(result.merged).toBe(true);
    expect(result.ticketPhase).toBe('human_approval');
    expect(result.warning).toContain('transition refused');
  });

  it('rolls back and does not audit when the provider merge fails', async () => {
    const { service, client, git, events, metrics } = setup();
    git.mergeReview.mockRejectedValueOnce(new Error('provider down'));

    await expect(service.merge(PROJECT_ID, TICKET_ID)).rejects.toThrow('provider down');
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(events.recordMerge).not.toHaveBeenCalled();
    expect(metrics.recordMerge).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'failed',
      durationSeconds: expect.any(Number),
    }));
  });

  it('exposes an unsupported checks view without throwing', async () => {
    const { service } = setup({ reviewRow: review({ provider: 'local' }) });

    const result = await service.checks(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      state: 'unsupported',
      required: true,
      checks: [],
    });
  });

  it('reports the gate result for configured checks', async () => {
    const { service } = setup({
      config: { MERGE_REQUIRED_CHECKS: 'lint' },
      checks: {
        headSha: HEAD,
        state: 'success',
        checks: [{ name: 'test', state: 'success' }],
      },
    });

    const result = await service.checks(PROJECT_ID, TICKET_ID);

    expect(result.gate).toEqual({
      state: 'failure',
      reason: 'required_check_missing',
      missing: ['lint'],
    });
  });

  it('FR2 includes the review gate in the checks view and supports includeReviewGate=false', async () => {
    const { service, reviewGate } = setup();
    const gate = {
      mode: 'enforce',
      state: 'blocked',
      approved: false,
      reason: 'review_required',
      reviewedSha: HEAD,
    };
    reviewGate.evaluate.mockResolvedValueOnce(gate);

    const result = await service.checks(PROJECT_ID, TICKET_ID);

    expect(result.gate).toMatchObject({ state: 'success' });
    expect(result.reviewGate).toEqual(gate);
    expect(reviewGate.evaluate).toHaveBeenCalledWith(PROJECT_ID, TICKET_ID, HEAD);

    reviewGate.evaluate.mockClear();
    const skipped = await service.checks(PROJECT_ID, TICKET_ID, {
      includeReviewGate: false,
    });
    expect(skipped.reviewGate).toBeUndefined();
    expect(reviewGate.evaluate).not.toHaveBeenCalled();
  });

  it('FR2 fails safely when the checks review gate cannot be evaluated', async () => {
    const { service, reviewGate } = setup();
    reviewGate.evaluate.mockRejectedValueOnce(new Error('db down'));

    const result = await service.checks(PROJECT_ID, TICKET_ID);

    expect(result.reviewGate).toMatchObject({
      state: 'blocked',
      approved: false,
      reason: 'review_gate_unavailable',
    });
    expect(service.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Review gate evaluation failed')
    );
  });

});
