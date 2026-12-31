const { pool } = require('../db');
const DependencyService = require('./DependencyService');
const HarnessBudgetService = require('./HarnessBudgetService');
const { redactText, redactPayload } = require('../utils/harnessRedaction');
const { phaseForStatusSql } = require('../constants/ticketPhases');
const logger = require('../utils/logger');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  ForbiddenError,
} = require('../errors/HttpError');

/**
 * Durable execution state for the coding harness (fg-33).
 *
 * A run is created before the agent touches Git/OpenCode and is updated through
 * checkpoints. A ticket lease guarantees at most one active run per ticket.
 * Every mutation is written before the next side effect so a crashed agent can
 * be recovered from the database instead of from memory.
 */

const RUN_STATUSES = Object.freeze([
  'running',
  'succeeded',
  'failed',
  'dead_letter',
  'budget_exceeded',
]);

const TERMINAL_RUN_STATUSES = Object.freeze(
  RUN_STATUSES.filter((status) => status !== 'running')
);

const HARNESS_STEPS = Object.freeze([
  'created',
  'cloned',
  'sandbox_ready',
  'sandbox_bridge_ready',
  'session_ready',
  'prompting',
  'verifying',
  'publishing',
  'done',
]);

const DEFAULT_LEASE_SECONDS = 600;
const MAX_LEASE_SECONDS = 86_400;
const DEFAULT_ORPHAN_AFTER_SECONDS = 900;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function positiveInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

/**
 * A harness actor is a node runtime. The clean cut removed the legacy agent
 * identity, so an actor without a runtime is rejected instead of falling back.
 */
function normaliseActor({ runtimeId = null } = {}) {
  if (runtimeId === null || runtimeId === undefined) {
    throw new ValidationError('runtimeId is required');
  }
  return { runtimeId: positiveInteger(runtimeId, 'runtimeId') };
}

function actorOwnerId(actor) {
  return actor.runtimeId;
}

const RUN_PURPOSES = new Set(['build', 'fix', 'task']);

function normalisePurpose(value) {
  if (value == null) return 'build';
  if (typeof value !== 'string') {
    throw new ValidationError("purpose must be 'build' or 'fix'");
  }
  const purpose = value.trim().toLowerCase();
  if (!RUN_PURPOSES.has(purpose)) {
    throw new ValidationError("purpose must be 'build' or 'fix'");
  }
  return purpose;
}

function normaliseFixRequestId(value, purpose) {
  if (purpose === 'build' || purpose === 'task') {
    if (value != null) {
      throw new ValidationError('fixRequestId is only valid with purpose=fix');
    }
    return null;
  }
  if (value == null || value === '') {
    throw new ValidationError('fixRequestId is required for a fix run');
  }
  return requiredUuid(value, 'fixRequestId');
}

function requiredUuid(value, field) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new ValidationError(`${field} must be a UUID`);
  }
  return value;
}

function requiredString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`${field} is required`);
  }
  return value.trim();
}

function leaseSeconds(value) {
  if (value === undefined || value === null) return DEFAULT_LEASE_SECONDS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LEASE_SECONDS) {
    throw new ValidationError(`ttlSeconds must be an integer between 1 and ${MAX_LEASE_SECONDS}`);
  }
  return parsed;
}

function harnessStep(value, field = 'step') {
  if (!HARNESS_STEPS.includes(value)) {
    throw new ValidationError(`${field} must be one of: ${HARNESS_STEPS.join(', ')}`);
  }
  return value;
}

function checkpointPayload(payload) {
  if (payload === undefined || payload === null) return '{}';
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ValidationError('payload must be a JSON object');
  }
  return JSON.stringify(redactPayload(payload).payload);
}

class HarnessRunService {
  /**
   * Persist a new run. Must be called before the workspace is cloned.
   */
  async startRun({
    ticketId,
    runtimeId = null,
    branch,
    baseSha = null,
    workspacePath = null,
    sessionId = null,
    provider = null,
    model = null,
    providerBaseUrl = null,
    providerRegion = null,
    attempt = 1,
    repoProfileId = null,
    repoProfileVersion = null,
    purpose = 'build',
    fixRequestId = null,
  } = {}) {
    const normalisedTicketId = positiveInteger(ticketId, 'ticketId');
    const actor = normaliseActor({ runtimeId });
    const normalisedBranch = requiredString(branch, 'branch');
    const normalisedAttempt = positiveInteger(attempt, 'attempt');
    const normalisedPurpose = normalisePurpose(purpose);
    if (normalisedPurpose === 'task') {
      throw new ValidationError('Task runs must use startTaskRun with a claimed workTaskId');
    }
    const normalisedFixRequestId = normaliseFixRequestId(fixRequestId, normalisedPurpose);
    const normalisedBaseSha = baseSha == null ? null : String(baseSha).trim();
    if (normalisedPurpose === 'fix' && !normalisedBaseSha) {
      throw new ValidationError('baseSha is required for a fix run');
    }
    if ((repoProfileId == null) !== (repoProfileVersion == null)) {
      throw new ValidationError(
        'repoProfileId and repoProfileVersion must be provided together');
    }
    const normalisedProfileId = repoProfileId == null
      ? null
      : requiredUuid(repoProfileId, 'repoProfileId');
    const normalisedProfileVersion = repoProfileVersion == null
      ? null
      : positiveInteger(repoProfileVersion, 'repoProfileVersion');

    // bp-134: a new durable start must not bypass dependency readiness. Lock
    // the target first so a concurrent dependency reopen cannot slip between
    // the check and the run insert. Recovery of an already-started run remains
    // exempt. The ownership pre-check also prevents an unassigned agent from
    // probing dependency titles.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Lock order: fix request before ticket. FixQueueService.claim locks the
      // request with FOR UPDATE and then updates the ticket via markFixing, so
      // taking the ticket first here would deadlock under the reclaim race.
      // Holding the request row also freezes the claim for the insert below.
      if (normalisedPurpose === 'fix') {
        // The database clock decides staleness: a claim whose lease expired is
        // not returned, so no second in-process clock can disagree with it.
        const claim = await client.query(
          `SELECT id, branch, reviewed_sha
             FROM ticket_fix_requests
            WHERE id = $1
              AND ticket_id = $2
              AND claimed_by = $3
              AND state IN ('claimed', 'fixing')
              AND lease_expires_at > NOW()
            FOR UPDATE`,
          [normalisedFixRequestId, normalisedTicketId, actor.runtimeId]
        );
        const fixClaim = claim.rows[0];
        if (!fixClaim) {
          throw new ForbiddenError(
            'Fix request is missing, unclaimed or stale for this runtime');
        }
        if (String(fixClaim.branch) !== normalisedBranch) {
          throw new ConflictError('Fix request branch does not match the run branch');
        }
        if (String(fixClaim.reviewed_sha).toLowerCase() !== normalisedBaseSha.toLowerCase()) {
          throw new ConflictError(
            'Fix request reviewed SHA does not match the run base SHA');
        }
      }

      const ownership = await client.query(
        `SELECT status, assigned_runtime_id, project_id,
                EXISTS (
                  SELECT 1 FROM work_plans wp
                   WHERE wp.ticket_id = tickets.id
                     AND wp.status IN (
                       'pending_approval', 'approved', 'running', 'integrating'
                     )
                ) AS has_active_work_plan
         FROM tickets
         WHERE id = $1 AND deleted_at IS NULL
         FOR UPDATE`,
        [normalisedTicketId]
      );
      const ownedTicket = ownership.rows[0];
      if (ownedTicket && ownedTicket.has_active_work_plan) {
        const error = new ConflictError('Ticket is managed by an active work plan');
        error.code = 'WORK_PLAN_ACTIVE';
        throw error;
      }
      let reservedCostUsd = 0;
      let startPolicy = null;
      let privacyPolicy = null;
      if (
        ownedTicket
        && ownedTicket.status === 'in_progress'
        && String(ownedTicket.assigned_runtime_id) === String(actor.runtimeId)
      ) {
        // Fix runs pass this gate too: a dependency reopened during a fix must
        // stop the run rather than publish on a stale basis.
        await DependencyService.assertReady(normalisedTicketId, {
          client,
          lock: true,
          action: 'durable_start',
        });
        // fg-38: kill switch, retry cap, concurrency and the daily-budget
        // reservation are checked in the same transaction as the run insert.
        // The advisory lock serialises concurrent starts.
        const budget = await HarnessBudgetService.assertCanStart({
          projectId: ownedTicket.project_id,
          ticketId: normalisedTicketId,
          runtimeId: actor.runtimeId,
          attempt: normalisedAttempt,
          model,
          client,
          lock: true,
        });
        startPolicy = budget;
        reservedCostUsd = Number(budget?.reservedCostUsd) || 0;

        // fg-42: provider/residency/no-training/local-only policy is checked in
        // the same transaction. A policy read error aborts the start (fail
        // closed) rather than sending data to an unapproved provider.
        const HarnessPrivacyService = require('./HarnessPrivacyService');
        try {
          privacyPolicy = await HarnessPrivacyService.assertProviderAllowed({
            projectId: ownedTicket.project_id,
            provider,
            providerBaseUrl,
            providerRegion,
            client,
          });
        } catch (error) {
          try {
            const HarnessAuditService = require('./HarnessAuditService');
            await HarnessAuditService.recordPrivacy({
              projectId: ownedTicket.project_id,
              ticketId: normalisedTicketId,
              runtimeId: actor.runtimeId,
              actorId: actorOwnerId(actor),
              action: 'start_blocked',
              reason: redactText(String(error.message || error)),
              actorType: 'runtime',
              dedupeKey: `privacy:start_blocked:${normalisedTicketId}:${provider || 'none'}`,
              payload: { provider: provider || null },
            });
          } catch (auditError) {
            logger.warn(`Privacy start-block audit failed: ${auditError.message}`);
          }
          throw error;
        }
      }

      if (normalisedProfileId) {
        const profile = await client.query(
          `SELECT rp.id, rp.version
           FROM repo_profiles rp
           JOIN tickets t ON t.project_id = rp.project_id
           WHERE rp.id = $1 AND t.id = $2
             AND rp.status = 'active'
             AND EXISTS (
               SELECT 1 FROM repo_profile_validations v
               WHERE v.profile_id = rp.id
                 AND v.status = 'succeeded'
                 AND v.profile_hash = rp.profile_hash
             )`,
          [normalisedProfileId, normalisedTicketId]
        );
        if (profile.rows.length === 0
            || Number(profile.rows[0].version) !== normalisedProfileVersion) {
          throw new ValidationError(
            "repo profile does not belong to the ticket's project or version does not match");
        }
      }

      // A fix run is authorised by the claimed fix request above, not by the
      // build publish-evidence guard: the ticket already has a reviewed PR.
      // The current remote head is revalidated by the publish path, so a claim
      // never authorises a non-fast-forward write on its own.
      const publishEvidenceGuard = normalisedPurpose === 'fix'
        ? ''
        : `AND NULLIF(BTRIM(t.pr_url), '') IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM harness_runs existing
             WHERE existing.ticket_id = t.id
               AND (
                 NULLIF(BTRIM(existing.pr_url), '') IS NOT NULL
                 OR NULLIF(BTRIM(existing.head_sha), '') IS NOT NULL
               )
           )`;

      const result = await client.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, project_id, branch, base_sha,
            workspace_path, session_id, provider, model, attempt,
            repo_profile_id, repo_profile_version, budget_reserved_usd,
            provider_base_url, provider_region, purpose, fix_request_id)
         SELECT $1, $2, t.project_id, $3, $4, $5, $6, $7, $8, $9,
                $10, $11, $12, $13, $14, $15, $16
         FROM tickets t
         WHERE t.id = $1
           AND t.status = 'in_progress'
           AND t.assigned_runtime_id = $2
           AND NOT EXISTS (
             SELECT 1 FROM work_plans wp
              WHERE wp.ticket_id = t.id
                AND wp.status IN (
                  'pending_approval', 'approved', 'running', 'integrating'
                )
           )
           ${publishEvidenceGuard}
         RETURNING *`,
        [
          normalisedTicketId,
          actor.runtimeId,
          normalisedBranch,
          normalisedBaseSha,
          workspacePath,
          sessionId,
          provider,
          model,
          normalisedAttempt,
          normalisedProfileId,
          normalisedProfileVersion,
          reservedCostUsd,
          privacyPolicy?.resolvedProviderBaseUrl ?? providerBaseUrl ?? null,
          privacyPolicy?.resolvedProviderRegion ?? providerRegion ?? null,
          normalisedPurpose,
          normalisedFixRequestId,
        ]
      );

      if (result.rows.length === 0) {
        // Explain the refusal instead of always blaming assignment: a published
        // ticket (or one whose earlier run has publish evidence) must be reset
        // by an operator before it can be run again.
        const context = await client.query(
          `SELECT t.status,
                  NULLIF(BTRIM(t.pr_url), '') AS pr_url,
                  t.assigned_runtime_id,
                  EXISTS (
                    SELECT 1 FROM harness_runs existing
                    WHERE existing.ticket_id = t.id
                      AND (
                        NULLIF(BTRIM(existing.pr_url), '') IS NOT NULL
                        OR NULLIF(BTRIM(existing.head_sha), '') IS NOT NULL
                      )
                  ) AS has_publish_evidence
           FROM tickets t
           WHERE t.id = $1`,
          [normalisedTicketId]
        );
        const ticket = context.rows[0];
        if (!ticket) {
          throw new ForbiddenError('Ticket is not assigned to this runtime');
        }
        if (normalisedPurpose === 'fix') {
          throw new ConflictError(
            'Fix run could not be started; the ticket or fix claim changed');
        }
        if (ticket.pr_url || ticket.has_publish_evidence) {
          throw new ConflictError(
            'Ticket already has published work; an operator must reset the PR before a new run'
          );
        }
        if (
          ticket.status !== 'in_progress' ||
          String(ticket.assigned_runtime_id) !== String(actorOwnerId(actor))
        ) {
          throw new ForbiddenError('Ticket is not assigned to this runtime or is not in progress');
        }
        throw new ForbiddenError('Ticket is not assigned to this runtime');
      }

      await client.query('COMMIT');
      const run = result.rows[0];
      if (startPolicy) {
        // Internal hand-off only; the API strips this before responding.
        run.budget_policy = startPolicy;
      }
      if (privacyPolicy) {
        run.privacy_policy = privacyPolicy;
      }
      return run;
    } catch (error) {
      await client.query('ROLLBACK');
      // The partial unique index on (ticket_id) WHERE status='running' is the
      // database backstop for the lease.
      if (error.code === '23505') {
        throw new ConflictError('Ticket already has an active harness run');
      }
      // A deadlock abort is retryable; surface it as a conflict instead of 500.
      if (error.code === '40P01') {
        throw new ConflictError('Concurrent run start or fix claim; retry');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * fg-40: start a durable task run. Authorization comes from an approved
   * plan, a claimed task and a live fg-155 task lease, never from
   * tickets.assigned_runtime_id. Task runs carry purpose='task' and
   * work_task_id and never write ticket publish evidence.
   */
  async startTaskRun({
    taskId,
    runtimeId = null,
    branch = null,
    baseSha = null,
    workspacePath = null,
    sessionId = null,
    provider = null,
    model = null,
    providerBaseUrl = null,
    providerRegion = null,
    repoProfileId = null,
    repoProfileVersion = null,
  } = {}) {
    const normalisedTaskId = requiredUuid(taskId, 'taskId');
    const actor = normaliseActor({ runtimeId });
    if ((repoProfileId == null) !== (repoProfileVersion == null)) {
      throw new ValidationError(
        'repoProfileId and repoProfileVersion must be provided together');
    }
    const normalisedProfileId = repoProfileId == null
      ? null
      : requiredUuid(repoProfileId, 'repoProfileId');
    const normalisedProfileVersion = repoProfileVersion == null
      ? null
      : positiveInteger(repoProfileVersion, 'repoProfileVersion');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const taskResult = await client.query(
        `SELECT t.*, p.status AS plan_status, p.version AS plan_version,
                p.project_id AS plan_project_id, p.ticket_id AS plan_ticket_id,
                p.approved_by, p.approved_at, tk.status AS ticket_status,
                tk.deleted_at AS ticket_deleted_at
           FROM work_tasks t
           JOIN work_plans p ON p.id = t.plan_id
           JOIN tickets tk ON tk.id = t.ticket_id
          WHERE t.id = $1
          FOR UPDATE OF t, p`,
        [normalisedTaskId]
      );
      const task = taskResult.rows?.[0];
      if (!task) throw new NotFoundError('Work task not found');
      if (task.plan_status === 'pending_approval' || !task.approved_by || !task.approved_at) {
        throw new ForbiddenError('Work plan is not approved');
      }
      if (!['approved', 'running'].includes(task.plan_status)) {
        throw new ConflictError(`Work plan is ${task.plan_status} and cannot start tasks`);
      }
      if (!['claiming', 'running'].includes(task.status)) {
        throw new ConflictError(`Work task is ${task.status} and has not been claimed`);
      }
      if (task.ticket_deleted_at) throw new ForbiddenError('Ticket is deleted');
      const leaseResult = await client.query(
        `SELECT * FROM pool_leases
          WHERE work_task_id = $1
            AND runtime_id = $2
            AND state IN ('spawning', 'running')
          LIMIT 1
          FOR UPDATE`,
        [normalisedTaskId, actor.runtimeId]
      );
      const lease = leaseResult.rows?.[0];
      if (!lease) {
        throw new ForbiddenError('A live fg-155 task lease is required to start a task run');
      }
      const normalisedBranch = branch == null || branch === ''
        ? requiredString(task.branch, 'branch')
        : requiredString(branch, 'branch');
      if (normalisedBranch !== String(task.branch)) {
        throw new ConflictError('Task run branch must match the claimed task branch');
      }
      const normalisedBaseSha = baseSha == null
        ? (task.base_sha || null)
        : String(baseSha).trim();
      const normalisedAttempt = Math.max(1, Number(task.attempts) || 1);

      const budget = await HarnessBudgetService.assertCanStart({
        projectId: task.project_id,
        ticketId: task.ticket_id,
        runtimeId: actor.runtimeId,
        attempt: normalisedAttempt,
        model,
        client,
        lock: true,
        workTaskId: normalisedTaskId,
      });
      const reservedCostUsd = Number(budget?.reservedCostUsd) || 0;

      const HarnessPrivacyService = require('./HarnessPrivacyService');
      let privacyPolicy;
      try {
        privacyPolicy = await HarnessPrivacyService.assertProviderAllowed({
          projectId: task.project_id,
          provider,
          providerBaseUrl,
          providerRegion,
          client,
        });
      } catch (error) {
        try {
          const HarnessAuditService = require('./HarnessAuditService');
          await HarnessAuditService.recordPrivacy({
            projectId: task.project_id,
            ticketId: task.ticket_id,
            runtimeId: actor.runtimeId,
            actorId: actorOwnerId(actor),
            action: 'task_start_blocked',
            reason: redactText(String(error.message || error)),
            actorType: 'runtime',
            dedupeKey: `privacy:task_start_blocked:${normalisedTaskId}:${provider || 'none'}`,
            payload: { provider: provider || null, workTaskId: normalisedTaskId },
          });
        } catch (auditError) {
          logger.warn(`Privacy task start-block audit failed: ${auditError.message}`);
        }
        throw error;
      }

      if (normalisedProfileId) {
        const profile = await client.query(
          `SELECT rp.id, rp.version
           FROM repo_profiles rp
           JOIN tickets t ON t.project_id = rp.project_id
           WHERE rp.id = $1 AND t.id = $2
             AND rp.status = 'active'
             AND EXISTS (
               SELECT 1 FROM repo_profile_validations v
               WHERE v.profile_id = rp.id
                 AND v.status = 'succeeded'
                 AND v.profile_hash = rp.profile_hash
             )`,
          [normalisedProfileId, task.ticket_id]
        );
        if (profile.rows.length === 0
            || Number(profile.rows[0].version) !== normalisedProfileVersion) {
          throw new ValidationError(
            "repo profile does not belong to the ticket's project or version does not match");
        }
      }

      const result = await client.query(
        `INSERT INTO harness_runs
           (ticket_id, runtime_id, project_id, branch, base_sha,
            workspace_path, session_id, provider, model, attempt,
            repo_profile_id, repo_profile_version, budget_reserved_usd,
            provider_base_url, provider_region, purpose, fix_request_id,
            work_task_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 $11, $12, $13, $14, $15, 'task', NULL, $16)
         RETURNING *`,
        [
          task.ticket_id,
          actor.runtimeId,
          task.project_id,
          normalisedBranch,
          normalisedBaseSha,
          workspacePath,
          sessionId,
          provider,
          model,
          normalisedAttempt,
          normalisedProfileId,
          normalisedProfileVersion,
          reservedCostUsd,
          privacyPolicy?.resolvedProviderBaseUrl ?? providerBaseUrl ?? null,
          privacyPolicy?.resolvedProviderRegion ?? providerRegion ?? null,
          normalisedTaskId,
        ]
      );
      const run = result.rows?.[0];
      if (!run) throw new ConflictError('Task run could not be started');
      await client.query(
        `UPDATE work_tasks
            SET status = 'running',
                claimed_runtime_id = $2,
                started_at = COALESCE(started_at, NOW()),
                error_code = NULL,
                updated_at = NOW()
          WHERE id = $1
            AND status IN ('claiming', 'running')`,
        [normalisedTaskId, actor.runtimeId]
      );
      // Every task run owns a live harness_task_leases row from the start so
      // the worker heartbeat renews it and the orphan reaper cannot reap an
      // actively executing task.
      const taskLease = await this.claimTaskLease({
        workTaskId: normalisedTaskId,
        runId: run.id,
        runtimeId: actor.runtimeId,
        db: client,
      });
      if (!taskLease) {
        throw new ConflictError('Task lease could not be claimed for the new run');
      }
      await client.query('COMMIT');
      if (budget) run.budget_policy = budget;
      if (privacyPolicy) run.privacy_policy = privacyPolicy;
      return run;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.code === '23505') {
        throw new ConflictError('Task already has an active harness run');
      }
      if (error.code === '40P01') {
        throw new ConflictError('Concurrent task run start; retry');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async claimTaskLease({
    workTaskId,
    runId,
    runtimeId = null,
    ttlSeconds = null,
    db = pool,
  } = {}) {
    const normalisedTaskId = requiredUuid(workTaskId, 'workTaskId');
    const normalisedRunId = requiredUuid(runId, 'runId');
    const actor = normaliseActor({ runtimeId });
    const ttl = leaseSeconds(ttlSeconds);
    const result = await db.query(
      `INSERT INTO harness_task_leases
         (work_task_id, run_id, project_id, ticket_id, runtime_id, model,
          expires_at, updated_at)
       SELECT t.id, r.id, t.project_id, t.ticket_id, r.runtime_id, r.model,
              NOW() + ($4::int * INTERVAL '1 second'), NOW()
         FROM work_tasks t
         JOIN harness_runs r
           ON r.id = $2
          AND r.work_task_id = t.id
          AND r.runtime_id = $3
          AND r.purpose = 'task'
          AND r.status = 'running'
        WHERE t.id = $1
          AND t.status IN ('claiming', 'running')
          AND NOT EXISTS (
            SELECT 1 FROM harness_kill_switches k
             WHERE k.enabled = TRUE
               AND (k.scope = 'global'
                    OR (k.scope = 'project' AND k.project_id = t.project_id))
          )
       ON CONFLICT (work_task_id) DO UPDATE
       SET run_id = EXCLUDED.run_id,
           runtime_id = EXCLUDED.runtime_id,
           model = EXCLUDED.model,
           expires_at = EXCLUDED.expires_at,
           updated_at = NOW()
       WHERE harness_task_leases.expires_at < NOW()
          OR harness_task_leases.run_id = EXCLUDED.run_id
       RETURNING *`,
      [normalisedTaskId, normalisedRunId, actor.runtimeId, ttl]
    );
    return result.rows[0] || null;
  }

  async renewTaskLease({ workTaskId, runId, runtimeId = null, ttlSeconds } = {}) {
    const normalisedTaskId = requiredUuid(workTaskId, 'workTaskId');
    const normalisedRunId = requiredUuid(runId, 'runId');
    const actor = normaliseActor({ runtimeId });
    const ttl = leaseSeconds(ttlSeconds);
    const result = await pool.query(
      `UPDATE harness_task_leases l
       SET expires_at = NOW() + ($4::int * INTERVAL '1 second'),
           updated_at = NOW()
       FROM harness_runs r
       JOIN work_tasks t ON t.id = r.work_task_id
       WHERE l.work_task_id = $1
         AND l.run_id = $2
         AND l.runtime_id = $3
         AND l.run_id = r.id
         AND l.runtime_id = r.runtime_id
         AND l.work_task_id = r.work_task_id
         AND l.expires_at > NOW()
         AND r.status = 'running'
         AND r.purpose = 'task'
         AND t.status IN ('claiming', 'running')
         AND NOT EXISTS (
           SELECT 1 FROM harness_kill_switches k
            WHERE k.enabled = TRUE
              AND (k.scope = 'global'
                   OR (k.scope = 'project' AND k.project_id = t.project_id))
         )
       RETURNING l.*`,
      [normalisedTaskId, normalisedRunId, actor.runtimeId, ttl]
    );
    return result.rows[0] || null;
  }

  async releaseTaskLease(workTaskId, runId) {
    const normalisedTaskId = requiredUuid(workTaskId, 'workTaskId');
    const normalisedRunId = requiredUuid(runId, 'runId');
    const result = await pool.query(
      `DELETE FROM harness_task_leases
       WHERE work_task_id = $1 AND run_id = $2
       RETURNING *`,
      [normalisedTaskId, normalisedRunId]
    );
    return result.rows.length > 0;
  }

  async finishTaskRun(runId, { status, error = null, db = pool } = {}) {
    const id = requiredUuid(runId, 'runId');
    if (!TERMINAL_RUN_STATUSES.includes(status)) {
      throw new ValidationError(
        `status must be one of: ${TERMINAL_RUN_STATUSES.join(', ')}`
      );
    }
    const result = await db.query(
      `WITH finished AS (
         UPDATE harness_runs
         SET status = $2,
             error = $3,
             budget_reserved_usd = 0,
             heartbeat_at = NOW(),
             finished_at = NOW(),
             waiting_since = NULL,
             waited_ms = waited_ms
               + CASE
                   WHEN waiting_since IS NULL THEN 0
                   ELSE GREATEST(0,
                     ROUND(EXTRACT(EPOCH FROM (NOW() - waiting_since)) * 1000))::bigint
                 END
         WHERE id = $1 AND status = 'running' AND purpose = 'task'
         RETURNING *
       ),
       released AS (
         DELETE FROM harness_task_leases WHERE run_id = $1
       ),
       task_updated AS (
         UPDATE work_tasks t
         SET status = CASE
               WHEN f.status = 'succeeded' THEN 'completed'
               WHEN f.status = 'dead_letter' THEN 'dead_letter'
               ELSE 'failed'
             END,
             error_code = CASE
               WHEN f.status = 'succeeded' THEN NULL
               WHEN f.status = 'budget_exceeded' THEN 'BUDGET_EXCEEDED'
               WHEN f.status = 'dead_letter' THEN 'DEAD_LETTER'
               ELSE 'TASK_RUN_FAILED'
             END,
             claim_lease_id = NULL,
             claimed_runtime_id = NULL,
             finished_at = NOW(),
             updated_at = NOW()
         FROM finished f
         WHERE t.id = f.work_task_id
         RETURNING t.id
       )
       SELECT * FROM finished`,
      [id, status, error == null ? null : redactText(String(error))]
    );
    if (result.rows.length > 0) {
      const run = result.rows[0];
      await this.recordTerminalEvent(run);
      await this.recordPrivacyBlock(run);
      return run;
    }
    const existing = await this.getRun(id);
    if (existing.purpose !== 'task') {
      throw new ConflictError('Run is not a task run');
    }
    if (TERMINAL_RUN_STATUSES.includes(existing.status)) {
      await db.query('DELETE FROM harness_task_leases WHERE run_id = $1', [id]);
      return existing;
    }
    throw new ConflictError('Task harness run is not active');
  }

  async deadLetterTaskRun(runId, { error = null, db = pool } = {}) {
    const id = requiredUuid(runId, 'runId');
    const reason = error === null || error === undefined
      ? 'task dead-lettered by operator'
      : redactText(requiredString(error, 'error'));
    const result = await db.query(
      `WITH updated AS (
         UPDATE harness_runs
         SET status = 'dead_letter',
             error = $2,
             budget_reserved_usd = 0,
             finished_at = COALESCE(finished_at, NOW()),
             reconciled_at = NULL
         WHERE id = $1
           AND purpose = 'task'
           AND status <> 'succeeded'
         RETURNING *
       ),
       deleted AS (
         DELETE FROM harness_task_leases WHERE run_id = $1
       ),
       task_updated AS (
         UPDATE work_tasks t
         SET status = 'dead_letter',
             error_code = 'DEAD_LETTER',
             claim_lease_id = NULL,
             claimed_runtime_id = NULL,
             finished_at = COALESCE(finished_at, NOW()),
             updated_at = NOW()
         FROM updated u
         WHERE t.id = u.work_task_id
         RETURNING t.id
       )
       SELECT * FROM updated`,
      [id, reason]
    );
    if (result.rows.length > 0) return result.rows[0];
    const existing = await this.getRun(id);
    if (existing.purpose !== 'task') throw new ConflictError('Run is not a task run');
    if (existing.status === 'succeeded') {
      throw new ConflictError('Cannot dead-letter a succeeded task run');
    }
    return existing;
  }

  async getRun(runId) {
    const id = requiredUuid(runId, 'runId');
    const result = await pool.query('SELECT * FROM harness_runs WHERE id = $1', [id]);
    if (result.rows.length === 0) {
      throw new NotFoundError('Harness run not found');
    }
    return result.rows[0];
  }

  async getLatestRunForTicket(ticketId) {
    const id = positiveInteger(ticketId, 'ticketId');
    const result = await pool.query(
      `SELECT * FROM harness_runs
       WHERE ticket_id = $1
       ORDER BY started_at DESC
       LIMIT 1`,
      [id]
    );
    return result.rows[0] || null;
  }

  /**
   * Recent runs for an operator dashboard and replay picker (fg-41). Tenant
   * scoping is by the ticket's project, with the copied run column as the
   * indexed fast path.
   */
  async listRunsForProject(projectId, { limit = 50, since = null, until = null } = {}) {
    const id = positiveInteger(projectId, 'projectId');
    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
      throw new ValidationError('limit must be an integer between 1 and 200');
    }
    const params = [id];
    const clauses = ['COALESCE(r.project_id, t.project_id) = $1'];
    if (since) {
      const date = new Date(since);
      if (Number.isNaN(date.getTime())) throw new ValidationError('since must be a timestamp');
      params.push(date.toISOString());
      clauses.push(`r.started_at >= $${params.length}`);
    }
    if (until) {
      const date = new Date(until);
      if (Number.isNaN(date.getTime())) throw new ValidationError('until must be a timestamp');
      params.push(date.toISOString());
      clauses.push(`r.started_at <= $${params.length}`);
    }
    params.push(parsedLimit);
    const result = await pool.query(
      `SELECT r.*, t.title AS ticket_title
       FROM harness_runs r
       JOIN tickets t ON t.id = r.ticket_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY r.started_at DESC, r.id DESC
       LIMIT $${params.length}`,
      params
    );
    return result.rows;
  }

  /**
   * Active runs owned by an agent, including the latest checkpoint payload so
   * startup recovery can see durable publish evidence (head sha / PR URL).
   */
  async listActiveRunsForActor(actorInput) {
    const actor = normaliseActor(actorInput);
    const result = await pool.query(
      `SELECT r.*,
              t.status AS ticket_status,
              t.pr_url AS ticket_pr_url,
              l.expires_at AS lease_expires_at,
              c.step AS last_checkpoint_step,
              c.payload AS last_checkpoint_payload
       FROM harness_runs r
       JOIN tickets t ON t.id = r.ticket_id
       LEFT JOIN harness_leases l ON l.run_id = r.id
       LEFT JOIN LATERAL (
         SELECT step, payload
         FROM harness_checkpoints
         WHERE run_id = r.id
         ORDER BY created_at DESC, id DESC
         LIMIT 1
       ) c ON TRUE
       WHERE r.runtime_id = $1
         AND r.status = 'running'
       ORDER BY r.started_at ASC`,
      [actor.runtimeId]
    );
    return result.rows;
  }

  async getCheckpoints(runId) {
    const id = requiredUuid(runId, 'runId');
    const result = await pool.query(
      `SELECT * FROM harness_checkpoints
       WHERE run_id = $1
       ORDER BY created_at ASC`,
      [id]
    );
    return result.rows;
  }

  /**
   * Record a completed step and update the run's current step in one statement.
   * Steps may only move forward; a late worker cannot resurrect a finished run
   * or move the state machine backwards. Checkpoints for cloned/session_ready
   * also fill the run's workspace/session/base columns; publishing/done
   * checkpoints persist head sha and PR URL as run-level evidence.
   */
  async recordCheckpoint(runId, step, payload = {}) {
    const id = requiredUuid(runId, 'runId');
    const normalisedStep = harnessStep(requiredString(step, 'step'));
    const json = checkpointPayload(payload);

    const result = await pool.query(
      `WITH updated AS (
         UPDATE harness_runs
         SET step = $2,
             heartbeat_at = NOW(),
             workspace_path = COALESCE(($3::jsonb)->>'workspacePath', workspace_path),
             session_id = COALESCE(($3::jsonb)->>'sessionId', session_id),
             base_sha = COALESCE(($3::jsonb)->>'baseSha', base_sha),
             head_sha = COALESCE(
               NULLIF(BTRIM(CASE WHEN purpose = 'task' THEN NULL
                                 ELSE ($3::jsonb)->>'headSha' END), ''),
               head_sha),
             pr_url = COALESCE(
               NULLIF(BTRIM(CASE WHEN purpose = 'task' THEN NULL
                                 ELSE ($3::jsonb)->>'prUrl' END), ''),
               pr_url)
         WHERE id = $1
           AND status = 'running'
           AND COALESCE(array_position($4::text[], step), 0)
               <= array_position($4::text[], $2)
         RETURNING id
       )
       INSERT INTO harness_checkpoints (run_id, step, payload)
       SELECT id, $2, $3::jsonb FROM updated
       RETURNING *`,
      [id, normalisedStep, json, HARNESS_STEPS]
    );

    if (result.rows.length === 0) {
      const run = await this.getRun(id);
      if (run.status !== 'running') {
        throw new NotFoundError('Active harness run not found');
      }
      throw new ConflictError(
        `Checkpoint '${normalisedStep}' would move the run backwards`
      );
    }
    return result.rows[0];
  }

  async heartbeat(runId, actorInput, agentStep = null) {
    const id = requiredUuid(runId, 'runId');
    const actor = normaliseActor(actorInput);
    const normalisedAgentStep = agentStep === null || agentStep === undefined
      ? null
      : requiredString(agentStep, 'agentStep');

    const result = await pool.query(
      `UPDATE harness_runs
       SET heartbeat_at = NOW(), agent_step = COALESCE($3, agent_step)
       WHERE id = $1
         AND runtime_id = $2
         AND status = 'running'
       RETURNING *`,
      [id, actor.runtimeId, normalisedAgentStep]
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('Active harness run not found');
    }
    return result.rows[0];
  }

  /**
   * Mark a running run as waiting for a human answer (fg-55). Idempotent: a
   * second question on the same run keeps the original `waiting_since`.
   */
  async markWaiting(runId) {
    const id = requiredUuid(runId, 'runId');
    const result = await pool.query(
      `UPDATE harness_runs
       SET waiting_since = COALESCE(waiting_since, NOW()),
           heartbeat_at = NOW()
       WHERE id = $1 AND status = 'running'
       RETURNING id, waiting_since`,
      [id]
    );
    if (result.rows.length === 0) {
      throw new NotFoundError('Active harness run not found');
    }
    return result.rows[0];
  }

  /**
   * Clear the waiting marker and add the elapsed wait to `waited_ms`, so the
   * wall-clock budget excludes human latency. Idempotent when not waiting.
   */
  async clearWaiting(runId) {
    const id = requiredUuid(runId, 'runId');
    const result = await pool.query(
      `UPDATE harness_runs
       SET waited_ms = waited_ms
             + CASE
                 WHEN waiting_since IS NULL THEN 0
                 ELSE GREATEST(0,
                   ROUND(EXTRACT(EPOCH FROM (NOW() - waiting_since)) * 1000))::bigint
               END,
           waiting_since = NULL
       WHERE id = $1
       RETURNING id, waiting_since, waited_ms`,
      [id]
    );
    if (result.rows.length === 0) {
      throw new NotFoundError('Harness run not found');
    }
    return result.rows[0];
  }

  /**
   * fg-140: automatically trigger the configured Jenkins job once per
   * project/job/published head. Best effort: Jenkins unavailability must
   * never turn a successful publish/finish into an error.
   */
  async maybeTriggerCiForRun(run) {
    if (!run || !run.head_sha || run.project_id == null || run.ticket_id == null) {
      return null;
    }
    try {
      // Lazy require avoids a module cycle with the CI broker.
      const CiIntegrationService = require('./CiIntegrationService');
      if (!CiIntegrationService.featureEnabled()) return null;
      return await CiIntegrationService.triggerBuildFromPublish({
        projectId: run.project_id,
        ticketId: run.ticket_id,
        headSha: run.head_sha,
        prUrl: run.pr_url || null,
        runtimeId: run.runtime_id || null,
      });
    } catch (error) {
      logger.warn(
        `Could not trigger Jenkins CI for ticket ${run.ticket_id} run ${run.id}: ${error.message}`
      );
      return null;
    }
  }

  /**
   * Finish a run and release its lease. Repeated finishes are idempotent and
   * return the already-terminal row, which makes crash recovery safe.
   *
   * <p>When the finished run carries publish evidence (head SHA or PR URL),
   * backfill a blank `tickets.branch_name` from the run's branch without
   * overwriting an existing branch value or touching PR/status evidence.</p>
   */
  async finishRun(runId, { status, error = null, headSha = null, prUrl = null } = {}) {
    const id = requiredUuid(runId, 'runId');
    if (!TERMINAL_RUN_STATUSES.includes(status)) {
      throw new ValidationError(
        `status must be one of: ${TERMINAL_RUN_STATUSES.join(', ')}`
      );
    }

    const result = await pool.query(
      `WITH finished AS (
         UPDATE harness_runs
         SET status = $2,
             error = $3,
             head_sha = COALESCE(NULLIF(BTRIM($4), ''), head_sha),
             pr_url = COALESCE(NULLIF(BTRIM($5), ''), pr_url),
             budget_reserved_usd = 0,
             heartbeat_at = NOW(),
             finished_at = NOW(),
             waiting_since = NULL,
             waited_ms = waited_ms
               + CASE
                   WHEN waiting_since IS NULL THEN 0
                   ELSE GREATEST(0,
                     ROUND(EXTRACT(EPOCH FROM (NOW() - waiting_since)) * 1000))::bigint
                 END
         WHERE id = $1 AND status = 'running' AND purpose <> 'task'
         RETURNING *
       ),
       released AS (
         DELETE FROM harness_leases WHERE run_id = $1
       ),
       branch_backfill AS (
         UPDATE tickets t
         SET branch_name = f.branch,
             updated_at = NOW()
         FROM finished f
         WHERE t.id = f.ticket_id
           AND t.status <> 'done'
           AND (
             NULLIF(BTRIM(f.head_sha), '') IS NOT NULL
             OR NULLIF(BTRIM(f.pr_url), '') IS NOT NULL
           )
           AND NULLIF(BTRIM(f.branch), '') IS NOT NULL
           AND NULLIF(BTRIM(t.branch_name), '') IS NULL
         RETURNING t.id
       ),
       expired_questions AS (
         UPDATE ticket_questions q
         SET status = 'expired'
         FROM finished f
         WHERE q.run_id = f.id AND q.status = 'pending'
         RETURNING q.id
       ),
       recipients AS (
         SELECT p.owner_id AS user_id
         FROM projects p
         JOIN finished f ON f.project_id = p.id
         WHERE p.owner_id IS NOT NULL
         UNION
         SELECT pm.user_id
         FROM project_memberships pm
         JOIN finished f ON f.project_id = pm.project_id
         JOIN roles r ON r.name = pm.role
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions perm ON perm.id = rp.permission_id
         WHERE perm.code = 'AGENT_READ'
       ),
       notified AS (
         INSERT INTO notifications
           (user_id, project_id, ticket_id, run_id, question_id, type, payload)
         SELECT recipients.user_id,
                f.project_id,
                f.ticket_id,
                f.id,
                NULL,
                CASE f.status
                  WHEN 'succeeded' THEN 'run_succeeded'
                  WHEN 'budget_exceeded' THEN 'budget_exceeded'
                  ELSE 'run_failed'
                END,
                jsonb_build_object(
                  'status', f.status,
                  'error', f.error,
                  'prUrl', f.pr_url,
                  'headSha', f.head_sha,
                  'ticketId', f.ticket_id)
         FROM finished f
         CROSS JOIN recipients
         RETURNING id
       )
       SELECT * FROM finished`,
      [id, status, error == null ? null : redactText(String(error)), headSha, prUrl]
    );

    if (result.rows.length > 0) {
      await this.recordTerminalEvent(result.rows[0]);
      await this.recordPrivacyBlock(result.rows[0]);
      await this.maybeTriggerCiForRun(result.rows[0]);
      return result.rows[0];
    }

    const existing = await this.getRun(id);
    if (existing.purpose === 'task') {
      throw new ConflictError('Task runs must use finishTaskRun');
    }
    if (TERMINAL_RUN_STATUSES.includes(existing.status)) {
      await this.recordTerminalEvent(existing);
      await this.recordPrivacyBlock(existing);
      await this.maybeTriggerCiForRun(existing);
      return existing;
    }
    throw new ConflictError('Harness run is not active');
  }

  async recordPrivacyBlock(run) {
    if (!run || !['failed', 'dead_letter'].includes(run.status) || !run.error) {
      return;
    }
    if (!/privacy|secret pattern|pii pattern|data class|local\/self-hosted|not allowed by the project privacy policy/i
      .test(String(run.error))) {
      return;
    }
    try {
      // Lazy require avoids the HarnessAuditService -> HarnessRunService cycle.
      const HarnessAuditService = require('./HarnessAuditService');
      await HarnessAuditService.recordPrivacy({
        projectId: run.project_id,
        runId: run.id,
        ticketId: run.ticket_id,
        runtimeId: run.runtime_id,
        actorId: run.runtime_id,
        action: 'run_blocked',
        reason: redactText(String(run.error)),
        actorType: 'runtime',
        dedupeKey: `privacy:run_blocked:${run.id}`,
      });
    } catch (error) {
      logger.warn(`Privacy block audit failed for run ${run.id}: ${error.message}`);
    }
  }

  /**
   * Best-effort terminal event for a finished run (fg-41). The supervisor
   * usually emits it first; this closes the timeline when the process died or
   * the event was lost. The service deduplicates by (run_id, type).
   */
  async recordTerminalEvent(run) {
    if (!run || !run.id) {
      return;
    }
    try {
      // Lazy require avoids the HarnessEventService -> HarnessRunService cycle.
      const HarnessEventService = require('./HarnessEventService');
      await HarnessEventService.ensureTerminalEvent({
        runId: run.id,
        status: run.status,
        error: run.error,
        headSha: run.head_sha,
        prUrl: run.pr_url,
      });
    } catch (eventError) {
      logger.warn(`Could not persist terminal event for run ${run.id}: ${eventError.message}`);
    }
  }

  /**
   * Mark the terminal event and billing backfill as durable so the reaper stops
   * retrying this run. Set only after both artifact steps succeed.
   */
  async markArtifactsFinalized(runId) {
    const id = requiredUuid(runId, 'runId');
    const result = await pool.query(
      `UPDATE harness_runs
       SET artifacts_finalized_at = NOW()
       WHERE id = $1
       RETURNING id, artifacts_finalized_at`,
      [id]
    );
    if (result.rows.length === 0) {
      throw new NotFoundError('Harness run not found');
    }
    return result.rows[0];
  }

  /**
   * Persist publish evidence while the run is still active. Writing the head
   * sha immediately after the push and the PR URL immediately after creation
   * lets startup recovery adopt a publish whose finish call was lost.
   */
  async recordPublish(runId, actorInput, { headSha = null, prUrl = null } = {}) {
    const id = requiredUuid(runId, 'runId');
    const actor = normaliseActor(actorInput);
    const normalisedHeadSha = headSha === null || headSha === undefined
      ? null
      : requiredString(headSha, 'headSha');
    const normalisedPrUrl = prUrl === null || prUrl === undefined
      ? null
      : requiredString(prUrl, 'prUrl');

    if (normalisedHeadSha === null && normalisedPrUrl === null) {
      throw new ValidationError('headSha or prUrl is required');
    }

    const result = await pool.query(
      `UPDATE harness_runs
       SET head_sha = COALESCE($3, head_sha),
           pr_url = COALESCE($4, pr_url),
           heartbeat_at = NOW()
       WHERE id = $1
         AND runtime_id = $2
         AND status = 'running'
         AND purpose <> 'task'
       RETURNING *`,
      [id, actor.runtimeId, normalisedHeadSha, normalisedPrUrl]
    );

    if (result.rows.length === 0) {
      throw new NotFoundError('Active harness run not found');
    }
    // Wait for finishRun (after PR URL/ticket update) before auto-triggering:
    // recordPublish can arrive twice (head SHA, then PR URL) while the PR URL
    // is still null and the first trigger would omit PR_URL.
    return result.rows[0];
  }

  /**
   * Explicitly return a ticket to backlog after its run failed, but only when
   * it is safe: the run is terminal **and recorded no PR URL or head sha**, no
   * other run for the ticket has publish evidence, the ticket is still
   * in_progress and it has no PR. This guard stops a published run from
   * resetting a reviewed ticket.
   *
   * <p>Agent callers may release only `failed` runs. Dead-letter runs are a
   * manual hold and require the operator route, which sets
   * {@code allowDeadLetter}.</p>
   */
  async releaseTicketForRun(runId, { runtimeId = null, allowDeadLetter = false } = {}) {
    const id = requiredUuid(runId, 'runId');
    const actor = runtimeId === null ? null : normaliseActor({ runtimeId });
    const statusPredicate = allowDeadLetter
      ? "r.status IN ('failed', 'dead_letter', 'budget_exceeded')"
      : "r.status IN ('failed', 'budget_exceeded')";

    const result = await pool.query(
      `WITH run AS (
         SELECT r.id, r.ticket_id, r.runtime_id
         FROM harness_runs r
         WHERE r.id = $1
           AND r.purpose <> 'task'
           AND ${statusPredicate}
           AND NULLIF(BTRIM(r.pr_url), '') IS NULL
           AND NULLIF(BTRIM(r.head_sha), '') IS NULL
           AND ($2::bigint IS NULL OR r.runtime_id = $2)
           AND NOT EXISTS (
             SELECT 1 FROM harness_runs other
             WHERE other.ticket_id = r.ticket_id
               AND other.id <> r.id
               AND (
                 NULLIF(BTRIM(other.pr_url), '') IS NOT NULL
                 OR NULLIF(BTRIM(other.head_sha), '') IS NOT NULL
               )
           )
       )
       UPDATE tickets t
       SET assigned_runtime_id = NULL,
           locked_at = NULL,
           status = 'backlog',
           phase = ${phaseForStatusSql('backlog')}
       FROM run
       WHERE t.id = run.ticket_id
         AND t.status = 'in_progress'
         AND t.assigned_runtime_id = run.runtime_id
         AND NULLIF(BTRIM(t.pr_url), '') IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM harness_runs other
           WHERE other.ticket_id = run.ticket_id AND other.status = 'running'
         )
       RETURNING t.*`,
      [id, actor ? actor.runtimeId : null]
    );

    return result.rows[0] || null;
  }

  /**
   * Reconcile one terminal run with its ticket.
   *
   * Adopting a published run and releasing a failed run are deliberately
   * separate from finishing the run: the reaper may die between those steps.
   * Only a run whose `reconciled_at` is still NULL can change a ticket, so
   * repeated or concurrent calls cannot re-apply an old state. The `marked`
   * CTE is the concurrency gate: ticket CTEs depend on it, and only the
   * statement that flips the marker can proceed.
   *
   * Only the latest run for a ticket may touch it. Older runs are marked
   * reconciled (and promoted to succeeded when they recorded publish evidence)
   * but never release a ticket for a newer run or overwrite a newer ticket PR.
   *
   * - A run with a stored PR URL or head SHA is adopted: a missing ticket PR
   *   is filled, an existing different PR is kept, and in_progress/backlog
   *   tickets move to review. A branch-only run leaves `pr_url` NULL. Done
   *   tickets are never changed.
   * - `purpose='fix'` runs are never adopted or released here: their ticket is
   *   owned by the fix completion/recovery flow (D14), which moves it to
   *   review with the fix head. They are still marked reconciled and finalized.
   * - A `purpose='fix'` run is only `needs_operator` when it is `dead_letter`
   *   or its fix request is no longer queued/claimed/fixing. A normal failed
   *   attempt is requeued by `fix/fail` (#291), so it must not page an operator.
   * - A failed run with no PR or head evidence releases the ticket only when it
   *   is in_progress with no PR and no newer run exists.
   * - A dead_letter run is a manual-recovery state: it is never auto-released,
   *   so the ticket stays in_progress and needs_operator is reported.
   */
  async reconcileRun(runId) {
    const id = requiredUuid(runId, 'runId');

    const result = await pool.query(
      `WITH run AS (
         SELECT r.id,
                r.project_id,
                r.ticket_id,
                r.runtime_id,
                r.started_at,
                r.status,
                r.purpose,
                r.fix_request_id,
                NULLIF(BTRIM(r.branch), '') AS branch,
                NULLIF(BTRIM(r.pr_url), '') AS pr_url,
                NULLIF(BTRIM(r.head_sha), '') AS head_sha,
                t.status AS ticket_status,
                NOT EXISTS (
                  SELECT 1
                  FROM harness_runs newer
                  WHERE newer.ticket_id = r.ticket_id
                    AND newer.id <> r.id
                    AND (newer.started_at, newer.id) > (r.started_at, r.id)
                ) AS is_latest
         FROM harness_runs r
         JOIN tickets t ON t.id = r.ticket_id
         WHERE r.id = $1 AND r.status <> 'running' AND r.purpose <> 'task'
       ),
       marked AS (
         UPDATE harness_runs
         SET reconciled_at = NOW(),
             status = CASE
               WHEN status IN ('failed', 'dead_letter', 'budget_exceeded')
                 AND (
                   NULLIF(BTRIM(pr_url), '') IS NOT NULL
                   OR NULLIF(BTRIM(head_sha), '') IS NOT NULL
                 )
               THEN 'succeeded'
               ELSE status
             END,
             finished_at = CASE
               WHEN status IN ('failed', 'dead_letter', 'budget_exceeded')
                 AND (
                   NULLIF(BTRIM(pr_url), '') IS NOT NULL
                   OR NULLIF(BTRIM(head_sha), '') IS NOT NULL
                 )
               THEN COALESCE(finished_at, NOW())
               ELSE finished_at
             END
         WHERE id = $1
           AND status <> 'running'
           AND reconciled_at IS NULL
         RETURNING id
       ),
       superseded AS (
         UPDATE harness_runs old
         SET reconciled_at = NOW(),
             status = CASE
               WHEN old.status IN ('failed', 'dead_letter', 'budget_exceeded')
                 AND (
                   NULLIF(BTRIM(old.pr_url), '') IS NOT NULL
                   OR NULLIF(BTRIM(old.head_sha), '') IS NOT NULL
                 )
               THEN 'succeeded'
               ELSE old.status
             END,
             finished_at = CASE
               WHEN old.status IN ('failed', 'dead_letter', 'budget_exceeded')
                 AND (
                   NULLIF(BTRIM(old.pr_url), '') IS NOT NULL
                   OR NULLIF(BTRIM(old.head_sha), '') IS NOT NULL
                 )
               THEN COALESCE(old.finished_at, NOW())
               ELSE old.finished_at
             END
         FROM run, marked
         WHERE marked.id = run.id
           AND old.ticket_id = run.ticket_id
           AND old.id <> run.id
           AND old.status <> 'running'
           AND old.reconciled_at IS NULL
           AND (old.started_at, old.id) < (run.started_at, run.id)
         RETURNING old.id
       ),
       adopted AS (
         UPDATE tickets t
         SET pr_url = CASE
               WHEN NULLIF(BTRIM(t.pr_url), '') IS NULL THEN run.pr_url
               ELSE t.pr_url
             END,
             branch_name = CASE
               WHEN NULLIF(BTRIM(t.branch_name), '') IS NULL
                 AND run.branch IS NOT NULL
               THEN run.branch
               ELSE t.branch_name
             END,
             status = CASE
               WHEN t.status IN ('in_progress', 'backlog') THEN 'review'
               ELSE t.status
             END,
             phase = CASE
               WHEN t.status IN ('in_progress', 'backlog')
                 THEN ${phaseForStatusSql('review')}
               ELSE t.phase
             END
         FROM run, marked
         WHERE marked.id = run.id
           AND run.is_latest
           AND run.purpose <> 'fix'
           AND (run.pr_url IS NOT NULL OR run.head_sha IS NOT NULL)
           AND t.id = run.ticket_id
           AND t.status <> 'done'
           AND NOT EXISTS (
             SELECT 1 FROM harness_runs other
             WHERE other.ticket_id = run.ticket_id
               AND other.status = 'running'
           )
         RETURNING t.id
       ),
       fix_branch_backfill AS (
         UPDATE tickets t
         SET branch_name = run.branch,
             updated_at = NOW()
         FROM run, marked
         WHERE marked.id = run.id
           AND run.is_latest
           AND run.purpose = 'fix'
           AND (run.pr_url IS NOT NULL OR run.head_sha IS NOT NULL)
           AND run.branch IS NOT NULL
           AND t.id = run.ticket_id
           AND t.status <> 'done'
           AND NULLIF(BTRIM(t.branch_name), '') IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM harness_runs other
             WHERE other.ticket_id = run.ticket_id
               AND other.status = 'running'
           )
         RETURNING t.id
       ),
       released AS (
         UPDATE tickets t
         SET assigned_runtime_id = NULL,
             locked_at = NULL,
             status = 'backlog',
             phase = ${phaseForStatusSql('backlog')}
         FROM run, marked
         WHERE marked.id = run.id
           AND run.is_latest
           AND run.purpose <> 'fix'
           AND run.status IN ('failed', 'budget_exceeded')
           AND run.pr_url IS NULL
           AND run.head_sha IS NULL
           AND t.id = run.ticket_id
           AND t.assigned_runtime_id = run.runtime_id
           AND t.status = 'in_progress'
           AND NULLIF(BTRIM(t.pr_url), '') IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM harness_runs other
             WHERE other.ticket_id = run.ticket_id
               AND other.id <> run.id
               AND (
                 NULLIF(BTRIM(other.pr_url), '') IS NOT NULL
                 OR NULLIF(BTRIM(other.head_sha), '') IS NOT NULL
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM harness_runs other
             WHERE other.ticket_id = run.ticket_id
               AND other.status = 'running'
           )
         RETURNING t.id
       )
       SELECT run.id AS run_id,
              run.project_id,
              run.ticket_id,
              run.runtime_id,
              run.head_sha,
              run.pr_url,
              run.status AS run_status,
              (marked.id IS NOT NULL) AS marked,
              (
                marked.id IS NOT NULL
                AND (run.pr_url IS NOT NULL OR run.head_sha IS NOT NULL)
                AND run.status IN ('failed', 'dead_letter', 'budget_exceeded')
              ) AS promoted,
              (adopted.id IS NOT NULL) AS adopted,
              (released.id IS NOT NULL) AS released,
              (
                marked.id IS NOT NULL
                AND run.is_latest
                AND run.ticket_status = 'in_progress'
                AND adopted.id IS NULL
                AND released.id IS NULL
                -- A fix run owned by the fix flow is not an operator hold:
                -- a failed attempt is requeued with backoff (#291) and an
                -- escalation moves the ticket to human_approval. Only a
                -- dead_letter run or a terminal request with no active retry
                -- is left for a human.
                AND (
                  run.purpose <> 'fix'
                  OR run.status = 'dead_letter'
                  OR NOT EXISTS (
                    SELECT 1
                    FROM ticket_fix_requests fr
                    WHERE fr.id = run.fix_request_id
                      AND fr.state IN ('queued', 'claimed', 'fixing')
                  )
                )
              ) AS needs_operator
       FROM run
       LEFT JOIN marked ON TRUE
       LEFT JOIN adopted ON TRUE
       LEFT JOIN released ON TRUE`,
      [id]
    );

    const summary = result.rows[0] || null;
    if (summary
        && summary.marked
        && (summary.adopted || summary.promoted)
        && summary.head_sha) {
      // Crash recovery: if the process died between publish evidence and
      // finishRun, trigger Jenkins CI once after the reconciled run is adopted.
      await this.maybeTriggerCiForRun({
        id: summary.run_id,
        project_id: summary.project_id,
        ticket_id: summary.ticket_id,
        runtime_id: summary.runtime_id,
        head_sha: summary.head_sha,
        pr_url: summary.pr_url,
        status: summary.run_status,
      });
    }
    if (summary) {
      // SQL adoption/release bypasses TicketService/PhaseService hooks; keep
      // the QA queue aligned and supersede old SHAs when a new head is adopted.
      try {
        const QaVerificationService = require('./QaVerificationService');
        if (summary.adopted) {
          await QaVerificationService.enqueueForTicket(summary.ticket_id);
        } else if (summary.released) {
          await QaVerificationService.cancelForTicket(
            summary.ticket_id, 'ticket_not_review');
        }
      } catch (error) {
        logger.debug?.(`QA sync skipped for reconciled run ${summary.run_id}: ${error.message}`);
      }
    }
    return summary;
  }

  /**
   * Workspace paths that cleanup must not touch: running runs and any run with
   * an unexpired lease. The agent uses this before pruning local clone dirs.
   */
  async listActiveWorkspacePathsForActor(actorInput) {
    const actor = normaliseActor(actorInput);
    const ownerClause = 'r.runtime_id = $1';

    // Fail closed: a running/leased run without a recorded path may have a
    // workspace we cannot protect, so cleanup must skip entirely.
    const incomplete = await pool.query(
      `SELECT 1
       FROM harness_runs r
       WHERE ${ownerClause}
         AND (
           r.status = 'running'
           OR EXISTS (
             SELECT 1 FROM harness_leases l
              WHERE l.run_id = r.id AND l.expires_at > NOW()
           )
           OR EXISTS (
             SELECT 1 FROM harness_task_leases tl
              WHERE tl.run_id = r.id AND tl.expires_at > NOW()
           )
         )
         AND NULLIF(BTRIM(r.workspace_path), '') IS NULL
       LIMIT 1`,
      [actor.runtimeId]
    );
    if (incomplete.rows.length > 0) {
      throw new ConflictError(
        'Active harness run has no recorded workspace path; refusing cleanup');
    }

    const result = await pool.query(
      `SELECT DISTINCT r.workspace_path
       FROM harness_runs r
       WHERE ${ownerClause}
         AND NULLIF(BTRIM(r.workspace_path), '') IS NOT NULL
         AND (
           r.status = 'running'
           OR EXISTS (
             SELECT 1 FROM harness_leases l
              WHERE l.run_id = r.id AND l.expires_at > NOW()
           )
           OR EXISTS (
             SELECT 1 FROM harness_task_leases tl
              WHERE tl.run_id = r.id AND tl.expires_at > NOW()
           )
         )
       ORDER BY r.workspace_path`,
      [actor.runtimeId]
    );
    return result.rows.map((row) => row.workspace_path);
  }

  /**
   * The newest pending terminal run per ticket. Sweeping this list makes the
   * reaper crash-safe: `reconciled_at` is only set after the ticket update, and
   * older runs are marked as superseded when the newest one is reconciled.
   * Reconciliation itself performs the concurrency check, so this query does
   * not rely on row locks that would end with the autocommit statement.
   */
  async listTerminalRunsForReconcile(limit = 50) {
    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 1000) {
      throw new ValidationError('limit must be an integer between 1 and 1000');
    }

    const result = await pool.query(
      `SELECT DISTINCT ON (ticket_id) id
       FROM harness_runs
       WHERE status <> 'running'
         AND purpose <> 'task'
         AND (reconciled_at IS NULL OR artifacts_finalized_at IS NULL)
       ORDER BY ticket_id, started_at DESC, id DESC
       LIMIT $1`,
      [parsedLimit]
    );
    return result.rows.map((row) => row.id);
  }

  /**
   * Operator action (fg-33 FR10 / fg-179): force-clean-restart a stuck run.
   *
   * Explicit confirmation and a caller idempotency key are required. Inside
   * one transaction the run row is locked, an existing audit replay is
   * returned without mutation, active ticket/task leases are deleted, a live
   * or dead-letter run is terminated as `failed`, pending questions expire and
   * the append-only `audit.operator` event is written with the actor/reason.
   * Publish evidence columns are never overwritten and the normal
   * reconcileRun path applies all publish/review/fix/QA guards afterwards.
   */
  async forceCleanRestart(runId, {
    reason,
    confirm,
    idempotencyKey,
    actor = null,
  } = {}) {
    const id = requiredUuid(runId, 'runId');
    if (confirm !== true) {
      throw new ValidationError('confirm must be true to force-clean-restart a harness run');
    }
    if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500) {
      throw new ValidationError('reason must be between 3 and 500 characters');
    }
    if (
      typeof idempotencyKey !== 'string'
      || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey.trim())
    ) {
      throw new ValidationError('idempotencyKey must be 8-128 safe characters');
    }
    const safeReason = redactText(reason.trim());
    const key = idempotencyKey.trim();
    const dedupeKey = `force-clean-restart:${id}:${key}`;
    const HarnessAuditService = require('./HarnessAuditService');

    const client = await pool.connect();
    let outcome = null;
    let runPurpose = null;
    try {
      await client.query('BEGIN');
      const runResult = await client.query(
        'SELECT * FROM harness_runs WHERE id = $1 FOR UPDATE',
        [id]
      );
      const run = runResult.rows[0];
      if (!run) throw new NotFoundError('Harness run not found');
      runPurpose = run.purpose || 'build';

      const replay = await client.query(
        `SELECT * FROM harness_events
         WHERE type = 'audit.operator'
           AND run_id = $1
           AND payload->>'action' = 'force_clean_restart'
           AND payload->>'idempotencyKey' = $2
         ORDER BY created_at ASC, event_id ASC
         LIMIT 1`,
        [id, key]
      );
      if (replay.rows.length > 0) {
        const event = replay.rows[0];
        await client.query('COMMIT');
        const stored = event.payload?.result && typeof event.payload.result === 'object'
          ? event.payload.result
          : {};
        return { ...stored, audit_event_id: event.event_id, idempotent_replay: true };
      }

      const leaseResult = await client.query(
        'DELETE FROM harness_leases WHERE run_id = $1 RETURNING ticket_id',
        [id]
      );
      const taskLeaseResult = await client.query(
        `DELETE FROM harness_task_leases
         WHERE run_id = $1
         RETURNING work_task_id, ticket_id`,
        [id]
      );
      const clearedLeases = leaseResult.rows ? leaseResult.rows.length : 0;
      const clearedTaskLeases = taskLeaseResult.rows ? taskLeaseResult.rows.length : 0;
      const hasActiveLease = clearedLeases + clearedTaskLeases > 0;

      if (run.status === 'succeeded') {
        if (!hasActiveLease) {
          throw new ConflictError('Harness run has already succeeded');
        }
      } else if (run.status !== 'running' && run.status !== 'dead_letter') {
        if (!hasActiveLease) {
          throw new ConflictError('Harness run is already terminal and has no active lease');
        }
      }

      let updatedRun = run;
      if (run.status === 'running' || run.status === 'dead_letter') {
        const updatedResult = await client.query(
          `WITH updated AS (
             UPDATE harness_runs
             SET status = 'failed',
                 error = $2,
                 budget_reserved_usd = 0,
                 finished_at = NOW(),
                 waiting_since = NULL,
                 waited_ms = waited_ms
                   + CASE
                       WHEN waiting_since IS NULL THEN 0
                       ELSE GREATEST(0,
                         ROUND(EXTRACT(EPOCH FROM (NOW() - waiting_since)) * 1000))::bigint
                     END,
                 reconciled_at = NULL
             WHERE id = $1
               AND status IN ('running', 'dead_letter')
             RETURNING *
           ),
           expired_questions AS (
             UPDATE ticket_questions q
             SET status = 'expired'
             FROM updated u
             WHERE q.run_id = u.id AND q.status = 'pending'
             RETURNING q.id
           )
           SELECT * FROM updated`,
          [id, safeReason]
        );
        if (updatedResult.rows.length > 0) {
          updatedRun = updatedResult.rows[0];
        }
      }

      const workTaskId = run.work_task_id
        || (taskLeaseResult.rows[0] && taskLeaseResult.rows[0].work_task_id)
        || null;
      let workTask = null;
      if (workTaskId) {
        const taskResult = await client.query(
          `UPDATE work_tasks
           SET status = CASE
                 WHEN attempts > max_retries THEN 'dead_letter'
                 ELSE 'pending'
               END,
               error_code = CASE
                 WHEN attempts > max_retries THEN 'RETRY_LIMIT'
                 ELSE 'OPERATOR_FORCE_CLEAN_RESTART'
               END,
               claim_lease_id = NULL,
               claimed_runtime_id = NULL,
               finished_at = CASE
                 WHEN attempts > max_retries THEN COALESCE(finished_at, NOW())
                 ELSE finished_at
               END,
               updated_at = NOW()
           WHERE id = $1 AND status IN ('claiming', 'running')
           RETURNING id, status, error_code`,
          [workTaskId]
        );
        workTask = taskResult.rows[0] || null;
      }

      const publishEvidencePreserved = Boolean(
        (run.head_sha && String(run.head_sha).trim() !== '')
        || (run.pr_url && String(run.pr_url).trim() !== '')
      );
      const result = {
        action: 'force_clean_restart',
        run_id: id,
        ticket_id: run.ticket_id ?? null,
        project_id: run.project_id ?? null,
        runtime_id: run.runtime_id ?? null,
        previous_status: run.status,
        status: updatedRun.status,
        reason: safeReason,
        idempotency_key: key,
        cleared_leases: clearedLeases,
        cleared_task_leases: clearedTaskLeases,
        work_task_id: workTaskId,
        work_task_status: workTask ? workTask.status : null,
        work_task_error_code: workTask ? workTask.error_code : null,
        publish_evidence_preserved: publishEvidencePreserved,
        head_sha: run.head_sha || null,
        pr_url: run.pr_url || null,
      };

      const event = await HarnessAuditService.recordOperator({
        action: 'force_clean_restart',
        runId: id,
        projectId: run.project_id || null,
        ticketId: run.ticket_id ?? null,
        runtimeId: run.runtime_id ?? null,
        actorType: actor && actor.type ? actor.type : 'user',
        actorId: actor && actor.id != null ? actor.id : null,
        reason: safeReason,
        dedupeKey,
        payload: { idempotencyKey: key, result },
        db: client,
      });
      await client.query('COMMIT');
      outcome = {
        ...result,
        audit_event_id: event.event_id,
        idempotent_replay: false,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    let reconciled = null;
    if (outcome && runPurpose !== 'task') {
      try {
        reconciled = await this.reconcileRun(id);
      } catch (error) {
        logger.warn(
          `Force clean restart reconcile failed for run ${id}: ${error.message}`
        );
      }
    }
    return { ...outcome, reconciled };
  }

  /**
   * Operator action: stop a run and hand its ticket to manual recovery.
   * A running run loses its lease immediately. The next sweep may adopt
   * publish evidence, but a dead_letter run is never auto-released: the ticket
   * stays in_progress and is reported as needs_operator.
   */
  async deadLetterRun(runId, { error = null } = {}) {
    const id = requiredUuid(runId, 'runId');
    const reason = error === null || error === undefined
      ? 'dead-lettered by operator'
      : redactText(requiredString(error, 'error'));

    const result = await pool.query(
      `WITH updated AS (
         UPDATE harness_runs
         SET status = 'dead_letter',
             error = $2,
             budget_reserved_usd = 0,
             finished_at = COALESCE(finished_at, NOW()),
             reconciled_at = NULL
         WHERE id = $1
           AND purpose <> 'task'
           AND (
             status <> 'succeeded'
             OR (
               NULLIF(BTRIM(pr_url), '') IS NULL
               AND NULLIF(BTRIM(head_sha), '') IS NULL
             )
           )
         RETURNING *
       ),
       deleted AS (
         DELETE FROM harness_leases WHERE run_id = $1
       )
       SELECT * FROM updated`,
      [id, reason]
    );

    if (result.rows.length === 0) {
      const existing = await this.getRun(id);
      if (existing.purpose === 'task') {
        throw new ConflictError('Task runs must use deadLetterTaskRun');
      }
      if (existing.status === 'succeeded') {
        throw new ConflictError(
          'Cannot dead-letter a succeeded harness run with publish evidence');
      }
      return existing;
    }
    return result.rows[0];
  }

  /**
   * Operator action: explicitly adopt a terminal run that recorded a PR.
   * Reuses the same latest-run/ticket guards as the reaper.
   */
  async adoptPublishedRun(runId, { prUrl = null } = {}) {
    const run = await this.getRun(runId);
    if (run.status === 'running') {
      throw new ConflictError('Harness run is still active');
    }

    const operatorPrUrl = prUrl === null || prUrl === undefined
      ? null
      : requiredString(prUrl, 'prUrl');
    const runPrUrl = run.pr_url && String(run.pr_url).trim() !== ''
      ? String(run.pr_url).trim()
      : null;
    if (operatorPrUrl && runPrUrl && operatorPrUrl !== runPrUrl) {
      throw new ConflictError(
        'Run already has a different PR URL; refusing to overwrite it');
    }

    const evidence = operatorPrUrl || runPrUrl;

    if (!evidence) {
      if (run.head_sha && String(run.head_sha).trim() !== '') {
        throw new ValidationError(
          'Run has a head sha but no PR URL; provide the operator-verified prUrl');
      }
      throw new ValidationError('Harness run has no publish evidence to adopt');
    }

    // Persist/confirm the evidence and make the run reconcilable again. An
    // operator may be recovering a run that a sweep marked reconciled without
    // adopting. The normal latest-run/ticket-PR guards still prevent regressions.
    await pool.query(
      `UPDATE harness_runs
       SET pr_url = COALESCE($2, pr_url), reconciled_at = NULL
       WHERE id = $1 AND status <> 'running'`,
      [runId, evidence]
    );

    return this.reconcileRun(runId);
  }

  /**
   * Claim or renew a ticket lease. Returns null when another run holds an
   * unexpired lease. A run may always re-claim its own lease.
   */
  async claimLease({ ticketId, runId, runtimeId = null, ttlSeconds } = {}) {
    const normalisedTicketId = positiveInteger(ticketId, 'ticketId');
    const normalisedRunId = requiredUuid(runId, 'runId');
    const actor = normaliseActor({ runtimeId });
    const ttl = leaseSeconds(ttlSeconds);

    const result = await pool.query(
      `INSERT INTO harness_leases
         (ticket_id, run_id, runtime_id, expires_at, updated_at)
       SELECT $1, $2, $3, NOW() + ($4::int * INTERVAL '1 second'), NOW()
       WHERE EXISTS (
         SELECT 1
         FROM harness_runs r
         JOIN tickets t ON t.id = r.ticket_id
         WHERE r.id = $2
           AND r.ticket_id = $1
           AND r.runtime_id = $3
           AND r.status = 'running'
           AND t.status = 'in_progress'
           AND t.assigned_runtime_id = $3
           AND NOT EXISTS (
             SELECT 1 FROM harness_kill_switches k
             WHERE k.enabled = TRUE
               AND (k.scope = 'global'
                    OR (k.scope = 'project' AND k.project_id = t.project_id))
           )
       )
       ON CONFLICT (ticket_id) DO UPDATE
       SET run_id = EXCLUDED.run_id,
           runtime_id = EXCLUDED.runtime_id,
           expires_at = EXCLUDED.expires_at,
           updated_at = NOW()
       WHERE harness_leases.expires_at < NOW()
          OR harness_leases.run_id = EXCLUDED.run_id
       RETURNING *`,
      [normalisedTicketId, normalisedRunId, actor.runtimeId, ttl]
    );

    return result.rows[0] || null;
  }

  async renewLease({ ticketId, runId, runtimeId = null, ttlSeconds } = {}) {
    const normalisedTicketId = positiveInteger(ticketId, 'ticketId');
    const normalisedRunId = requiredUuid(runId, 'runId');
    const actor = normaliseActor({ runtimeId });
    const ttl = leaseSeconds(ttlSeconds);

    const result = await pool.query(
      `UPDATE harness_leases l
       SET expires_at = NOW() + ($4::int * INTERVAL '1 second'),
           updated_at = NOW()
       FROM harness_runs r
       JOIN tickets t ON t.id = r.ticket_id
       WHERE l.ticket_id = $1
         AND l.run_id = $2
         AND l.runtime_id = $3
         AND l.runtime_id = r.runtime_id
         AND l.expires_at > NOW()
         AND l.ticket_id = r.ticket_id
         AND r.id = l.run_id
         AND r.status = 'running'
         AND t.status = 'in_progress'
         AND t.assigned_runtime_id = $3
         AND NOT EXISTS (
           SELECT 1 FROM harness_kill_switches k
           WHERE k.enabled = TRUE
             AND (k.scope = 'global'
                  OR (k.scope = 'project' AND k.project_id = t.project_id))
         )
       RETURNING l.*`,
      [normalisedTicketId, normalisedRunId, actor.runtimeId, ttl]
    );

    return result.rows[0] || null;
  }

  async releaseLease(ticketId, runId) {
    const normalisedTicketId = positiveInteger(ticketId, 'ticketId');
    const normalisedRunId = requiredUuid(runId, 'runId');

    const result = await pool.query(
      `DELETE FROM harness_leases
       WHERE ticket_id = $1 AND run_id = $2
       RETURNING *`,
      [normalisedTicketId, normalisedRunId]
    );

    return result.rows.length > 0;
  }

  /**
   * Atomically expire stale leases and fail their runs. Safe to run from every
   * agent: expired rows are locked with SKIP LOCKED, so one reaper wins.
   *
   * Runs that have no lease row (crash between startRun and claimLease, or a
   * lease stolen after expiry) are reaped once their heartbeat is stale. The
   * partial unique index prevents a second live run for the same ticket.
   *
   * Runs with a stored PR URL or head SHA are marked `succeeded`, not failed,
   * so reaping never disagrees with publish evidence. Returns every reaped
   * row, including whether this call failed the run. Ticket changes belong in
   * `reconcileRun`, which re-checks the run/ticket/PR guards after this
   * statement.
   */
  async reapExpiredLeases(limit = 50, orphanAfterSeconds = DEFAULT_ORPHAN_AFTER_SECONDS) {
    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 1000) {
      throw new ValidationError('limit must be an integer between 1 and 1000');
    }
    const parsedOrphanAfter = Number(orphanAfterSeconds);
    if (
      !Number.isInteger(parsedOrphanAfter) ||
      parsedOrphanAfter < 1 ||
      parsedOrphanAfter > MAX_LEASE_SECONDS
    ) {
      throw new ValidationError(
        `orphanAfterSeconds must be an integer between 1 and ${MAX_LEASE_SECONDS}`
      );
    }

    const result = await pool.query(
      `WITH expired AS (
         SELECT ticket_id, run_id
         FROM harness_leases
         WHERE expires_at < NOW()
         ORDER BY expires_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       ),
       deleted AS (
         DELETE FROM harness_leases l
         USING expired e
         WHERE l.ticket_id = e.ticket_id
         RETURNING l.ticket_id, l.run_id, l.runtime_id
       ),
       failed AS (
         UPDATE harness_runs r
         SET status = CASE
               WHEN NULLIF(BTRIM(r.pr_url), '') IS NOT NULL THEN 'succeeded'
               WHEN NULLIF(BTRIM(r.head_sha), '') IS NOT NULL THEN 'succeeded'
               ELSE 'failed'
             END,
             budget_reserved_usd = 0,
             finished_at = NOW(),
             error = CASE
               WHEN NULLIF(BTRIM(r.pr_url), '') IS NOT NULL THEN r.error
               WHEN NULLIF(BTRIM(r.head_sha), '') IS NOT NULL THEN r.error
               ELSE COALESCE(r.error, 'lease expired without heartbeat')
             END
         FROM deleted d
         WHERE r.id = d.run_id
           AND r.status = 'running'
           AND r.purpose <> 'task'
         RETURNING r.id, r.ticket_id, r.runtime_id, r.status
       ),
       task_expired AS (
         SELECT work_task_id, run_id
         FROM harness_task_leases
         WHERE expires_at < NOW()
         ORDER BY expires_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       ),
       task_deleted AS (
         DELETE FROM harness_task_leases l
         USING task_expired e
         WHERE l.work_task_id = e.work_task_id
         RETURNING l.work_task_id, l.run_id, l.runtime_id, l.ticket_id
       ),
       task_failed AS (
         UPDATE harness_runs r
         SET status = 'failed',
             budget_reserved_usd = 0,
             finished_at = NOW(),
             waiting_since = NULL,
             error = COALESCE(r.error, 'task lease expired without heartbeat')
         FROM task_deleted d
         WHERE r.id = d.run_id
           AND r.status = 'running'
           AND r.purpose = 'task'
         RETURNING r.id, r.ticket_id, r.runtime_id, r.status, r.work_task_id
       ),
       task_updated AS (
         UPDATE work_tasks t
         SET status = CASE
               WHEN t.attempts > t.max_retries THEN 'dead_letter'
               ELSE 'pending'
             END,
             error_code = CASE
               WHEN t.attempts > t.max_retries THEN 'RETRY_LIMIT'
               ELSE 'LEASE_EXPIRED'
             END,
             claim_lease_id = NULL,
             claimed_runtime_id = NULL,
             finished_at = CASE
               WHEN t.attempts > t.max_retries THEN COALESCE(t.finished_at, NOW())
               ELSE t.finished_at
             END,
             updated_at = NOW()
         FROM task_failed f
         WHERE t.id = f.work_task_id
           AND t.status IN ('claiming', 'running')
         RETURNING t.id
       ),
       orphaned AS (
         SELECT r.id, r.ticket_id, r.runtime_id
         FROM harness_runs r
         WHERE r.status = 'running'
           AND NOT EXISTS (SELECT 1 FROM harness_leases l WHERE l.run_id = r.id)
           AND NOT EXISTS (SELECT 1 FROM harness_task_leases tl WHERE tl.run_id = r.id)
           AND r.heartbeat_at < NOW() - ($2::int * INTERVAL '1 second')
         ORDER BY r.heartbeat_at
         LIMIT $1
         FOR UPDATE OF r SKIP LOCKED
       ),
       orphan_failed AS (
         UPDATE harness_runs r
         SET status = CASE
               WHEN r.purpose = 'task' THEN 'failed'
               WHEN NULLIF(BTRIM(r.pr_url), '') IS NOT NULL THEN 'succeeded'
               WHEN NULLIF(BTRIM(r.head_sha), '') IS NOT NULL THEN 'succeeded'
               ELSE 'failed'
             END,
             budget_reserved_usd = 0,
             finished_at = NOW(),
             waiting_since = NULL,
             error = CASE
               WHEN r.purpose = 'task' THEN COALESCE(r.error, 'task run has no lease and heartbeat is stale')
               WHEN NULLIF(BTRIM(r.pr_url), '') IS NOT NULL THEN r.error
               WHEN NULLIF(BTRIM(r.head_sha), '') IS NOT NULL THEN r.error
               ELSE COALESCE(r.error, 'run has no lease and heartbeat is stale')
             END
         FROM orphaned o
         WHERE r.id = o.id
         RETURNING r.id, r.ticket_id, r.runtime_id, r.status
       ),
       expired_questions AS (
         UPDATE ticket_questions q
         SET status = 'expired'
         FROM deleted d
         WHERE q.run_id = d.run_id AND q.status = 'pending'
         RETURNING q.id
       ),
       orphan_questions AS (
         UPDATE ticket_questions q
         SET status = 'expired'
         FROM orphan_failed o
         WHERE q.run_id = o.id AND q.status = 'pending'
         RETURNING q.id
       )
       SELECT d.ticket_id,
              d.run_id,
              d.runtime_id,
              COALESCE(f.status = 'failed', FALSE) AS run_failed
       FROM deleted d
       LEFT JOIN failed f ON f.id = d.run_id
       UNION ALL
       SELECT td.ticket_id,
              td.run_id,
              td.runtime_id,
              COALESCE(tf.status = 'failed', FALSE) AS run_failed
       FROM task_deleted td
       LEFT JOIN task_failed tf ON tf.id = td.run_id
       UNION ALL
       SELECT o.ticket_id,
              o.id AS run_id,
              o.runtime_id,
              (o.status = 'failed') AS run_failed
       FROM orphan_failed o`,
      [parsedLimit, parsedOrphanAfter]
    );

    return result.rows;
  }
}

module.exports = new HarnessRunService();
module.exports.HarnessRunService = HarnessRunService;
module.exports.RUN_STATUSES = RUN_STATUSES;
module.exports.TERMINAL_RUN_STATUSES = TERMINAL_RUN_STATUSES;
module.exports.HARNESS_STEPS = HARNESS_STEPS;
module.exports.DEFAULT_LEASE_SECONDS = DEFAULT_LEASE_SECONDS;
module.exports.MAX_LEASE_SECONDS = MAX_LEASE_SECONDS;
module.exports.DEFAULT_ORPHAN_AFTER_SECONDS = DEFAULT_ORPHAN_AFTER_SECONDS;
