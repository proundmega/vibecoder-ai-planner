const QaModule = require('../services/QaVerificationService');
const { QaVerificationService } = QaModule;
const FixDispatchService = require('../services/FixDispatchService');
const FixRequestService = require('../services/FixRequestService');
const {
  ValidationError, NotFoundError, ForbiddenError, ConflictError,
} = require('../errors/HttpError');

const QA_ID = '33333333-3333-4333-8333-333333333333';
const PROFILE_ID = '44444444-4444-4444-8444-444444444444';
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);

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
    status: 'queued',
    verdict: null,
    summary: null,
    evidence: {},
    claimed_by_runtime: null,
    lease_expires_at: null,
    attempts: 0,
    error_code: null,
    created_at: '2026-12-29T10:00:00Z',
    updated_at: '2026-12-29T10:00:00Z',
    completed_at: null,
    ...overrides,
  };
}

function profileRow(qa, overrides = {}) {
  return {
    id: PROFILE_ID,
    version: 2,
    profile: {
      base_branch: 'main',
      qa: {
        enabled: true,
        required: false,
        exercise: ['npm run smoke'],
        timeout_minutes: 20,
        ...qa,
      },
    },
    ...overrides,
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

describe('QaVerificationService (fg-159 FR2)', () => {
  test('does nothing when the active profile has QA disabled or absent', async () => {
    const { service, db } = serviceWith({
      'FROM tickets': { rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9' }] },
      'FROM repo_profiles': { rows: [profileRow({ enabled: false })] },
    });

    await expect(service.enqueueForTicket(42, { headSha: HEAD })).resolves.toBeNull();
    expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO qa_verifications')))
      .toBe(false);

    const absent = serviceWith({
      'FROM tickets': { rows: [{ id: 42, project_id: 1, status: 'review' }] },
      'FROM repo_profiles': { rows: [] },
    });
    await expect(absent.service.enqueueForTicket(42, { headSha: HEAD })).resolves.toBeNull();
  });

  test('enqueues a SHA idempotently and supersedes older queued SHAs', async () => {
    const oldRow = qaRow({ id: '55555555-5555-4555-8555-555555555555', head_sha: OTHER_HEAD });
    const inserted = qaRow({ head_ref: 'feature/x' });
    const { service, db, events } = serviceWith({
      'FROM tickets': { rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9' }] },
      'FROM repo_profiles': { rows: [profileRow()] },
      'UPDATE qa_verifications': { rows: [oldRow] },
      'ON CONFLICT (ticket_id, head_sha) DO NOTHING': { rows: [inserted] },
    });

    const job = await service.enqueueForTicket(42, {
      headSha: HEAD, headRef: 'feature/x',
    });

    expect(job).toMatchObject({
      id: QA_ID, projectId: 1, ticketId: 42, headSha: HEAD, headRef: 'feature/x',
      baseRef: 'main', status: 'queued', attempts: 0,
    });
    expect(db.query.mock.calls.some(([sql]) =>
      sql.includes("status = 'cancelled'") && sql.includes('head_sha <> $2'))).toBe(true);
    const insert = db.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO qa_verifications'));
    expect(insert[1]).toEqual([
      1, 42, 'https://github.com/acme/app/pull/9', 'main', 'feature/x', HEAD, PROFILE_ID,
    ]);
    expect(events.emit.mock.calls.map(([event]) => event.type))
      .toEqual(['qa.cancelled', 'qa.enqueued']);
  });

  test('returns the existing row for an already-queued SHA without duplicating', async () => {
    const existing = qaRow({ status: 'completed', verdict: 'pass' });
    const { service, db, events } = serviceWith({
      'FROM tickets': { rows: [{ id: 42, project_id: 1, status: 'review' }] },
      'FROM repo_profiles': { rows: [profileRow()] },
      'ON CONFLICT (ticket_id, head_sha) DO NOTHING': { rows: [] },
      'WHERE ticket_id = $1 AND head_sha = $2': { rows: [existing] },
    });

    const job = await service.enqueueForTicket(42, { headSha: HEAD });

    expect(job).toMatchObject({ status: 'completed', verdict: 'pass' });
    expect(events.emit).not.toHaveBeenCalled();
    expect(db.query.mock.calls.filter(([sql]) =>
      sql.includes('INSERT INTO qa_verifications'))).toHaveLength(1);
  });

  test('returns null when no head SHA is available', async () => {
    const { service } = serviceWith({
      'FROM tickets': { rows: [{ id: 42, project_id: 1, status: 'review' }] },
      'FROM repo_profiles': { rows: [profileRow()] },
    });
    await expect(service.enqueueForTicket(42)).resolves.toBeNull();
  });

  test('rerun resets a terminal row for the same SHA and rejects disabled/no-PR tickets', async () => {
    const reset = qaRow({ status: 'queued', verdict: null });
    const { service, db, events } = serviceWith({
      'FROM tickets WHERE id = $1': {
        rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9', branch_name: 'feature/x' }],
      },
      'FROM repo_profiles': { rows: [profileRow()] },
      'FROM harness_runs': { rows: [{ head_sha: HEAD, pr_url: 'https://github.com/acme/app/pull/9', branch: 'feature/x' }] },
      'ON CONFLICT (ticket_id, head_sha) DO UPDATE': { rows: [reset] },
    });

    const job = await service.rerun(42);

    expect(job).toMatchObject({ headSha: HEAD, status: 'queued' });
    const upsert = db.query.mock.calls.find(([sql]) =>
      sql.includes('ON CONFLICT (ticket_id, head_sha) DO UPDATE'));
    expect(upsert[0]).toContain('attempts = 0');
    expect(upsert[0]).toContain("status = 'queued'");
    expect(upsert[0]).toContain("status IN ('completed', 'failed', 'cancelled')");
    expect(events.emit.mock.calls.map(([e]) => e.type)).toContain('qa.enqueued');

    const disabled = serviceWith({
      'FROM tickets WHERE id = $1': {
        rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9' }],
      },
      'FROM repo_profiles': { rows: [profileRow({ enabled: false })] },
    });
    await expect(disabled.service.rerun(42)).rejects.toMatchObject({
      statusCode: 409, message: expect.stringContaining('not enabled'),
    });

    const noPr = serviceWith({
      'FROM tickets WHERE id = $1': {
        rows: [{ id: 42, project_id: 1, status: 'review', pr_url: null }],
      },
    });
    await expect(noPr.service.rerun(42)).rejects.toBeInstanceOf(ConflictError);
  });

  test('rerun rejects a queued/claimed row instead of resetting it under a worker', async () => {
    for (const status of ['queued', 'claimed']) {
      const { service, db } = serviceWith({
        'FROM tickets WHERE id = $1': {
          rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9', branch_name: 'feature/x' }],
        },
        'FROM repo_profiles': { rows: [profileRow()] },
        'FROM harness_runs': { rows: [{ head_sha: HEAD, pr_url: 'https://github.com/acme/app/pull/9', branch: 'feature/x' }] },
        'SELECT status': { rows: [{ status }] },
      });
      await expect(service.rerun(42)).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringContaining('already queued or claimed'),
      });
      expect(db.query.mock.calls.some(([sql]) =>
        sql.includes('ON CONFLICT (ticket_id, head_sha) DO UPDATE'))).toBe(false);
    }
  });

  test('a concurrent claim-winning row is not reset when upsert skips', async () => {
    const { service, db } = serviceWith({
      'FROM tickets WHERE id = $1': {
        rows: [{ id: 42, project_id: 1, status: 'review', pr_url: 'https://github.com/acme/app/pull/9', branch_name: 'feature/x' }],
      },
      'FROM repo_profiles': { rows: [profileRow()] },
      'FROM harness_runs': { rows: [{ head_sha: HEAD, pr_url: 'https://github.com/acme/app/pull/9', branch: 'feature/x' }] },
      'SELECT status': { rows: [] },
      'ON CONFLICT (ticket_id, head_sha) DO UPDATE': { rows: [] },
      'WHERE ticket_id = $1 AND head_sha = $2': { rows: [qaRow({ status: 'claimed' })] },
    });
    await expect(service.rerun(42)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('already queued or claimed'),
    });
    expect(db.query.mock.calls.some(([sql]) =>
      sql.includes('ON CONFLICT (ticket_id, head_sha) DO UPDATE'))).toBe(true);
  });

  test('complete uses an attempt-linked, cap-aware QA fix handoff preserving qa phase source', async () => {
    const row = qaRow({
      status: 'completed', verdict: 'fail', claimed_by_runtime: 3,
      completed_at: '2026-12-29T10:05:00Z',
    });
    const assertCanCreate = jest.spyOn(FixDispatchService, 'assertCanCreate')
      .mockResolvedValue(undefined);
    const createOrEnsure = jest.spyOn(FixRequestService, 'createOrEnsure')
      .mockResolvedValue({ created: true, request: { id: 'fix-1' } });
    const db = {
      query: jest.fn().mockResolvedValueOnce({ rows: [{ id: 'attempt-1' }] }),
    };
    await QaModule.defaultFixHandoff(row, 'QA smoke failed', db);

    expect(assertCanCreate).toHaveBeenCalledWith(42, 'reviewer');
    expect(createOrEnsure).toHaveBeenCalledWith(
      42,
      { attemptId: 'attempt-1', feedback: expect.stringContaining('Behavioral QA FAIL') },
      {
        actorId: 3,
        allowAnyVerdict: true,
        phaseSource: 'qa',
        phaseMetadata: {
          feedback: expect.stringContaining('Behavioral QA FAIL'),
          qaVerificationId: QA_ID,
          source: 'qa',
        },
      }
    );
    assertCanCreate.mockRestore();
    createOrEnsure.mockRestore();
  });

  test('QA fix handoff creates a request_changes attempt when no review attempt exists', async () => {
    const row = qaRow({
      status: 'completed', verdict: 'partial', claimed_by_runtime: 3,
      completed_at: '2026-12-29T10:05:00Z',
    });
    const assertCanCreate = jest.spyOn(FixDispatchService, 'assertCanCreate')
      .mockResolvedValue(undefined);
    const createOrEnsure = jest.spyOn(FixRequestService, 'createOrEnsure')
      .mockResolvedValue({ created: true, request: { id: 'fix-2' } });
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'qa-attempt' }] }),
    };
    await QaModule.defaultFixHandoff(row, 'QA partial', db);

    const insert = db.query.mock.calls[1][0];
    expect(insert).toContain('INSERT INTO ticket_review_attempts');
    expect(insert).toContain("'request_changes'");
    expect(insert).toContain("WHERE status = 'completed' DO NOTHING");
    expect(db.query.mock.calls[1][1]).toEqual([42, HEAD, 3, QA_ID]);
    expect(createOrEnsure).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ attemptId: 'qa-attempt' }),
      expect.objectContaining({ allowAnyVerdict: true, phaseSource: 'qa' })
    );
    assertCanCreate.mockRestore();
    createOrEnsure.mockRestore();
  });

  test('claimNext fails exhausted expired leases and atomically claims one job', async () => {
    const expired = qaRow({ status: 'failed', attempts: 3, error_code: 'lease_expired' });
    const claimed = qaRow({
      status: 'claimed', claimed_by_runtime: 3, attempts: 1,
      lease_expires_at: '2026-12-29T11:00:00Z',
    });
    const { service, db, events } = serviceWith({
      'SET status = \'failed\'': { rows: [expired] },
      'WITH candidate AS': { rows: [claimed] },
    });

    const job = await service.claimNext(1, 3, 55);

    expect(job).toMatchObject({
      id: QA_ID, projectId: 1, ticketId: 42, headSha: HEAD,
      status: 'claimed', claimedByRuntime: 3, attempts: 1,
    });
    const claim = db.query.mock.calls.find(([sql]) => sql.includes('WITH candidate AS'));
    expect(claim[0]).toContain('JOIN tickets');
    expect(claim[0]).toContain("t.status = 'review'");
    expect(claim[0]).toContain('FOR UPDATE OF j SKIP LOCKED');
    expect(claim[1]).toEqual([1, 3, 55, 3]);
    expect(events.emit.mock.calls.map(([e]) => e.type)).toEqual(['qa.failed', 'qa.claimed']);
  });

  test('claimNext returns null when nothing is claimable', async () => {
    const { service } = serviceWith();
    await expect(service.claimNext(1, 3)).resolves.toBeNull();
  });

  test('heartbeat extends an active lease and rejects foreign or stale leases', async () => {
    const active = qaRow({
      status: 'claimed', claimed_by_runtime: 3,
      lease_expires_at: '2026-12-29T11:00:00Z',
    });
    const ok = serviceWith({
      'SET lease_expires_at = NOW() + ($3 * INTERVAL': { rows: [active] },
    });
    await expect(ok.service.heartbeat(QA_ID, 3, 120)).resolves.toMatchObject({
      status: 'claimed', claimedByRuntime: 3,
    });
    expect(ok.db.query.mock.calls[0][1]).toEqual([QA_ID, 3, 120]);

    const foreign = serviceWith({
      'SET lease_expires_at = NOW() + ($3 * INTERVAL': { rows: [] },
      'FROM qa_verifications WHERE id = $1': {
        rows: [qaRow({ status: 'claimed', claimed_by_runtime: 9 })],
      },
    });
    await expect(foreign.service.heartbeat(QA_ID, 3, 120))
      .rejects.toBeInstanceOf(ForbiddenError);

    const stale = serviceWith({
      'SET lease_expires_at = NOW() + ($3 * INTERVAL': { rows: [] },
      'FROM qa_verifications WHERE id = $1': {
        rows: [qaRow({ status: 'claimed', claimed_by_runtime: 3, lease_expires_at: null })],
      },
    });
    await expect(stale.service.heartbeat(QA_ID, 3, 120))
      .rejects.toBeInstanceOf(ConflictError);
  });

  test('complete redacts evidence, bounds the payload and hands fail/partial to the fix loop', async () => {
    const failed = qaRow({
      status: 'completed', verdict: 'fail', claimed_by_runtime: 3,
      completed_at: '2026-12-29T10:05:00Z',
    });
    const { service, db, events, fixHandoff } = serviceWith({
      'SET status = \'completed\'': { rows: [failed] },
    });

    const result = await service.complete(QA_ID, 3, {
      verdict: 'FAIL',
      summary: 'Broken token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      evidence: {
        report: { summary: 'Bearer abcdefghijklmnopqrstuvwxyz' },
        note: 'secret=hu5ter2',
      },
    });

    expect(result).toMatchObject({ status: 'completed', verdict: 'fail' });
    const update = db.query.mock.calls.find(([sql]) => sql.includes("SET status = 'completed'"));
    expect(update[1][2]).toBe('fail');
    expect(update[1][3]).not.toContain('ghp_');
    const stored = JSON.parse(update[1][4]);
    expect(JSON.stringify(stored)).not.toContain('ghp_');
    expect(JSON.stringify(stored)).not.toContain('hu5ter2');
    expect(fixHandoff).toHaveBeenCalledWith(expect.objectContaining({ id: QA_ID }), expect.any(String));
    expect(events.emit.mock.calls[0][0].type).toBe('qa.completed');

    const pass = serviceWith({
      'SET status = \'completed\'': { rows: [qaRow({ status: 'completed', verdict: 'pass', claimed_by_runtime: 3 })] },
    });
    await pass.service.complete(QA_ID, 3, { verdict: 'pass', summary: 'ok' });
    expect(pass.fixHandoff).not.toHaveBeenCalled();

    await expect(pass.service.complete(QA_ID, 3, { verdict: 'maybe', summary: 'x' }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(pass.service.complete(QA_ID, 3, {
      verdict: 'pass', summary: 'x', evidence: { blob: 'x'.repeat(70 * 1024) },
    })).rejects.toBeInstanceOf(ValidationError);
  });

  test('complete rejects stale cancelled jobs and returns idempotent duplicates', async () => {
    const cancelled = qaRow({
      status: 'cancelled', claimed_by_runtime: 3, error_code: 'superseded',
    });
    const stale = serviceWith({
      'SET status = \'completed\'': { rows: [] },
      'FROM qa_verifications WHERE id = $1': { rows: [cancelled] },
    });
    await expect(stale.service.complete(QA_ID, 3, {
      verdict: 'pass', summary: 'ok',
    })).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('stale') });

    const duplicate = qaRow({
      status: 'completed', verdict: 'pass', claimed_by_runtime: 3,
    });
    const replay = serviceWith({
      'SET status = \'completed\'': { rows: [] },
      'FROM qa_verifications WHERE id = $1': { rows: [duplicate] },
    });
    await expect(replay.service.complete(QA_ID, 3, {
      verdict: 'pass', summary: 'ok',
    })).resolves.toMatchObject({ status: 'completed', verdict: 'pass' });

    const foreign = serviceWith({
      'SET status = \'completed\'': { rows: [] },
      'FROM qa_verifications WHERE id = $1': {
        rows: [qaRow({ status: 'claimed', claimed_by_runtime: 9 })],
      },
    });
    await expect(foreign.service.complete(QA_ID, 3, {
      verdict: 'pass', summary: 'ok',
    })).rejects.toBeInstanceOf(ForbiddenError);

    const missing = serviceWith({
      'SET status = \'completed\'': { rows: [] },
      'FROM qa_verifications WHERE id = $1': { rows: [] },
    });
    await expect(missing.service.complete(QA_ID, 3, {
      verdict: 'pass', summary: 'ok',
    })).rejects.toBeInstanceOf(NotFoundError);
  });

  test('fail stores bounded error code and an error verdict', async () => {
    const failed = qaRow({
      status: 'failed', verdict: 'error', claimed_by_runtime: 3,
      error_code: 'clone_failed', summary: 'boom',
    });
    const { service, db, events } = serviceWith({
      'SET status = \'failed\'': { rows: [failed] },
    });

    const result = await service.fail(QA_ID, 3, {
      errorCode: 'clone_failed', summary: 'clone token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    });

    expect(result).toMatchObject({ status: 'failed', verdict: 'error', errorCode: 'clone_failed' });
    const update = db.query.mock.calls.find(([sql]) => sql.includes("SET status = 'failed'"));
    expect(update[1][2]).toBe('clone_failed');
    expect(update[1][3]).not.toContain('ghp_');
    expect(events.emit.mock.calls[0][0].type).toBe('qa.failed');
    await expect(service.fail(QA_ID, 3, { errorCode: 'bad code!' }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  test('evaluateGate is a no-op unless required and enforces exact-SHA pass', async () => {
    const disabled = serviceWith({
      'FROM tickets t': { rows: [{ project_id: 1, profile_id: PROFILE_ID, profile: { qa: { enabled: false } } }] },
    });
    await expect(disabled.service.evaluateGate(42, HEAD)).resolves.toMatchObject({
      required: false, passed: true, reason: null,
    });
    const legacyInvalid = serviceWith({
      'FROM tickets t': { rows: [{ project_id: 1, profile_id: PROFILE_ID, profile: { qa: { enabled: false, required: true } } }] },
    });
    await expect(legacyInvalid.service.evaluateGate(42, HEAD)).resolves.toMatchObject({
      required: false, passed: true, reason: null,
    });

    const requiredProfile = { qa: { enabled: true, required: true } };
    const missing = serviceWith({
      'FROM tickets t': { rows: [{ project_id: 1, profile_id: PROFILE_ID, profile: requiredProfile }] },
      'FROM qa_verifications': { rows: [] },
    });
    await expect(missing.service.evaluateGate(42, HEAD)).resolves.toMatchObject({
      required: true, passed: false, reason: 'qa_required',
    });

    const passed = serviceWith({
      'FROM tickets t': { rows: [{ project_id: 1, profile_id: PROFILE_ID, profile: requiredProfile }] },
      'FROM qa_verifications': { rows: [{ id: QA_ID, status: 'completed', verdict: 'pass' }] },
    });
    await expect(passed.service.evaluateGate(42, HEAD)).resolves.toMatchObject({
      required: true, passed: true, verdict: 'pass', qaId: QA_ID,
    });

    const failed = serviceWith({
      'FROM tickets t': { rows: [{ project_id: 1, profile_id: PROFILE_ID, profile: requiredProfile }] },
      'FROM qa_verifications': { rows: [{ id: QA_ID, status: 'completed', verdict: 'partial' }] },
    });
    await expect(failed.service.evaluateGate(42, HEAD)).resolves.toMatchObject({
      required: true, passed: false, reason: 'qa_not_passed', verdict: 'partial',
    });
  });
});
