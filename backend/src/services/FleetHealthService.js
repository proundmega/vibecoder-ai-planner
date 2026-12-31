const { pool } = require('../db');
const { redactText } = require('../utils/harnessRedaction');
const { ValidationError } = require('../errors/HttpError');

/**
 * Bounded, read-only fleet health derived from existing node heartbeat,
 * runtime status, harness run outcomes and model verification state (fg-54
 * D13, implemented by fg-179).
 *
 * Queries are tenant-scoped before any limit, all lists are capped, error
 * strings are redacted and secrets are never selected.
 */

const DEFAULTS = Object.freeze({
  nodeDownMinutes: 10,
  crashLoopThreshold: 3,
  crashLoopWindowMinutes: 60,
  maxNodes: 200,
  maxRuntimes: 500,
  maxModels: 200,
  maxAlerts: 200,
});

const MAX_ID_LIMIT = 1000;

function envInt(name, fallback, { min = 1, max = MAX_ID_LIMIT } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!/^-?\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function positiveInt(value, field, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > max) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return parsed;
}

function iso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function safeText(value, max = 300) {
  if (value === null || value === undefined) return null;
  const text = redactText(String(value)).trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function num(value, fallback = 0) {
  if (value === null || value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

class FleetHealthService {
  thresholds() {
    return {
      nodeDownMinutes: envInt('FLEET_NODE_DOWN_MINUTES', DEFAULTS.nodeDownMinutes, {
        min: 1,
        max: 1440,
      }),
      crashLoopThreshold: envInt(
        'FLEET_CRASH_LOOP_THRESHOLD',
        DEFAULTS.crashLoopThreshold,
        { min: 1, max: 100 }
      ),
      crashLoopWindowMinutes: envInt(
        'FLEET_CRASH_LOOP_WINDOW_MINUTES',
        DEFAULTS.crashLoopWindowMinutes,
        { min: 1, max: 44640 }
      ),
      maxNodes: DEFAULTS.maxNodes,
      maxRuntimes: DEFAULTS.maxRuntimes,
      maxModels: DEFAULTS.maxModels,
      maxAlerts: DEFAULTS.maxAlerts,
    };
  }

  async listNodes(scope, limit) {
    const params = [limit + 1];
    let where;
    if (scope.projectId != null) {
      params.push(scope.projectId);
      where = `EXISTS (
        SELECT 1 FROM agent_node_grants g
        WHERE g.node_id = n.id AND g.revoked_at IS NULL AND g.project_id = $2
      )`;
    } else if (scope.allProjects) {
      where = 'TRUE';
    } else {
      params.push(scope.userId);
      where = `(n.owner_id = $2 OR EXISTS (
        SELECT 1 FROM agent_node_grants g
        JOIN projects p ON p.id = g.project_id
        WHERE g.node_id = n.id AND g.revoked_at IS NULL
          AND (p.owner_id = $2 OR EXISTS (
            SELECT 1 FROM project_memberships pm
            WHERE pm.project_id = p.id AND pm.user_id = $2
          ))
      ))`;
    }
    const sql = `SELECT n.id, n.owner_id, n.name, n.hostname, n.status,
                        n.last_seen_at, n.created_at
                 FROM agent_nodes n
                 WHERE n.status <> 'revoked' AND ${where}
                 ORDER BY n.id ASC
                 LIMIT $1`;
    const result = await pool.query(sql, params);
    const rows = result.rows || [];
    const truncated = rows.length > limit;
    return { rows: truncated ? rows.slice(0, limit) : rows, truncated };
  }

  async listRuntimes(scope, nodeIds, limit) {
    if (!nodeIds.length) return { rows: [], truncated: false };
    const params = [nodeIds, limit + 1];
    let where = 'TRUE';
    if (scope.projectId != null) {
      // Match AgentNodeService.withRuntimes: shared-project views only show
      // runtimes pinned to that project. Null-project runtimes stay visible to
      // the node owner/super_admin (covered by the user/global scopes).
      params.push(scope.projectId);
      where = 'r.current_project_id = $3';
    } else if (!scope.allProjects) {
      params.push(scope.userId);
      where = `(
        n.owner_id = $3
        OR (
          r.current_project_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM projects p
            WHERE p.id = r.current_project_id
              AND (p.owner_id = $3 OR EXISTS (
                SELECT 1 FROM project_memberships pm
                WHERE pm.project_id = p.id AND pm.user_id = $3
              ))
          )
        )
      )`;
    }
    const sql = `SELECT r.id, r.node_id, r.name, r.role, r.model_id, r.status,
                        r.current_project_id, r.last_seen_at, r.created_at,
                        n.name AS node_name,
                        pm.model, pm.status AS model_status,
                        pc.name AS credential_name, pc.provider_type
                 FROM agent_runtimes r
                 JOIN agent_nodes n ON n.id = r.node_id
                 JOIN provider_models pm ON pm.id = r.model_id
                 JOIN provider_credentials pc ON pc.id = pm.credential_id
                 WHERE r.node_id = ANY($1::bigint[])
                   AND r.status <> 'stopped'
                   AND ${where}
                 ORDER BY r.id ASC
                 LIMIT $2`;
    const result = await pool.query(sql, params);
    const rows = result.rows || [];
    const truncated = rows.length > limit;
    return { rows: truncated ? rows.slice(0, limit) : rows, truncated };
  }

  async getFailureCounts(runtimeIds, windowMinutes, scope = null) {
    if (!runtimeIds.length) return new Map();
    const params = [runtimeIds, windowMinutes, runtimeIds.length];
    let scopePredicate;
    if (scope && scope.projectId != null) {
      params.push(scope.projectId);
      scopePredicate = `AND COALESCE(r.project_id, t.project_id) = $${params.length}`;
    } else if (scope && scope.allProjects) {
      scopePredicate = '';
    } else if (scope && scope.userId != null) {
      params.push(scope.userId);
      scopePredicate = `AND EXISTS (
        SELECT 1 FROM projects p
        WHERE p.id = COALESCE(r.project_id, t.project_id)
          AND (p.owner_id = $${params.length} OR EXISTS (
            SELECT 1 FROM project_memberships pm
            WHERE pm.project_id = p.id AND pm.user_id = $${params.length}
          ))
      )`;
    } else {
      scopePredicate = 'AND FALSE';
    }
    const result = await pool.query(
      `SELECT r.runtime_id,
              COUNT(*)::int AS failed_runs,
              MAX(COALESCE(r.finished_at, r.started_at)) AS last_failure_at,
              (ARRAY_AGG(NULLIF(BTRIM(r.error), '') ORDER BY COALESCE(r.finished_at, r.started_at) DESC))[1]
                AS last_error
       FROM harness_runs r
       JOIN tickets t ON t.id = r.ticket_id
       WHERE r.runtime_id = ANY($1::bigint[])
         AND r.status IN ('failed', 'dead_letter', 'budget_exceeded')
         AND COALESCE(r.finished_at, r.started_at) >= NOW() - ($2::int * INTERVAL '1 minute')
         ${scopePredicate}
       GROUP BY r.runtime_id
       LIMIT $3`,
      params
    );
    const byRuntime = new Map();
    for (const row of result.rows || []) {
      byRuntime.set(String(row.runtime_id), {
        failedRuns: num(row.failed_runs),
        lastFailureAt: iso(row.last_failure_at),
        lastError: safeText(row.last_error, 200),
      });
    }
    return byRuntime;
  }

  async listModelFailures(scope, modelIds, limit) {
    const params = [limit + 1];
    let where;
    if (scope.projectId != null) {
      params.push(scope.projectId);
      params.push(modelIds);
      where = `(pc.project_id = $2 OR pm.id = ANY($3::bigint[]))`;
    } else if (scope.allProjects) {
      where = 'TRUE';
    } else {
      params.push(scope.userId);
      params.push(modelIds);
      where = `(
        pc.owner_id = $2
        OR EXISTS (
          SELECT 1 FROM projects p
          WHERE p.id = pc.project_id
            AND (p.owner_id = $2 OR EXISTS (
              SELECT 1 FROM project_memberships pmem
              WHERE pmem.project_id = p.id AND pmem.user_id = $2
            ))
        )
        OR pm.id = ANY($3::bigint[])
      )`;
    }
    const sql = `SELECT pm.id, pm.credential_id, pm.model, pm.status,
                        pm.last_verified_at, pm.last_verify_error,
                        pm.updated_at,
                        pc.name AS credential_name, pc.provider_type,
                        pc.project_id, pc.owner_id
                 FROM provider_models pm
                 JOIN provider_credentials pc ON pc.id = pm.credential_id
                 WHERE pc.status = 'active'
                   AND pm.status = 'unverified'
                   AND NULLIF(BTRIM(pm.last_verify_error), '') IS NOT NULL
                   AND ${where}
                 ORDER BY pm.updated_at DESC, pm.id DESC
                 LIMIT $1`;
    const result = await pool.query(sql, params);
    const rows = result.rows || [];
    const truncated = rows.length > limit;
    return { rows: truncated ? rows.slice(0, limit) : rows, truncated };
  }

  /**
   * @param {object} input
   * @param {object} input.scope { projectId?, userId?, allProjects }
   * @param {object} [input.filters] severity, kind, nodeId, runtimeId, limit
   */
  async getHealth({ scope, filters = {} } = {}) {
    if (!scope || (!scope.allProjects && scope.projectId == null && scope.userId == null)) {
      throw new ValidationError('fleet health scope is required');
    }
    const config = this.thresholds();
    const filterLimit = filters.limit == null
      ? config.maxAlerts
      : positiveInt(filters.limit, 'limit', config.maxAlerts);

    const nodesResult = await this.listNodes(scope, config.maxNodes);
    const nodeIds = nodesResult.rows.map((row) => row.id);
    const runtimesResult = await this.listRuntimes(scope, nodeIds, config.maxRuntimes);
    const runtimeIds = runtimesResult.rows.map((row) => row.id);
    const modelIds = Array.from(new Set(
      runtimesResult.rows.map((row) => row.model_id).filter((id) => id != null)
    ));

    const [failures, modelsResult] = await Promise.all([
      this.getFailureCounts(runtimeIds, config.crashLoopWindowMinutes, scope),
      this.listModelFailures(scope, modelIds, config.maxModels),
    ]);

    const now = Date.now();
    const downMs = config.nodeDownMinutes * 60 * 1000;
    const runtimes = runtimesResult.rows.map((row) => {
      const failure = failures.get(String(row.id));
      const failedRuns = failure ? failure.failedRuns : 0;
      return {
        id: row.id,
        nodeId: row.node_id,
        nodeName: row.node_name || null,
        name: row.name,
        role: row.role,
        status: row.status,
        modelId: row.model_id,
        model: row.model || null,
        modelStatus: row.model_status || null,
        credentialName: row.credential_name || null,
        providerType: row.provider_type || null,
        currentProjectId: row.current_project_id ?? null,
        lastSeenAt: iso(row.last_seen_at),
        createdAt: iso(row.created_at),
        failedRuns,
        crashLoop: failedRuns >= config.crashLoopThreshold,
        lastFailureAt: failure ? failure.lastFailureAt : null,
        lastError: failure ? failure.lastError : null,
      };
    });
    const runtimeByModel = new Map();
    for (const runtime of runtimes) {
      if (runtime.modelId == null) continue;
      const key = String(runtime.modelId);
      const list = runtimeByModel.get(key) || [];
      list.push(runtime);
      runtimeByModel.set(key, list);
    }

    const nodes = nodesResult.rows.map((row) => {
      const lastSeen = row.last_seen_at ? new Date(row.last_seen_at) : null;
      const staleMs = lastSeen ? now - lastSeen.getTime() : null;
      const down = row.status === 'active'
        && (lastSeen === null || staleMs > downMs);
      return {
        id: row.id,
        ownerId: row.owner_id ?? null,
        name: row.name,
        hostname: row.hostname || null,
        status: row.status,
        lastSeenAt: iso(row.last_seen_at),
        createdAt: iso(row.created_at),
        down,
        staleMinutes: staleMs === null ? null : Math.max(0, Math.floor(staleMs / 60000)),
        runtimeCount: runtimes.filter(
          (runtime) => String(runtime.nodeId) === String(row.id)
        ).length,
      };
    });
    const models = modelsResult.rows.map((row) => {
      const affected = runtimeByModel.get(String(row.id)) || [];
      return {
        id: row.id,
        credentialId: row.credential_id,
        credentialName: row.credential_name || null,
        providerType: row.provider_type || null,
        projectId: row.project_id ?? null,
        model: row.model,
        status: row.status,
        lastVerifiedAt: iso(row.last_verified_at),
        lastVerifyError: safeText(row.last_verify_error, 300),
        updatedAt: iso(row.updated_at),
        usedByActiveRuntime: affected.some(
          (runtime) => runtime.status === 'running' || runtime.status === 'pending'
        ),
        runtimeIds: affected.map((runtime) => runtime.id),
        nodeIds: Array.from(new Set(affected.map((runtime) => runtime.nodeId))),
      };
    });

    const alerts = [];
    for (const node of nodes) {
      if (!node.down) continue;
      const severe = node.staleMinutes !== null
        && node.staleMinutes >= config.nodeDownMinutes * 2;
      alerts.push({
        id: `node_down:${node.id}`,
        kind: 'node_down',
        severity: severe ? 'critical' : 'warning',
        nodeId: node.id,
        runtimeId: null,
        modelId: null,
        message: node.lastSeenAt
          ? `Node ${node.name} has not reported in for ${node.staleMinutes} minutes`
          : `Node ${node.name} has never reported a heartbeat`,
        value: node.staleMinutes,
        threshold: config.nodeDownMinutes,
        lastSeenAt: node.lastSeenAt,
      });
    }
    for (const runtime of runtimes) {
      if (!runtime.crashLoop) continue;
      alerts.push({
        id: `runtime_crash_loop:${runtime.id}`,
        kind: 'runtime_crash_loop',
        severity: 'critical',
        nodeId: runtime.nodeId,
        runtimeId: runtime.id,
        modelId: runtime.modelId ?? null,
        message: `Runtime ${runtime.name} has ${runtime.failedRuns} failed runs in the last ${config.crashLoopWindowMinutes} minutes`,
        value: runtime.failedRuns,
        threshold: config.crashLoopThreshold,
        lastFailureAt: runtime.lastFailureAt,
      });
    }
    for (const model of models) {
      alerts.push({
        id: `model_verification_failure:${model.id}`,
        kind: 'model_verification_failure',
        severity: model.usedByActiveRuntime ? 'critical' : 'warning',
        nodeId: model.nodeIds[0] ?? null,
        runtimeId: model.runtimeIds[0] ?? null,
        modelId: model.id,
        message: `Model ${model.model}${model.credentialName ? ` (${model.credentialName})` : ''} failed verification${model.lastVerifyError ? `: ${model.lastVerifyError}` : ''}`,
        value: null,
        threshold: null,
        updatedAt: model.updatedAt,
      });
    }

    const allAlerts = alerts.sort((a, b) => {
      const rank = { critical: 0, warning: 1 };
      return (rank[a.severity] - rank[b.severity])
        || String(a.kind).localeCompare(String(b.kind))
        || String(a.id).localeCompare(String(b.id));
    });
    const filtered = allAlerts.filter((alert) => {
      if (filters.severity && alert.severity !== filters.severity) return false;
      if (filters.kind && alert.kind !== filters.kind) return false;
      if (filters.nodeId != null && String(alert.nodeId) !== String(filters.nodeId)) {
        return false;
      }
      if (filters.runtimeId != null
          && String(alert.runtimeId) !== String(filters.runtimeId)) {
        return false;
      }
      return true;
    });
    const visibleAlerts = filtered.slice(0, filterLimit);

    const critical = allAlerts.filter((alert) => alert.severity === 'critical').length;
    const warning = allAlerts.length - critical;
    const status = critical > 0 ? 'critical' : warning > 0 ? 'warning' : 'healthy';
    const truncated = nodesResult.truncated
      || runtimesResult.truncated
      || modelsResult.truncated;

    return {
      generatedAt: new Date(now).toISOString(),
      scope: {
        projectId: scope.projectId ?? null,
        global: Boolean(scope.allProjects && scope.projectId == null),
      },
      thresholds: {
        nodeDownMinutes: config.nodeDownMinutes,
        crashLoopThreshold: config.crashLoopThreshold,
        crashLoopWindowMinutes: config.crashLoopWindowMinutes,
      },
      summary: {
        status,
        nodesTotal: nodes.length,
        nodesDown: nodes.filter((node) => node.down).length,
        runtimesTotal: runtimes.length,
        runtimesCrashLoop: runtimes.filter((runtime) => runtime.crashLoop).length,
        modelsUnverified: models.length,
        alertsTotal: allAlerts.length,
        alertsCritical: critical,
        alertsWarning: warning,
        alertsTruncated: filtered.length > visibleAlerts.length,
        truncated,
      },
      nodes,
      runtimes,
      models,
      alerts: visibleAlerts,
      filters: {
        severity: filters.severity || null,
        kind: filters.kind || null,
        nodeId: filters.nodeId ?? null,
        runtimeId: filters.runtimeId ?? null,
        limit: filterLimit,
      },
    };
  }
}

module.exports = new FleetHealthService();
module.exports.FleetHealthService = FleetHealthService;
module.exports.DEFAULTS = DEFAULTS;
