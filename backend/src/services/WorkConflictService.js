const { ValidationError } = require('../errors/HttpError');
const AutonomyPolicyService = require('./AutonomyPolicyService');

/**
 * fg-40: write-scope canonicalization, overlap detection and actual-diff
 * classification for orchestrated tasks.
 *
 * Scopes are repository-relative globs. Traversal, absolute paths, control
 * characters and symlink-style escape segments are rejected before they can
 * become task branches or approval checks.
 */

const MAX_SCOPES = 64;
const MAX_PATH_LENGTH = 512;

function normalizeScopePath(raw) {
  if (typeof raw !== 'string') {
    throw new ValidationError('write scope entries must be strings');
  }
  let value = raw.trim().replace(/\\/g, '/');
  if (!value) throw new ValidationError('write scope entry cannot be empty');
  while (value.startsWith('./')) value = value.slice(2);
  if (value.length > MAX_PATH_LENGTH) {
    throw new ValidationError(`write scope exceeds ${MAX_PATH_LENGTH} characters`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new ValidationError('write scope contains control characters');
  }
  if (value.startsWith('/') || /^[A-Za-z]:\//.test(value)) {
    throw new ValidationError('write scope must be repository-relative');
  }
  if (value.startsWith('~')) {
    throw new ValidationError('write scope cannot reference a home directory');
  }
  const segments = value.split('/').filter((segment) => segment !== '');
  if (segments.length === 0) {
    throw new ValidationError('write scope entry cannot be empty');
  }
  for (const segment of segments) {
    if (segment === '..' || segment === '.') {
      throw new ValidationError('write scope cannot contain path traversal');
    }
    if (segment === '.git') {
      throw new ValidationError('write scope cannot target .git');
    }
  }
  value = segments.join('/');
  if (value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

function validateWriteScope(scopes) {
  if (scopes === undefined || scopes === null) return [];
  if (!Array.isArray(scopes)) {
    throw new ValidationError('writeScope must be an array of repository paths');
  }
  if (scopes.length > MAX_SCOPES) {
    throw new ValidationError(`writeScope exceeds the maximum of ${MAX_SCOPES} entries`);
  }
  const normalized = [];
  const seen = new Set();
  for (const scope of scopes) {
    const path = normalizeScopePath(scope);
    if (!seen.has(path)) {
      seen.add(path);
      normalized.push(path);
    }
  }
  return normalized;
}

function globToRegex(glob) {
  const normalized = normalizeScopePath(glob);
  let regex = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        i += 1;
        if (normalized[i + 1] === '/') {
          i += 1;
          regex += '(?:.*/)?';
        } else {
          regex += '.*';
        }
      } else {
        regex += '[^/]*';
      }
    } else if (ch === '?') {
      regex += '[^/]';
    } else if ('\\.[]{}()+-^$|'.includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += '$';
  return new RegExp(regex);
}

function matchesScope(pattern, filePath) {
  const normalized = normalizeScopePath(filePath);
  const patternValue = normalizeScopePath(pattern);
  if (globToRegex(patternValue).test(normalized)) return true;
  // A directory scope without an explicit glob also owns its descendants.
  if (!/[*?]/.test(patternValue)) {
    return normalized === patternValue || normalized.startsWith(`${patternValue}/`);
  }
  return false;
}

function staticPrefix(pattern) {
  const normalized = normalizeScopePath(pattern);
  const segments = normalized.split('/');
  const prefix = [];
  for (const segment of segments) {
    if (/[*?]/.test(segment)) break;
    prefix.push(segment);
  }
  return prefix.join('/');
}

function globSegmentToRegex(segment) {
  let regex = '^';
  for (const ch of segment) {
    if (ch === '*') regex += '[^/]*';
    else if (ch === '?') regex += '.';
    else if ('\\.[]{}()+-^$|'.includes(ch)) regex += `\\${ch}`;
    else regex += ch;
  }
  return new RegExp(`${regex}$`);
}

function segmentOverlap(left, right) {
  if (left === right) return true;
  if (left === '**' || right === '**') return true;
  const leftGlob = /[*?]/.test(left);
  const rightGlob = /[*?]/.test(right);
  if (leftGlob && rightGlob) return true;
  if (leftGlob) return globSegmentToRegex(left).test(right);
  if (rightGlob) return globSegmentToRegex(right).test(left);
  return false;
}

function patternsOverlap(left, right) {
  const leftIsLiteral = !/[*?]/.test(left);
  const rightIsLiteral = !/[*?]/.test(right);
  const leftSegs = left.split('/').filter(Boolean);
  const rightSegs = right.split('/').filter(Boolean);
  if (leftIsLiteral) leftSegs.push('**');
  if (rightIsLiteral) rightSegs.push('**');
  const memo = new Map();
  const walk = (i, j) => {
    const key = `${i}:${j}`;
    if (memo.has(key)) return memo.get(key);
    let result = false;
    if (i === leftSegs.length && j === rightSegs.length) {
      result = true;
    } else if (i < leftSegs.length && leftSegs[i] === '**') {
      result = walk(i + 1, j) || (j < rightSegs.length && walk(i, j + 1));
    } else if (j < rightSegs.length && rightSegs[j] === '**') {
      result = walk(i, j + 1) || (i < leftSegs.length && walk(i + 1, j));
    } else if (i < leftSegs.length && j < rightSegs.length) {
      result = segmentOverlap(leftSegs[i], rightSegs[j]) && walk(i + 1, j + 1);
    }
    memo.set(key, result);
    return result;
  };
  return walk(0, 0);
}

function scopesOverlap(a, b) {
  let left;
  let right;
  try {
    left = normalizeScopePath(a);
    right = normalizeScopePath(b);
  } catch {
    return false;
  }
  if (left === right) return true;
  if (left === '**' || right === '**' || left === '**/*' || right === '**/*') return true;
  return patternsOverlap(left, right);
}

function taskScopesOverlap(a, b) {
  const left = a?.write_scope ?? a?.writeScope ?? [];
  const right = b?.write_scope ?? b?.writeScope ?? [];
  let leftScopes;
  let rightScopes;
  try {
    leftScopes = validateWriteScope(left);
    rightScopes = validateWriteScope(right);
  } catch {
    return false;
  }
  for (const l of leftScopes) {
    for (const r of rightScopes) {
      if (scopesOverlap(l, r)) return true;
    }
  }
  return false;
}

function findOverlappingScopes(candidate, others = []) {
  return (Array.isArray(others) ? others : [])
    .filter((other) => other && String(other.id || other.taskKey || '') !== String(candidate.id || candidate.taskKey || ''))
    .filter((other) => taskScopesOverlap(candidate, other))
    .map((other) => other.id || other.taskKey || other.task_key);
}

function validateDiffWithinScope(changedPaths, scopes) {
  const normalizedScopes = validateWriteScope(scopes);
  const paths = Array.isArray(changedPaths) ? changedPaths : [];
  const outside = [];
  for (const raw of paths) {
    const path = normalizeScopePath(raw);
    if (!normalizedScopes.some((scope) => matchesScope(scope, path))) {
      outside.push(path);
    }
  }
  return { ok: outside.length === 0, outside, scopes: normalizedScopes };
}

function classifyPaths(paths = [], additionalDenyPaths = []) {
  const normalized = (Array.isArray(paths) ? paths : [])
    .map((path) => {
      try { return normalizeScopePath(path); } catch { return String(path); }
    });
  const hits = AutonomyPolicyService.classifyPaths(normalized, additionalDenyPaths);
  const deniedPaths = new Set(hits.map((hit) => hit.path));
  return {
    requiresApproval: hits.length > 0,
    hits,
    deniedPaths: Array.from(deniedPaths).sort(),
  };
}

function classifyScopes(scopes = [], additionalDenyPaths = []) {
  const expanded = [];
  for (const scope of Array.isArray(scopes) ? scopes : []) {
    let normalized;
    try { normalized = normalizeScopePath(scope); } catch { normalized = String(scope); }
    expanded.push(normalized);
    const prefix = staticPrefix(normalized);
    if (prefix && prefix !== normalized) {
      expanded.push(prefix);
    }
    if (!/[*?]/.test(normalized)) {
      expanded.push(`${normalized}/placeholder`);
    } else {
      expanded.push(normalized.replace(/\*\*/g, 'placeholder').replace(/\*/g, 'x').replace(/\?/g, 'x'));
    }
  }
  return classifyPaths(expanded, additionalDenyPaths);
}

function detectDiffOverlap({ taskId, diffPaths = [], otherTasks = [] } = {}) {
  const normalized = [];
  for (const raw of Array.isArray(diffPaths) ? diffPaths : []) {
    try { normalized.push(normalizeScopePath(raw)); } catch { normalized.push(String(raw)); }
  }
  const conflicts = [];
  for (const other of Array.isArray(otherTasks) ? otherTasks : []) {
    if (!other || String(other.id || other.taskKey || other.task_key || '') === String(taskId || '')) {
      continue;
    }
    const scopes = other.write_scope ?? other.writeScope ?? other.claimedPaths ?? other.diffPaths ?? [];
    let otherPaths = [];
    try {
      otherPaths = Array.isArray(scopes) ? validateWriteScope(scopes) : [];
    } catch {
      otherPaths = [];
    }
    for (const path of normalized) {
      if (otherPaths.some((scope) => matchesScope(scope, path))) {
        conflicts.push({
          taskId,
          otherTaskId: other.id || other.taskKey || other.task_key || null,
          path,
        });
      }
    }
  }
  return { hasConflict: conflicts.length > 0, conflicts };
}

module.exports = {
  MAX_SCOPES,
  MAX_PATH_LENGTH,
  normalizeScopePath,
  validateWriteScope,
  globToRegex,
  matchesScope,
  staticPrefix,
  scopesOverlap,
  taskScopesOverlap,
  findOverlappingScopes,
  validateDiffWithinScope,
  classifyPaths,
  classifyScopes,
  detectDiffOverlap,
};
