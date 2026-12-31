const { Pool } = require('pg');
const {
  QaVerificationService,
} = require('../../services/QaVerificationService');
const { ConflictError } = require('../../errors/HttpError');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);

describe('behavioral QA verifications — PostgreSQL integration (fg-159)', () => {
  let userId;
  let projectId;
  let ticketId;
  let runtimeId;
  let service;

  beforeAll(async () => {
    const user = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'QA Owner', 'x', 'project_admin') RETURNING id`,
      [`qa_owner_${suffix}@test.com`]
    );
    userId = user.rows[0].id;
    const project = await pool.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
      [`QA Project ${suffix}`, userId]
    );
    projectId = project.rows[0].id;
    const ticket = await pool.query(
      `INSERT INTO tickets (project_id, title, description, status, phase, owner_id, pr_url, branch_name)
       VALUES ($1, 'Add smoke behavior', 'Exercise the smoke path', 'review', 'review', $2, $3, 'feature/x')
       RETURNING id`,
      [projectId, userId, 'https://github.com/acme/app/pull/9']
    );
    ticketId = ticket.rows[0].id;
    const profile = await pool.query(
      `INSERT INTO repo_profiles (project_id, version, profile, profile_hash, status, created_by)
       VALUES ($1, 1, $2, $3, 'active', $4) RETURNING id`,
      [
        projectId,
        JSON.stringify({
          schema_version: 1,
          repo_url: 'https://github.com/acme/app',
          base_branch: 'main',
          verify: ['npm test'],
          qa: {
            enabled: true,
            required: true,
            exercise: ['npm run smoke'],
            timeout_minutes: 10,
          },
        }),
        'qa-profile-hash-' + suffix,
        userId,
      ]
    );
    const credential = await pool.query(
      `INSERT INTO provider_credentials
         (owner_id, name, provider_type, api_key_encrypted)
       VALUES ($1, $2, 'openai', 'x') RETURNING id`,
      [userId, `qa-cred-${suffix}`]
    );
    const model = await pool.query(
      `INSERT INTO provider_models (credential_id, model, source, roles)
       VALUES ($1, $2, 'manual', ARRAY['reviewer']) RETURNING id`,
      [credential.rows[0].id, `qa-model-${suffix}`]
    );
    const node = await pool.query(
      `INSERT INTO agent_nodes (owner_id, name) VALUES ($1, $2) RETURNING id`,
      [userId, `qa-node-${suffix}`]
    );
    const runtime = await pool.query(
      `INSERT INTO agent_runtimes
         (node_id, name, role, model_id, status, current_project_id)
       VALUES ($1, 'qa-reviewer', 'reviewer', $2, 'running', $3) RETURNING id`,
      [node.rows[0].id, model.rows[0].id, projectId]
    );
    runtimeId = runtime.rows[0].id;
    service = new QaVerificationService({
      db: { pool },
      events: { emit: async () => {} },
      fixHandoff: async () => {},
      log: { warn: () => {} },
    });
    expect(profile.rows[0].id).toBeTruthy();
  });

  afterAll(async () => {
    await pool.query('DELETE FROM projects WHERE id = $1', [projectId]);
    await pool.query(
      `DELETE FROM agent_runtimes
       WHERE node_id IN (SELECT id FROM agent_nodes WHERE owner_id = $1)`,
      [userId]
    );
    await pool.query('DELETE FROM agent_nodes WHERE owner_id = $1', [userId]);
    await pool.query(
      `DELETE FROM provider_models
       WHERE credential_id IN (SELECT id FROM provider_credentials WHERE owner_id = $1)`,
      [userId]
    );
    await pool.query('DELETE FROM provider_credentials WHERE owner_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.end();
  });

  test('enqueues per SHA, supersedes stale SHAs and enforces one active claim', async () => {
    const first = await service.enqueueForTicket(ticketId, { headSha: HEAD });
    expect(first).toMatchObject({ status: 'queued', headSha: HEAD, baseRef: 'main' });
    const repeated = await service.enqueueForTicket(ticketId, { headSha: HEAD });
    expect(repeated.id).toBe(first.id);

    const second = await service.enqueueForTicket(ticketId, { headSha: OTHER_HEAD });
    expect(second.id).not.toBe(first.id);
    const old = await service.getLatestForTicket(ticketId);
    expect(old.headSha).toBe(OTHER_HEAD);

    const oldRow = await pool.query(
      'SELECT status, error_code FROM qa_verifications WHERE id = $1',
      [first.id]
    );
    expect(oldRow.rows[0]).toMatchObject({ status: 'cancelled', error_code: 'superseded' });

    const claimed = await service.claimNext(projectId, runtimeId, 60);
    expect(claimed).toMatchObject({
      id: second.id,
      status: 'claimed',
      claimedByRuntime: Number(runtimeId),
      attempts: 1,
    });
    const secondClaim = await service.claimNext(projectId, runtimeId, 60);
    expect(secondClaim).toBeNull();

    const heartbeat = await service.heartbeat(second.id, runtimeId, 120);
    expect(heartbeat.leaseExpiresAt).toBeTruthy();
  });

  test('stores bounded reports, rejects stale completions and enforces required QA', async () => {
    // A claimed row must not be reset under a live worker.
    await expect(service.rerun(ticketId)).rejects.toBeInstanceOf(ConflictError);
    await pool.query(
      `UPDATE qa_verifications
          SET status = 'failed', verdict = 'error', lease_expires_at = NULL,
              completed_at = NOW(), updated_at = NOW()
        WHERE ticket_id = $1 AND status = 'claimed'`,
      [ticketId]
    );
    const queued = await service.rerun(ticketId);
    expect(queued).toMatchObject({ status: 'queued', verdict: null, attempts: 0 });
    const claimed = await service.claimNext(projectId, runtimeId, 60);
    expect(claimed.id).toBe(queued.id);

    const completed = await service.complete(claimed.id, runtimeId, {
      verdict: 'pass',
      summary: 'Smoke flow passed',
      evidence: {
        report: {
          verdict: 'pass',
          summary: 'Smoke flow passed',
          covered_behavior: ['smoke flow'],
          evidence: [{ kind: 'command', description: 'npm run smoke -> 0' }],
        },
        command_outcomes: [{ phase: 'exercise', command: 'npm run smoke', exit_code: 0, passed: true }],
      },
    });
    expect(completed).toMatchObject({ status: 'completed', verdict: 'pass' });
    expect(completed.evidence.report.verdict).toBe('pass');

    const gate = await service.evaluateGate(ticketId, OTHER_HEAD, { db: pool });
    expect(gate).toMatchObject({ required: true, passed: true, verdict: 'pass' });

    // A stale completion for a superseded SHA is rejected.
    const next = await service.enqueueForTicket(ticketId, {
      headSha: 'c'.repeat(40),
    });
    expect(next.status).toBe('queued');
    const claimedNext = await service.claimNext(projectId, runtimeId, 60);
    const cancelled = await pool.query(
      `UPDATE qa_verifications SET status = 'cancelled', error_code = 'superseded'
        WHERE id = $1 RETURNING id`,
      [claimedNext.id]
    );
    expect(cancelled.rows[0].id).toBe(claimedNext.id);
    await expect(service.complete(claimedNext.id, runtimeId, {
      verdict: 'fail', summary: 'late',
    })).rejects.toBeInstanceOf(ConflictError);

    const failedGate = await service.evaluateGate(ticketId, 'c'.repeat(40), { db: pool });
    expect(failedGate).toMatchObject({ required: true, passed: false, reason: 'qa_required' });
  });

  test('default FAIL handoff creates an attempt-linked capped fix request with qa phase source', async () => {
    const originalMaxRounds = process.env.FIX_MAX_ROUNDS;
    const handoffService = new QaVerificationService({
      db: { pool },
      events: { emit: async () => {} },
      log: { warn: () => {} },
    });
    await pool.query(
      `UPDATE projects SET fix_loop_mode = 'auto' WHERE id = $1`,
      [projectId]
    );
    const createTicket = async (title, branch) => {
      const result = await pool.query(
        `INSERT INTO tickets
           (project_id, title, description, status, phase, owner_id, pr_url,
            branch_name, reviewed_sha, review_round)
         VALUES ($1, $2, 'QA handoff', 'review', 'review', $3, NULL, $4, $5, 0)
         RETURNING id`,
        [projectId, title, userId, branch, HEAD]
      );
      return result.rows[0].id;
    };
    const claimRow = async (ticket) => {
      const row = await pool.query(
        `INSERT INTO qa_verifications
           (project_id, ticket_id, pr_url, base_ref, head_ref, head_sha,
            status, claimed_by_runtime, lease_expires_at, attempts)
         VALUES ($1, $2, NULL, 'main', 'feature/qa', $3, 'claimed', $4,
                 NOW() + INTERVAL '5 minutes', 1)
         RETURNING id`,
        [projectId, ticket, HEAD, runtimeId]
      );
      return row.rows[0].id;
    };

    try {
      const firstTicket = await createTicket('QA fail handoff', 'feature/qa-handoff');
      const firstQa = await claimRow(firstTicket);
      await handoffService.complete(firstQa, runtimeId, {
        verdict: 'fail',
        summary: 'Smoke route returned 500',
      });
      const fix = await pool.query(
        `SELECT attempt_id, source, feedback, reviewed_sha
           FROM ticket_fix_requests WHERE ticket_id = $1`,
        [firstTicket]
      );
      expect(fix.rows).toHaveLength(1);
      expect(fix.rows[0]).toMatchObject({
        source: 'reviewer',
        reviewed_sha: HEAD,
      });
      expect(fix.rows[0].attempt_id).toBeTruthy();
      expect(fix.rows[0].feedback).toContain('Behavioral QA FAIL');
      const attempt = await pool.query(
        `SELECT verdict, reviewer_kind, provider
           FROM ticket_review_attempts WHERE id = $1`,
        [fix.rows[0].attempt_id]
      );
      expect(attempt.rows[0]).toMatchObject({
        verdict: 'request_changes',
        reviewer_kind: 'agent',
        provider: 'qa',
      });
      const phase = await pool.query(
        `SELECT actor_type, metadata
           FROM ticket_phases
          WHERE ticket_id = $1 AND to_phase = 'in_progress'
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [firstTicket]
      );
      expect(phase.rows[0].actor_type).toBe('agent');
      expect(phase.rows[0].metadata).toMatchObject({
        source: 'qa',
        qaVerificationId: firstQa,
        attemptId: fix.rows[0].attempt_id,
      });

      process.env.FIX_MAX_ROUNDS = '0';
      const cappedTicket = await createTicket('QA capped handoff', 'feature/qa-capped');
      const cappedQa = await claimRow(cappedTicket);
      await handoffService.complete(cappedQa, runtimeId, {
        verdict: 'fail',
        summary: 'Still failing',
      });
      const cappedRequests = await pool.query(
        'SELECT id FROM ticket_fix_requests WHERE ticket_id = $1',
        [cappedTicket]
      );
      expect(cappedRequests.rows).toHaveLength(0);
      const cappedTicketRow = await pool.query(
        'SELECT phase, review_state FROM tickets WHERE id = $1',
        [cappedTicket]
      );
      expect(cappedTicketRow.rows[0]).toMatchObject({
        phase: 'human_approval',
        review_state: 'escalated',
      });
    } finally {
      if (originalMaxRounds === undefined) delete process.env.FIX_MAX_ROUNDS;
      else process.env.FIX_MAX_ROUNDS = originalMaxRounds;
    }
  });

  test('adds the QA table/indexes and an additive rollback', async () => {
    const table = await pool.query(
      `SELECT column_name, data_type
         FROM information_schema.columns
        WHERE table_name = 'qa_verifications'
        ORDER BY ordinal_position`
    );
    const columns = Object.fromEntries(table.rows.map((row) => [row.column_name, row.data_type]));
    expect(columns).toMatchObject({
      id: 'uuid',
      project_id: 'bigint',
      ticket_id: 'bigint',
      head_sha: 'character varying',
      status: 'character varying',
      verdict: 'character varying',
      evidence: 'jsonb',
      claimed_by_runtime: 'bigint',
      lease_expires_at: 'timestamp with time zone',
      attempts: 'integer',
      retry_count: 'integer',
      failure_streak: 'integer',
      next_attempt_at: 'timestamp with time zone',
      last_failure_kind: 'character varying',
    });

    const quarantine = await pool.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'qa_quarantines'`
    );
    expect(quarantine.rows.map((row) => row.column_name)).toEqual(
      expect.arrayContaining(['ticket_id', 'head_sha', 'expires_at', 'released_at']));
  });

  test('round-trips the tri-state ticket bug-fix signal (fg-170 D4)', async () => {
    const roundTrip = async (value) => {
      await pool.query(
        'UPDATE tickets SET is_bug_fix = $2 WHERE id = $1',
        [ticketId, value]
      );
      const row = await pool.query(
        'SELECT is_bug_fix FROM tickets WHERE id = $1',
        [ticketId]
      );
      return row.rows[0].is_bug_fix;
    };
    expect(await roundTrip(true)).toBe(true);
    expect(await roundTrip(false)).toBe(false);
    expect(await roundTrip(null)).toBeNull();
  });

  describe('fg-170 D3 error-verdict retry/quarantine on real PostgreSQL', () => {
    const BASE_QA = {
      enabled: true,
      required: true,
      exercise: ['npm run smoke'],
      timeout_minutes: 10,
    };

    const setQaPolicy = async (policy) => {
      await pool.query(
        `UPDATE repo_profiles
            SET profile = jsonb_set(
                  profile, '{qa}', (profile->'qa') || $2::jsonb)
          WHERE project_id = $1 AND status = 'active'`,
        [projectId, JSON.stringify(policy)]
      );
    };

    const createReviewTicket = async (title, branch) => {
      const result = await pool.query(
        `INSERT INTO tickets
           (project_id, title, description, status, phase, owner_id, pr_url, branch_name)
         VALUES ($1, $2, 'QA signals integration', 'review', 'review', $3,
                 'https://github.com/acme/app/pull/9', $4)
         RETURNING id`,
        [projectId, title, userId, branch]
      );
      return result.rows[0].id;
    };

    afterEach(async () => {
      await pool.query(
        `UPDATE repo_profiles
            SET profile = jsonb_set(profile, '{qa}', $2::jsonb)
          WHERE project_id = $1 AND status = 'active'`,
        [projectId, JSON.stringify(BASE_QA)]
      );
    });

    test('error verdict schedules exponential retries then exhausts (no unused SQL parameter)', async () => {
      await setQaPolicy({
        max_retries: 2,
        retry_backoff_seconds: 30,
        quarantine_threshold: 0,
        quarantine_ttl_minutes: 60,
      });
      const events = [];
      const svc = new QaVerificationService({
        db: { pool },
        events: { emit: async (event) => { events.push(event); } },
        fixHandoff: async () => {},
        log: { warn: () => {} },
      });
      const sha = '1'.repeat(40);
      const qaTicket = await createReviewTicket('QA retry schedule', 'feature/retry');
      const queued = await svc.enqueueForTicket(qaTicket, { headSha: sha });
      expect(queued.status).toBe('queued');

      const claim1 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim1.id).toBe(queued.id);

      const beforeFirst = Date.now();
      const first = await svc.complete(claim1.id, runtimeId, {
        verdict: 'error',
        summary: 'transient timeout',
        evidence: { reason: 'timeout' },
      });
      expect(first).toMatchObject({
        status: 'queued',
        verdict: null,
        retryCount: 1,
        failureStreak: 1,
        errorCode: null,
        lastFailureKind: 'error_verdict',
        nextAttemptAt: expect.any(Date),
        completedAt: null,
      });
      const firstDelayMs = first.nextAttemptAt.getTime() - beforeFirst;
      expect(firstDelayMs).toBeGreaterThan(25_000);
      expect(firstDelayMs).toBeLessThan(45_000);

      // Backoff is respected by the claim query.
      expect(await svc.claimNext(projectId, runtimeId, 60)).toBeNull();
      await pool.query(
        `UPDATE qa_verifications
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [queued.id]
      );
      const claim2 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim2.id).toBe(queued.id);
      expect(claim2.attempts).toBe(2);

      const beforeSecond = Date.now();
      const second = await svc.complete(claim2.id, runtimeId, {
        verdict: 'error',
        summary: 'timeout again',
        evidence: {},
      });
      expect(second).toMatchObject({
        status: 'queued',
        verdict: null,
        retryCount: 2,
        failureStreak: 2,
        nextAttemptAt: expect.any(Date),
        completedAt: null,
      });
      const secondDelayMs = second.nextAttemptAt.getTime() - beforeSecond;
      expect(secondDelayMs).toBeGreaterThan(50_000);
      expect(secondDelayMs).toBeLessThan(85_000);

      await pool.query(
        `UPDATE qa_verifications
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [queued.id]
      );
      const claim3 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim3.id).toBe(queued.id);
      expect(claim3.attempts).toBe(3);

      const exhausted = await svc.complete(claim3.id, runtimeId, {
        verdict: 'error',
        summary: 'still timing out',
        evidence: {},
      });
      expect(exhausted).toMatchObject({
        status: 'failed',
        verdict: 'error',
        retryCount: 2,
        failureStreak: 3,
        errorCode: 'retry_exhausted',
        lastFailureKind: 'error_verdict',
        nextAttemptAt: null,
        completedAt: expect.any(Date),
      });
      const quarantineRows = await pool.query(
        'SELECT id FROM qa_quarantines WHERE ticket_id = $1 AND head_sha = $2',
        [qaTicket, sha]
      );
      expect(quarantineRows.rows).toHaveLength(0);

      const eventTypes = events.map((event) => event.type);
      expect(eventTypes.filter((type) => type === 'qa.retry_scheduled')).toHaveLength(2);
      expect(eventTypes).toContain('qa.failed');
      expect(await svc.claimNext(projectId, runtimeId, 60)).toBeNull();
      await expect(svc.evaluateGate(qaTicket, sha, { db: pool })).resolves.toMatchObject({
        required: true,
        passed: false,
        reason: 'qa_not_passed',
        verdict: 'error',
      });
    });

    test('expired lease attempts cannot dead-end a queued retry', async () => {
      await setQaPolicy({
        max_retries: 2,
        retry_backoff_seconds: 0,
        quarantine_threshold: 3,
        quarantine_ttl_minutes: 60,
      });
      const events = [];
      const svc = new QaVerificationService({
        db: { pool },
        events: { emit: async (event) => { events.push(event); } },
        fixHandoff: async () => {},
        log: { warn: () => {} },
      });
      const sha = '4'.repeat(40);
      const qaTicket = await createReviewTicket('QA expired lease retry', 'feature/lease-retry');
      const queued = await svc.enqueueForTicket(qaTicket, { headSha: sha });
      expect(queued.status).toBe('queued');

      const claim1 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim1.id).toBe(queued.id);
      expect(claim1.attempts).toBe(1);
      await pool.query(
        `UPDATE qa_verifications
            SET lease_expires_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [queued.id]
      );
      const claim2 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim2.id).toBe(queued.id);
      expect(claim2.attempts).toBe(2);

      const first = await svc.complete(claim2.id, runtimeId, {
        verdict: 'error', summary: 'transient timeout', evidence: {},
      });
      expect(first).toMatchObject({
        status: 'queued', verdict: null, attempts: 2, retryCount: 1, failureStreak: 1,
      });

      await pool.query(
        `UPDATE qa_verifications
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [queued.id]
      );
      const claim3 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim3.id).toBe(queued.id);
      expect(claim3.attempts).toBe(3);

      const exhausted = await svc.complete(claim3.id, runtimeId, {
        verdict: 'error', summary: 'still timing out', evidence: {},
      });
      expect(exhausted).toMatchObject({
        status: 'failed',
        verdict: 'error',
        attempts: 3,
        retryCount: 1,
        failureStreak: 2,
        errorCode: 'retry_exhausted',
        lastFailureKind: 'error_verdict',
        nextAttemptAt: null,
        completedAt: expect.any(Date),
      });
      expect(await svc.claimNext(projectId, runtimeId, 60)).toBeNull();
      expect(events.some((event) =>
        event.type === 'qa.failed' && event.payload.errorCode === 'retry_exhausted')).toBe(true);
      const quarantineRows = await pool.query(
        'SELECT id FROM qa_quarantines WHERE ticket_id = $1 AND head_sha = $2',
        [qaTicket, sha]
      );
      expect(quarantineRows.rows).toHaveLength(0);
    });

    test('quarantine blocks rerun until TTL expiry releases it and resets streak', async () => {
      await setQaPolicy({
        max_retries: 2,
        retry_backoff_seconds: 30,
        quarantine_threshold: 2,
        quarantine_ttl_minutes: 60,
      });
      const events = [];
      const svc = new QaVerificationService({
        db: { pool },
        events: { emit: async (event) => { events.push(event); } },
        fixHandoff: async () => {},
        log: { warn: () => {} },
      });
      const sha = '2'.repeat(40);
      const qaTicket = await createReviewTicket('QA quarantine', 'feature/quarantine');
      const queued = await svc.enqueueForTicket(qaTicket, { headSha: sha });
      expect(queued.status).toBe('queued');

      const claim1 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim1.id).toBe(queued.id);
      const first = await svc.complete(claim1.id, runtimeId, {
        verdict: 'error',
        summary: 'first timeout',
        evidence: {},
      });
      expect(first).toMatchObject({
        status: 'queued',
        retryCount: 1,
        failureStreak: 1,
        errorCode: null,
      });

      await pool.query(
        `UPDATE qa_verifications
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [queued.id]
      );
      const claim2 = await svc.claimNext(projectId, runtimeId, 60);
      expect(claim2.id).toBe(queued.id);
      expect(claim2.attempts).toBe(2);

      const quarantined = await svc.complete(claim2.id, runtimeId, {
        verdict: 'error',
        summary: 'second timeout',
        evidence: {},
      });
      expect(quarantined).toMatchObject({
        status: 'failed',
        verdict: 'error',
        retryCount: 1,
        failureStreak: 2,
        errorCode: 'quarantined',
        lastFailureKind: 'error_verdict',
        nextAttemptAt: null,
        completedAt: expect.any(Date),
      });

      const quarantine = await pool.query(
        `SELECT id, reason, consecutive_failures, expires_at, released_at
           FROM qa_quarantines
          WHERE ticket_id = $1 AND head_sha = $2`,
        [qaTicket, sha]
      );
      expect(quarantine.rows).toHaveLength(1);
      expect(quarantine.rows[0]).toMatchObject({
        reason: 'error_verdict',
        consecutive_failures: 2,
        released_at: null,
      });
      const ttlMs = new Date(quarantine.rows[0].expires_at).getTime() - Date.now();
      expect(ttlMs).toBeGreaterThan(55 * 60 * 1000);
      expect(ttlMs).toBeLessThanOrEqual(60 * 60 * 1000 + 5000);

      const eventTypes = events.map((event) => event.type);
      expect(eventTypes).toContain('qa.retry_scheduled');
      expect(eventTypes).toContain('qa.quarantined');
      expect(eventTypes).toContain('qa.failed');

      // Active quarantine rejects rerun and blocks queued claims.
      await expect(svc.rerun(qaTicket)).rejects.toBeInstanceOf(ConflictError);
      await pool.query(
        `UPDATE qa_verifications
            SET status = 'queued', verdict = NULL, error_code = NULL,
                next_attempt_at = NULL, attempts = 0, completed_at = NULL
          WHERE id = $1`,
        [queued.id]
      );
      expect(await svc.claimNext(projectId, runtimeId, 60)).toBeNull();
      await pool.query(
        `UPDATE qa_verifications
            SET status = 'failed', verdict = 'error', error_code = 'quarantined',
                completed_at = NOW()
          WHERE id = $1`,
        [queued.id]
      );

      // Expire the quarantine TTL; release resets the per-head failure streak.
      await pool.query(
        `UPDATE qa_quarantines
            SET expires_at = NOW() - INTERVAL '1 minute'
          WHERE ticket_id = $1 AND head_sha = $2`,
        [qaTicket, sha]
      );
      const released = await svc.releaseExpiredQuarantines({ ticketId: qaTicket });
      expect(released).toHaveLength(1);
      expect(released[0]).toMatchObject({
        headSha: sha,
        releaseReason: 'expired',
      });
      expect(released[0].releasedAt).toBeTruthy();
      expect(events.some((event) => event.type === 'qa.quarantine_released')).toBe(true);
      const streakRow = await pool.query(
        'SELECT failure_streak, retry_count FROM qa_verifications WHERE id = $1',
        [queued.id]
      );
      expect(streakRow.rows[0]).toMatchObject({ failure_streak: 0, retry_count: 1 });

      // Rerun is allowed after release and starts a fresh attempt cleanly.
      const rerun = await svc.rerun(qaTicket);
      expect(rerun).toMatchObject({
        status: 'queued',
        verdict: null,
        attempts: 0,
        retryCount: 0,
        failureStreak: 0,
        errorCode: null,
      });
      const preClaim = await svc.claimNext(projectId, runtimeId, 60);
      expect(preClaim.id).toBe(rerun.id);
      expect(preClaim.attempts).toBe(1);
    });
  });
});
