const { pool } = require('../db');
const ReviewAttemptStore = require('../services/ReviewAttemptStore');
const ReviewFindingStore = require('../services/ReviewFindingStore');
const SecondReviewService = require('../services/SecondReviewService');
const SecondReviewProviderService = require('../services/SecondReviewProviderService');

jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
}));

jest.mock('../services/ReviewAttemptStore', () => ({
  REVIEW_PASSES: ['primary', 'second'],
  findById: jest.fn(),
}));

jest.mock('../services/ReviewFindingStore', () => ({
  listForAttempt: jest.fn().mockResolvedValue([]),
}));

jest.mock('../services/SecondReviewProviderService', () => ({
  decryptConfig: jest.fn(),
  auditRead: jest.fn().mockResolvedValue(),
}));

const TICKET_ID = 42;
const PRIMARY_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_ID = '22222222-2222-4222-8222-222222222222';
const SHA = 'a'.repeat(40);

const ENV_KEYS = [
  'SECOND_REVIEW_MODE',
  'SECOND_REVIEW_TRIGGER',
  'SECOND_REVIEW_MODEL',
  'SECOND_REVIEW_PROVIDER',
  'SECOND_REVIEW_PROMPT_VERSION',
  'SECOND_REVIEW_MAX_TOKENS',
  'SECOND_REVIEW_MAX_DURATION_MINUTES',
];

function withEnv(values, fn) {
  const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  const restore = () => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

function attempt(overrides = {}) {
  return {
    id: PRIMARY_ID,
    ticket_id: TICKET_ID,
    reviewed_sha: SHA,
    status: 'completed',
    review_pass: 'primary',
    verdict: 'comment',
    provider: 'opencode-go',
    model: 'beam-free',
    completed_at: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function eventRow(overrides = {}) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    ticket_id: TICKET_ID,
    reviewed_sha: SHA,
    review_pass: 'second',
    event: 'selected',
    ...overrides,
  };
}

function mockEventInsert() {
  pool.query.mockImplementation((sql) => {
    if (sql.includes('INSERT INTO ticket_review_pass_events')) {
      return Promise.resolve({ rows: [eventRow()] });
    }
    return Promise.resolve({ rows: [] });
  });
}

describe('fg-47 SecondReviewService.decide', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ReviewAttemptStore.findById.mockResolvedValue(attempt());
    ReviewFindingStore.listForAttempt.mockResolvedValue([]);
    mockEventInsert();
  });

  test('mode off records a skip and never selects a pass', () => withEnv({}, async () => {
    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision).toMatchObject({
      run: false,
      reason: 'mode_off',
      mode: 'off',
      provider: null,
      model: null,
      promptVersion: null,
      independent: false,
      fallback: null,
      second: null,
      previousFindings: [],
    });
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.arrayContaining([TICKET_ID, PRIMARY_ID])
    );
  }));

  test('fg-175 FR2 a skipped decision never returns an existing executed second pass', () => withEnv({
    SECOND_REVIEW_MODE: 'off',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes("event = 'finalized'")) return Promise.resolve({ rows: [] });
      if (sql.includes('FROM ticket_review_attempts')) {
        return Promise.resolve({
          rows: [{
            id: SECOND_ID,
            status: 'completed',
            verdict: 'approve',
            failure_reason: null,
          }],
        });
      }
      return Promise.resolve({ rows: [eventRow({ event: 'skipped', reason: 'mode_off' })] });
    });

    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision.run).toBe(false);
    expect(decision.provider).toBeNull();
    expect(decision.model).toBeNull();
    expect(decision.independent).toBe(false);
    expect(decision.second).toBeNull();
    expect(decision.previousFindings).toEqual([]);
  }));

  test('fg-175 D11 skipped event records no resolved pass identity or fallback', () => withEnv({
    SECOND_REVIEW_MODE: 'off',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision.run).toBe(false);
    const insertCall = pool.query.mock.calls.find(
      ([sql]) => String(sql).includes('INSERT INTO ticket_review_pass_events'));
    expect(insertCall).toBeTruthy();
    const params = insertCall[1];
    expect(params[5]).toBe('skipped'); // event
    expect(params[9]).toBeNull(); // provider
    expect(params[10]).toBeNull(); // model
    expect(params[11]).toBe(false); // independent
    expect(params[12]).toBeNull(); // prompt_version
    const detail = JSON.parse(params[13]);
    expect(detail.fallback).toBeNull();
  }));

  test('high_risk selects a different model and returns the pass identity', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_MODEL: 'other-model',
    SECOND_REVIEW_MAX_TOKENS: '9000',
  }, async () => {
    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision).toMatchObject({
      run: true,
      reason: 'high_risk',
      mode: 'advisory',
      trigger: 'high_risk',
      independent: true,
      model: 'other-model',
      maxTokens: 9000,
    });
    expect(decision.primary).toMatchObject({ attemptId: PRIMARY_ID, model: 'beam-free' });
    expect(decision.second).toBeNull();
  }));

  test('returns prior second-pass findings for an earlier SHA', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes("event = 'finalized'")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("review_pass = 'second'") && sql.includes('reviewed_sha <>')) {
        return Promise.resolve({ rows: [{ id: SECOND_ID }] });
      }
      if (sql.includes('FROM ticket_review_attempts')) {
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({ rows: [eventRow()] });
    });
    ReviewFindingStore.listForAttempt.mockImplementation((attemptId) =>
      (Promise.resolve(attemptId === SECOND_ID
        ? [{ severity: 'warning', file: 'src/a.js', line: 10, message: 'Drops the error' }]
        : [])));

    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision.previousFindings).toEqual([
      { severity: 'warning', file: 'src/a.js', line: 10, message: 'Drops the error' },
    ]);
    const previousQuery = pool.query.mock.calls.find(
      ([sql]) => String(sql).includes('reviewed_sha <>'));
    expect(previousQuery[0]).toContain('completed_at < $3');
    expect(previousQuery[1]).toEqual([TICKET_ID, SHA, attempt().completed_at]);
  }));

  test('bounds prior second-pass findings to twenty', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes("event = 'finalized'")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("review_pass = 'second'") && sql.includes('reviewed_sha <>')) {
        return Promise.resolve({ rows: [{ id: SECOND_ID }] });
      }
      return Promise.resolve({ rows: [eventRow()] });
    });
    ReviewFindingStore.listForAttempt.mockImplementation((attemptId) =>
      (Promise.resolve(attemptId === SECOND_ID
        ? Array.from({ length: 25 }, (_, index) => ({
          severity: 'warning',
          file: `src/f${index}.js`,
          line: index + 1,
          message: `finding ${index}`,
        }))
        : [])));

    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision.previousFindings).toHaveLength(20);
  }));

  test('returns the existing second attempt so a retry can resume it', () => withEnv({
    SECOND_REVIEW_MODE: 'blocking',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes("event = 'finalized'")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes('FROM ticket_review_attempts')) {
        return Promise.resolve({
          rows: [{ id: SECOND_ID, status: 'started', verdict: null }],
        });
      }
      return Promise.resolve({ rows: [eventRow()] });
    });

    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision.second).toEqual({
      attemptId: SECOND_ID,
      status: 'started',
      verdict: null,
    });
  }));

  test('returns a finalized marker without inserting another decision', () => withEnv({
    SECOND_REVIEW_MODE: 'blocking',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes("event = 'finalized'")) {
        return Promise.resolve({ rows: [{ id: 'finalized-event' }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision).toMatchObject({
      run: false,
      finalized: true,
      reason: 'already_finalized',
    });
    expect(pool.query).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.anything()
    );
  }));

  test('fg-162 FR2 turning the feature off after a capped attempt keeps mode_off behavior', () => withEnv({
    SECOND_REVIEW_MODE: 'off',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes("event = 'finalized'")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes('FROM ticket_review_attempts')) {
        return Promise.resolve({
          rows: [{
            id: SECOND_ID,
            status: 'failed',
            verdict: null,
            failure_reason: 'cost_capped:duration_cap',
          }],
        });
      }
      return Promise.resolve({ rows: [eventRow({ event: 'skipped', reason: 'mode_off' })] });
    });

    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision).toMatchObject({
      run: false,
      reason: 'mode_off',
      mode: 'off',
    });
    expect(decision.costCapped).toBe(false);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.arrayContaining([TICKET_ID, PRIMARY_ID, 'skipped', 'mode_off'])
    );
  }));

  test('fg-162 FR2 a cost-capped failed second attempt never selects another provider call', () => withEnv({
    SECOND_REVIEW_MODE: 'blocking',
    SECOND_REVIEW_MODEL: 'other-model',
  }, async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes("event = 'finalized'")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes('FROM ticket_review_attempts')) {
        return Promise.resolve({
          rows: [{
            id: SECOND_ID,
            status: 'failed',
            verdict: null,
            failure_reason: 'cost_capped:duration_cap',
          }],
        });
      }
      return Promise.resolve({ rows: [eventRow({ event: 'skipped', reason: 'cost_capped' })] });
    });

    const decision = await SecondReviewService.decide(
      TICKET_ID, PRIMARY_ID, { files: ['backend/src/services/PermissionService.js'] });

    expect(decision).toMatchObject({
      run: false,
      reason: 'cost_capped',
      costCapped: true,
      capReason: 'duration_cap',
    });
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.arrayContaining([TICKET_ID, PRIMARY_ID, 'skipped', 'cost_capped'])
    );
  }));

  test('rejects a second-pass parent or an incomplete primary', async () => {
    ReviewAttemptStore.findById.mockResolvedValue(attempt({ review_pass: 'second' }));
    await expect(SecondReviewService.decide(TICKET_ID, PRIMARY_ID))
      .rejects.toThrow('primary attempt');

    ReviewAttemptStore.findById.mockResolvedValue(attempt({ status: 'started' }));
    await expect(SecondReviewService.decide(TICKET_ID, PRIMARY_ID))
      .rejects.toThrow('completed primary attempt');
  });

  test('rejects an attempt from another ticket', async () => {
    ReviewAttemptStore.findById.mockResolvedValue(attempt({ ticket_id: 99 }));
    await expect(SecondReviewService.decide(TICKET_ID, PRIMARY_ID))
      .rejects.toThrow('not found for this ticket');
  });
});

describe('fg-47 SecondReviewService.aggregate', () => {
  const second = attempt({
    id: SECOND_ID,
    review_pass: 'second',
    parent_attempt_id: PRIMARY_ID,
    verdict: 'request_changes',
    provider: 'opencode-go',
    model: 'other-model',
  });

  beforeEach(() => {
    jest.clearAllMocks();
    ReviewAttemptStore.findById.mockImplementation((id) =>
      Promise.resolve(id === PRIMARY_ID ? attempt() : second));
    ReviewFindingStore.listForAttempt.mockImplementation((id) => Promise.resolve(
      id === PRIMARY_ID
        ? [{ finding_key: 'F1', severity: 'warning', message: 'Primary warning' }]
        : [{
          finding_key: 'F1',
          severity: 'critical',
          file: 'backend/src/services/PermissionService.js',
          line: 10,
          message: 'Second critical',
        }]
    ));
    mockEventInsert();
  });

  test('dedupes findings and records a blocking aggregate', () => withEnv({
    SECOND_REVIEW_MODE: 'blocking',
  }, async () => {
    const result = await SecondReviewService.aggregate(TICKET_ID, {
      primaryAttemptId: PRIMARY_ID,
      secondAttemptId: SECOND_ID,
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      key: 'F1',
      severity: 'critical',
      blocking: true,
      passes: ['primary', 'second'],
    });
    expect(result.decision).toMatchObject({ block: true, mode: 'blocking' });
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.arrayContaining([TICKET_ID, SECOND_ID, PRIMARY_ID])
    );
  }));

  test('fg-162 FR2 escalates a token-capped second pass with both evidence sets', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_MAX_TOKENS: '100',
  }, async () => {
    ReviewAttemptStore.findById.mockImplementation((id) =>
      Promise.resolve(id === PRIMARY_ID
        ? attempt()
        : { ...second, tokens_in: 80, tokens_out: 30, duration_ms: 500 }));

    const result = await SecondReviewService.aggregate(TICKET_ID, {
      primaryAttemptId: PRIMARY_ID,
      secondAttemptId: SECOND_ID,
    });

    expect(result.decision).toMatchObject({
      escalate: true,
      escalationReasons: expect.arrayContaining(['cost_capped']),
      capReason: 'token_cap',
    });
    expect(result.findings[0].evidence).toHaveLength(2);
    const insert = pool.query.mock.calls.find(
      ([sql]) => String(sql).includes('INSERT INTO ticket_review_pass_events'));
    expect(insert[1][6]).toContain('cost_capped');
    expect(insert[1][13]).toContain('token_cap');
  }));

  test('fg-162 FR2 escalates a duration-capped second pass', () => withEnv({
    SECOND_REVIEW_MODE: 'blocking',
    SECOND_REVIEW_MAX_DURATION_MINUTES: '1',
  }, async () => {
    ReviewAttemptStore.findById.mockImplementation((id) =>
      Promise.resolve(id === PRIMARY_ID
        ? attempt()
        : { ...second, duration_ms: 60_001 }));

    const result = await SecondReviewService.aggregate(TICKET_ID, {
      primaryAttemptId: PRIMARY_ID,
      secondAttemptId: SECOND_ID,
    });

    expect(result.decision).toMatchObject({
      escalate: true,
      escalationReasons: expect.arrayContaining(['cost_capped']),
      capReason: 'duration_cap',
    });
  }));

  test('fg-162 FR3 escalates a security-sensitive finding from the aggregate', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
  }, async () => {
    ReviewFindingStore.listForAttempt.mockImplementation((id) => Promise.resolve(
      id === PRIMARY_ID
        ? [{ finding_key: 'SEC1', severity: 'warning', message: 'Token logged in plaintext' }]
        : [{
          finding_key: 'SEC1',
          severity: 'critical',
          file: 'backend/src/services/PermissionService.js',
          line: 10,
          message: 'Authorization bypass',
        }]
    ));

    const result = await SecondReviewService.aggregate(TICKET_ID, {
      primaryAttemptId: PRIMARY_ID,
      secondAttemptId: SECOND_ID,
    });

    expect(result.decision).toMatchObject({
      escalate: true,
      escalationReasons: expect.arrayContaining(['security_sensitive']),
      securitySensitive: true,
    });
  }));

  test('rejects passes for different SHAs', async () => {
    ReviewAttemptStore.findById.mockImplementation((id) =>
      Promise.resolve(id === PRIMARY_ID
        ? attempt()
        : { ...second, reviewed_sha: 'b'.repeat(40) }));

    await expect(SecondReviewService.aggregate(TICKET_ID, {
      primaryAttemptId: PRIMARY_ID,
      secondAttemptId: SECOND_ID,
    })).rejects.toThrow('same SHA');
  });

  test('rejects a second attempt that does not link the primary', async () => {
    ReviewAttemptStore.findById.mockImplementation((id) =>
      Promise.resolve(id === PRIMARY_ID ? attempt() : { ...second, parent_attempt_id: null }));

    await expect(SecondReviewService.aggregate(TICKET_ID, {
      primaryAttemptId: PRIMARY_ID,
      secondAttemptId: SECOND_ID,
    })).rejects.toThrow('must link the primary');
  });
});

describe('fg-162 SecondReviewService.providerConfig', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ReviewAttemptStore.findById.mockResolvedValue(attempt());
    SecondReviewProviderService.decryptConfig.mockResolvedValue({
      provider: 'openai',
      model: 'gpt-second',
      baseUrl: 'https://api.openai.com',
      maxTokens: 8192,
      effort: 'high',
      credentialId: 11,
      modelId: 22,
      apiKey: 'second-provider-secret',
    });
  });

  function mockSelected(selected = true, finalized = false) {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('AS selected')) {
        return Promise.resolve({ rows: [{ selected, finalized }] });
      }
      return Promise.resolve({ rows: [] });
    });
  }

  test('resolves the configured cross-provider credential for a completed primary', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_PROVIDER: 'openai',
    SECOND_REVIEW_MODEL: 'gpt-second',
  }, async () => {
    mockSelected(true, false);
    const config = await SecondReviewService.providerConfig(
      TICKET_ID, PRIMARY_ID, { runtimeId: 3 });

    expect(config).toEqual({
      provider: 'openai',
      model: 'gpt-second',
      baseUrl: 'https://api.openai.com',
      maxTokens: 8192,
      effort: 'high',
      apiKey: 'second-provider-secret',
    });
    expect(SecondReviewProviderService.decryptConfig).toHaveBeenCalledWith(
      TICKET_ID, { provider: 'openai', model: 'gpt-second' });
    expect(SecondReviewProviderService.auditRead).toHaveBeenCalledWith(
      expect.objectContaining({
        ticketId: TICKET_ID,
        attemptId: PRIMARY_ID,
        runtimeId: 3,
      })
    );
  }));

  test('refuses the credential when SECOND_REVIEW_MODE is off', () => withEnv({
    SECOND_REVIEW_MODE: 'off',
    SECOND_REVIEW_PROVIDER: 'openai',
    SECOND_REVIEW_MODEL: 'gpt-second',
  }, async () => {
    await expect(SecondReviewService.providerConfig(TICKET_ID, PRIMARY_ID))
      .rejects.toMatchObject({
        statusCode: 409,
        code: 'SECOND_REVIEW_DISABLED',
      });
    expect(SecondReviewProviderService.decryptConfig).not.toHaveBeenCalled();
    expect(SecondReviewProviderService.auditRead).not.toHaveBeenCalled();
  }));

  test('refuses the credential when the trigger is off', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_TRIGGER: 'off',
    SECOND_REVIEW_PROVIDER: 'openai',
    SECOND_REVIEW_MODEL: 'gpt-second',
  }, async () => {
    await expect(SecondReviewService.providerConfig(TICKET_ID, PRIMARY_ID))
      .rejects.toMatchObject({
        statusCode: 409,
        code: 'SECOND_REVIEW_DISABLED',
      });
    expect(SecondReviewProviderService.decryptConfig).not.toHaveBeenCalled();
  }));

  test('refuses the credential when the pass was not selected for this attempt', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_PROVIDER: 'openai',
    SECOND_REVIEW_MODEL: 'gpt-second',
  }, async () => {
    mockSelected(false, false);
    await expect(SecondReviewService.providerConfig(TICKET_ID, PRIMARY_ID))
      .rejects.toMatchObject({
        statusCode: 409,
        code: 'SECOND_REVIEW_NOT_SELECTED',
      });
    expect(SecondReviewProviderService.decryptConfig).not.toHaveBeenCalled();
  }));

  test('refuses the credential after the pass was finalized', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_PROVIDER: 'openai',
    SECOND_REVIEW_MODEL: 'gpt-second',
  }, async () => {
    mockSelected(true, true);
    await expect(SecondReviewService.providerConfig(TICKET_ID, PRIMARY_ID))
      .rejects.toMatchObject({
        statusCode: 409,
        code: 'SECOND_REVIEW_NOT_SELECTED',
      });
    expect(SecondReviewProviderService.decryptConfig).not.toHaveBeenCalled();
  }));

  test('returns SECOND_PROVIDER_UNAVAILABLE when no credential/model matches', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_PROVIDER: 'openai',
    SECOND_REVIEW_MODEL: 'gpt-second',
  }, async () => {
    mockSelected(true, false);
    SecondReviewProviderService.decryptConfig.mockResolvedValue(null);

    await expect(SecondReviewService.providerConfig(TICKET_ID, PRIMARY_ID))
      .rejects.toMatchObject({
        statusCode: 404,
        code: 'SECOND_PROVIDER_UNAVAILABLE',
      });
  }));

  test('rejects a non-independent configuration', () => withEnv({
    SECOND_REVIEW_MODE: 'advisory',
    SECOND_REVIEW_MODEL: 'beam-free',
  }, async () => {
    await expect(SecondReviewService.providerConfig(TICKET_ID, PRIMARY_ID))
      .rejects.toThrow('not configured as an independent pass');
  }));
});

describe('fg-47 SecondReviewService.recordEvent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ReviewAttemptStore.findById.mockResolvedValue(attempt({
      id: SECOND_ID,
      review_pass: 'second',
      parent_attempt_id: PRIMARY_ID,
    }));
    mockEventInsert();
  });

  test('records an agent lifecycle event for the same ticket and SHA', async () => {
    const row = await SecondReviewService.recordEvent(TICKET_ID, {
      attemptId: SECOND_ID,
      parentAttemptId: PRIMARY_ID,
      reviewedSha: SHA,
      reviewPass: 'second',
      event: 'started',
      provider: 'opencode-go',
      model: 'other-model',
    });

    expect(row.id).toBeDefined();
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.arrayContaining([TICKET_ID, SECOND_ID, PRIMARY_ID, SHA])
    );
  });

  test('records a skip event with no attempt id', async () => {
    const row = await SecondReviewService.recordEvent(TICKET_ID, {
      parentAttemptId: PRIMARY_ID,
      reviewedSha: SHA,
      reviewPass: 'second',
      event: 'skipped',
      reason: 'provider_unavailable',
    });

    expect(row.id).toBeDefined();
    expect(ReviewAttemptStore.findById).not.toHaveBeenCalled();
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.arrayContaining([TICKET_ID, null, PRIMARY_ID, SHA])
    );
  });

  test('rejects an agent-forged selected event so provider-config cannot be unlocked', async () => {
    await expect(SecondReviewService.recordEvent(TICKET_ID, {
      attemptId: PRIMARY_ID,
      reviewedSha: SHA,
      reviewPass: 'second',
      event: 'selected',
    })).rejects.toMatchObject({
      statusCode: 403,
      code: 'PASS_EVENT_FORBIDDEN',
    });
    expect(pool.query).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ticket_review_pass_events'),
      expect.anything()
    );
  });

  test('rejects a SHA that does not match the attempt', async () => {
    await expect(SecondReviewService.recordEvent(TICKET_ID, {
      attemptId: SECOND_ID,
      reviewedSha: 'b'.repeat(40),
      event: 'started',
    })).rejects.toThrow('supplied SHA');
  });

  test('rejects an attempt from another ticket', async () => {
    ReviewAttemptStore.findById.mockResolvedValue(attempt({
      id: SECOND_ID,
      ticket_id: 99,
    }));
    await expect(SecondReviewService.recordEvent(TICKET_ID, {
      attemptId: SECOND_ID,
      reviewedSha: SHA,
      event: 'started',
    })).rejects.toThrow('not found for this ticket');
  });
});
