// FR2 / NFR1 (fg-170)
const QaModule = require('../services/QaVerificationService');
const { QaVerificationService } = QaModule;
const { ConflictError } = require('../errors/HttpError');

const QA_ID = '33333333-3333-4333-8333-333333333333';
const PROFILE_ID = '44444444-4444-4444-8444-444444444444';
const QUARANTINE_ID = '55555555-5555-4555-8555-555555555555';
const HEAD = 'a'.repeat(40);

function qaRow(overrides = {}) {
  return {
    id: QA_ID,
    project_id: 1,
    ticket_id: 42,
    pr_url: 'https://github.com/acme/app/pull/9',
    base_ref: 'main',
    head_ref: 'feature/x',
    head_sha: HEAD,
    profile_id: PROFILE_ID,
    status: 'claimed',
    verdict: null,
    summary: null,
    evidence: {},
    claimed_by_runtime: 3,
    lease_expires_at: '2099-01-01T00:00:00Z',
    attempts: 1,
    retry_count: 0,
    failure_streak: 0,
    next_attempt_at: null,
    last_failure_kind: null,
    error_code: null,
    created_at: '2026-12-30T10:00:00Z',
    updated_at: '2026-12-30T10:00:00Z',
    completed_at: null,
    ...overrides,
  };
}

function quarantineRow(overrides = {}) {
  return {
    id: QUARANTINE_ID,
    project_id: 1,
    ticket_id: 42,
    head_sha: HEAD,
    reason: 'error_verdict',
    consecutive_failures: 2,
    quarantined_at: '2026-12-30T10:00:00Z',
    expires_at: '2026-12-30T11:00:00Z',
    released_at: null,
    release_reason: null,
    created_at: '2026-12-30T10:00:00Z',
    updated_at: '2026-12-30T10:00:00Z',
    ...overrides,
  };
}

function profileRow(qa = {}) {
  return {
    id: PROFILE_ID,
    version: 2,
    profile: {
      base_branch: 'main',
      qa: {
        enabled: true,
        required: true,
        exercise: ['npm run smoke'],
        timeout_minutes: 20,
        ...qa,
      },
    },
  };
}

function fakeDb(handlers = {}) {
  const query = jest.fn(async (sql, params = []) => {
    for (const [needle, handler] of Object.entries(handlers)) {
      if (sql.includes(needle)) {
        return typeof handler === 'function' ? handler(sql, params) : handler;
      }
    }
    return { rows: [] };
  });
  return { pool: { query }, query };
}

function serviceWith(handlers = {}, options = {}) {
  const db = options.db || fakeDb(handlers);
  const events = options.events || { emit: jest.fn().mockResolvedValue(undefined) };
  const fixHandoff = options.fixHandoff || jest.fn().mockResolvedValue(undefined);
  const service = new QaVerificationService({
    db,
    events,
    fixHandoff,
    log: { warn: jest.fn() },
  });
  return { service, db, events, fixHandoff };
}

describe('fg-170 D3 QA retry/quarantine policy', () => {
  test('default policy keeps an error verdict terminal and does not retry or quarantine', async () => {
    const completed = qaRow({
      status: 'completed', verdict: 'error', failure_streak: 1,
      summary: 'timeout', completed_at: '2026-12-30T10:05:00Z',
    });
    const { service, db, events, fixHandoff } = serviceWith({
      'JOIN repo_profiles p': { rows: [profileRow()] },
      'SET status = CASE': { rows: [completed] },
    });

    const result = await service.complete(QA_ID, 3, {
      verdict: 'error', summary: 'timeout', evidence: { reason: 'timeout' },
    });

    expect(result).toMatchObject({
      status: 'completed', verdict: 'error', failureStreak: 1, retryCount: 0,
    });
    expect(events.emit.mock.calls.map(([event]) => event.type))
      .toEqual(['qa.completed']);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO qa_quarantines')))
      .toBe(false);
    expect(fixHandoff).not.toHaveBeenCalled();
  });

  test('transient error verdict schedules a bounded retry with backoff', async () => {
    const queued = qaRow({
      status: 'queued', verdict: null, retry_count: 1, failure_streak: 1,
      next_attempt_at: '2026-12-30T10:01:30Z', last_failure_kind: 'error_verdict',
      summary: 'timeout', claimed_by_runtime: 3,
    });
    const { service, db, events } = serviceWith({
      'JOIN repo_profiles p': {
        rows: [profileRow({ max_retries: 2, quarantine_threshold: 0, retry_backoff_seconds: 30 })],
      },
      'SET status = CASE': { rows: [queued] },
    });

    const result = await service.complete(QA_ID, 3, {
      verdict: 'error', summary: 'timeout', evidence: {},
    });

    expect(result).toMatchObject({
      status: 'queued', verdict: null, retryCount: 1, failureStreak: 1,
      nextAttemptAt: '2026-12-30T10:01:30Z',
    });
    const update = db.query.mock.calls.find(([sql]) => sql.includes('SET status = CASE'));
    expect(update[0]).toContain('next_attempt_at');
    expect(update[0]).toContain('retry_count + 1');
    expect(update[1].slice(4)).toEqual([0, 2, 30, 3600, 3]);
    // Regression (fg-170 Round 1): every bound parameter must be referenced
    // by the SQL so PostgreSQL can infer its type (unused $3 failed in PG).
    const placeholders = [...update[0].matchAll(/\$(\d+)/g)]
      .map((match) => Number(match[1]));
    expect([...new Set(placeholders)].sort((a, b) => a - b))
      .toEqual(update[1].map((_, index) => index + 1));
    expect(events.emit.mock.calls.map(([event]) => event.type))
      .toEqual(['qa.retry_scheduled']);
    expect(events.emit.mock.calls[0][0].payload).toMatchObject({
      failureKind: 'error_verdict', retryCount: 1,
    });
  });

  test('exhausted attempts prevent a queued retry dead-end', async () => {
    const failed = qaRow({
      status: 'failed', verdict: 'error', attempts: 3, retry_count: 1, failure_streak: 2,
      error_code: 'retry_exhausted', last_failure_kind: 'error_verdict',
      summary: 'still timing out', completed_at: '2026-12-30T10:05:00Z',
    });
    const { service, db, events } = serviceWith({
      'JOIN repo_profiles p': {
        rows: [profileRow({ max_retries: 2, quarantine_threshold: 3 })],
      },
      'SET status = CASE': { rows: [failed] },
    });

    const result = await service.complete(QA_ID, 3, {
      verdict: 'error', summary: 'still timing out', evidence: {},
    });

    expect(result).toMatchObject({
      status: 'failed', verdict: 'error', errorCode: 'retry_exhausted',
      attempts: 3, retryCount: 1, failureStreak: 2,
    });
    const update = db.query.mock.calls.find(([sql]) => sql.includes('SET status = CASE'));
    expect(update[0]).toContain('attempts < $9::int');
    expect(update[1][8]).toBe(3);
    expect(events.emit.mock.calls[0][0]).toMatchObject({
      type: 'qa.failed',
      payload: expect.objectContaining({ errorCode: 'retry_exhausted', retriesExhausted: true }),
    });
  });

  test('retry exhaustion ends in a terminal failed state', async () => {
    const failed = qaRow({
      status: 'failed', verdict: 'error', retry_count: 2, failure_streak: 3,
      error_code: 'retry_exhausted', last_failure_kind: 'error_verdict',
      summary: 'still timing out', completed_at: '2026-12-30T10:05:00Z',
    });
    const { service, events } = serviceWith({
      'JOIN repo_profiles p': {
        rows: [profileRow({ max_retries: 2, quarantine_threshold: 0 })],
      },
      'SET status = CASE': { rows: [failed] },
    });

    const result = await service.complete(QA_ID, 3, {
      verdict: 'error', summary: 'still timing out', evidence: {},
    });

    expect(result).toMatchObject({
      status: 'failed', verdict: 'error', errorCode: 'retry_exhausted',
      retryCount: 2, failureStreak: 3,
    });
    expect(events.emit).toHaveBeenCalledTimes(1);
    expect(events.emit.mock.calls[0][0]).toMatchObject({
      type: 'qa.failed',
      payload: expect.objectContaining({
        errorCode: 'retry_exhausted', retriesExhausted: true,
      }),
    });
  });

  test('repeated failures quarantine the ticket/head and stay terminal', async () => {
    const failed = qaRow({
      status: 'failed', verdict: 'error', failure_streak: 2,
      error_code: 'quarantined', last_failure_kind: 'error_verdict',
      summary: 'timeout again', completed_at: '2026-12-30T10:05:00Z',
    });
    const quarantine = quarantineRow({ expires_at: '2026-12-30T11:05:00Z' });
    const { service, db, events } = serviceWith({
      'JOIN repo_profiles p': {
        rows: [profileRow({ max_retries: 2, quarantine_threshold: 2, quarantine_ttl_minutes: 60 })],
      },
      'SET status = CASE': { rows: [failed] },
      'INSERT INTO qa_quarantines': { rows: [quarantine] },
    });

    const result = await service.complete(QA_ID, 3, {
      verdict: 'error', summary: 'timeout again', evidence: {},
    });

    expect(result).toMatchObject({
      status: 'failed', verdict: 'error', errorCode: 'quarantined', failureStreak: 2,
    });
    const insert = db.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO qa_quarantines'));
    expect(insert[1]).toEqual([1, 42, HEAD, 'error_verdict', 2, 60]);
    expect(events.emit.mock.calls.map(([event]) => event.type))
      .toEqual(['qa.quarantined', 'qa.failed']);

    // Required-QA gating remains authoritative: a quarantined/error row is not a pass.
    const gate = serviceWith({
      'FROM tickets t': {
        rows: [{ project_id: 1, profile_id: PROFILE_ID, profile: { qa: { enabled: true, required: true } } }],
      },
      'FROM qa_verifications': {
        rows: [{ id: QA_ID, status: 'failed', verdict: 'error' }],
      },
    });
    await expect(gate.service.evaluateGate(42, HEAD)).resolves.toMatchObject({
      required: true, passed: false, reason: 'qa_not_passed', verdict: 'error',
    });
  });

  test('retryable failed jobs schedule retries while non-retryable failures stay terminal', async () => {
    const queued = qaRow({
      status: 'queued', verdict: null, retry_count: 1, failure_streak: 1,
      next_attempt_at: '2026-12-30T10:00:30Z', last_failure_kind: 'failed_job',
    });
    const retryable = serviceWith({
      'JOIN repo_profiles p': {
        rows: [profileRow({ max_retries: 1, quarantine_threshold: 0, retry_backoff_seconds: 30 })],
      },
      'SET status = CASE': { rows: [queued] },
    });
    const result = await retryable.service.fail(QA_ID, 3, {
      errorCode: 'timeout', summary: 'timed out',
    });
    expect(result).toMatchObject({ status: 'queued', retryCount: 1, verdict: null });
    expect(retryable.events.emit.mock.calls.map(([e]) => e.type))
      .toEqual(['qa.retry_scheduled']);
    const update = retryable.db.query.mock.calls.find(([sql]) => sql.includes('SET status = CASE'));
    expect(update[1].slice(2, 4)).toEqual(['timeout', 'timed out']);

    const terminal = serviceWith({
      'SET status = \'failed\'': {
        rows: [qaRow({ status: 'failed', verdict: 'error', error_code: 'setup_failed' })],
      },
    });
    const failed = await terminal.service.fail(QA_ID, 3, {
      errorCode: 'setup_failed', summary: 'bad profile',
    });
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'setup_failed' });
    expect(terminal.events.emit.mock.calls.map(([e]) => e.type)).toEqual(['qa.failed']);
  });

  test('rerun rejects an active quarantine and claim respects backoff and quarantine', async () => {
    const blocked = serviceWith({
      'UPDATE qa_quarantines': { rows: [] },
      'FROM tickets WHERE id = $1': {
        rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9', branch_name: 'feature/x' }],
      },
      'FROM repo_profiles': { rows: [profileRow()] },
      'FROM harness_runs': { rows: [{ head_sha: HEAD, pr_url: 'https://github.com/acme/app/pull/9', branch: 'feature/x' }] },
      'FROM qa_quarantines q': { rows: [{ id: QUARANTINE_ID, expires_at: '2099-01-01T00:00:00Z' }] },
    });
    await expect(blocked.service.rerun(42)).rejects.toBeInstanceOf(ConflictError);

    const claim = serviceWith({
      'UPDATE qa_quarantines': { rows: [] },
      'WITH candidate AS': {
        rows: [qaRow({ status: 'claimed', attempts: 2, retry_count: 1 })],
      },
    });
    const job = await claim.service.claimNext(1, 3, 60);
    expect(job).toMatchObject({ status: 'claimed', attempts: 2, retryCount: 1 });
    const candidateSql = claim.db.query.mock.calls.find(([sql]) => sql.includes('WITH candidate AS'))[0];
    expect(candidateSql).toContain('j.next_attempt_at IS NULL OR j.next_attempt_at <= NOW()');
    expect(candidateSql).toContain('FROM qa_quarantines q');
    expect(candidateSql).toContain('q.released_at IS NULL');
  });

  test('expired quarantine is released with an audit event and allows a fresh rerun', async () => {
    const released = quarantineRow({
      released_at: '2026-12-30T11:00:00Z', release_reason: 'expired',
    });
    const reset = qaRow({ status: 'queued', retry_count: 0, failure_streak: 0 });
    const { service, db, events } = serviceWith({
      'UPDATE qa_quarantines': { rows: [released] },
      'SET failure_streak = 0, updated_at = NOW()': { rows: [] },
      'FROM tickets WHERE id = $1': {
        rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9', branch_name: 'feature/x' }],
      },
      'FROM repo_profiles': { rows: [profileRow()] },
      'FROM harness_runs': { rows: [{ head_sha: HEAD, pr_url: 'https://github.com/acme/app/pull/9', branch: 'feature/x' }] },
      'FROM qa_quarantines q': { rows: [] },
      'SELECT status': { rows: [] },
      'ON CONFLICT (ticket_id, head_sha) DO UPDATE': { rows: [reset] },
    });

    const job = await service.rerun(42);

    expect(job).toMatchObject({ status: 'queued', retryCount: 0 });
    expect(events.emit.mock.calls.map(([event]) => event.type))
      .toEqual(['qa.quarantine_released', 'qa.enqueued']);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('failure_streak = 0')))
      .toBe(true);
    const resetUpdate = db.query.mock.calls.find(([sql]) =>
      sql.includes('ON CONFLICT (ticket_id, head_sha) DO UPDATE'));
    expect(resetUpdate[0]).toContain('retry_count = 0');
    expect(resetUpdate[0]).toContain('next_attempt_at = NULL');
  });

  test('releaseExpiredQuarantines maps rows and resets failure streaks', async () => {
    const released = quarantineRow({
      released_at: '2026-12-30T11:00:00Z', release_reason: 'expired',
    });
    const { service, db, events } = serviceWith({
      'UPDATE qa_quarantines': { rows: [released] },
      'SET failure_streak = 0, updated_at = NOW()': { rows: [] },
    });
    const result = await service.releaseExpiredQuarantines({ projectId: 1 });
    expect(result).toEqual([expect.objectContaining({
      id: QUARANTINE_ID, headSha: HEAD, releaseReason: 'expired',
    })]);
    expect(events.emit.mock.calls[0][0]).toMatchObject({
      type: 'qa.quarantine_released',
      payload: expect.objectContaining({ quarantineId: QUARANTINE_ID, releaseReason: 'expired' }),
    });
    expect(db.query.mock.calls[1][1]).toEqual([42, HEAD]);
  });
});
