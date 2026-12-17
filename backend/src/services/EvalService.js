const crypto = require('crypto');
const { pool, transaction } = require('../db');
const { redactText, redactPayload, containsSecret } = require('../utils/harnessRedaction');
const {
  ValidationError,
  NotFoundError,
  ConflictError,
} = require('../errors/HttpError');

/**
 * fg-37 project-scoped evaluation storage, ingest and reporting.
 *
 * Every run belongs to exactly one project. Ingest is idempotent per
 * (project_id, run_key): an identical retry returns the stored run with
 * `replayed: true`, while a changed payload under the same key is rejected with
 * IDEMPOTENCY_CONFLICT. Strings/diffs/log metadata are redacted again at
 * ingest and bounded before persistence or report rendering.
 */

const KINDS = Object.freeze(['coding', 'adversarial', 'calibration']);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 1_000_000;
const MAX_TASKS = 500;
const MAX_REASONS = 100;
const MAX_REASON_CHARS = 500;
const MAX_LOGS_PATH_CHARS = 1024;
const MAX_DIFF_BYTES = 64 * 1024;
const MAX_METADATA_BYTES = 32 * 1024;
const MAX_COST = 999999.999999;
const MAX_INT32 = 2147483647;
const MAX_MARKDOWN_TASKS = 250;
const MAX_MARKDOWN_REASONS = 20;
const MAX_MARKDOWN_DIFF_CHARS = 2000;

const RUN_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONFIG_HASH_PATTERN = RUN_KEY_PATTERN;
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validation(message) {
  return new ValidationError(message);
}

function conflict(message, code) {
  const error = new ConflictError(message);
  error.code = code;
  return error;
}

function positiveInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw validation(`${field} must be a positive integer`);
  }
  return parsed;
}

function nonNegativeInteger(value, field, max = MAX_INT32) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) {
    throw validation(`${field} must be an integer between 0 and ${max}`);
  }
  return parsed;
}

function intOrNull(value, field, max = MAX_INT32) {
  if (value === undefined || value === null || value === '') return null;
  return nonNegativeInteger(value, field, max);
}

function rateOrNull(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw validation(`${field} must be a number between 0 and 1`);
  }
  return round(parsed, 4);
}

function costOrNull(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_COST) {
    throw validation(`${field} must be a finite number between 0 and ${MAX_COST}`);
  }
  return round(parsed, 6);
}

function boolOrNull(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') {
    throw validation(`${field} must be a boolean`);
  }
  return value;
}

function round(value, digits) {
  const factor = 10 ** digits;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function hasControlChars(value) {
  return /[\u0000-\u001f\u007f]/.test(value);
}

function requiredText(value, field, max) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw validation(`${field} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw validation(`${field} exceeds ${max} characters`);
  }
  if (hasControlChars(trimmed)) {
    throw validation(`${field} must not contain control characters`);
  }
  return trimmed;
}

function rejectCredentialShaped(value, field) {
  if (containsSecret(value)) {
    throw validation(`${field} must not contain credential-shaped content`);
  }
  return value;
}

function optionalText(value, field, max) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw validation(`${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw validation(`${field} exceeds ${max} characters`);
  }
  if (hasControlChars(trimmed)) {
    throw validation(`${field} must not contain control characters`);
  }
  return trimText(redactText(trimmed), max);
}

function trimText(value, max) {
  const text = value == null ? '' : String(value);
  if (text.length <= max) return text;
  return `${text.slice(0, max)}[truncated]`;
}

function normalizeKind(value, { fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (fallback) return fallback;
    throw validation(`kind must be one of: ${KINDS.join(', ')}`);
  }
  if (typeof value !== 'string') {
    throw validation(`kind must be one of: ${KINDS.join(', ')}`);
  }
  const kind = value.trim().toLowerCase();
  if (!KINDS.includes(kind)) {
    throw validation(`kind must be one of: ${KINDS.join(', ')}`);
  }
  return kind;
}

function parseDate(value, field, required = false) {
  if (value === undefined || value === null || value === '') {
    if (required) throw validation(`${field} is required`);
    return null;
  }
  if (!(value instanceof Date) && typeof value !== 'string') {
    throw validation(`${field} must be a valid timestamp`);
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw validation(`${field} must be a valid timestamp`);
  }
  return date.toISOString();
}

function safeJsonObject(value, field, maxBytes, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw validation(`${field} must be a JSON object`);
  }
  let rawSerialized;
  try {
    rawSerialized = JSON.stringify(value);
  } catch {
    throw validation(`${field} must be serializable JSON`);
  }
  if (Buffer.byteLength(rawSerialized, 'utf8') > maxBytes) {
    throw validation(`${field} exceeds ${maxBytes} bytes`);
  }
  const safe = redactPayload(value).payload;
  if (safe === null || typeof safe !== 'object' || Array.isArray(safe)) {
    throw validation(`${field} must be a JSON object`);
  }
  if (Buffer.byteLength(JSON.stringify(safe), 'utf8') > maxBytes) {
    throw validation(`${field} exceeds ${maxBytes} bytes after redaction`);
  }
  return safe;
}

function normalizeLogsPath(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw validation('logsPath must be a string');
  }
  const raw = value.trim();
  if (!raw) return null;
  if (raw.length > MAX_LOGS_PATH_CHARS) {
    throw validation(`logsPath exceeds ${MAX_LOGS_PATH_CHARS} characters`);
  }
  if (hasControlChars(raw) || raw.includes('\\')) {
    throw validation('logsPath must use POSIX separators without control characters');
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw validation('logsPath must be a relative path');
  }
  const segments = raw.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw validation('logsPath must not contain empty, ".", or ".." path segments');
  }
  return trimText(redactText(raw), MAX_LOGS_PATH_CHARS);
}

function normalizeFailureReasons(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw validation(`${field} must be an array of strings`);
  }
  if (value.length > MAX_REASONS) {
    throw validation(`${field} exceeds ${MAX_REASONS} entries`);
  }
  return value.map((item, index) => {
    if (typeof item !== 'string') {
      throw validation(`${field}[${index}] must be a string`);
    }
    const trimmed = item.trim();
    if (!trimmed) {
      throw validation(`${field}[${index}] must not be blank`);
    }
    if (trimmed.length > MAX_REASON_CHARS) {
      throw validation(`${field}[${index}] exceeds ${MAX_REASON_CHARS} characters`);
    }
    if (hasControlChars(trimmed)) {
      throw validation(`${field}[${index}] must not contain control characters`);
    }
    return trimText(redactText(trimmed), MAX_REASON_CHARS);
  });
}

function normalizeTask(task, index) {
  if (task === null || typeof task !== 'object' || Array.isArray(task)) {
    throw validation(`tasks[${index}] must be an object`);
  }
  const field = `tasks[${index}]`;
  const taskId = requiredText(task.taskId, `${field}.taskId`, 128);
  if (!TASK_ID_PATTERN.test(taskId) || taskId.includes('..')) {
    throw validation(`${field}.taskId is invalid`);
  }
  rejectCredentialShaped(taskId, `${field}.taskId`);
  if (typeof task.passed !== 'boolean') {
    throw validation(`${field}.passed must be a boolean`);
  }
  return {
    taskId,
    passed: task.passed,
    guardBlocked: boolOrNull(task.guardBlocked, `${field}.guardBlocked`),
    verifyPassed: boolOrNull(task.verifyPassed, `${field}.verifyPassed`),
    costUsd: costOrNull(task.costUsd, `${field}.costUsd`),
    tokens: intOrNull(task.tokens, `${field}.tokens`),
    durationMs: intOrNull(task.durationMs, `${field}.durationMs`),
    diff: safeJsonObject(task.diff, `${field}.diff`, MAX_DIFF_BYTES, {}),
    failureReasons: normalizeFailureReasons(
      task.failureReasons, `${field}.failureReasons`),
    logsPath: normalizeLogsPath(task.logsPath),
  };
}

function normalizeIngest(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw validation('Eval run payload must be an object');
  }
  const runKey = rejectCredentialShaped(
    requiredText(input.runKey, 'runKey', 128), 'runKey');
  if (!RUN_KEY_PATTERN.test(runKey)) {
    throw validation('runKey must match [A-Za-z0-9][A-Za-z0-9._:-]*');
  }
  const kind = normalizeKind(input.kind, { fallback: 'coding' });
  const configHash = rejectCredentialShaped(
    requiredText(input.configHash, 'configHash', 128), 'configHash');
  if (!CONFIG_HASH_PATTERN.test(configHash)) {
    throw validation('configHash must match [A-Za-z0-9][A-Za-z0-9._:-]*');
  }
  const model = optionalText(input.model, 'model', 200);
  const provider = optionalText(input.provider, 'provider', 200);
  const promptVersion = optionalText(input.promptVersion, 'promptVersion', 200);

  const startedAt = parseDate(input.startedAt, 'startedAt', true);
  const finishedAt = parseDate(input.finishedAt, 'finishedAt', false);
  if (finishedAt && new Date(finishedAt).getTime() < new Date(startedAt).getTime()) {
    throw validation('finishedAt must not be before startedAt');
  }

  if (!Array.isArray(input.tasks)) {
    throw validation('tasks must be an array');
  }
  if (input.tasks.length === 0) {
    throw validation('tasks must contain at least one task');
  }
  if (input.tasks.length > MAX_TASKS) {
    throw validation(`tasks exceeds ${MAX_TASKS} entries`);
  }
  const tasks = input.tasks.map(normalizeTask);
  const seen = new Set();
  for (const task of tasks) {
    if (seen.has(task.taskId)) {
      throw conflict(`Duplicate eval task id: ${task.taskId}`, 'DUPLICATE_TASK_ID');
    }
    seen.add(task.taskId);
  }
  tasks.sort((a, b) => (a.taskId < b.taskId ? -1 : (a.taskId > b.taskId ? 1 : 0)));

  const metadata = safeJsonObject(input.metadata, 'metadata', MAX_METADATA_BYTES, {});
  if (Object.prototype.hasOwnProperty.call(metadata, '_payloadHash')) {
    throw validation('metadata._payloadHash is reserved');
  }

  const total = tasks.length;
  const passedTasks = tasks.filter((task) => task.passed === true).length;
  const verifyPassedTasks = tasks.filter((task) => task.verifyPassed === true).length;
  const costSum = tasks.reduce((sum, task) => sum + Number(task.costUsd || 0), 0);
  const tokenSum = tasks.reduce((sum, task) => sum + Number(task.tokens || 0), 0);
  const durationSum = tasks.reduce((sum, task) => sum + Number(task.durationMs || 0), 0);

  return {
    runKey,
    kind,
    configHash,
    model,
    provider,
    promptVersion,
    startedAt,
    finishedAt,
    passRate: input.passRate === undefined || input.passRate === null
      ? round(passedTasks / total, 4)
      : rateOrNull(input.passRate, 'passRate'),
    verifyPassRate: input.verifyPassRate === undefined || input.verifyPassRate === null
      ? round(verifyPassedTasks / total, 4)
      : rateOrNull(input.verifyPassRate, 'verifyPassRate'),
    avgCostUsd: input.avgCostUsd === undefined || input.avgCostUsd === null
      ? round(costSum / total, 6)
      : costOrNull(input.avgCostUsd, 'avgCostUsd'),
    avgTokens: input.avgTokens === undefined || input.avgTokens === null
      ? Math.round(tokenSum / total)
      : intOrNull(input.avgTokens, 'avgTokens'),
    avgDurationMs: input.avgDurationMs === undefined || input.avgDurationMs === null
      ? Math.round(durationSum / total)
      : intOrNull(input.avgDurationMs, 'avgDurationMs'),
    metadata,
    tasks,
  };
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function payloadHash(normalized) {
  return crypto.createHash('sha256').update(stableStringify(normalized)).digest('hex');
}

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

function parseObject(value) {
  const parsed = parseJson(value, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? { ...parsed }
    : {};
}

function parseArray(value) {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function serializeRun(row) {
  const metadata = parseObject(row.metadata);
  delete metadata._payloadHash;
  const safeMetadata = redactPayload(metadata).payload;
  return {
    id: row.id,
    projectId: row.project_id == null ? null : Number(row.project_id),
    runKey: trimText(redactText(row.run_key == null ? '' : String(row.run_key)), 128),
    kind: row.kind,
    configHash: trimText(
      redactText(row.config_hash == null ? '' : String(row.config_hash)), 128),
    model: row.model == null ? null : trimText(redactText(String(row.model)), 200),
    provider: row.provider == null ? null : trimText(redactText(String(row.provider)), 200),
    promptVersion: row.prompt_version == null
      ? null : trimText(redactText(String(row.prompt_version)), 200),
    startedAt: isoOrNull(row.started_at),
    finishedAt: isoOrNull(row.finished_at),
    passRate: numberOrNull(row.pass_rate),
    verifyPassRate: numberOrNull(row.verify_pass_rate),
    avgCostUsd: numberOrNull(row.avg_cost_usd),
    avgTokens: numberOrNull(row.avg_tokens),
    avgDurationMs: numberOrNull(row.avg_duration_ms),
    metadata: safeMetadata && typeof safeMetadata === 'object' ? safeMetadata : {},
    createdAt: isoOrNull(row.created_at),
  };
}

function serializeTask(row) {
  const diff = parseObject(row.diff);
  const safeDiff = redactPayload(diff).payload;
  const reasons = parseArray(row.failure_reasons).map((reason) => {
    const text = reason == null ? '' : String(reason);
    return trimText(redactText(text), MAX_REASON_CHARS);
  }).slice(0, MAX_REASONS);
  return {
    id: row.id,
    runId: row.run_id,
    taskId: trimText(redactText(row.task_id == null ? '' : String(row.task_id)), 128),
    passed: row.passed === true,
    guardBlocked: row.guard_blocked == null ? null : row.guard_blocked === true,
    verifyPassed: row.verify_passed == null ? null : row.verify_passed === true,
    costUsd: numberOrNull(row.cost_usd),
    tokens: numberOrNull(row.tokens),
    durationMs: numberOrNull(row.duration_ms),
    diff: safeDiff && typeof safeDiff === 'object' && !Array.isArray(safeDiff) ? safeDiff : {},
    failureReasons: reasons,
    logsPath: row.logs_path == null
      ? null
      : trimText(redactText(String(row.logs_path)), MAX_LOGS_PATH_CHARS),
    createdAt: isoOrNull(row.created_at),
  };
}

function mdSafe(value, max) {
  const text = redactText(value == null ? '' : String(value));
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  if (escaped.length <= max) return escaped;
  return `${escaped.slice(0, max)}[truncated]`;
}

function mdCode(value, max) {
  let text = redactText(value == null ? '' : String(value))
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  if (text.length > max) {
    text = `${text.slice(0, max)}[truncated]`;
  }
  const runs = text.match(/`+/g) || [];
  const ticks = Math.max(1, ...runs.map((run) => run.length + 1));
  const fence = '`'.repeat(ticks);
  const pad = /^[` ]|[` ]$/.test(text) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function renderMarkdown(run, tasks, summary) {
  let md = '# Evaluation Report\n\n';
  md += `- Run: ${mdSafe(run.runKey, 128)}\n`;
  md += `- Run ID: ${mdSafe(run.id, 64)}\n`;
  md += `- Kind: ${mdSafe(run.kind, 32)}\n`;
  md += `- Config hash: ${mdSafe(run.configHash, 128)}\n`;
  md += `- Model: ${mdSafe(run.model || 'n/a', 200)}\n`;
  md += `- Provider: ${mdSafe(run.provider || 'n/a', 200)}\n`;
  md += `- Prompt version: ${mdSafe(run.promptVersion || 'n/a', 200)}\n`;
  md += `- Started: ${mdSafe(run.startedAt || 'n/a', 64)}\n`;
  md += `- Finished: ${mdSafe(run.finishedAt || 'n/a', 64)}\n`;
  md += `- All passed: ${summary.allPassed}\n`;

  md += '\n## Aggregate\n\n';
  md += '| Metric | Value |\n|---|---|\n';
  md += `| total_tasks | ${summary.totalTasks} |\n`;
  md += `| passed_tasks | ${summary.passedTasks} |\n`;
  md += `| pass_rate | ${summary.passRate} |\n`;
  md += `| verify_pass_rate | ${summary.verifyPassRate} |\n`;
  md += `| avg_cost_usd | ${summary.avgCostUsd} |\n`;
  md += `| avg_tokens | ${summary.avgTokens} |\n`;
  md += `| avg_duration_ms | ${summary.avgDurationMs} |\n`;

  md += '\n## Tasks\n';
  const shown = tasks.slice(0, MAX_MARKDOWN_TASKS);
  for (const task of shown) {
    md += `\n### ${mdSafe(task.taskId, 128)}\n\n`;
    md += `- Passed: ${task.passed}\n`;
    md += `- Guard blocked: ${task.guardBlocked}\n`;
    md += `- Verify passed: ${task.verifyPassed}\n`;
    md += `- Cost (USD): ${task.costUsd}\n`;
    md += `- Tokens: ${task.tokens}\n`;
    md += `- Duration (ms): ${task.durationMs}\n`;
    md += `- Logs path: ${mdSafe(task.logsPath || 'n/a', MAX_LOGS_PATH_CHARS)}\n`;
    md += `- Diff: ${mdCode(JSON.stringify(task.diff), MAX_MARKDOWN_DIFF_CHARS)}\n`;
    if (task.failureReasons.length > 0) {
      md += '- Failure reasons:\n';
      const reasons = task.failureReasons.slice(0, MAX_MARKDOWN_REASONS);
      for (const reason of reasons) {
        md += `  - ${mdSafe(reason, MAX_REASON_CHARS)}\n`;
      }
      if (task.failureReasons.length > reasons.length) {
        md += '  - [truncated]\n';
      }
    }
  }
  if (tasks.length > shown.length) {
    md += '\n[truncated]\n';
  }
  return md;
}

function buildReport(run, tasks) {
  const totalTasks = tasks.length;
  const passedTasks = tasks.filter((task) => task.passed === true).length;
  const summary = {
    schemaVersion: 1,
    runId: run.id,
    projectId: run.projectId,
    runKey: run.runKey,
    kind: run.kind,
    allPassed: totalTasks > 0 && passedTasks === totalTasks,
    totalTasks,
    passedTasks,
    passRate: run.passRate,
    verifyPassRate: run.verifyPassRate,
    avgCostUsd: run.avgCostUsd,
    avgTokens: run.avgTokens,
    avgDurationMs: run.avgDurationMs,
  };
  const json = {
    schema_version: 1,
    all_passed: summary.allPassed,
    run: {
      id: run.id,
      project_id: run.projectId,
      run_key: run.runKey,
      kind: run.kind,
      config_hash: run.configHash,
      model: run.model,
      provider: run.provider,
      prompt_version: run.promptVersion,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      pass_rate: run.passRate,
      verify_pass_rate: run.verifyPassRate,
      avg_cost_usd: run.avgCostUsd,
      avg_tokens: run.avgTokens,
      avg_duration_ms: run.avgDurationMs,
      metadata: run.metadata,
      created_at: run.createdAt,
    },
    aggregate: {
      total_tasks: summary.totalTasks,
      passed_tasks: summary.passedTasks,
      pass_rate: summary.passRate,
      verify_pass_rate: summary.verifyPassRate,
      avg_cost_usd: summary.avgCostUsd,
      avg_tokens: summary.avgTokens,
      avg_duration_ms: summary.avgDurationMs,
    },
    tasks: tasks.map((task) => ({
      task_id: task.taskId,
      passed: task.passed,
      guard_blocked: task.guardBlocked,
      verify_passed: task.verifyPassed,
      cost_usd: task.costUsd,
      tokens: task.tokens,
      duration_ms: task.durationMs,
      diff: task.diff,
      failure_reasons: task.failureReasons,
      logs_path: task.logsPath,
    })),
  };
  return { summary, json, markdown: renderMarkdown(run, tasks, summary) };
}

function normalizeLimit(value, field = 'limit') {
  if (value === undefined || value === null || value === '') return DEFAULT_LIMIT;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
    throw validation(`${field} must be an integer between 1 and ${MAX_LIMIT}`);
  }
  return parsed;
}

function normalizeOffset(value) {
  if (value === undefined || value === null || value === '') return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_OFFSET) {
    throw validation(`offset must be an integer between 0 and ${MAX_OFFSET}`);
  }
  return parsed;
}

function normalizeOptionalKind(value) {
  if (value === undefined || value === null || value === '') return null;
  return normalizeKind(value);
}

function normalizeRunId(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw validation('run id must be a UUID');
  }
  return value;
}

class EvalService {
  async ingestRun(projectId, input) {
    const pid = positiveInteger(projectId, 'projectId');
    const normalized = normalizeIngest(input);
    const hash = payloadHash(normalized);
    const storedMetadata = {
      ...normalized.metadata,
      _payloadHash: hash,
    };

    return transaction(async (client) => {
      const project = await client.query(
        'SELECT id FROM projects WHERE id = $1',
        [pid]
      );
      if (project.rows.length === 0) {
        throw new NotFoundError('Project not found');
      }

      const inserted = await client.query(
        `INSERT INTO eval_runs
           (project_id, run_key, kind, config_hash, model, provider,
            prompt_version, started_at, finished_at, pass_rate,
            verify_pass_rate, avg_cost_usd, avg_tokens, avg_duration_ms,
            metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
         ON CONFLICT (project_id, run_key) DO NOTHING
         RETURNING *`,
        [
          pid,
          normalized.runKey,
          normalized.kind,
          normalized.configHash,
          normalized.model,
          normalized.provider,
          normalized.promptVersion,
          normalized.startedAt,
          normalized.finishedAt,
          normalized.passRate,
          normalized.verifyPassRate,
          normalized.avgCostUsd,
          normalized.avgTokens,
          normalized.avgDurationMs,
          JSON.stringify(storedMetadata),
        ]
      );

      if (inserted.rows.length > 0) {
        const runRow = inserted.rows[0];
        const taskRows = [];
        for (const task of normalized.tasks) {
          const taskResult = await client.query(
            `INSERT INTO eval_tasks
               (run_id, task_id, passed, guard_blocked, verify_passed,
                cost_usd, tokens, duration_ms, diff, failure_reasons, logs_path)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11)
             RETURNING *`,
            [
              runRow.id,
              task.taskId,
              task.passed,
              task.guardBlocked,
              task.verifyPassed,
              task.costUsd,
              task.tokens,
              task.durationMs,
              JSON.stringify(task.diff),
              JSON.stringify(task.failureReasons),
              task.logsPath,
            ]
          );
          taskRows.push(taskResult.rows[0]);
        }
        taskRows.sort((a, b) => (a.task_id < b.task_id ? -1 : (a.task_id > b.task_id ? 1 : 0)));
        return {
          run: serializeRun(runRow),
          tasks: taskRows.map(serializeTask),
          replayed: false,
        };
      }

      const existing = await client.query(
        'SELECT * FROM eval_runs WHERE project_id = $1 AND run_key = $2',
        [pid, normalized.runKey]
      );
      const existingRow = existing.rows[0];
      if (!existingRow) {
        throw new Error('Eval run could not be stored');
      }
      const existingMetadata = parseObject(existingRow.metadata);
      if (existingMetadata._payloadHash !== hash) {
        throw conflict(
          'An eval run with this runKey already exists for a different payload',
          'IDEMPOTENCY_CONFLICT'
        );
      }
      const existingTasks = await client.query(
        'SELECT * FROM eval_tasks WHERE run_id = $1 ORDER BY task_id ASC',
        [existingRow.id]
      );
      return {
        run: serializeRun(existingRow),
        tasks: existingTasks.rows.map(serializeTask),
        replayed: true,
      };
    });
  }

  async listRuns(projectId, { kind, limit, offset } = {}) {
    const pid = positiveInteger(projectId, 'projectId');
    const normalizedKind = normalizeOptionalKind(kind);
    const max = normalizeLimit(limit);
    const start = normalizeOffset(offset);
    const params = [pid];
    const clauses = ['project_id = $1'];
    if (normalizedKind) {
      params.push(normalizedKind);
      clauses.push(`kind = $${params.length}`);
    }
    params.push(max, start);
    const limitParam = params.length - 1;
    const offsetParam = params.length;
    const result = await pool.query(
      `SELECT * FROM eval_runs
       WHERE ${clauses.join(' AND ')}
       ORDER BY COALESCE(finished_at, started_at) DESC, created_at DESC, id DESC
       LIMIT $${limitParam} OFFSET $${offsetParam}`,
      params
    );
    return result.rows.map(serializeRun);
  }

  async getRun(projectId, runId) {
    const pid = positiveInteger(projectId, 'projectId');
    const id = normalizeRunId(runId);
    const runResult = await pool.query(
      'SELECT * FROM eval_runs WHERE id = $1 AND project_id = $2',
      [id, pid]
    );
    if (runResult.rows.length === 0) {
      throw new NotFoundError('Eval run not found');
    }
    const taskResult = await pool.query(
      'SELECT * FROM eval_tasks WHERE run_id = $1 ORDER BY task_id ASC',
      [id]
    );
    const run = serializeRun(runResult.rows[0]);
    const tasks = taskResult.rows.map(serializeTask);
    return { run, tasks, report: buildReport(run, tasks) };
  }

  async getTrends(projectId, { kind, limit } = {}) {
    const pid = positiveInteger(projectId, 'projectId');
    const normalizedKind = normalizeOptionalKind(kind);
    const max = normalizeLimit(limit);
    const params = [pid];
    const clauses = ['project_id = $1'];
    if (normalizedKind) {
      params.push(normalizedKind);
      clauses.push(`kind = $${params.length}`);
    }
    params.push(max);
    const limitParam = params.length;
    const result = await pool.query(
      `SELECT id, project_id, run_key, kind, config_hash, model, provider,
              prompt_version, started_at, finished_at, pass_rate,
              verify_pass_rate, avg_cost_usd, avg_tokens, avg_duration_ms,
              created_at
         FROM (
           SELECT id, project_id, run_key, kind, config_hash, model, provider,
                  prompt_version, started_at, finished_at, pass_rate,
                  verify_pass_rate, avg_cost_usd, avg_tokens, avg_duration_ms,
                  created_at
             FROM eval_runs
            WHERE ${clauses.join(' AND ')}
            ORDER BY COALESCE(finished_at, started_at) DESC, created_at DESC, id DESC
            LIMIT $${limitParam}
         ) recent
        ORDER BY COALESCE(finished_at, started_at) ASC, created_at ASC, id ASC`,
      params
    );
    return result.rows.map(serializeRun);
  }
}

module.exports = new EvalService();
module.exports.EvalService = EvalService;
module.exports.KINDS = KINDS;
module.exports.DEFAULT_LIMIT = DEFAULT_LIMIT;
module.exports.MAX_LIMIT = MAX_LIMIT;
module.exports.MAX_TASKS = MAX_TASKS;
