const crypto = require('crypto');
const { ValidationError } = require('../errors/HttpError');

/**
 * fg-47 slice 1: aggregate primary and second-pass findings.
 *
 * Findings are derived rows (the per-pass rows stay authoritative). Dedupe is
 * by the fg-31 stable `finding_key`, falling back to a hash of file/line/message.
 * The highest severity wins and both passes' evidence is preserved.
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

function severityRank(value) {
  return SEVERITY_RANK[String(value || '').toLowerCase()] || 0;
}

function isBlockingSeverity(value) {
  return BLOCKING_SEVERITIES.includes(String(value || '').toLowerCase());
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

function passEvidence(pass, attemptId, severity) {
  return {
    pass,
    attemptId: attemptId == null ? null : String(attemptId),
    severity,
    blocking: isBlockingSeverity(severity),
  };
}

function mergeInto(target, finding, pass, attemptId) {
  const severity = String(finding.severity || 'info').toLowerCase();
  target.severity = severityRank(severity) > severityRank(target.severity)
    ? severity
    : target.severity;
  target.blocking = isBlockingSeverity(target.severity);
  if (target.file == null && finding.file != null) target.file = finding.file;
  if (target.line == null && finding.line != null) target.line = finding.line;
  if (!target.message && finding.message) target.message = String(finding.message);
  if (!target.suggestion && finding.suggestion) target.suggestion = String(finding.suggestion);
  if (finding.disagreement === true) target.disagreement = true;
  if (!target.passes.includes(pass)) target.passes.push(pass);
  const evidence = passEvidence(pass, attemptId, severity);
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
 *   mode?: 'off'|'advisory'|'blocking'}} [attempts] `mode` is the second-pass
 *   mode; it gates only the second-pass blocking findings. Primary findings
 *   always gate.
 */
function aggregate(primaryFindings = [], secondFindings = [], attempts = {}) {
  const mode = attempts.mode == null ? 'blocking' : String(attempts.mode).toLowerCase();
  if (!MODES.includes(mode)) {
    throw new ValidationError(`mode must be one of: ${MODES.join(', ')}`);
  }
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
  const blocksFrom = pass => findings.some(finding =>
    finding.blocking
    && finding.evidence.some(item => item.pass === pass && item.blocking));
  const primaryBlocking = blocksFrom('primary');
  const secondBlocking = blocksFrom('second');

  return {
    findings,
    blocking,
    advisory,
    counts: {
      total: findings.length,
      blocking: blocking.length,
      advisory: advisory.length,
      bySeverity: countBySeverity(findings),
    },
    disagreement,
    decision: {
      // `SECOND_REVIEW_MODE` only governs the second pass. The primary
      // reviewer's blocking findings must still gate in advisory mode.
      block: primaryBlocking || (mode === 'blocking' && secondBlocking),
      escalate: disagreement,
      mode,
      primaryBlocking,
      secondBlocking,
    },
  };
}

module.exports = {
  SEVERITY_RANK,
  BLOCKING_SEVERITIES,
  MODES,
  severityRank,
  isBlockingSeverity,
  findingKey,
  aggregate,
};
