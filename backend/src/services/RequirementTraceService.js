const crypto = require('crypto');
const { pool, transaction } = require('../db');
const logger = require('../utils/logger');
const ProjectAccessService = require('./ProjectAccessService');
const {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  TraceabilityGateError,
} = require('../errors/HttpError');

const STATUSES = ['verified', 'partial', 'missing', 'waived'];
const REPORT_FORMATS = ['jest', 'vitest', 'junit', 'pytest'];
const DEFAULT_MAX_REPORT_BYTES = 2_000_000;
const DEFAULT_MAX_REQUIREMENTS = 500;

function maxReportBytes() {
  const value = parseInt(process.env.TRACE_MAX_REPORT_BYTES || '', 10);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_REPORT_BYTES;
}

function maxRequirements() {
  const value = parseInt(process.env.TRACE_MAX_REQUIREMENTS || '', 10);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_REQUIREMENTS;
}

/** Split one Markdown table row, honouring escaped pipes and inline code. */
function splitRow(line) {
  const value = String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let cell = '';
  let inCode = false;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === '\\' && value[i + 1] === '|') {
      cell += '|';
      i += 1;
      continue;
    }
    if (char === '`') {
      inCode = !inCode;
      cell += char;
      continue;
    }
    if (char === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * FR1: parse `FR*`/`NFR*` rows and acceptance statements. Duplicate IDs and
 * rows without acceptance are reported, not silently dropped.
 */
function parseRequirements(text) {
  const requirements = [];
  const errors = [];
  const seen = new Set();
  for (const line of String(text || '').split('\n')) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = splitRow(line);
    const id = String(cells[0] || '').replace(/[`*]/g, '').trim();
    if (!/^(?:FR|NFR)\d+$/.test(id)) continue;
    const requirement = String(cells[1] || '').trim();
    const acceptance = String(cells[2] || '').trim();
    if (seen.has(id)) {
      errors.push({ code: 'DUPLICATE_REQUIREMENT_ID', requirementId: id });
      continue;
    }
    seen.add(id);
    if (!acceptance) {
      errors.push({ code: 'MISSING_ACCEPTANCE', requirementId: id });
      continue;
    }
    requirements.push({ id, requirement, acceptance });
  }
  if (requirements.length > maxRequirements()) {
    errors.push({ code: 'TOO_MANY_REQUIREMENTS', limit: maxRequirements() });
  }
  return { requirements, errors };
}

function asArray(value) {
  if (Array.isArray(value)) return value.map(item => String(item)).filter(Boolean);
  return [];
}

/**
 * FR2: explicit manifest mappings. Unknown IDs are a failure, so a typo cannot
 * attach evidence silently.
 */
function parseManifest(raw, knownIds) {
  const mappings = {};
  const errors = [];
  if (raw === undefined || raw === null || raw === '') return { mappings, errors };
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return { mappings, errors: [{ code: 'MANIFEST_PARSE_FAILED' }] };
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { mappings, errors: [{ code: 'MANIFEST_PARSE_FAILED' }] };
  }
  const entries = data.requirements || {};
  for (const [id, entry] of Object.entries(entries)) {
    if (knownIds && !knownIds.has(id)) {
      errors.push({ code: 'UNKNOWN_REQUIREMENT_ID', requirementId: id });
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push({ code: 'MANIFEST_PARSE_FAILED', requirementId: id });
      continue;
    }
    mappings[id] = {
      code: asArray(entry.code),
      tests: asArray(entry.tests),
    };
  }
  return { mappings, errors };
}

function isTestFile(file) {
  return /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.|(?:Test|Tests|IT)\.java$/i.test(
    String(file || '')
  );
}

function annotationRequirementIds(text) {
  const ids = new Set();
  for (const match of String(text || '').matchAll(/@req\s+((?:(?:FR|NFR)\d+\s*[, ]*\s*)+)/g)) {
    for (const id of match[1].matchAll(/(?:FR|NFR)\d+/g)) ids.add(id[0]);
  }
  for (const match of String(text || '').matchAll(/@(?:Tag|DisplayName)\(\s*["']([^"']+)["']/g)) {
    for (const id of match[1].matchAll(/\b(?:FR|NFR)\d+\b/g)) ids.add(id[0]);
  }
  for (const match of String(text || '').matchAll(/\[((?:FR|NFR)\d+)\]/g)) {
    ids.add(match[1]);
  }
  return [...ids];
}

/**
 * FR2: explicit code/test annotations (`@req FR1`, `[FR1]`, `@Tag("FR1")`).
 * A test file annotates the test; any other file annotates code.
 */
function collectAnnotations(entries, knownIds) {
  const mappings = {};
  const errors = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const file = String(entry && entry.file ? entry.file : '').trim();
    if (!file) continue;
    const isTest = isTestFile(file) || entry.kind === 'test';
    const ids = new Set(annotationRequirementIds(entry.text || ''));
    // Test names commonly read `FR1 resets the password`; only test files get
    // the plain-ID form so a passing comment in production code cannot attach
    // test evidence by accident.
    if (isTest) {
      for (const match of String(entry.text || '').matchAll(/\b(?:FR|NFR)\d+\b/g)) ids.add(match[0]);
    }
    if (!ids.size) continue;
    for (const id of ids) {
      if (knownIds && !knownIds.has(id)) {
        errors.push({ code: 'UNKNOWN_REQUIREMENT_ID', requirementId: id, file });
        continue;
      }
      mappings[id] = mappings[id] || { code: [], tests: [] };
      const ref = entry.testName ? `${file}::${entry.testName}` : file;
      if (isTest) mappings[id].tests.push(ref);
      else mappings[id].code.push(ref);
    }
  }
  return { mappings, errors };
}

function parseJestReport(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const cases = [];
  for (const suite of data.testResults || []) {
    for (const assertion of suite.assertionResults || []) {
      const name = assertion.fullName || assertion.title || '';
      const status = assertion.status === 'passed'
        ? 'passed'
        : assertion.status === 'pending' || assertion.status === 'skipped'
          ? 'skipped'
          : 'failed';
      cases.push({ name, file: suite.name || assertion.ancestorTitles?.join(' > ') || '', status });
    }
  }
  return cases;
}

function parseJUnitReport(raw) {
  const cases = [];
  const text = String(raw || '');
  for (const match of text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    const attr = name => {
      const hit = attrs.match(new RegExp(`${name}="([^"]*)"`));
      return hit ? hit[1] : '';
    };
    const failed = /<(?:failure|error)\b/.test(body) || /\bstatus="(?:failed|error)"/.test(body);
    const skipped = /<skipped\b/.test(body);
    cases.push({
      name: attr('name'),
      file: attr('classname') || attr('file') || '',
      status: skipped ? 'skipped' : failed ? 'failed' : 'passed',
    });
  }
  if (/<testcase\b/.test(text) && cases.length === 0) {
    throw new Error('malformed JUnit XML');
  }
  // A truncated payload can stop before any <testcase> (for example an
  // unclosed <testsuite). If the text is not a complete suite, record the
  // parse failure instead of silently returning zero cases.
  const hasClosedSuite = /<testsuites?\b[^>]*\/>/.test(text) ||
    /<testsuite\b[\s\S]*<\/testsuite>/.test(text);
  if (!/<testcase\b/.test(text) && !hasClosedSuite) {
    throw new Error('malformed JUnit XML');
  }
  return cases;
}

function parsePytestReport(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return (data.tests || []).map(test => ({
    name: test.nodeid || test.name || '',
    file: String(test.nodeid || '').split('::')[0],
    status: test.outcome === 'passed' ? 'passed' : test.outcome === 'skipped' ? 'skipped' : 'failed',
  }));
}

/**
 * FR3: ingest a machine-readable report. Malformed and oversized reports are
 * reported as errors; they never mark a requirement verified.
 */
function parseReport({ format, content } = {}) {
  const normalized = String(format || '').toLowerCase();
  if (!REPORT_FORMATS.includes(normalized)) {
    return { cases: [], errors: [{ code: 'UNKNOWN_REPORT_FORMAT', format: normalized }], capped: false };
  }
  const bytes = typeof content === 'string' ? Buffer.byteLength(content) : Buffer.byteLength(JSON.stringify(content || ''));
  if (bytes > maxReportBytes()) {
    return { cases: [], errors: [{ code: 'REPORT_CAPPED', bytes }], capped: true };
  }
  try {
    if (normalized === 'jest' || normalized === 'vitest') {
      return { cases: parseJestReport(content), errors: [], capped: false };
    }
    if (normalized === 'junit') {
      return { cases: parseJUnitReport(content), errors: [], capped: false };
    }
    return { cases: parsePytestReport(content), errors: [], capped: false };
  } catch {
    return { cases: [], errors: [{ code: 'REPORT_PARSE_FAILED', format: normalized }], capped: false };
  }
}

function testCaseIds(name) {
  return [...new Set([...String(name || '').matchAll(/\b(?:FR|NFR)\d+\b/g)].map(match => match[0]))];
}

function mergeMappings(...sources) {
  const merged = {};
  for (const source of sources) {
    for (const [id, mapping] of Object.entries(source || {})) {
      merged[id] = merged[id] || { code: [], tests: [] };
      merged[id].code.push(...(mapping.code || []));
      merged[id].tests.push(...(mapping.tests || []));
    }
  }
  for (const id of Object.keys(merged)) {
    merged[id].code = [...new Set(merged[id].code)];
    merged[id].tests = [...new Set(merged[id].tests)];
  }
  return merged;
}

/** NFR2: strip likely secrets before a ref is stored or returned. */
function redact(value) {
  return String(value ?? '')
    .replace(/(--(?:token|password|secret|api[-_]?key)=)\S+/gi, '$1***')
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
}

function verificationRefs(verification, evidenceSha) {
  const refs = [];
  for (const entry of Array.isArray(verification) ? verification : []) {
    if (!entry || typeof entry !== 'object') continue;
    const exitCode = Number(entry.exitCode);
    const label = redact(entry.command || entry.name || 'verification');
    const shaMatches = Boolean(entry.sha) && sameSha(entry.sha, evidenceSha);
    refs.push({
      ref: `${label} (exit ${Number.isFinite(exitCode) ? exitCode : 'unknown'})`,
      passed: exitCode === 0 && entry.timedOut !== true && shaMatches,
      sha: entry.sha || null,
    });
  }
  return refs;
}

/**
 * FR5/FR6: one row per requirement with code, test and verification refs.
 * Counts are derived from rows; there is deliberately no composite score.
 */
function computeSnapshot({
  requirementText = '',
  manifest = null,
  annotations = [],
  reports = [],
  verification = [],
  evidenceSha = '',
  now = new Date(),
} = {}) {
  const registry = parseRequirements(requirementText);
  const knownIds = new Set(registry.requirements.map(item => item.id));
  const manifestResult = parseManifest(manifest, knownIds);
  const annotationResult = collectAnnotations(annotations, knownIds);
  const mappings = mergeMappings(manifestResult.mappings, annotationResult.mappings);

  const errors = [...registry.errors, ...manifestResult.errors, ...annotationResult.errors];
  const cases = [];
  let capped = false;
  for (const report of Array.isArray(reports) ? reports : []) {
    const parsed = parseReport(report);
    cases.push(...parsed.cases);
    errors.push(...parsed.errors);
    if (parsed.capped) capped = true;
  }

  const verifications = verificationRefs(verification, evidenceSha);
  const requirements = registry.requirements.map(({ id }) => {
    const mapping = mappings[id] || { code: [], tests: [] };
    const matching = cases.filter(test => testCaseIds(test.name).includes(id));
    const passingTest = matching.some(test => test.status === 'passed');
    const passingVerification = verifications.some(ref => ref.passed);
    const testRefs = [...new Set([
      ...mapping.tests,
      ...matching.map(test => `${test.file || 'test'}::${test.name}`),
    ])];
    const codeRefs = [...new Set(mapping.code)];
    let status;
    if (!codeRefs.length && !testRefs.length) status = 'missing';
    else if (codeRefs.length && testRefs.length && (passingTest || passingVerification)) status = 'verified';
    else status = 'partial';
    return {
      id,
      status,
      codeRefs,
      testRefs,
      verificationRefs: verifications.map(ref => ({ ref: ref.ref, sha: ref.sha, passed: ref.passed })),
    };
  });

  const counts = { verified: 0, partial: 0, missing: 0, waived: 0 };
  for (const row of requirements) counts[row.status] += 1;
  return {
    evidenceSha: String(evidenceSha || ''),
    computedAt: new Date(now).toISOString(),
    counts,
    requirements,
    errors,
    capped,
    deterministicKey: crypto
      .createHash('sha256')
      .update(JSON.stringify({ evidenceSha, requirements }))
      .digest('hex'),
  };
}

function gateMode() {
  const configured = String(process.env.TRACEABILITY_GATE_MODE || 'warn').toLowerCase();
  return ['off', 'warn', 'enforce'].includes(configured) ? configured : 'warn';
}

function sameSha(left, right) {
  if (!left || !right) return false;
  const a = String(left).toLowerCase();
  const b = String(right).toLowerCase();
  return a === b || (a.length >= 7 && b.startsWith(a)) || (b.length >= 7 && a.startsWith(b));
}

function activeWaiver(row, now = new Date()) {
  if (!row.waiver_reason) return false;
  if (!row.waiver_expires_at) return true;
  return new Date(row.waiver_expires_at).getTime() > new Date(now).getTime();
}

function mapRow(row, now = new Date()) {
  return {
    id: row.requirement_id,
    status: activeWaiver(row, now) ? 'waived' : row.status,
    codeRefs: row.code_refs || [],
    testRefs: row.test_refs || [],
    // Slice 1 stored verification refs as strings; normalize older snapshots
    // so the API/panel always receive the {ref, sha, passed} shape.
    verificationRefs: (row.verification_refs || []).map(ref =>
      typeof ref === 'string' ? { ref, sha: null, passed: false } : ref),
    waiverReason: row.waiver_reason || null,
    waiverExpiresAt: row.waiver_expires_at || null,
  };
}

function emptyReport(ticketId) {
  return {
    ticketId,
    evidenceSha: null,
    computedAt: null,
    counts: { verified: 0, partial: 0, missing: 0, waived: 0 },
    requirements: [],
    capped: false,
    parseFailed: false,
    errors: [],
  };
}

class RequirementTraceService {
  /** Load the requirement file from the latest planning row (01, then 00). */
  async loadRequirements(ticketId, db = pool) {
    const result = await db.query(
      `SELECT file_key, content
         FROM ticket_planning
        WHERE ticket_id = $1
          AND file_key IN ('01_ARCHITECT_REQUIREMENT.md', '00_ARCHITECT_CHECKLIST.md')
        ORDER BY file_key ASC, version DESC`,
      [ticketId]
    );
    const preferred = result.rows.find(row => row.file_key === '01_ARCHITECT_REQUIREMENT.md');
    const fallback = result.rows.find(row => row.file_key === '00_ARCHITECT_CHECKLIST.md');
    return (preferred || fallback || {}).content || '';
  }

  /** FR5: persist a snapshot; same SHA is idempotent per requirement. */
  async persist(ticketId, snapshot, actor = {}, runId = null, db = pool, errors = []) {
    for (const row of snapshot.requirements) {
      await db.query(
        `INSERT INTO ticket_requirement_trace
           (ticket_id, requirement_id, status, code_refs, test_refs, verification_refs, evidence_sha, computed_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8)
         ON CONFLICT (ticket_id, requirement_id, evidence_sha)
         DO UPDATE SET status = EXCLUDED.status,
                       code_refs = EXCLUDED.code_refs,
                       test_refs = EXCLUDED.test_refs,
                       verification_refs = EXCLUDED.verification_refs,
                       computed_at = EXCLUDED.computed_at`,
        [
          ticketId,
          row.id,
          row.status,
          JSON.stringify(row.codeRefs),
          JSON.stringify(row.testRefs),
          JSON.stringify(row.verificationRefs),
          snapshot.evidenceSha,
          snapshot.computedAt,
        ]
      );
    }
    await db.query(
      `INSERT INTO ticket_requirement_trace_events
         (ticket_id, action, run_id, evidence_sha, actor_type, actor_user_id, actor_agent_id, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        ticketId,
        'computed',
        runId,
        snapshot.evidenceSha,
        actor.type || 'system',
        actor.userId ?? null,
        actor.agentId ?? null,
        JSON.stringify({ counts: snapshot.counts, capped: snapshot.capped }),
      ]
    );
    const detail = snapshot.capped
      ? { limitBytes: maxReportBytes() }
      : { errors: errors.map(error => error.code) };
    for (const action of [
      ...(snapshot.capped ? ['report_capped'] : []),
      ...(errors.some(error => ['REPORT_PARSE_FAILED', 'UNKNOWN_REPORT_FORMAT'].includes(error.code))
        ? ['report_parse_failed']
        : []),
    ]) {
      await db.query(
        `INSERT INTO ticket_requirement_trace_events
           (ticket_id, action, run_id, evidence_sha, actor_type, actor_user_id, actor_agent_id, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
        [
          ticketId,
          action,
          runId,
          snapshot.evidenceSha,
          actor.type || 'system',
          actor.userId ?? null,
          actor.agentId ?? null,
          JSON.stringify(detail),
        ]
      );
    }
  }

  /**
   * Recompute for a SHA. The service consumes evidence; it never runs tests or
   * mutates the repository (NFR3).
   */
  async recompute(ticketId, input = {}, actor = {}, runId = null, db = pool) {
    // The evidence path is the agent/supervisor/CI credential. A human
    // TICKET_UPDATE request must not be able to fabricate a snapshot.
    if (actor.type === 'user' && process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE !== 'true') {
      throw new ForbiddenError('recompute requires the agent/supervisor evidence path');
    }
    const evidenceSha = String(input.sha || input.evidenceSha || '').trim();
    if (!evidenceSha) throw new ValidationError('evidence sha is required');
    // Requirements are always loaded from ticket_planning; caller-supplied
    // requirement text is ignored.
    const requirementText = await this.loadRequirements(ticketId, db);
    const snapshot = computeSnapshot({
      requirementText,
      manifest: input.manifest,
      annotations: input.annotations,
      reports: input.reports,
      verification: input.verification,
      evidenceSha,
    });
    if (snapshot.errors.some(error => error.code === 'UNKNOWN_REQUIREMENT_ID')) {
      throw new ValidationError('unknown requirement id in mapping', snapshot.errors);
    }
    if (snapshot.errors.some(error => ['DUPLICATE_REQUIREMENT_ID', 'MISSING_ACCEPTANCE', 'TOO_MANY_REQUIREMENTS'].includes(error.code))) {
      throw new ValidationError('requirement registry is invalid', snapshot.errors);
    }
    if (!snapshot.requirements.length) {
      throw new ValidationError('no requirements found for this ticket');
    }
    await this.persist(ticketId, snapshot, actor, runId, db, snapshot.errors);
    logger.info(
      `Requirement trace computed for ticket ${ticketId} at ${evidenceSha}: ` +
      `${snapshot.counts.verified} verified, ${snapshot.counts.partial} partial, ${snapshot.counts.missing} missing`
    );
    return {
      ticketId,
      evidenceSha: snapshot.evidenceSha,
      computedAt: snapshot.computedAt,
      counts: snapshot.counts,
      requirements: snapshot.requirements,
      errors: snapshot.errors,
      capped: snapshot.capped,
    };
  }

  /** FR6/FG-36: latest snapshot and gap report. */
  async getLatest(ticketId, db = pool) {
    const result = await db.query(
      `SELECT t.*,
              (
                SELECT e.detail
                  FROM ticket_requirement_trace_events e
                 WHERE e.ticket_id = t.ticket_id
                   AND e.action = 'computed'
                   AND e.evidence_sha = t.evidence_sha
                 ORDER BY e.created_at DESC
                 LIMIT 1
              ) AS computed_detail,
              (
                SELECT jsonb_agg(jsonb_build_object('action', e.action, 'detail', e.detail))
                  FROM ticket_requirement_trace_events e
                 WHERE e.ticket_id = t.ticket_id
                   AND e.evidence_sha = t.evidence_sha
                   AND e.action IN ('report_capped', 'report_parse_failed')
              ) AS flag_events
         FROM ticket_requirement_trace t
        WHERE t.ticket_id = $1
          AND t.evidence_sha = (
            SELECT evidence_sha
              FROM ticket_requirement_trace_events
             WHERE ticket_id = $1
               AND action = 'computed'
               AND evidence_sha IS NOT NULL
             ORDER BY created_at DESC
             LIMIT 1
          )
        ORDER BY t.requirement_id ASC`,
      [ticketId]
    );
    if (!result.rows.length) return emptyReport(ticketId);
    const now = new Date();
    const requirements = result.rows.map(row => mapRow(row, now));
    const counts = { verified: 0, partial: 0, missing: 0, waived: 0 };
    for (const row of requirements) counts[row.status] += 1;
    const computedDetail = result.rows[0].computed_detail || {};
    const flagRows = Array.isArray(result.rows[0].flag_events)
      ? result.rows[0].flag_events
      : [];
    const parseRow = flagRows.find(row => row.action === 'report_parse_failed');
    return {
      ticketId,
      evidenceSha: result.rows[0].evidence_sha,
      computedAt: result.rows[0].computed_at,
      counts,
      requirements,
      capped: computedDetail.capped === true
        || flagRows.some(row => row.action === 'report_capped'),
      parseFailed: Boolean(parseRow),
      errors: parseRow?.detail?.errors || [],
    };
  }

  async recordEvent(ticketId, action, { runId = null, sha = null, actor = {}, detail = null } = {}, db = pool) {
    await db.query(
      `INSERT INTO ticket_requirement_trace_events
         (ticket_id, action, run_id, evidence_sha, actor_type, actor_user_id, actor_agent_id, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        ticketId,
        action,
        runId,
        sha,
        actor.type || 'system',
        actor.userId ?? null,
        actor.agentId ?? null,
        detail === null ? null : JSON.stringify(detail),
      ]
    );
  }

  /** FR8: only a project member with the waiver permission may waive, never an agent. */
  async assertCanWaive(ticketId, actor = {}, db = pool) {
    if (actor.type === 'agent') {
      throw new ForbiddenError('Agents cannot waive traceability gaps');
    }
    if (!actor.userId) throw new ForbiddenError('A user is required to waive traceability gaps');
    const result = await db.query(
      'SELECT project_id FROM tickets WHERE id = $1 AND deleted_at IS NULL',
      [ticketId]
    );
    if (!result.rows.length) throw new NotFoundError('Ticket not found');
    await ProjectAccessService.assertProjectMember(actor.userId, result.rows[0].project_id, {}, db);
  }

  /** FR8: scoped waiver for named requirement IDs at the latest evidence SHA. */
  async waive(ticketId, requirementIds, { reason, expiresAt = null } = {}, actor = {}, db = null) {
    const ids = [...new Set((Array.isArray(requirementIds) ? requirementIds : []).map(String))];
    if (!ids.length) throw new ValidationError('at least one requirement id is required');
    if (!String(reason || '').trim()) throw new ValidationError('a waiver reason is required');
    const expires = expiresAt ? new Date(expiresAt) : null;
    if (expires && Number.isNaN(expires.getTime())) throw new ValidationError('expiresAt must be a valid date');
    if (expires && expires.getTime() <= Date.now()) throw new ValidationError('expiresAt must be in the future');
    // The waiver update and its audit event run in one transaction so an
    // event-insert failure cannot leave a waiver without an audit row.
    const run = async (client) => {
      await this.assertCanWaive(ticketId, actor, client);

      const report = await this.getLatest(ticketId, client);
      if (!report.evidenceSha) throw new ValidationError('no traceability snapshot to waive');
      const known = new Set(report.requirements.map(row => row.id));
      const unknown = ids.filter(id => !known.has(id));
      if (unknown.length) throw new ValidationError('unknown requirement id in waiver', unknown);

      await client.query(
        `UPDATE ticket_requirement_trace
            SET waiver_reason = $1,
                waiver_expires_at = $2,
                waiver_by = $3
          WHERE ticket_id = $4
            AND evidence_sha = $5
            AND requirement_id = ANY($6::text[])`,
        [
          String(reason).trim(),
          expires ? expires.toISOString() : null,
          actor.userId,
          ticketId,
          report.evidenceSha,
          ids,
        ]
      );
      await this.recordEvent(ticketId, 'waived', {
        sha: report.evidenceSha,
        actor,
        detail: { requirementIds: ids, reason: String(reason).trim(), expiresAt: expires ? expires.toISOString() : null },
      }, client);
      return this.getLatest(ticketId, client);
    };
    return db ? run(db) : transaction(run);
  }

  /** FR8: revoking clears the waiver; the computed status becomes visible again. */
  async revokeWaiver(ticketId, requirementId, actor = {}, db = null) {
    const run = async (client) => {
      await this.assertCanWaive(ticketId, actor, client);
      const report = await this.getLatest(ticketId, client);
      if (!report.evidenceSha) throw new ValidationError('no traceability snapshot to revoke');
      const result = await client.query(
        `UPDATE ticket_requirement_trace
            SET waiver_reason = NULL,
                waiver_expires_at = NULL,
                waiver_by = NULL
          WHERE ticket_id = $1
            AND evidence_sha = $2
            AND requirement_id = $3
            AND waiver_reason IS NOT NULL
          RETURNING requirement_id`,
        [ticketId, report.evidenceSha, requirementId]
      );
      if (!result.rows.length) throw new NotFoundError('Waiver not found');
      await this.recordEvent(ticketId, 'waiver_revoked', {
        sha: report.evidenceSha,
        actor,
        detail: { requirementId },
      }, client);
      return this.getLatest(ticketId, client);
    };
    return db ? run(db) : transaction(run);
  }

  /**
   * FR7: gate `review -> human_approval` and merge consumers.
   * `warn` records and allows; `enforce` throws; a missing snapshot is
   * grandfathered (NFR5).
   */
  async assertGate(ticketId, { sha = null, actor = {}, db = pool } = {}) {
    const mode = gateMode();
    if (mode === 'off') return { mode, allowed: true, blocked: false, gaps: 0 };
    let report;
    try {
      report = await this.getLatest(ticketId, db);
    } catch (error) {
      logger.warn(`Requirement trace gate unavailable for ticket ${ticketId}: ${error.message}`);
      // `warn` stays advisory, but `enforce` must not silently allow a
      // transition just because the trace store is unavailable.
      if (mode === 'enforce') {
        throw new TraceabilityGateError('Requirement traceability is unavailable', {
          reason: 'trace_unavailable',
        });
      }
      return { mode, allowed: true, blocked: false, reason: 'trace_unavailable' };
    }
    if (!report.evidenceSha) {
      return { mode, allowed: true, blocked: false, reason: 'no_snapshot' };
    }
    const stale = Boolean(sha) && !sameSha(sha, report.evidenceSha);
    const gaps = report.counts.partial + report.counts.missing;
    const blocked = gaps > 0 || stale;
    if (blocked) {
      // Write the audit row on the pool, not the caller's transaction: in
      // `enforce` the caller rolls back after this throws, and the block event
      // must survive so the 409 has an audit trail.
      await this.recordEvent(ticketId, 'gate_blocked', {
        sha: report.evidenceSha,
        actor,
        detail: { mode, gaps, stale, requestedSha: sha || null },
      });
    }
    if (blocked && mode === 'enforce') {
      throw new TraceabilityGateError('Requirement traceability has unresolved gaps', {
        gaps,
        stale,
        evidenceSha: report.evidenceSha,
        requestedSha: sha || null,
      });
    }
    return { mode, allowed: true, blocked, gaps, stale, evidenceSha: report.evidenceSha };
  }

  /** FR10: event rows, filterable by run_id. */
  async listEvents(ticketId, { runId = null } = {}, db = pool) {
    const result = await db.query(
      `SELECT id, action, run_id, evidence_sha, actor_type, actor_user_id, actor_agent_id, detail, created_at
         FROM ticket_requirement_trace_events
        WHERE ticket_id = $1
          AND ($2::text IS NULL OR run_id = $2)
        ORDER BY created_at DESC`,
      [ticketId, runId]
    );
    return result.rows.map(row => ({
      id: row.id,
      action: row.action,
      runId: row.run_id,
      evidenceSha: row.evidence_sha,
      actorType: row.actor_type,
      actorUserId: row.actor_user_id,
      actorAgentId: row.actor_agent_id,
      detail: row.detail || null,
      createdAt: row.created_at,
    }));
  }
}

const service = new RequirementTraceService();
Object.assign(service, {
  STATUSES,
  REPORT_FORMATS,
  splitRow,
  parseRequirements,
  parseManifest,
  collectAnnotations,
  parseReport,
  redact,
  computeSnapshot,
});

module.exports = service;
