const fs = require('fs');
const path = require('path');

jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }), connect: jest.fn() },
}));

const { SQL_FILES } = require('../migrations/apply');
const SecondReviewPolicy = require('../services/SecondReviewPolicy');
const ReviewAggregator = require('../services/ReviewAggregator');
const { ValidationError } = require('../errors/HttpError');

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
  try {
    return fn();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function finding(overrides = {}) {
  return {
    finding_key: 'F1',
    severity: 'warning',
    file: 'backend/src/a.js',
    line: 10,
    message: 'Fix this',
    suggestion: 'Do it',
    ...overrides,
  };
}

describe('fg-47 migration 082 review pass', () => {
  test('is registered after 081 and replaces the completed-attempt index', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('082_review_pass.sql');
    expect(names.indexOf('082_review_pass.sql')).toBeGreaterThan(
      names.indexOf('081_ticket_trace_events_no_ticket_fk.sql')
    );

    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/082_review_pass.sql'),
      'utf8'
    );
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/082_review_pass_rollback.sql'),
      'utf8'
    );
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS review_pass');
    expect(sql).toContain('parent_attempt_id');
    expect(sql).toContain('(ticket_id, reviewed_sha, review_pass)');
    expect(sql).toContain('DROP INDEX IF EXISTS uq_review_attempt_completed');
    expect(sql).toContain('ticket_review_attempts_second_parent_check');
    expect(rollback).toContain('(ticket_id, reviewed_sha)\n  WHERE status');
    expect(rollback).toContain('DROP COLUMN IF EXISTS review_pass');
  });

  test('registers the pass-event migration after 082', () => {
    const names = SQL_FILES.map(file => path.basename(file));
    expect(names).toContain('083_review_pass_events.sql');
    expect(names.indexOf('083_review_pass_events.sql')).toBeGreaterThan(
      names.indexOf('082_review_pass.sql')
    );

    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/083_review_pass_events.sql'),
      'utf8'
    );
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/083_review_pass_events_rollback.sql'),
      'utf8'
    );
    expect(sql).toContain('ticket_review_pass_events');
    expect(sql).toContain("'selected'");
    expect(sql).toContain("'aggregated'");
    expect(sql).toContain("'finalized'");
    expect(sql).toContain('idx_review_pass_events_ticket');
    expect(rollback).toContain('DROP TABLE IF EXISTS ticket_review_pass_events');
  });
});

describe('SecondReviewPolicy config', () => {
  test('defaults to off mode and high-risk trigger', () => {
    withEnv({}, () => {
      expect(SecondReviewPolicy.config()).toMatchObject({
        mode: 'off',
        trigger: 'high_risk',
        promptVersion: 'v1',
        maxTokens: 120000,
        maxDurationMinutes: 15,
      });
    });
  });

  test('parses overrides and rejects invalid values', () => {
    withEnv({
      SECOND_REVIEW_MODE: 'BLOCKING',
      SECOND_REVIEW_TRIGGER: 'always',
      SECOND_REVIEW_MODEL: 'model/x',
      SECOND_REVIEW_PROVIDER: 'provider-b',
      SECOND_REVIEW_PROMPT_VERSION: 'v2',
      SECOND_REVIEW_MAX_TOKENS: '1000',
      SECOND_REVIEW_MAX_DURATION_MINUTES: '5',
    }, () => {
      expect(SecondReviewPolicy.config()).toMatchObject({
        mode: 'blocking',
        trigger: 'always',
        model: 'model/x',
        provider: 'provider-b',
        promptVersion: 'v2',
        maxTokens: 1000,
        maxDurationMinutes: 5,
      });
    });

    withEnv({ SECOND_REVIEW_MODE: 'sometimes' }, () => {
      expect(() => SecondReviewPolicy.config()).toThrow(ValidationError);
    });
    withEnv({ SECOND_REVIEW_MAX_TOKENS: '0' }, () => {
      expect(() => SecondReviewPolicy.config()).toThrow(ValidationError);
    });
  });
});

describe('SecondReviewPolicy decide', () => {
  test('fg-162 NFR1 mode off and trigger off never run', () => {
    withEnv({ SECOND_REVIEW_MODE: 'off' }, () => {
      expect(SecondReviewPolicy.decide({ files: ['backend/src/auth/a.js'] }))
        .toMatchObject({ run: false, reason: 'mode_off' });
    });
    withEnv({ SECOND_REVIEW_MODE: 'advisory', SECOND_REVIEW_TRIGGER: 'off' }, () => {
      expect(SecondReviewPolicy.decide({ files: ['backend/src/auth/a.js'] }))
        .toMatchObject({ run: false, reason: 'trigger_off' });
    });
  });

  test('docs-only changes are skipped even with always', () => {
    withEnv({ SECOND_REVIEW_MODE: 'advisory', SECOND_REVIEW_TRIGGER: 'always' }, () => {
      expect(SecondReviewPolicy.decide({ files: ['planning/x/00.md', 'README.md'] }))
        .toMatchObject({ run: false, reason: 'docs_only' });
    });
  });

  test('high_risk runs on protected paths and skips ordinary code', () => {
    withEnv({ SECOND_REVIEW_MODE: 'advisory' }, () => {
      expect(SecondReviewPolicy.decide({ files: ['backend/src/auth/session.js'] }))
        .toMatchObject({ run: true, reason: 'high_risk', highRisk: true });
      expect(SecondReviewPolicy.decide({ files: ['backend/src/migrations/082_review_pass.sql'] }))
        .toMatchObject({ run: true });
      for (const file of [
        'backend/src/services/PermissionService.js',
        'backend/src/services/ProviderService.js',
        'backend/src/services/HarnessRunService.js',
        'backend/src/services/HarnessAuditService.js',
        'backend/src/services/BillingService.js',
        'backend/src/services/GitHubAppAuthService.js',
      ]) {
        expect(SecondReviewPolicy.decide({ files: [file] }))
          .toMatchObject({ run: true, reason: 'high_risk' });
      }
      for (const file of [
        'backend/src/services/AuthorizationService.js',
        'backend/src/services/MigrationService.js',
        'backend/src/services/ContractService.js',
      ]) {
        expect(SecondReviewPolicy.isHighRiskFile(file)).toBe(true);
      }
      expect(SecondReviewPolicy.decide({ files: ['backend/src/services/AuthorService.js'] }))
        .toMatchObject({ run: false, reason: 'not_high_risk' });
    });
  });

  test('always runs non-docs changes and disagreement adds high-risk runs', () => {
    withEnv({ SECOND_REVIEW_MODE: 'advisory', SECOND_REVIEW_TRIGGER: 'always' }, () => {
      expect(SecondReviewPolicy.decide({ files: ['frontend/src/App.vue'] }))
        .toMatchObject({ run: true, reason: 'always' });
    });
    withEnv({ SECOND_REVIEW_MODE: 'advisory', SECOND_REVIEW_TRIGGER: 'disagreement' }, () => {
      expect(SecondReviewPolicy.decide({ files: ['frontend/src/App.vue'], disagreement: true }))
        .toMatchObject({ run: true, reason: 'disagreement' });
      expect(SecondReviewPolicy.decide({ files: ['frontend/src/App.vue'] }))
        .toMatchObject({ run: false, reason: 'no_disagreement' });
      // A high-risk change the primary already blocks does not get a second
      // pass from the disagreement trigger.
      expect(SecondReviewPolicy.decide({
        files: ['backend/src/middleware/auth.js'],
        primaryFindings: [{ severity: 'critical' }],
      })).toMatchObject({ run: false, reason: 'primary_blocking', primaryBlocking: true });
      // A previous-round disagreement still runs.
      expect(SecondReviewPolicy.decide({
        files: ['backend/src/middleware/auth.js'],
        primaryFindings: [{ severity: 'critical' }],
        disagreement: true,
      })).toMatchObject({ run: true, reason: 'disagreement' });
    });
  });

  test('identifies the high-risk path families', () => {
    for (const file of [
      'backend/src/auth/a.js',
      'backend/src/migrations/002.sql',
      'backend/src/providers/git/x.js',
      'agent/src/main/java/harness/X.java',
      'Jenkinsfile',
      'docker-compose.yml',
      '.env.local',
    ]) {
      expect(SecondReviewPolicy.isHighRiskFile(file)).toBe(true);
    }
    expect(SecondReviewPolicy.isHighRiskFile('frontend/src/App.vue')).toBe(false);
  });
});

describe('SecondReviewPolicy resolvePass and caps', () => {
  test('reports whether the configured mode and trigger enable a pass', () => {
    withEnv({ SECOND_REVIEW_MODE: 'off', SECOND_REVIEW_PROVIDER: 'p', SECOND_REVIEW_MODEL: 'm' }, () => {
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'a', primaryModel: 'x' }))
        .toMatchObject({ enabled: false, mode: 'off', independent: true });
    });
    withEnv({
      SECOND_REVIEW_MODE: 'advisory',
      SECOND_REVIEW_TRIGGER: 'off',
      SECOND_REVIEW_PROVIDER: 'p',
      SECOND_REVIEW_MODEL: 'm',
    }, () => {
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'a', primaryModel: 'x' }))
        .toMatchObject({ enabled: false, trigger: 'off' });
    });
    withEnv({
      SECOND_REVIEW_MODE: 'advisory',
      SECOND_REVIEW_TRIGGER: 'high_risk',
      SECOND_REVIEW_PROVIDER: 'p',
      SECOND_REVIEW_MODEL: 'm',
    }, () => {
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'a', primaryModel: 'x' }))
        .toMatchObject({ enabled: true, mode: 'advisory', trigger: 'high_risk' });
    });
  });

  test('records an independent pair only when provider/model differ from the primary', () => {
    withEnv({
      SECOND_REVIEW_PROVIDER: 'provider-b',
      SECOND_REVIEW_MODEL: 'model/y',
    }, () => {
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'provider-a', primaryModel: 'model/x' }))
        .toMatchObject({ independent: true, fallback: null });
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'provider-b', primaryModel: 'model/y' }))
        .toMatchObject({ independent: false, fallback: 'same_family' });
    });

    withEnv({ SECOND_REVIEW_MODEL: 'model/y' }, () => {
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'provider-a', primaryModel: 'model/x' }))
        .toMatchObject({ independent: true, fallback: null, model: 'model/y' });
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'provider-a', primaryModel: 'model/y' }))
        .toMatchObject({ independent: false, fallback: 'same_family' });
    });

    withEnv({ SECOND_REVIEW_MODEL: 'model/y' }, () => {
      expect(SecondReviewPolicy.resolvePass({}))
        .toMatchObject({ independent: false, fallback: 'unknown_primary' });
    });

    withEnv({}, () => {
      expect(SecondReviewPolicy.resolvePass({ primaryProvider: 'provider-a' }))
        .toMatchObject({ independent: false, fallback: 'unconfigured' });
    });
  });

  test('caps tokens and duration with a recorded reason', () => {
    withEnv({ SECOND_REVIEW_MAX_TOKENS: '100', SECOND_REVIEW_MAX_DURATION_MINUTES: '2' }, () => {
      expect(SecondReviewPolicy.capExceeded({ tokens: 101 })).toBe('token_cap');
      expect(SecondReviewPolicy.capExceeded({ durationMs: 120_001 })).toBe('duration_cap');
      expect(SecondReviewPolicy.capExceeded({ tokens: 100, durationMs: 120_000 })).toBeNull();
      expect(() => SecondReviewPolicy.capExceeded({ tokens: 'NaN' })).toThrow(ValidationError);
      expect(() => SecondReviewPolicy.capExceeded({ durationMs: Infinity })).toThrow(ValidationError);
    });
  });
});

describe('ReviewAggregator', () => {
  test('dedupes by finding_key and keeps the highest severity and both evidence sets', () => {
    const result = ReviewAggregator.aggregate(
      [finding({ severity: 'warning' })],
      [finding({ severity: 'critical', suggestion: null })],
      { primaryAttemptId: 'p1', secondAttemptId: 's1' }
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      key: 'F1',
      severity: 'critical',
      blocking: true,
    });
    expect(result.findings[0].passes).toEqual(['primary', 'second']);
    expect(result.findings[0].evidence).toEqual([
      {
        pass: 'primary', attemptId: 'p1', severity: 'warning', blocking: false,
        file: 'backend/src/a.js', line: 10, message: 'Fix this', suggestion: 'Do it',
      },
      {
        pass: 'second', attemptId: 's1', severity: 'critical', blocking: true,
        file: 'backend/src/a.js', line: 10, message: 'Fix this', suggestion: null,
      },
    ]);
    expect(result.counts).toMatchObject({ total: 1, blocking: 1, advisory: 0 });
    expect(result.decision).toEqual({
      block: true, escalate: true, mode: 'blocking', primaryBlocking: false, secondBlocking: true,
      escalationReasons: ['disagreement'], capReason: null, securitySensitive: false,
    });
  });

  test('advisory findings do not block and stay separate', () => {
    const result = ReviewAggregator.aggregate(
      [finding({ finding_key: 'F1', severity: 'info' })],
      [finding({ finding_key: 'F2', severity: 'warning' })],
      { primaryAttemptId: 'p1', secondAttemptId: 's1' }
    );

    expect(result.findings).toHaveLength(2);
    expect(result.blocking).toHaveLength(0);
    expect(result.advisory).toHaveLength(2);
    expect(result.decision).toEqual({
      block: false, escalate: false, mode: 'blocking', primaryBlocking: false, secondBlocking: false,
      escalationReasons: [], capReason: null, securitySensitive: false,
    });
    expect(result.disagreement).toBe(false);
  });

  test('falls back to a content hash when finding_key is absent', () => {
    const a = { severity: 'warning', file: 'a.js', line: 1, message: 'same' };
    const b = { severity: 'critical', file: 'a.js', line: 1, message: 'same' };
    const result = ReviewAggregator.aggregate([a], [b], {
      primaryAttemptId: 'p1', secondAttemptId: 's1',
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].key).toMatch(/^auto_[0-9a-f]{16}$/);
    expect(result.findings[0].severity).toBe('critical');
  });

  test('advisory mode records blocking findings but does not gate', () => {
    const result = ReviewAggregator.aggregate(
      [],
      [finding({ severity: 'critical' })],
      { secondAttemptId: 's1', mode: 'advisory' }
    );

    expect(result.counts.blocking).toBe(1);
    expect(result.decision).toEqual({
      block: false, escalate: false, mode: 'advisory', primaryBlocking: false, secondBlocking: true,
      escalationReasons: [], capReason: null, securitySensitive: false,
    });
  });

  test('advisory mode for the second pass does not disable the primary gate', () => {
    const primaryOnly = ReviewAggregator.aggregate(
      [finding({ severity: 'critical' })],
      [],
      { primaryAttemptId: 'p1', mode: 'advisory' }
    );
    expect(primaryOnly.decision).toMatchObject({
      block: true, mode: 'advisory', primaryBlocking: true, secondBlocking: false,
    });

    const both = ReviewAggregator.aggregate(
      [finding({ severity: 'critical' })],
      [finding({ severity: 'critical' })],
      { primaryAttemptId: 'p1', secondAttemptId: 's1', mode: 'advisory' }
    );
    expect(both.decision).toMatchObject({
      block: true, mode: 'advisory', primaryBlocking: true, secondBlocking: true,
    });

    const secondOnly = ReviewAggregator.aggregate(
      [],
      [finding({ severity: 'critical' })],
      { secondAttemptId: 's1', mode: 'advisory' }
    );
    expect(secondOnly.decision).toMatchObject({
      block: false, mode: 'advisory', primaryBlocking: false, secondBlocking: true,
    });

    for (const [primary, second, mode] of [
      [[], [finding({ severity: 'critical' })], 'blocking'],
      [[finding({ severity: 'critical' })], [], 'blocking'],
    ]) {
      expect(ReviewAggregator.aggregate(primary, second, {
        primaryAttemptId: 'p1', secondAttemptId: 's1', mode,
      }).decision.block).toBe(true);
    }
  });

  test('rejects an unknown mode instead of treating it as advisory', () => {
    expect(() => ReviewAggregator.aggregate([], [], { mode: 'sometimes' }))
      .toThrow(ValidationError);
  });

  test('critical outranks high regardless of order and the explicit flag survives', () => {
    const result = ReviewAggregator.aggregate(
      [finding({ severity: 'high' })],
      [finding({ severity: 'critical', disagreement: true })],
      { primaryAttemptId: 'p1', secondAttemptId: 's1' }
    );

    expect(result.findings[0].severity).toBe('critical');
    expect(result.findings[0].blocking).toBe(true);
    expect(result.disagreement).toBe(true);
    expect(result.decision.escalate).toBe(true);
  });

  test('only critical/high are blocking', () => {
    expect(ReviewAggregator.isBlockingSeverity('critical')).toBe(true);
    expect(ReviewAggregator.isBlockingSeverity('high')).toBe(true);
    expect(ReviewAggregator.isBlockingSeverity('warning')).toBe(false);
    expect(ReviewAggregator.isBlockingSeverity('info')).toBe(false);
  });

  test('fg-162 FR3 escalates security-sensitive findings with both passes evidence', () => {
    const result = ReviewAggregator.aggregate(
      [finding({ finding_key: 'S1', severity: 'warning', message: 'Token leak in logs' })],
      [finding({
        finding_key: 'S1',
        severity: 'critical',
        file: 'backend/src/auth/session.js',
        message: 'Auth bypass allows injection',
      })],
      { primaryAttemptId: 'p1', secondAttemptId: 's1', mode: 'advisory' }
    );

    expect(result.findings[0].securitySensitive).toBe(true);
    expect(result.securityFindings).toHaveLength(1);
    expect(result.findings[0].evidence).toEqual([
      expect.objectContaining({
        pass: 'primary', attemptId: 'p1', severity: 'warning',
        message: 'Token leak in logs',
      }),
      expect.objectContaining({
        pass: 'second', attemptId: 's1', severity: 'critical',
        message: 'Auth bypass allows injection',
      }),
    ]);
    expect(result.decision).toMatchObject({
      escalate: true,
      escalationReasons: expect.arrayContaining(['security_sensitive']),
      securitySensitive: true,
    });
  });

  test('fg-162 FR3 non-security blocking findings keep the fix-loop path', () => {
    const result = ReviewAggregator.aggregate(
      [finding({ finding_key: 'B1', severity: 'critical', message: 'Null pointer in parser' })],
      [],
      { primaryAttemptId: 'p1', mode: 'blocking' }
    );

    expect(result.findings[0].securitySensitive).toBe(false);
    expect(result.decision).toMatchObject({
      block: true,
      escalate: false,
      escalationReasons: [],
    });
  });

  test('fg-162 FR3 cap exhaustion escalates with an explicit reason', () => {
    const result = ReviewAggregator.aggregate(
      [finding({ finding_key: 'C1', severity: 'warning' })],
      [finding({ finding_key: 'C2', severity: 'info', message: 'Minor note' })],
      { primaryAttemptId: 'p1', secondAttemptId: 's1', mode: 'advisory', capReason: 'token_cap' }
    );

    expect(result.decision).toMatchObject({
      escalate: true,
      escalationReasons: ['cost_capped'],
      capReason: 'token_cap',
    });
  });
});
