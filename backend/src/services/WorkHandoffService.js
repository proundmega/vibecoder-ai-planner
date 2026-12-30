const crypto = require('crypto');
const { pool } = require('../db');
const { ValidationError } = require('../errors/HttpError');
const { redactPayload } = require('../utils/harnessRedaction');

/**
 * fg-40 FR4: versioned, bounded, validated task handoff artifacts.
 *
 * Handoffs are append-only. Validation fails closed before anything is
 * persisted: schema version, role ownership, checksums, sizes and secret
 * sentinels are checked server-side. Dependent tasks only receive curated
 * summary fields, never raw model output or prompts.
 */

const SCHEMA_VERSION = 1;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_FINDINGS = 50;
const MAX_FILES = 200;
const MAX_CHECK_ITEMS = 30;
const MAX_LIST_ITEMS = 30;
const MAX_STRING = 1000;
const MAX_MESSAGE = 2000;
const VALID_ROLES = Object.freeze(['architect', 'builder', 'fixer', 'reviewer']);
const VALID_STATUSES = Object.freeze(['succeeded', 'failed', 'blocked']);
const VALID_SEVERITIES = Object.freeze(['info', 'low', 'medium', 'high', 'critical']);
const VALID_CHECK_STATUSES = Object.freeze(['passed', 'failed', 'skipped']);
const FORBIDDEN_KEYS = new Set([
  'prompt', 'prompts', 'transcript', 'rawLogs', 'raw_logs', 'token',
  'tokens', 'credentials', 'credential', 'password', 'apiKey', 'api_key',
  'secret', 'secrets',
]);

function canonicalStringify(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`;
}

function checksumOf(value) {
  return crypto.createHash('sha256').update(canonicalStringify(value)).digest('hex');
}

function boundedString(value, field, max = MAX_STRING) {
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  if (value.length > max) throw new ValidationError(`${field} exceeds ${max} characters`);
  return value;
}

function boundedStringList(value, field, maxItems = MAX_LIST_ITEMS) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ValidationError(`${field} must be an array`);
  if (value.length > maxItems) {
    throw new ValidationError(`${field} exceeds ${maxItems} entries`);
  }
  return value.map((item, index) => boundedString(item, `${field}[${index}]`, MAX_MESSAGE));
}

function assertNoForbiddenKeys(value, path = 'root') {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenKeys(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ValidationError(`handoff contains forbidden field: ${path}.${key}`);
    }
    assertNoForbiddenKeys(child, `${path}.${key}`);
  }
}

function assertNoSecretContent(payload) {
  assertNoForbiddenKeys(payload);
  const scan = redactPayload(payload, { maxArray: 500 });
  if (scan.secretFlagged) {
    throw new ValidationError('handoff contains credential/secret content');
  }
  // Also fail closed if a caller put a sentinel marker inside a plain string.
  const serialized = JSON.stringify(payload);
  if (/BEGIN [A-Z ]*PRIVATE KEY|SECRET_SENTINEL|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}/.test(serialized)) {
    throw new ValidationError('handoff contains credential/secret content');
  }
}

function validatePlanRef(value) {
  if (!value) throw new ValidationError('planRef is required');
  if (typeof value === 'string') {
    const planRef = boundedString(value, 'planRef', 200);
    if (!planRef.trim()) throw new ValidationError('planRef cannot be empty');
    return planRef;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('planRef must be an object or non-empty string');
  }
  const planRef = {};
  if (value.planId != null) planRef.planId = boundedString(String(value.planId), 'planRef.planId', 80);
  if (value.version != null) {
    const version = Number(value.version);
    if (!Number.isInteger(version) || version <= 0) {
      throw new ValidationError('planRef.version must be a positive integer');
    }
    planRef.version = version;
  }
  if (value.checksum != null) {
    const checksum = boundedString(String(value.checksum), 'planRef.checksum', 64);
    if (!/^[0-9a-f]{64}$/i.test(checksum)) {
      throw new ValidationError('planRef.checksum must be a SHA-256 hex digest');
    }
    planRef.checksum = checksum.toLowerCase();
  }
  if (!planRef.planId && !planRef.version && !planRef.checksum) {
    throw new ValidationError('planRef must identify a plan or artifact');
  }
  return planRef;
}

function validateDiffSummary(value) {
  if (value === undefined || value === null) {
    return { files: [], filesChanged: 0, additions: 0, deletions: 0 };
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('diffSummary must be an object');
  }
  const rawFiles = value.files === undefined ? [] : value.files;
  if (!Array.isArray(rawFiles)) throw new ValidationError('diffSummary.files must be an array');
  if (rawFiles.length > MAX_FILES) {
    throw new ValidationError(`diffSummary.files exceeds ${MAX_FILES} entries`);
  }
  const files = rawFiles.map((file, index) => {
    if (!file || typeof file !== 'object' || Array.isArray(file)) {
      throw new ValidationError(`diffSummary.files[${index}] must be an object`);
    }
    const path = boundedString(String(file.path ?? ''), `diffSummary.files[${index}].path`, 512);
    if (!path.trim() || path.startsWith('/') || path.includes('..') || /[\u0000-\u001f]/.test(path)) {
      throw new ValidationError(`diffSummary.files[${index}].path is invalid`);
    }
    const additions = Number(file.additions ?? 0);
    const deletions = Number(file.deletions ?? 0);
    if (!Number.isInteger(additions) || additions < 0 || additions > 10_000_000
        || !Number.isInteger(deletions) || deletions < 0 || deletions > 10_000_000) {
      throw new ValidationError(`diffSummary.files[${index}] has invalid line counts`);
    }
    const entry = { path: path.replace(/\\/g, '/'), additions, deletions };
    if (file.status != null) entry.status = boundedString(String(file.status), 'file.status', 20);
    return entry;
  });
  const filesChanged = Number(value.filesChanged ?? files.length);
  const additions = Number(value.additions ?? value.linesAdded ?? files.reduce((s, f) => s + f.additions, 0));
  const deletions = Number(value.deletions ?? value.linesDeleted ?? files.reduce((s, f) => s + f.deletions, 0));
  for (const [name, amount] of [['filesChanged', filesChanged], ['additions', additions], ['deletions', deletions]]) {
    if (!Number.isInteger(amount) || amount < 0 || amount > 10_000_000) {
      throw new ValidationError(`diffSummary.${name} must be a non-negative integer`);
    }
  }
  return {
    files,
    filesChanged,
    additions,
    deletions,
    ...(value.paths !== undefined ? { paths: boundedStringList(value.paths, 'diffSummary.paths', MAX_FILES) } : {}),
  };
}

function validateFindings(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ValidationError('findings must be an array');
  if (value.length > MAX_FINDINGS) {
    throw new ValidationError(`findings exceeds ${MAX_FINDINGS} entries`);
  }
  return value.map((finding, index) => {
    if (!finding || typeof finding !== 'object' || Array.isArray(finding)) {
      throw new ValidationError(`findings[${index}] must be an object`);
    }
    const severity = String(finding.severity || '').toLowerCase();
    if (!VALID_SEVERITIES.includes(severity)) {
      throw new ValidationError(`findings[${index}].severity is invalid`);
    }
    const message = boundedString(finding.message, `findings[${index}].message`, MAX_MESSAGE).trim();
    if (!message) throw new ValidationError(`findings[${index}].message is required`);
    const out = { severity, message };
    if (finding.path != null) {
      const path = boundedString(String(finding.path), `findings[${index}].path`, 512);
      if (path.startsWith('/') || path.includes('..') || /[\u0000-\u001f]/.test(path)) {
        throw new ValidationError(`findings[${index}].path is invalid`);
      }
      out.path = path.replace(/\\/g, '/');
    }
    if (finding.line != null) {
      const line = Number(finding.line);
      if (!Number.isInteger(line) || line <= 0) {
        throw new ValidationError(`findings[${index}].line must be a positive integer`);
      }
      out.line = line;
    }
    return out;
  });
}

function validateVerificationReport(value) {
  const report = value === undefined || value === null ? {} : value;
  if (typeof report !== 'object' || Array.isArray(report)) {
    throw new ValidationError('verification report must be an object');
  }
  const rawChecks = Array.isArray(report.checks) ? report.checks : [];
  if (rawChecks.length > MAX_CHECK_ITEMS) {
    throw new ValidationError(`verification.checks exceeds ${MAX_CHECK_ITEMS} entries`);
  }
  const checks = rawChecks.map((check, index) => {
    if (!check || typeof check !== 'object' || Array.isArray(check)) {
      throw new ValidationError(`verification.checks[${index}] must be an object`);
    }
    const name = boundedString(String(check.name ?? ''), `verification.checks[${index}].name`, 200).trim();
    if (!name) throw new ValidationError(`verification.checks[${index}].name is required`);
    const status = String(check.status || '').toLowerCase();
    if (!VALID_CHECK_STATUSES.includes(status)) {
      throw new ValidationError(`verification.checks[${index}].status is invalid`);
    }
    const item = { name, status };
    if (check.exitCode != null) {
      const exitCode = Number(check.exitCode);
      if (!Number.isInteger(exitCode)) throw new ValidationError(`verification.checks[${index}].exitCode must be an integer`);
      item.exitCode = exitCode;
    }
    if (check.durationMs != null) {
      const durationMs = Number(check.durationMs);
      if (!Number.isFinite(durationMs) || durationMs < 0) {
        throw new ValidationError(`verification.checks[${index}].durationMs must be non-negative`);
      }
      item.durationMs = Math.round(durationMs);
    }
    return item;
  });
  const passed = report.passed === undefined
    ? (checks.length > 0 && checks.every((check) => check.status === 'passed'))
    : Boolean(report.passed);
  return { passed, checks };
}

function validateHandoff(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('handoff payload must be an object');
  }
  let byteLength;
  try {
    byteLength = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  } catch {
    throw new ValidationError('handoff payload is not serializable');
  }
  if (byteLength > MAX_PAYLOAD_BYTES) {
    throw new ValidationError(`handoff payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  }
  assertNoSecretContent(raw);

  const schemaVersion = Number(raw.schemaVersion ?? raw.schema_version);
  if (schemaVersion !== SCHEMA_VERSION) {
    throw new ValidationError(`handoff schemaVersion must be ${SCHEMA_VERSION}`);
  }
  const taskId = boundedString(String(raw.taskId ?? raw.task_id ?? ''), 'taskId', 80).trim();
  if (!taskId) throw new ValidationError('taskId is required');
  const attempt = Number(raw.attempt);
  if (!Number.isInteger(attempt) || attempt <= 0 || attempt > 1000) {
    throw new ValidationError('attempt must be a positive integer');
  }
  const role = String(raw.role || '').trim().toLowerCase();
  if (!VALID_ROLES.includes(role)) {
    throw new ValidationError(`role must be one of: ${VALID_ROLES.join(', ')}`);
  }
  const status = String(raw.status || '').trim().toLowerCase();
  if (!VALID_STATUSES.includes(status)) {
    throw new ValidationError(`status must be one of: ${VALID_STATUSES.join(', ')}`);
  }
  const planRef = validatePlanRef(raw.planRef ?? raw.plan_ref);
  const branch = boundedString(String(raw.branch ?? ''), 'branch', 240).trim();
  if (!branch || branch.startsWith('/') || branch.includes('..') || /\s/.test(branch)) {
    throw new ValidationError('branch must be a valid repository branch name');
  }
  const headSha = String(raw.headSha ?? raw.head_sha ?? '').trim();
  if (!/^[0-9a-f]{7,64}$/i.test(headSha)) {
    throw new ValidationError('headSha must be a git SHA');
  }
  const diffSummary = validateDiffSummary(raw.diffSummary ?? raw.diff_summary);
  const verification = validateVerificationReport(raw.verification);
  const findings = validateFindings(raw.findings);
  const decisions = boundedStringList(raw.decisions, 'decisions');
  const residualRisks = boundedStringList(raw.residualRisks ?? raw.residual_risks, 'residualRisks');
  const openQuestions = boundedStringList(raw.openQuestions ?? raw.open_questions, 'openQuestions');

  const normalized = {
    schemaVersion: SCHEMA_VERSION,
    taskId,
    attempt,
    role,
    status,
    planRef,
    branch,
    headSha: headSha.toLowerCase(),
    diffSummary,
    verification,
    findings,
    decisions,
    residualRisks,
    openQuestions,
  };
  if (raw.artifactRef != null || raw.artifact_ref != null) {
    normalized.artifactRef = boundedString(String(raw.artifactRef ?? raw.artifact_ref), 'artifactRef', 500);
  }
  if (raw.checksum != null) {
    const claimed = boundedString(String(raw.checksum), 'checksum', 64).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(claimed)) throw new ValidationError('checksum must be a SHA-256 hex digest');
    const computed = checksumOf(normalized);
    if (claimed !== computed) throw new ValidationError('handoff checksum mismatch');
  }
  return {
    handoff: normalized,
    checksum: checksumOf(normalized),
    sizeBytes: byteLength,
  };
}

function curateDependentContext(handoffs = []) {
  const list = Array.isArray(handoffs) ? handoffs : [handoffs];
  return list.filter(Boolean).slice(0, 32).map((entry) => {
    const payload = entry.payload && typeof entry.payload === 'object'
      ? entry.payload
      : entry;
    const verification = payload.verification || {};
    const diff = payload.diffSummary || {};
    return {
      taskId: payload.taskId || entry.task_id || null,
      attempt: payload.attempt ?? entry.attempt ?? null,
      role: payload.role || null,
      status: payload.status || null,
      branch: payload.branch || null,
      headSha: payload.headSha || null,
      planRef: payload.planRef || null,
      changedPaths: Array.isArray(diff.files)
        ? diff.files.map((file) => file.path)
        : (Array.isArray(diff.paths) ? diff.paths : []),
      filesChanged: Number(diff.filesChanged || 0),
      additions: Number(diff.additions || 0),
      deletions: Number(diff.deletions || 0),
      verification: {
        passed: Boolean(verification.passed),
        checks: Array.isArray(verification.checks)
          ? verification.checks.map((check) => ({ name: check.name, status: check.status }))
          : [],
      },
      findings: Array.isArray(payload.findings)
        ? payload.findings.map((finding) => ({
          severity: finding.severity,
          path: finding.path || null,
          line: finding.line || null,
          message: finding.message,
        }))
        : [],
      decisions: Array.isArray(payload.decisions) ? payload.decisions : [],
      residualRisks: Array.isArray(payload.residualRisks) ? payload.residualRisks : [],
      openQuestions: Array.isArray(payload.openQuestions) ? payload.openQuestions : [],
    };
  });
}

class WorkHandoffService {
  async recordHandoff({
    task,
    attempt = null,
    payload,
    db = pool,
  } = {}) {
    if (!task || !task.id) throw new ValidationError('task is required');
    const raw = payload || {};
    const expectedAttempt = attempt == null ? Number(raw.attempt) : Number(attempt);
    const { handoff, checksum, sizeBytes } = validateHandoff({
      ...raw,
      taskId: raw.taskId ?? raw.task_id ?? task.id,
      attempt: expectedAttempt,
      role: raw.role ?? task.role,
    });
    if (String(handoff.taskId) !== String(task.id)) {
      throw new ValidationError('handoff taskId does not match the claimed task');
    }
    if (attempt != null && handoff.attempt !== Number(attempt)) {
      throw new ValidationError('handoff attempt does not match the claimed attempt');
    }
    if (task.role && handoff.role !== String(task.role).toLowerCase()) {
      throw new ValidationError('handoff role does not match the task role');
    }
    const projectId = task.project_id ?? task.projectId ?? null;
    const ticketId = task.ticket_id ?? task.ticketId ?? null;
    const planId = task.plan_id ?? task.planId ?? null;

    const result = await db.query(
      `INSERT INTO work_task_handoffs
         (project_id, ticket_id, plan_id, task_id, attempt, schema_version,
          checksum, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING *`,
      [
        projectId == null ? null : Number(projectId),
        ticketId == null ? null : Number(ticketId),
        planId || null,
        handoff.taskId,
        handoff.attempt,
        handoff.schemaVersion,
        checksum,
        JSON.stringify(handoff),
      ]
    );
    const row = result.rows?.[0] || null;
    return {
      handoff,
      checksum,
      sizeBytes,
      row,
    };
  }

  async listForTask(taskId, { limit = 50, db = pool } = {}) {
    if (!taskId) throw new ValidationError('taskId is required');
    const boundedLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const result = await db.query(
      `SELECT id, project_id, ticket_id, plan_id, task_id, attempt,
              schema_version, checksum, payload, created_at
         FROM work_task_handoffs
        WHERE task_id = $1
        ORDER BY attempt DESC, id DESC
        LIMIT $2`,
      [String(taskId), boundedLimit]
    );
    return result.rows || [];
  }

  async getLatest(taskId, { db = pool } = {}) {
    const rows = await this.listForTask(taskId, { limit: 1, db });
    return rows[0] || null;
  }

  async listForTicket(ticketId, { limit = 100, db = pool } = {}) {
    if (!ticketId) throw new ValidationError('ticketId is required');
    const boundedLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const result = await db.query(
      `SELECT id, project_id, ticket_id, plan_id, task_id, attempt,
              schema_version, checksum, payload, created_at
         FROM work_task_handoffs
        WHERE ticket_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2`,
      [Number(ticketId), boundedLimit]
    );
    return result.rows || [];
  }

  async latestForTasks(taskIds = [], { db = pool } = {}) {
    const ids = (Array.isArray(taskIds) ? taskIds : []).filter(Boolean);
    if (ids.length === 0) return [];
    const result = await db.query(
      `SELECT DISTINCT ON (task_id)
              id, project_id, ticket_id, plan_id, task_id, attempt,
              schema_version, checksum, payload, created_at
         FROM work_task_handoffs
        WHERE task_id = ANY($1::uuid[])
        ORDER BY task_id, attempt DESC, id DESC`,
      [ids]
    );
    return result.rows || [];
  }
}

module.exports = new WorkHandoffService();
module.exports.WorkHandoffService = WorkHandoffService;
module.exports.SCHEMA_VERSION = SCHEMA_VERSION;
module.exports.MAX_PAYLOAD_BYTES = MAX_PAYLOAD_BYTES;
module.exports.VALID_ROLES = VALID_ROLES;
module.exports.canonicalStringify = canonicalStringify;
module.exports.checksumOf = checksumOf;
module.exports.validateHandoff = validateHandoff;
module.exports.curateDependentContext = curateDependentContext;
