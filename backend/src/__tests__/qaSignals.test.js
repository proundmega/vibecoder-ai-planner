// FR1 / FR2 (fg-170)
const { pool } = require('../db');
const Ticket = require('../models/ticket');
const { createTicketSchema, updateTicketSchema } = require('../validators/tickets');
const { validateRepoProfile } = require('../validators/repoProfiles');
const {
  QA_POLICY_DEFAULTS,
  extractBugFixSignal,
  normalizeQaPolicy,
  retryBackoffSeconds,
  isRetryableQaErrorCode,
} = require('../utils/qaSignals');
const { ValidationError } = require('../errors/HttpError');

function validProfile(extra = {}) {
  return {
    schema_version: 1,
    verify: ['npm test'],
    ...extra,
  };
}

describe('fg-170 D4 structured bug-fix signal', () => {
  test('accepts camelCase, snake_case and short aliases with true/false/null', () => {
    expect(extractBugFixSignal({ isBugFix: true }))
      .toEqual({ present: true, value: true });
    expect(extractBugFixSignal({ is_bug_fix: false }))
      .toEqual({ present: true, value: false });
    expect(extractBugFixSignal({ bug_fix: null }))
      .toEqual({ present: true, value: null });
    expect(extractBugFixSignal({ title: 'Fix crash' }))
      .toEqual({ present: false, value: undefined });
    expect(() => extractBugFixSignal({ isBugFix: 'yes' }))
      .toThrow(ValidationError);
  });

  test('validators accept boolean/null signals and reject non-booleans', () => {
    for (const key of ['isBugFix', 'is_bug_fix', 'bug_fix']) {
      for (const value of [true, false, null]) {
        expect(createTicketSchema.validate({
          projectId: '550e8400-e29b-41d4-a716-446655440000',
          title: 'T',
          [key]: value,
        }).error).toBeUndefined();
        expect(updateTicketSchema.validate({ [key]: value }).error).toBeUndefined();
      }
      expect(updateTicketSchema.validate({ [key]: 'not-a-boolean' }).error).toBeDefined();
    }
  });

  test('Ticket model maps is_bug_fix and persists true/false/null', async () => {
    expect(Ticket.fromRow({ id: 1, is_bug_fix: true }).isBugFix).toBe(true);
    expect(Ticket.fromRow({ id: 1, is_bug_fix: false }).isBugFix).toBe(false);
    expect(Ticket.fromRow({ id: 1 }).isBugFix).toBeNull();

    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 1, status: 'backlog', is_bug_fix: false }] })
      .mockResolvedValueOnce({ rows: [{ id: 1, status: 'backlog', is_bug_fix: false }] });
    const updated = await Ticket.update(1, { isBugFix: false });
    expect(updated.isBugFix).toBe(false);
    const [sql, params] = pool.query.mock.calls[1];
    expect(sql).toContain('is_bug_fix =');
    expect(params).toEqual([false, 1]);

    pool.query.mockReset();
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 2, project_id: 1, title: 'T', is_bug_fix: true }],
    });
    const created = await Ticket.create(1, 'T', '', 'medium', 7, pool, { isBugFix: true });
    expect(created.isBugFix).toBe(true);
    const insert = pool.query.mock.calls[0];
    expect(insert[0]).toContain('is_bug_fix');
    expect(insert[1][5]).toBe(true);
  });
});

describe('fg-170 D3 QA policy normalization', () => {
  test('defaults keep automatic retries off and bounds clamp', () => {
    expect(normalizeQaPolicy(undefined)).toEqual(QA_POLICY_DEFAULTS);
    expect(normalizeQaPolicy({
      max_retries: 9,
      retry_backoff_seconds: 99999,
      quarantine_threshold: 99,
      quarantine_ttl_minutes: 0,
    })).toEqual({
      max_retries: 2,
      retry_backoff_seconds: 3600,
      quarantine_threshold: 10,
      quarantine_ttl_minutes: 1,
    });
    expect(retryBackoffSeconds({ retry_backoff_seconds: 10 }, 1)).toBe(10);
    expect(retryBackoffSeconds({ retry_backoff_seconds: 10 }, 2)).toBe(20);
    expect(retryBackoffSeconds({ retry_backoff_seconds: 3600 }, 3)).toBe(3600);
    expect(isRetryableQaErrorCode('timeout')).toBe(true);
    expect(isRetryableQaErrorCode('qa_session_failed')).toBe(true);
    expect(isRetryableQaErrorCode('setup_failed')).toBe(false);
  });

  test('profile schema validates bounded retry and quarantine fields', () => {
    const defaults = validateRepoProfile(validProfile());
    expect(defaults.error).toBeUndefined();
    expect(defaults.value.qa).toMatchObject({
      max_retries: 0,
      retry_backoff_seconds: 30,
      quarantine_threshold: 3,
      quarantine_ttl_minutes: 60,
    });

    const configured = validateRepoProfile(validProfile({
      qa: {
        enabled: true,
        max_retries: 2,
        retry_backoff_seconds: 120,
        quarantine_threshold: 5,
        quarantine_ttl_minutes: 240,
      },
    }));
    expect(configured.error).toBeUndefined();
    expect(configured.value.qa).toMatchObject({
      max_retries: 2,
      retry_backoff_seconds: 120,
      quarantine_threshold: 5,
      quarantine_ttl_minutes: 240,
    });

    expect(validateRepoProfile(validProfile({
      qa: { enabled: true, max_retries: 3 },
    })).error).toBeDefined();
    expect(validateRepoProfile(validProfile({
      qa: { enabled: true, retry_backoff_seconds: 3601 },
    })).error).toBeDefined();
    expect(validateRepoProfile(validProfile({
      qa: { enabled: true, quarantine_threshold: 11 },
    })).error).toBeDefined();
    expect(validateRepoProfile(validProfile({
      qa: { enabled: true, quarantine_ttl_minutes: 0 },
    })).error).toBeDefined();
    expect(validateRepoProfile(validProfile({
      qa: { enabled: true, unknown_policy: 1 },
    })).error).toBeDefined();
  });
});
