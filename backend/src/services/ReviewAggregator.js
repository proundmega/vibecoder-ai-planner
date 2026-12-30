const crypto = require('crypto');
const { ValidationError } = require('../errors/HttpError');

/**
 * fg-47 slice 1: aggregate primary and second-pass findings.
 *
 * Findings are derived rows (the per-pass rows stay authoritative). Dedupe is
 * by the fg-31 stable `finding_key`, falling back to a hash of file/line/message.
 * The highest severity wins and both passes' evidence is preserved.
 *
 * fg-162 D9 adds deterministic security-sensitive detection and cap-exhaustion
 * escalation reasons. The per-finding evidence keeps the file/line/message for
 * each pass so an escalation payload carries both evidence sets.
 */

const SEVERITY_RANK = Object.freeze({
  critical: 6,
  high: 5,
  warning: 4,
  medium: 3,
  low: 2,
  info: 1,
});

const BLOCKING_SEVERITIES = Object.freeze(['critical', 'high']);
const MODES = Object.freeze(['off', 'advisory', 'blocking']);

// Conservative security classifier for review findings. It is deliberately
// deterministic so an escalation does not depend on another model call.
const SECURITY_PATTERNS = Object.freeze([
  /\b(?:security|vulnerab\w*|exploit\w*)\b/i,
  /\b(?:xss|csrf|ssrf|rce|sql\s+injection|command\s+injection|prompt\s+injection|injection)\b/i,
  /\b(?:auth(?:entication|orization|z)?|permission|privilege|access[\s_-]?control|rbac)\b/i,
  /\b(?:secret|credential|password|passwd|token|api[\s_-]?key|private[\s_-]?key)\b/i,
  /\b(?:sanitiz\w*|path\s+traversal|directory\s+traversal|unsafe\s+deserializ\w*|deserializ\w*)\b/i,
  /\b(?:crypto\w*|tls|encrypt\w*|decrypt\w*|signature|hmac)\b/i,
]);

function severityRank(value) {
  return SEVERITY_RANK[String(value || '').toLowerCase()] || 0;
}

function isBlockingSeverity(value) {
  return BLOCKING_SEVERITIES.includes(String(value || '').toLowerCase());
}

function isSecuritySensitiveFinding(finding) {
  if (!finding || typeof finding !== 'object') return false;
  if (finding.securitySensitive === true || finding.security_sensitive === true) return true;
  if (String(finding.category || '').toLowerCase() === 'security') return true;
  const material = [
    finding.message,
    finding.suggestion,
    finding.file,
  ].filter(Boolean).join(' ');
  return SECURITY_PATTERNS.some(pattern => pattern.test(material));
}

function fallbackKey(finding) {
  const material = [
    finding.file || '',
    finding.line ?? '',
    String(finding.message || '').trim().toLowerCase(),
  ].join('|');
  return `auto_${crypto.createHash('sha256').update(material).digest('hex').slice(0, 16)}`;
}

function findingKey(finding) {
  const explicit = finding.finding_key || finding.findingKey;
  return explicit ? String(explicit) : fallbackKey(finding);
}

function passEvidence(pass, attemptId, severity, finding = {}) {
  return {
    pass,
    attemptId: attemptId == null ? null : String(attemptId),
    severity,
    blocking: isBlockingSeverity(severity),
    file: finding.file ?? null,
    line: finding.line ?? null,
    message: finding.message == null ? '' : String(finding.message),
    suggestion: finding.suggestion == null ? null : String(finding.suggestion),
  };
}

function mergeInto(target, finding, pass, attemptId) {
  const severity = String(finding.severity || 'info').toLowerCase();
  target.severity = severityRank(severity) > severityRank(target.severity)
    ? severity
    : target.severity;
  target.blocking = isBlockingSeverity(target.severity);
  target.securitySensitive = target.securitySensitive || isSecuritySensitiveFinding(finding);
  if (target.file == null && finding.file != null) target.file = finding.file;
  if (target.line == null && finding.line != null) target.line = finding.line;
  if (!target.message && finding.message) target.message = String(finding.message);
  if (!target.suggestion && finding.suggestion) target.suggestion = String(finding.suggestion);
  if (finding.disagreement === true) target.disagreement = true;
  if (!target.passes.includes(pass)) target.passes.push(pass);
  const evidence = passEvidence(pass, attemptId, severity, finding);
  if (!target.evidence.some(item =>
    item.pass === evidence.pass
    && item.attemptId === evidence.attemptId
    && item.severity === evidence.severity)) {
    target.evidence.push(evidence);
  }
}

function addFindings(map, findings, pass, attemptId) {
  for (const finding of Array.isArray(findings) ? findings : []) {
    if (!finding || typeof finding !== 'object') continue;
    const key = findingKey(finding);
    if (!map.has(key)) {
      map.set(key, {
        key,
        severity: String(finding.severity || 'info').toLowerCase(),
        blocking: false,
        securitySensitive: false,
        file: finding.file ?? null,
        line: finding.line ?? null,
        message: finding.message ? String(finding.message) : '',
        suggestion: finding.suggestion ? String(finding.suggestion) : null,
        passes: [],
        evidence: [],
      });
    }
    const target = map.get(key);
    target.blocking = isBlockingSeverity(target.severity);
    mergeInto(target, finding, pass, attemptId);
  }
}

function countBySeverity(findings) {
  const counts = {};
  for (const finding of findings) {
    counts[finding.severity] = (counts[finding.severity] || 0) + 1;
  }
  return counts;
}

/**
 * @param {object[]} primaryFindings
 * @param {object[]} secondFindings
 * @param {{primaryAttemptId?: string|null, secondAttemptId?: string|null,
 *   mode?: 'off'|'advisory'|'blocking', capReason?: string|null}} [attempts]
 *   `mode` is the second-pass mode; it gates only the second-pass blocking
 *   findings. Primary findings always gate. `capReason` records a per-pass cap
 *   exhaustion (`token_cap`/`duration_cap`) and forces human escalation.
 */
function aggregate(primaryFindings = [], secondFindings = [], attempts = {}) {
  const mode = attempts.mode == null ? 'blocking' : String(attempts.mode).toLowerCase();
  if (!MODES.includes(mode)) {
    throw new ValidationError(`mode must be one of: ${MODES.join(', ')}`);
  }
  const capReason = attempts.capReason == null || attempts.capReason === ''
    ? null
    : String(attempts.capReason);
  const map = new Map();
  addFindings(map, primaryFindings, 'primary', attempts.primaryAttemptId);
  addFindings(map, secondFindings, 'second', attempts.secondAttemptId);

  const findings = [...map.values()];
  // A key both passes found at different blocking classes is a disagreement,
  // not a silent merge; a human has to adjudicate it (FR6).
  const disagreement = findings.some(finding => {
    if (finding.disagreement === true) return true;
    const classes = new Set(finding.evidence.map(item => item.blocking));
    return classes.size > 1;
  });

  const blocking = findings.filter(finding => finding.blocking);
  const advisory = findings.filter(finding => !finding.blocking);
  const securityFindings = findings.filter(finding => finding.securitySensitive);
  const blocksFrom = pass => findings.some(finding =>
    finding.blocking
    && finding.evidence.some(item => item.pass === pass && item.blocking));
  const primaryBlocking = blocksFrom('primary');
  const secondBlocking = blocksFrom('second');

  const escalationReasons = [];
  if (disagreement) escalationReasons.push('disagreement');
  if (securityFindings.length > 0) escalationReasons.push('security_sensitive');
  if (capReason) escalationReasons.push('cost_capped');

  return {
    findings,
    blocking,
    advisory,
    securityFindings,
    counts: {
      total: findings.length,
      blocking: blocking.length,
      advisory: advisory.length,
      securitySensitive: securityFindings.length,
      bySeverity: countBySeverity(findings),
    },
    disagreement,
    decision: {
      // `SECOND_REVIEW_MODE` only governs the second pass. The primary
      // reviewer's blocking findings must still gate in advisory mode.
      block: primaryBlocking || (mode === 'blocking' && secondBlocking),
      escalate: escalationReasons.length > 0,
      mode,
      primaryBlocking,
      secondBlocking,
      escalationReasons,
      capReason,
      securitySensitive: securityFindings.length > 0,
    },
  };
}

module.exports = {
  SEVERITY_RANK,
  BLOCKING_SEVERITIES,
  MODES,
  SECURITY_PATTERNS,
  severityRank,
  isBlockingSeverity,
  isSecuritySensitiveFinding,
  findingKey,
  aggregate,
};
