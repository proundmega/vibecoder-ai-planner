const FixRequestService = require('../../services/FixRequestService');
const FixQueueService = require('../../services/FixQueueService');
const FixCompletionService = require('../../services/FixCompletionService');
const FixEscalationService = require('../../services/FixEscalationService');
const HarnessReaper = require('../../services/HarnessReaper');
const { pool: storePool } = require('../../db');

const SHA = 'e'.repeat(40);
const NEXT_SHA = 'f'.repeat(40);

async function createFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Fix Queue Test', 'project_admin') RETURNING id`,
    [`fix-queue-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Fix Queue ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, branch_name, owner_id)
     VALUES ($1, 'Fix queue ticket', 'Fix this', 'review', 'review', $2, $3)
     RETURNING id`,
    [project.rows[0].id, 'feat/fix-queue', user.rows[0].id]
  );
  const attempt = await global.db.query(
    `INSERT INTO ticket_review_attempts
       (ticket_id, reviewed_sha, status, round, verdict, completed_at)
     VALUES ($1, $2, 'completed', 1, 'request_changes', NOW())
     RETURNING *`,
    [ticket.rows[0].id, SHA]
  );
  for (const finding of [
    ['finding-1', 'critical', 'backend/src/App.js', 4, 'Drop scope', 'Add guard'],
    ['finding-2', 'warning', 'backend/src/App.js', 20, 'Missing test', 'Add a case'],
    ['finding-3', 'info', 'backend/src/App.js', null, 'Consider a comment', null],
  ]) {
    await global.db.query(
      `INSERT INTO ticket_review_findings
         (attempt_id, finding_key, severity, file, line, message, suggestion)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [attempt.rows[0].id, ...finding]
    );
  }

  const credential = await global.db.query(
    `INSERT INTO provider_credentials
       (owner_id, project_id, name, provider_type, api_key_encrypted)
     VALUES ($1, $2, $3, 'generic', 'x') RETURNING id`,
    [user.rows[0].id, project.rows[0].id, `fix-cred-${stamp}`]
  );
  const model = await global.db.query(
    `INSERT INTO provider_models (credential_id, model, source, roles)
     VALUES ($1, $2, 'manual', '{worker}') RETURNING id`,
    [credential.rows[0].id, `fix-model-${stamp}`]
  );
  const node = await global.db.query(
    `INSERT INTO agent_nodes (owner_id, name) VALUES ($1, $2) RETURNING id`,
    [user.rows[0].id, `fix-node-${stamp}`]
  );
  const runtimes = [];
  for (const name of ['fix-runtime-1', 'fix-runtime-2']) {
    const runtime = await global.db.query(
      `INSERT INTO agent_runtimes
         (node_id, name, role, model_id, status, current_project_id)
       VALUES ($1, $2, 'worker', $3, 'running', $4) RETURNING id`,
      [node.rows[0].id, `${name}-${stamp}`, model.rows[0].id, project.rows[0].id]
    );
    runtimes.push(runtime.rows[0].id);
  }

  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
    attemptId: attempt.rows[0].id,
    credentialId: credential.rows[0].id,
    modelId: model.rows[0].id,
    nodeId: node.rows[0].id,
    runtimeIds: runtimes,
  };
}

async function cleanup(fixture) {
  const client = await global.db.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL harness.allow_event_purge = 'on'");
    await client.query('DELETE FROM harness_events WHERE project_id = $1', [fixture.projectId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  await global.db.query('DELETE FROM agent_runtimes WHERE id = ANY($1)', [fixture.runtimeIds]);
  await global.db.query('DELETE FROM agent_nodes WHERE id = $1', [fixture.nodeId]);
  await global.db.query('DELETE FROM provider_models WHERE id = $1', [fixture.modelId]);
  await global.db.query('DELETE FROM provider_credentials WHERE id = $1', [fixture.credentialId]);
  await global.db.query('DELETE FROM tickets WHERE id = $1', [fixture.ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
}

describe('fg-32b1 fix queue and lease (real DB)', () => {
  afterAll(async () => {
    await storePool.end();
  });

  test('queues a due request with its findings', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });

      const rows = await FixQueueService.listQueue(fixture.projectId);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        ticket_id: fixture.ticketId,
        branch: 'feat/fix-queue',
        reviewed_sha: SHA,
        state: 'queued',
      });
      expect(rows[0].findings.map((finding) => finding.severity))
        .toEqual(['critical', 'warning', 'info']);
      expect(rows[0].findings[0]).toMatchObject({
        severity: 'critical',
        file: 'backend/src/App.js',
        line: 4,
      });
    } finally {
      await cleanup(fixture);
    }
  });

  test('exposes the reviewed attempt verification and build diff on the queue', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      await global.db.query(
        `UPDATE ticket_review_attempts SET verification = $2::jsonb WHERE id = $1`,
        [
          fixture.attemptId,
          JSON.stringify({
            commands: [
              { command: 'npm ci', phase: 'install', exitCode: 0, passed: true },
              { command: 'npm test', phase: 'verify', exitCode: 1, passed: false, output: 'boom' },
            ],
          }),
        ]
      );
      const [owner] = fixture.runtimeIds;
      const build = await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            attempt, status, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, $4, 'build', 1, 'succeeded',
                 NOW() - INTERVAL '20 minutes', NOW() - INTERVAL '15 minutes')
         RETURNING id`,
        [fixture.ticketId, owner, SHA, SHA]
      );
      await global.db.query(
        `INSERT INTO harness_events
           (event_id, trace_id, run_id, ticket_id, project_id, type, payload, event_timestamp)
         VALUES
           (gen_random_uuid(), gen_random_uuid(), $1, $2, $3, 'diff.collected',
            $4::jsonb, NOW() - INTERVAL '15 minutes')`,
        [
          build.rows[0].id,
          fixture.ticketId,
          fixture.projectId,
          JSON.stringify({
            changedFiles: 2,
            additions: 5,
            deletions: 1,
            files: ['src/a.js', 'src/b.js'],
          }),
        ]
      );

      const rows = await FixQueueService.listQueue(fixture.projectId);

      expect(rows).toHaveLength(1);
      expect(rows[0].previous_verification)
        .toEqual(['verify: npm test (exit 1): boom']);
      expect(rows[0].previous_diff_summary)
        .toBe('2 files changed, +5/-1: src/a.js, src/b.js');
    } finally {
      await cleanup(fixture);
    }
  });

  test('falls back to the previous fix run evidence when the attempt has none', async () => {
    const fixture = await createFixture();
    try {
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const run = await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, NULL, 'fix', $4, 1, 'failed',
                 NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes')
         RETURNING id`,
        [fixture.ticketId, owner, SHA, created.request.id]
      );
      await global.db.query(
        `INSERT INTO harness_events
           (event_id, trace_id, run_id, ticket_id, project_id, type, payload, event_timestamp)
         VALUES
           (gen_random_uuid(), gen_random_uuid(), $1, $2, $3, 'verification.result',
            $4::jsonb, NOW() - INTERVAL '4 minutes'),
           (gen_random_uuid(), gen_random_uuid(), $1, $2, $3, 'diff.collected',
            $5::jsonb, NOW() - INTERVAL '4 minutes')`,
        [
          run.rows[0].id,
          fixture.ticketId,
          fixture.projectId,
          JSON.stringify({
            command: 'npm test',
            phase: 'verify',
            exitCode: 1,
            timedOut: false,
            passed: false,
            output: 'boom',
          }),
          JSON.stringify({
            changedFiles: 2,
            additions: 5,
            deletions: 1,
            files: ['src/a.js', 'src/b.js'],
          }),
        ]
      );

      const rows = await FixQueueService.listQueue(fixture.projectId);

      expect(rows).toHaveLength(1);
      expect(rows[0].previous_verification)
        .toEqual(['verify: npm test (exit 1): boom']);
      expect(rows[0].previous_diff_summary)
        .toBe('2 files changed, +5/-1: src/a.js, src/b.js');
    } finally {
      await cleanup(fixture);
    }
  });

  test('claims atomically, is idempotent for the owner and rejects another runtime', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner, other] = fixture.runtimeIds;

      const first = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      expect(first).toMatchObject({ claimed: true, reclaimed: false });
      expect(first.request).toMatchObject({
        state: 'claimed',
        claimed_by: owner,
      });

      const repeat = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      expect(repeat).toMatchObject({ claimed: false, reclaimed: false });

      const renewed = await FixQueueService.renew(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 240,
      });
      expect(new Date(renewed.lease_expires_at).getTime())
        .toBeGreaterThan(new Date(first.request.lease_expires_at).getTime());

      await expect(FixQueueService.claim(fixture.ticketId, {
        runtimeId: other, leaseSeconds: 120,
      })).rejects.toThrow('claimed by another agent');

      const ticket = await global.db.query(
        'SELECT review_state FROM tickets WHERE id = $1', [fixture.ticketId]);
      expect(ticket.rows[0].review_state).toBe('fixing');
    } finally {
      await cleanup(fixture);
    }
  });

  test('fix runs reference their request with ON DELETE CASCADE', async () => {
    const { rows } = await global.db.query(
      `SELECT confdeltype FROM pg_constraint
        WHERE conname = 'harness_runs_fix_request_id_fkey'`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].confdeltype).toBe('c');
  });

  test('cascades a fixer run when its request or attempt is deleted', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0], leaseSeconds: 120,
      });
      const run = await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, purpose, fix_request_id)
         VALUES ($1, $2, 'feat/fix-queue', $3, 'fix', $4) RETURNING id`,
        [fixture.ticketId, fixture.runtimeIds[0], SHA, claimed.request.id]
      );

      // Deleting the attempt cascades request -> run. With ON DELETE SET NULL
      // this failed the purpose/fix_request_id check instead.
      await global.db.query(
        'DELETE FROM ticket_review_attempts WHERE id = $1', [fixture.attemptId]);

      const remainingRun = await global.db.query(
        'SELECT id FROM harness_runs WHERE id = $1', [run.rows[0].id]);
      expect(remainingRun.rows).toHaveLength(0);
      const remainingRequest = await global.db.query(
        'SELECT id FROM ticket_fix_requests WHERE id = $1', [claimed.request.id]);
      expect(remainingRequest.rows).toHaveLength(0);
    } finally {
      await cleanup(fixture);
    }
  });

  test('does not queue or claim a ticket that left in_progress', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      await global.db.query(
        "UPDATE tickets SET status = 'review', phase = 'review' WHERE id = $1",
        [fixture.ticketId]
      );

      expect(await FixQueueService.listQueue(fixture.projectId)).toHaveLength(0);
      await expect(FixQueueService.claim(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0], leaseSeconds: 120,
      })).rejects.toThrow('No active fix request');
    } finally {
      await cleanup(fixture);
    }
  });

  test('does not renew after the ticket leaves in_progress or is deleted', async () => {
    const moved = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        moved.ticketId, { attemptId: moved.attemptId });
      await FixQueueService.claim(moved.ticketId, {
        runtimeId: moved.runtimeIds[0], leaseSeconds: 120,
      });
      await global.db.query(
        "UPDATE tickets SET status = 'review', phase = 'review' WHERE id = $1",
        [moved.ticketId]
      );

      await expect(FixQueueService.renew(moved.ticketId, {
        runtimeId: moved.runtimeIds[0], leaseSeconds: 120,
      })).rejects.toThrow('No claimed fix request');
    } finally {
      await cleanup(moved);
    }

    const deleted = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        deleted.ticketId, { attemptId: deleted.attemptId });
      await FixQueueService.claim(deleted.ticketId, {
        runtimeId: deleted.runtimeIds[0], leaseSeconds: 120,
      });
      await global.db.query(
        "UPDATE tickets SET status = 'done', deleted_at = NOW() WHERE id = $1",
        [deleted.ticketId]
      );

      await expect(FixQueueService.renew(deleted.ticketId, {
        runtimeId: deleted.runtimeIds[0], leaseSeconds: 120,
      })).rejects.toThrow('No claimed fix request');
    } finally {
      await cleanup(deleted);
    }
  });

  test('reclaims an expired lease and records an audit event', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner, other] = fixture.runtimeIds;
      const first = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      await global.db.query(
        `UPDATE ticket_fix_requests
            SET lease_expires_at = NOW() - INTERVAL '1 minute'
          WHERE ticket_id = $1`,
        [fixture.ticketId]
      );

      // The queue lists lease-expired active rows, so a lost failure cannot
      // leave the request invisible forever.
      const listed = await FixQueueService.listQueue(fixture.projectId);
      expect(listed.map(row => row.id)).toContain(first.request.id);

      // An expired claim cannot consume an attempt.
      await expect(FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner, requestId: first.request.id, error: 'late failure',
      })).rejects.toThrow('lease has expired');

      const reclaimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: other, leaseSeconds: 120,
      });

      expect(reclaimed).toMatchObject({ claimed: true, reclaimed: true });
      expect(reclaimed.request.claimed_by).toBe(other);

      const audit = await global.db.query(
        `SELECT runtime_id, agent_id, payload FROM harness_events
          WHERE project_id = $1 AND type = 'fix.lease_reclaimed'`,
        [fixture.projectId]
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].runtime_id).toBe(other);
      expect(audit.rows[0].agent_id).toBeNull();
      expect(audit.rows[0].payload.previousOwner).toBe(owner);
    } finally {
      await cleanup(fixture);
    }
  });

  test('completes a claimed fix and hands the ticket back to review', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner, other] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const headSha = 'f'.repeat(40);

      await expect(FixCompletionService.complete(fixture.ticketId, {
        runtimeId: other, headSha, requestId: claimed.request.id,
      })).rejects.toThrow('not owned by this runtime');

      // Recorded publish evidence is authoritative: a contradicting head is
      // refused.
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, $4, 'fix', $5, 1, 'failed',
                 NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes')`,
        [fixture.ticketId, owner, SHA, 'b'.repeat(40), claimed.request.id]
      );
      await expect(FixCompletionService.complete(fixture.ticketId, {
        runtimeId: owner, headSha, requestId: claimed.request.id,
      })).rejects.toThrow('does not match the published fix run head');

      // The current run's recordHarnessPublish failed (the D9 path): the
      // latest run has no head, and the older attempt's head must not block
      // the completion.
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt)
         VALUES ($1, $2, 'feat/fix-queue', $3, NULL, 'fix', $4, 2)`,
        [fixture.ticketId, owner, SHA, claimed.request.id]
      );

      const result = await FixCompletionService.complete(fixture.ticketId, {
        runtimeId: owner, headSha, requestId: claimed.request.id, summary: 'done',
      });
      expect(result).toMatchObject({
        completed: true,
        alreadyCompleted: false,
        fromPhase: 'in_progress',
        toPhase: 'review',
      });

      const ticket = await global.db.query(
        `SELECT phase, status, review_state, reviewed_sha
           FROM tickets WHERE id = $1`,
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toMatchObject({
        phase: 'review',
        status: 'review',
        review_state: 'awaiting_review',
        reviewed_sha: headSha,
      });

      const stored = await global.db.query(
        `SELECT state, lease_expires_at FROM ticket_fix_requests WHERE id = $1`,
        [claimed.request.id]
      );
      expect(stored.rows[0].state).toBe('completed');
      expect(stored.rows[0].lease_expires_at).toBeNull();

      const history = await global.db.query(
        `SELECT from_phase, to_phase, actor_type, actor_id, metadata
           FROM ticket_phases WHERE ticket_id = $1
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [fixture.ticketId]
      );
      expect(history.rows[0]).toMatchObject({
        from_phase: 'in_progress',
        to_phase: 'review',
        actor_type: 'agent',
        actor_id: String(owner),
      });

      const repeat = await FixCompletionService.complete(fixture.ticketId, {
        runtimeId: owner, headSha, requestId: claimed.request.id,
      });
      expect(repeat.alreadyCompleted).toBe(true);
      // The creation moved review -> in_progress; completion must add exactly
      // one in_progress -> review row, even after the idempotent retry.
      const phases = await global.db.query(
        `SELECT COUNT(*)::int AS count FROM ticket_phases
          WHERE ticket_id = $1 AND to_phase = 'review'`,
        [fixture.ticketId]
      );
      expect(phases.rows[0].count).toBe(1);
    } finally {
      await cleanup(fixture);
    }
  });


  test('terminates a fix request when the ticket left in_progress', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      await global.db.query(
        `UPDATE tickets SET phase = 'review', status = 'review' WHERE id = $1`,
        [fixture.ticketId]
      );

      const result = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner, requestId: claimed.request.id, error: 'lost the ticket',
      });
      expect(result).toMatchObject({
        failed: true,
        requeued: false,
        escalated: false,
        reason: 'ticket_not_in_progress',
      });

      const request = await global.db.query(
        'SELECT state FROM ticket_fix_requests WHERE ticket_id = $1',
        [fixture.ticketId]
      );
      expect(request.rows[0].state).toBe('failed');
      const ticket = await global.db.query(
        'SELECT phase, status FROM tickets WHERE id = $1', [fixture.ticketId]);
      expect(ticket.rows[0]).toEqual({ phase: 'review', status: 'review' });
      const history = await global.db.query(
        `SELECT COUNT(*)::int AS count FROM ticket_phases
          WHERE ticket_id = $1 AND to_phase = 'human_approval'`,
        [fixture.ticketId]
      );
      expect(history.rows[0].count).toBe(0);
    } finally {
      await cleanup(fixture);
    }
  });

  test('fails with backoff and escalates at the attempt limit', async () => {
    const originalMax = process.env.FIX_MAX_ATTEMPTS;
    process.env.FIX_MAX_ATTEMPTS = '3';
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;

      const claim = async () => FixQueueService.claim(
        fixture.ticketId, { runtimeId: owner, leaseSeconds: 120 });
      const makeDue = async () => {
        await global.db.query(
          `UPDATE ticket_fix_requests
              SET next_attempt_at = NOW() - INTERVAL '1 second'
            WHERE ticket_id = $1`,
          [fixture.ticketId]
        );
      };

      let claimed = await claim();
      let failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner, requestId: claimed.request.id, error: 'first failure',
      });
      expect(failed).toMatchObject({
        attempts: 1, requeued: true, escalated: false, backoffSeconds: 60,
      });

      await expect(claim()).rejects.toThrow('not due yet');
      let request = await global.db.query(
        `SELECT state, attempts, next_attempt_at, last_error
           FROM ticket_fix_requests WHERE ticket_id = $1`,
        [fixture.ticketId]
      );
      expect(request.rows[0]).toMatchObject({
        state: 'queued', attempts: 1, last_error: 'first failure',
      });
      expect(request.rows[0].next_attempt_at).not.toBeNull();
      let ticket = await global.db.query(
        'SELECT review_state FROM tickets WHERE id = $1', [fixture.ticketId]);
      expect(ticket.rows[0].review_state).toBe('changes_requested');

      await makeDue();
      claimed = await claim();
      failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner, requestId: claimed.request.id, error: 'second failure',
      });
      expect(failed).toMatchObject({
        attempts: 2, requeued: true, escalated: false, backoffSeconds: 120,
      });

      await makeDue();
      claimed = await claim();
      failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner, requestId: claimed.request.id, error: 'third failure',
      });
      expect(failed).toMatchObject({ attempts: 3, requeued: false, escalated: true });

      request = await global.db.query(
        'SELECT state, attempts, last_error FROM ticket_fix_requests WHERE ticket_id = $1',
        [fixture.ticketId]
      );
      expect(request.rows[0]).toMatchObject({
        state: 'escalated', attempts: 3, last_error: 'third failure',
      });
      ticket = await global.db.query(
        'SELECT phase, status, review_state FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toMatchObject({
        phase: 'human_approval', status: 'review', review_state: 'escalated',
      });

      const history = await global.db.query(
        `SELECT from_phase, to_phase FROM ticket_phases WHERE ticket_id = $1`,
        [fixture.ticketId]
      );
      const escalation = history.rows
        .filter(row => ['review', 'human_approval'].includes(row.to_phase))
        .map(row => `${row.from_phase}->${row.to_phase}`)
        .sort();
      expect(escalation).toEqual([
        'in_progress->review',
        'review->human_approval',
      ]);
    } finally {
      if (originalMax === undefined) delete process.env.FIX_MAX_ATTEMPTS;
      else process.env.FIX_MAX_ATTEMPTS = originalMax;
      await cleanup(fixture);
    }
  });

  test('a stale fix/fail retry does not consume the reclaimed attempt', async () => {
    const fixture = await createFixture();
    try {
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const first = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: first.request.id,
        error: 'first failure',
        attempt: 1,
      });
      expect(failed).toMatchObject({ requeued: true, attempts: 1 });

      await global.db.query(
        `UPDATE ticket_fix_requests
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [created.request.id]
      );
      const second = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      expect(second.claimed).toBe(true);

      const stale = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: second.request.id,
        error: 'late retry of the first failure',
        attempt: 1,
      });
      expect(stale).toMatchObject({
        alreadyRecorded: true,
        attempts: 1,
        requeued: false,
      });
      const stored = await global.db.query(
        `SELECT state, attempts, claimed_by
           FROM ticket_fix_requests WHERE id = $1`,
        [created.request.id]
      );
      expect(stored.rows[0]).toMatchObject({ state: 'claimed', attempts: 1 });
      expect(Number(stored.rows[0].claimed_by)).toBe(Number(owner));

      const secondFailure = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: second.request.id,
        error: 'second failure',
        attempt: 2,
      });
      expect(secondFailure).toMatchObject({ requeued: true, attempts: 2 });
    } finally {
      await cleanup(fixture);
    }
  });

  test('a queued lost-response retry does not requeue twice', async () => {
    const fixture = await createFixture();
    try {
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: created.request.id,
        error: 'first failure',
        attempt: 1,
      });
      expect(failed).toMatchObject({ requeued: true, attempts: 1 });

      const retry = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: created.request.id,
        error: 'lost response retry',
        attempt: 1,
      });
      expect(retry).toMatchObject({
        alreadyRecorded: true,
        attempts: 1,
        requeued: false,
      });
      const stored = await global.db.query(
        `SELECT state, attempts, claimed_by, last_error
           FROM ticket_fix_requests WHERE id = $1`,
        [created.request.id]
      );
      expect(stored.rows[0]).toMatchObject({
        state: 'queued',
        attempts: 1,
        last_error: 'first failure',
      });
      expect(stored.rows[0].claimed_by).toBeNull();
    } finally {
      await cleanup(fixture);
    }
  });

  test('a lost fail still escalates the same verification fingerprint from the run', async () => {
    const fixture = await createFixture();
    try {
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const reason = 'fix run failed: verification failed: command npm test '
        + 'exited 1 digest=0123456789abcdef';
      // finishRun landed before the fail call; the fail call itself was lost.
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, error, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, NULL, 'fix', $4, 1, 'failed',
                 $5, NOW() - INTERVAL '6 minutes', NOW() - INTERVAL '5 minutes')`,
        [fixture.ticketId, owner, SHA, created.request.id, reason]
      );
      await global.db.query(
        `UPDATE ticket_fix_requests
            SET lease_expires_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [created.request.id]
      );
      const reclaimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      expect(reclaimed.claimed).toBe(true);

      const failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: reclaimed.request.id,
        error: reason,
      });
      expect(failed).toMatchObject({
        attempts: 1,
        escalated: true,
        noProgress: 'verification_unchanged',
      });
    } finally {
      await cleanup(fixture);
    }
  });

  test('a recorded failure newer than an older run still escalates', async () => {
    const originalMax = process.env.FIX_MAX_ATTEMPTS;
    process.env.FIX_MAX_ATTEMPTS = '5';
    const fixture = await createFixture();
    try {
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const err1 = 'fix run failed: verification failed: command npm test '
        + 'exited 1 digest=aaaaaaaaaaaaaaaa';
      const err2 = 'fix run failed: verification failed: command npm test '
        + 'exited 1 digest=bbbbbbbbbbbbbbbb';

      const first = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, error, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, NULL, 'fix', $4, 1, 'failed',
                 $5, NOW() - INTERVAL '10 seconds', NOW())`,
        [fixture.ticketId, owner, SHA, created.request.id, err1]
      );
      await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: first.request.id,
        error: err1,
        attempt: 1,
      });

      // Attempt 2's finishRun fails, but fix/fail records err2.
      await global.db.query(
        `UPDATE ticket_fix_requests
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [created.request.id]
      );
      const second = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: second.request.id,
        error: err2,
        attempt: 2,
      });

      await global.db.query(
        `UPDATE ticket_fix_requests
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [created.request.id]
      );
      const third = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: third.request.id,
        error: err2,
        attempt: 3,
      });
      expect(failed).toMatchObject({
        attempts: 3,
        escalated: true,
        noProgress: 'verification_unchanged',
      });
    } finally {
      if (originalMax === undefined) delete process.env.FIX_MAX_ATTEMPTS;
      else process.env.FIX_MAX_ATTEMPTS = originalMax;
      await cleanup(fixture);
    }
  });

  test('escalates the active request without an explicit request id', async () => {
    const fixture = await createFixture();
    try {
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });

      const first = await FixEscalationService.escalate(fixture.ticketId, {
        reason: 'no progress',
        actorType: 'human',
        actorId: String(fixture.userId),
      });

      expect(first).toMatchObject({
        ticketId: fixture.ticketId,
        requestId: created.request.id,
        escalated: true,
        noOp: false,
      });
      const ticket = await global.db.query(
        'SELECT phase, status, review_state FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toEqual({
        phase: 'human_approval',
        status: 'review',
        review_state: 'escalated',
      });
      const request = await global.db.query(
        `SELECT state, claimed_by, lease_expires_at, next_attempt_at
           FROM ticket_fix_requests WHERE id = $1`,
        [created.request.id]
      );
      expect(request.rows[0]).toEqual({
        state: 'escalated',
        claimed_by: null,
        lease_expires_at: null,
        next_attempt_at: null,
      });
      // The two escalation rows share the transaction timestamp, so compare
      // the transitions as a set rather than relying on row order.
      const history = await global.db.query(
        `SELECT from_phase, to_phase FROM ticket_phases
          WHERE ticket_id = $1`,
        [fixture.ticketId]
      );
      expect(history.rows.map(row => `${row.from_phase}->${row.to_phase}`).sort())
        .toEqual([
          'in_progress->review',
          'review->human_approval',
          'review->in_progress',
        ].sort());

      const retry = await FixEscalationService.escalate(fixture.ticketId, {
        reason: 'no progress',
      });
      expect(retry).toMatchObject({ escalated: false, noOp: true });
      const after = await global.db.query(
        `SELECT COUNT(*)::int AS count FROM ticket_phases
          WHERE ticket_id = $1 AND to_phase = 'human_approval'`,
        [fixture.ticketId]
      );
      expect(after.rows[0].count).toBe(1);
    } finally {
      await cleanup(fixture);
    }
  });

  test('escalates a repeated critical finding set without another fix', async () => {
    const fixture = await createFixture();
    try {
      const first = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const claim = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        leaseSeconds: 300,
      });
      await FixCompletionService.complete(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        requestId: claim.request.id,
        headSha: NEXT_SHA,
      });

      const second = await global.db.query(
        `INSERT INTO ticket_review_attempts
           (ticket_id, reviewed_sha, status, round, verdict, completed_at)
         VALUES ($1, $2, 'completed', 2, 'request_changes', NOW())
         RETURNING *`,
        [fixture.ticketId, NEXT_SHA]
      );
      await global.db.query(
        `INSERT INTO ticket_review_findings
           (attempt_id, finding_key, severity, file, line, message)
         VALUES ($1, 'finding-1', 'critical', 'backend/src/App.js', 4, 'Drop scope')`,
        [second.rows[0].id]
      );

      const result = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: second.rows[0].id });

      expect(result).toMatchObject({
        escalated: true,
        reason: 'no_progress',
        detail: 'repeated_critical_findings',
        request: null,
      });
      const ticket = await global.db.query(
        'SELECT phase, review_state FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toEqual({
        phase: 'human_approval',
        review_state: 'escalated',
      });
      const requests = await global.db.query(
        'SELECT COUNT(*)::int AS count FROM ticket_fix_requests WHERE ticket_id = $1',
        [fixture.ticketId]
      );
      expect(requests.rows[0].count).toBe(1);
      expect(first.request.id).toBeDefined();
    } finally {
      await cleanup(fixture);
    }
  });

  test('escalates a moved remote on the first failed attempt', async () => {
    const fixture = await createFixture();
    try {
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const claim = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        leaseSeconds: 300,
      });

      const result = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        requestId: claim.request.id,
        error: 'fix run failed: remote_head_moved: feat/fix-queue is at abc',
      });

      expect(result).toMatchObject({
        attempts: 1,
        requeued: false,
        escalated: true,
        noProgress: 'remote_head_moved',
      });
      const ticket = await global.db.query(
        'SELECT phase, review_state FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toEqual({
        phase: 'human_approval',
        review_state: 'escalated',
      });
      const request = await global.db.query(
        'SELECT state FROM ticket_fix_requests WHERE id = $1',
        [created.request.id]
      );
      expect(request.rows[0].state).toBe('escalated');
    } finally {
      await cleanup(fixture);
    }
  });

  test('escalates the same verification failure twice', async () => {
    const fixture = await createFixture();
    try {
      const reason = 'fix run failed: verification failed: command npm test '
        + 'exited 1 digest=0123456789abcdef';
      const created = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      await FixQueueService.claim(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        leaseSeconds: 300,
      });
      const first = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        requestId: created.request.id,
        error: reason,
      });
      expect(first).toMatchObject({ attempts: 1, requeued: true, escalated: false });

      await global.db.query(
        `UPDATE ticket_fix_requests
            SET next_attempt_at = NOW() - INTERVAL '1 second'
          WHERE id = $1`,
        [created.request.id]
      );
      await FixQueueService.claim(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        leaseSeconds: 300,
      });

      const second = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: fixture.runtimeIds[0],
        requestId: created.request.id,
        error: reason,
      });
      expect(second).toMatchObject({
        attempts: 2,
        requeued: false,
        escalated: true,
        noProgress: 'verification_unchanged',
      });
      const ticket = await global.db.query(
        'SELECT phase, review_state FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toEqual({
        phase: 'human_approval',
        review_state: 'escalated',
      });
    } finally {
      await cleanup(fixture);
    }
  });

  test('escalates at FIX_MAX_ROUNDS and keeps the retry idempotent', async () => {
    const original = process.env.FIX_MAX_ROUNDS;
    process.env.FIX_MAX_ROUNDS = '2';
    const fixture = await createFixture();
    try {
      const attempt = await global.db.query(
        `INSERT INTO ticket_review_attempts
           (ticket_id, reviewed_sha, status, round, verdict, completed_at)
         VALUES ($1, $2, 'completed', 2, 'request_changes', NOW())
         RETURNING id`,
        [fixture.ticketId, 'c'.repeat(40)]
      );

      const first = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: attempt.rows[0].id });

      expect(first).toMatchObject({
        escalated: true,
        reason: 'max_rounds',
        round: 2,
        request: null,
      });
      // The reviewer retries the same attempt after a lost response.
      const retry = await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: attempt.rows[0].id });

      expect(retry).toMatchObject({
        escalated: true,
        idempotent: true,
        reason: 'max_rounds',
        round: 2,
        request: null,
      });
      const ticket = await global.db.query(
        'SELECT phase, status, review_state FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toEqual({
        phase: 'human_approval',
        status: 'review',
        review_state: 'escalated',
      });
      const requests = await global.db.query(
        'SELECT COUNT(*)::int AS count FROM ticket_fix_requests WHERE ticket_id = $1',
        [fixture.ticketId]
      );
      expect(requests.rows[0].count).toBe(0);
      const history = await global.db.query(
        `SELECT COUNT(*)::int AS count
           FROM ticket_phases
          WHERE ticket_id = $1 AND to_phase = 'human_approval'`,
        [fixture.ticketId]
      );
      expect(history.rows[0].count).toBe(1);
    } finally {
      if (original === undefined) delete process.env.FIX_MAX_ROUNDS;
      else process.env.FIX_MAX_ROUNDS = original;
      await cleanup(fixture);
    }
  });
  test('recovers a published fix after a worker restart', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const headSha = 'd'.repeat(40);
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, $4, 'fix', $5, 1, 'succeeded',
                 NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes')`,
        [fixture.ticketId, owner, SHA, headSha, claimed.request.id]
      );

      const summary = await FixCompletionService.recoverPublished();

      expect(summary.recovered).toBe(1);
      const request = await global.db.query(
        `SELECT state, lease_expires_at FROM ticket_fix_requests WHERE id = $1`,
        [claimed.request.id]
      );
      expect(request.rows[0].state).toBe('completed');
      expect(request.rows[0].lease_expires_at).toBeNull();
      const ticket = await global.db.query(
        `SELECT phase, status, review_state, reviewed_sha
           FROM tickets WHERE id = $1`,
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toMatchObject({
        phase: 'review',
        status: 'review',
        review_state: 'awaiting_review',
        reviewed_sha: headSha,
      });
    } finally {
      await cleanup(fixture);
    }
  });

  test('the reaper recovers a published fix before it can be adopted', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const headSha = 'c'.repeat(40);
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, $4, 'fix', $5, 1, 'succeeded',
                 NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes')`,
        [fixture.ticketId, owner, SHA, headSha, claimed.request.id]
      );

      const summary = await HarnessReaper.runOnce();

      // Recovery must run before reconcileRun() adopts the run into review.
      expect(summary.fixRecovered).toBe(1);
      const request = await global.db.query(
        `SELECT state, lease_expires_at FROM ticket_fix_requests WHERE id = $1`,
        [claimed.request.id]
      );
      expect(request.rows[0].state).toBe('completed');
      expect(request.rows[0].lease_expires_at).toBeNull();
      const ticket = await global.db.query(
        `SELECT phase, status, review_state, reviewed_sha
           FROM tickets WHERE id = $1`,
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toMatchObject({
        phase: 'review',
        status: 'review',
        review_state: 'awaiting_review',
        reviewed_sha: headSha,
      });
      const run = await global.db.query(
        `SELECT reconciled_at FROM harness_runs WHERE fix_request_id = $1`,
        [claimed.request.id]
      );
      expect(run.rows[0].reconciled_at).not.toBeNull();
    } finally {
      await cleanup(fixture);
    }
  });

  test('the reaper repairs a fix ticket an earlier sweep already adopted', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      const headSha = 'b'.repeat(40);
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, $4, 'fix', $5, 1, 'succeeded',
                 NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '4 minutes')`,
        [fixture.ticketId, owner, SHA, headSha, claimed.request.id]
      );
      // An older sweep adopted the run into `review` but left the request
      // claimed and the ticket in the `in_progress` phase.
      await global.db.query(
        `UPDATE tickets
            SET status = 'review', review_state = 'fixing'
          WHERE id = $1`,
        [fixture.ticketId]
      );

      const summary = await HarnessReaper.runOnce();

      expect(summary.fixRecovered).toBe(1);
      const ticket = await global.db.query(
        `SELECT phase, status, review_state, reviewed_sha
           FROM tickets WHERE id = $1`,
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toMatchObject({
        phase: 'review',
        status: 'review',
        review_state: 'awaiting_review',
        reviewed_sha: headSha,
      });
      const request = await global.db.query(
        `SELECT state FROM ticket_fix_requests WHERE id = $1`,
        [claimed.request.id]
      );
      expect(request.rows[0].state).toBe('completed');
    } finally {
      await cleanup(fixture);
    }
  });

  test('a requeued fix attempt does not page an operator', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, error, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, NULL, 'fix', $4, 1, 'failed',
                 'verification failed',
                 NOW() - INTERVAL '1 minute', NOW())`,
        [fixture.ticketId, owner, SHA, claimed.request.id]
      );
      const failed = await FixQueueService.fail(fixture.ticketId, {
        runtimeId: owner,
        requestId: claimed.request.id,
        error: 'verification failed',
      });
      expect(failed).toMatchObject({ requeued: true, escalated: false });

      const summary = await HarnessReaper.runOnce();

      expect(summary.fixRecovered).toBe(0);
      expect(summary.needsOperator).toBe(0);
      const request = await global.db.query(
        `SELECT state FROM ticket_fix_requests WHERE id = $1`,
        [claimed.request.id]
      );
      expect(request.rows[0].state).toBe('queued');
      const ticket = await global.db.query(
        'SELECT phase, status, review_state FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toMatchObject({
        phase: 'in_progress',
        status: 'in_progress',
        review_state: 'changes_requested',
      });
    } finally {
      await cleanup(fixture);
    }
  });

  test('a dead-letter fix run still needs an operator', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, error, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, NULL, 'fix', $4, 1, 'dead_letter',
                 'needs manual recovery',
                 NOW() - INTERVAL '3 minutes', NOW() - INTERVAL '2 minutes')`,
        [fixture.ticketId, owner, SHA, claimed.request.id]
      );

      const summary = await HarnessReaper.runOnce();

      expect(summary.fixRecovered).toBe(0);
      expect(summary.needsOperator).toBe(1);
    } finally {
      await cleanup(fixture);
    }
  });

  test('a terminal fix request with no retry needs an operator', async () => {
    const fixture = await createFixture();
    try {
      await FixRequestService.createOrEnsure(
        fixture.ticketId, { attemptId: fixture.attemptId });
      const [owner] = fixture.runtimeIds;
      const claimed = await FixQueueService.claim(fixture.ticketId, {
        runtimeId: owner, leaseSeconds: 120,
      });
      await global.db.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, branch, base_sha, head_sha, purpose,
            fix_request_id, attempt, status, error, started_at, finished_at)
         VALUES ($1, $2, 'feat/fix-queue', $3, NULL, 'fix', $4, 1, 'failed',
                 'worker gave up',
                 NOW() - INTERVAL '3 minutes', NOW() - INTERVAL '2 minutes')`,
        [fixture.ticketId, owner, SHA, claimed.request.id]
      );
      // A terminal request that still leaves the ticket in execution is an
      // operator hold: no retry will ever pick it up.
      await global.db.query(
        `UPDATE ticket_fix_requests
            SET state = 'failed', claimed_by = NULL, lease_expires_at = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [claimed.request.id]
      );
      await global.db.query(
        `UPDATE tickets SET review_state = 'fix_failed' WHERE id = $1`,
        [fixture.ticketId]
      );

      const summary = await HarnessReaper.runOnce();

      expect(summary.fixRecovered).toBe(0);
      expect(summary.needsOperator).toBe(1);
      const ticket = await global.db.query(
        'SELECT phase, status FROM tickets WHERE id = $1',
        [fixture.ticketId]
      );
      expect(ticket.rows[0]).toEqual({ phase: 'in_progress', status: 'in_progress' });
    } finally {
      await cleanup(fixture);
    }
  });
});
