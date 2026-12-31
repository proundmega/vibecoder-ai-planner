const crypto = require('crypto');
const { pool } = require('../db');
const HarnessEventService = require('./HarnessEventService');

/**
 * Immutable publish/review audit trail (fg-41 FR9).
 *
 * Audit records are ordinary rows in the append-only harness event store, so
 * they share its retention, tenant scope and update/delete trigger. Merge and
 * rollback recorders are defined for fg-36 but intentionally unused until that
 * ticket exists.
 */

const AUDIT_TYPES = Object.freeze(new Set([
  'audit.publish',
  'audit.review',
  'audit.merge',
  'audit.rollback',
  'audit.privacy',
  'audit.operator',
]));

async function traceIdForRun(runId, db = pool) {
  if (!runId) return crypto.randomUUID();
  const result = await db.query(
    `SELECT trace_id FROM harness_events
     WHERE run_id = $1
     ORDER BY created_at ASC, event_id ASC
     LIMIT 1`,
    [runId]
  );
  return result.rows[0]?.trace_id || crypto.randomUUID();
}

/**
 * A dedupe key must produce one event id, even across processes and a
 * query-then-insert race. The existing `ON CONFLICT (event_id) DO NOTHING`
 * then makes the write atomic; the loser reads the winner's row.
 */
function deterministicEventId(type, runId, projectId, dedupeKey) {
  const scope = runId || projectId || 'global';
  const bytes = crypto.createHash('sha256')
    .update(`vibecode:audit:${type}:${scope}:${dedupeKey}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`
    + `-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

class HarnessAuditService {
  async record({
    type,
    runId = null,
    projectId = null,
    ticketId = null,
    agentId = null,
    runtimeId = null,
    actorType = 'system',
    actorId = null,
    reason = null,
    beforeSha = null,
    afterSha = null,
    prUrl = null,
    dedupeKey = null,
    payload = {},
    db = pool,
  } = {}) {
    if (!AUDIT_TYPES.has(type)) {
      throw new Error(`Unsupported audit type: ${type}`);
    }

    const eventId = dedupeKey
      ? deterministicEventId(type, runId, projectId, dedupeKey)
      : crypto.randomUUID();
    const traceId = await traceIdForRun(runId, db);
    const auditPayload = {
      ...payload,
      actor: { type: actorType, id: actorId === null ? null : String(actorId) },
      reason: reason || null,
      beforeSha: beforeSha || null,
      afterSha: afterSha || null,
      prUrl: prUrl || null,
      dedupeKey: dedupeKey || null,
    };

    if (dedupeKey) {
      const existing = await db.query(
        `SELECT * FROM harness_events
         WHERE type = $1
           AND (($2::uuid IS NOT NULL AND run_id = $2::uuid)
                OR ($2::uuid IS NULL AND project_id = $3))
           AND payload->>'dedupeKey' = $4
         LIMIT 1`,
        [type, runId, projectId, dedupeKey]
      );
      if (existing.rows.length > 0) {
        return existing.rows[0];
      }
    }

    const { event } = await HarnessEventService.emit({
      eventId,
      traceId,
      runId,
      ticketId,
      projectId,
      agentId,
      runtimeId,
      type,
      version: 1,
      payload: auditPayload,
      db,
    });
    return event;
  }

  async recordOperator({
    action,
    reason,
    actorType = 'user',
    actorId = null,
    dedupeKey = null,
    payload = {},
    ...scope
  } = {}) {
    return this.record({
      ...scope,
      type: 'audit.operator',
      actorType,
      actorId,
      reason,
      dedupeKey,
      payload: { action, ...payload },
    });
  }

  async recordPublish({
    runId,
    projectId,
    ticketId,
    agentId,
    runtimeId = null,
    headSha,
    prUrl,
    actorType = 'agent',
    actorId = null,
    reason = 'publish evidence recorded',
  }) {
    return this.record({
      type: 'audit.publish',
      runId,
      projectId,
      ticketId,
      agentId,
      runtimeId,
      actorType,
      actorId,
      reason,
      afterSha: headSha,
      prUrl,
      dedupeKey: `publish:${headSha || ''}:${prUrl || ''}`,
    });
  }

  async recordReview({
    runId,
    projectId,
    ticketId,
    agentId = null,
    runtimeId = null,
    result = null,
    reason = null,
    eventId = null,
    actorType = 'agent',
    actorId = null,
  }) {
    return this.record({
      type: 'audit.review',
      runId,
      projectId,
      ticketId,
      agentId,
      runtimeId,
      actorType,
      actorId,
      reason: reason || result || 'review result recorded',
      dedupeKey: `review:${eventId || runId || projectId}:${result || ''}`,
      payload: { result },
    });
  }

  async recordMerge(options = {}) {
    return this.record({ ...options, type: 'audit.merge' });
  }

  async recordRollback(options = {}) {
    return this.record({ ...options, type: 'audit.rollback' });
  }

  async recordPrivacy({
    projectId,
    runId = null,
    ticketId = null,
    agentId = null,
    runtimeId = null,
    action = 'policy',
    reason = null,
    actorType = 'user',
    actorId = null,
    dedupeKey = null,
    payload = {},
  } = {}) {
    return this.record({
      type: 'audit.privacy',
      projectId,
      runId,
      ticketId,
      agentId,
      runtimeId,
      actorType,
      actorId,
      reason,
      dedupeKey,
      payload: { action, ...payload },
    });
  }
}

const instance = new HarnessAuditService();
module.exports = instance;
module.exports.HarnessAuditService = HarnessAuditService;
module.exports.AUDIT_TYPES = AUDIT_TYPES;
