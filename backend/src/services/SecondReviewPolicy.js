const { ValidationError } = require('../errors/HttpError');
const ReviewAggregator = require('./ReviewAggregator');

/**
 * fg-47 slice 1: second-pass configuration and trigger policy.
 *
 * The policy is pure so the runner and the API can share one decision. It
 * never calls a provider; a `run:true` decision only says the second pass is
 * allowed, not that a model is available.
 */

const MODES = Object.freeze(['off', 'advisory', 'blocking']);
const TRIGGERS = Object.freeze(['always', 'high_risk', 'disagreement', 'off']);
const DEFAULT_MODE = 'off';
const DEFAULT_TRIGGER = 'high_risk';
const DEFAULT_PROMPT_VERSION = 'v1';
const DEFAULT_MAX_TOKENS = 120_000;
const DEFAULT_MAX_DURATION_MINUTES = 15;
const MAX_TOKENS_LIMIT = 2_000_000;
const MAX_DURATION_LIMIT = 240;

// Changes where a missed defect is expensive (fg-47 FR8).
const HIGH_RISK_PATTERNS = Object.freeze([
  /(^|\/)auth(\/|\.|$)/i,
  /(^|\/)permissions?(\/|\.|$)/i,
  /(^|\/)migrations?(\/|\.|$)/i,
  /(^|\/)providers?(\/|\.|$)/i,
  /(^|\/)billing(\/|\.|$)/i,
  /(^|\/)harness(\/|\.|$)/i,
  /(^|\/)contracts?(\/|\.|$)/i,
  // CamelCase service files: PermissionService.js, HarnessRunService.js, ...
  // The token must not be the start of an unrelated word (AuthorService).
  /(?:^|\/)[^/]*(?:Auth|Authentication|Authorization|Permissions?|Providers?|Harness|Billing|Migrations?|Contracts?)(?:[A-Z0-9]|\.|$)[^/]*$/,
  // Lowercase/plural filenames: auth.js, authentication.js, permissions.js.
  /(?:^|\/)[^/]*(?:^|[^a-z])(?:auth|authentication|authorization|permissions?|providers?|harness|billing|migrations?|contracts?)(?![a-z])[^/]*$/,
  /(^|\/)\.env(\.|$)/,
  /(^|\/)Jenkinsfile$/,
  /(^|\/)docker-compose[^/]*\.ya?ml$/i,
  /(^|\/)package-lock\.json$/,
  /(^|\/)pom\.xml$/,
]);

const DOC_PATTERN = /\.(md|mdx|txt)$/i;

function positiveInt(value, fallback, field, max) {
  if (value == null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > max) {
    throw new ValidationError(`${field} must be an integer between 1 and ${max}`);
  }
  return parsed;
}

function enumValue(value, allowed, fallback, field) {
  const normalized = String(value == null || value === '' ? fallback : value).toLowerCase();
  if (!allowed.includes(normalized)) {
    throw new ValidationError(`${field} must be one of: ${allowed.join(', ')}`);
  }
  return normalized;
}

function optionalText(value, field, max = 255) {
  if (value == null || value === '') return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (trimmed.length > max) {
    throw new ValidationError(`${field} exceeds ${max} characters`);
  }
  return trimmed;
}

function config(env = process.env) {
  return {
    mode: enumValue(env.SECOND_REVIEW_MODE, MODES, DEFAULT_MODE, 'SECOND_REVIEW_MODE'),
    trigger: enumValue(env.SECOND_REVIEW_TRIGGER, TRIGGERS, DEFAULT_TRIGGER, 'SECOND_REVIEW_TRIGGER'),
    model: optionalText(env.SECOND_REVIEW_MODEL, 'SECOND_REVIEW_MODEL'),
    provider: optionalText(env.SECOND_REVIEW_PROVIDER, 'SECOND_REVIEW_PROVIDER'),
    promptVersion: optionalText(env.SECOND_REVIEW_PROMPT_VERSION, 'SECOND_REVIEW_PROMPT_VERSION', 64)
      || DEFAULT_PROMPT_VERSION,
    maxTokens: positiveInt(env.SECOND_REVIEW_MAX_TOKENS, DEFAULT_MAX_TOKENS,
      'SECOND_REVIEW_MAX_TOKENS', MAX_TOKENS_LIMIT),
    maxDurationMinutes: positiveInt(env.SECOND_REVIEW_MAX_DURATION_MINUTES,
      DEFAULT_MAX_DURATION_MINUTES, 'SECOND_REVIEW_MAX_DURATION_MINUTES', MAX_DURATION_LIMIT),
  };
}

function isHighRiskFile(file) {
  const path = String(file || '');
  return HIGH_RISK_PATTERNS.some(pattern => pattern.test(path));
}

function isDocsOnly(files) {
  return Array.isArray(files)
    && files.length > 0
    && files.every(file => DOC_PATTERN.test(String(file)));
}

/**
 * Decide whether the second pass may run. Overrides make the policy testable
 * without mutating env.
 */
function decide({
  files = [],
  primaryFindings = [],
  trigger = null,
  mode = null,
  disagreement = false,
} = {}) {
  const cfg = config();
  const activeMode = enumValue(mode == null ? cfg.mode : mode, MODES, cfg.mode, 'mode');
  const activeTrigger = enumValue(
    trigger == null ? cfg.trigger : trigger, TRIGGERS, cfg.trigger, 'trigger');

  if (activeMode === 'off') {
    return { run: false, mode: activeMode, trigger: activeTrigger, reason: 'mode_off' };
  }
  if (activeTrigger === 'off') {
    return { run: false, mode: activeMode, trigger: activeTrigger, reason: 'trigger_off' };
  }
  if (isDocsOnly(files)) {
    return { run: false, mode: activeMode, trigger: activeTrigger, reason: 'docs_only' };
  }

  const highRisk = Array.isArray(files) && files.some(isHighRiskFile);
  const calledOut = Boolean(disagreement);
  const primaryBlocking = (Array.isArray(primaryFindings) ? primaryFindings : [])
    .some(finding => finding
      && (finding.blocking === true || ReviewAggregator.isBlockingSeverity(finding.severity)));
  if (activeTrigger === 'always') {
    return { run: true, mode: activeMode, trigger: activeTrigger, reason: 'always', highRisk, primaryBlocking };
  }
  if (activeTrigger === 'high_risk') {
    return highRisk
      ? { run: true, mode: activeMode, trigger: activeTrigger, reason: 'high_risk', highRisk, primaryBlocking }
      : { run: false, mode: activeMode, trigger: activeTrigger, reason: 'not_high_risk', highRisk, primaryBlocking };
  }
  // disagreement: a previous-round disagreement always warrants the second
  // pass; otherwise only a high-risk change the primary did not already block.
  if (calledOut) {
    return { run: true, mode: activeMode, trigger: activeTrigger, reason: 'disagreement', highRisk, primaryBlocking };
  }
  if (highRisk && !primaryBlocking) {
    return { run: true, mode: activeMode, trigger: activeTrigger, reason: 'high_risk', highRisk, primaryBlocking };
  }
  return {
    run: false,
    mode: activeMode,
    trigger: activeTrigger,
    reason: primaryBlocking ? 'primary_blocking' : 'no_disagreement',
    highRisk,
    primaryBlocking,
  };
}

/**
 * Resolve the configured pass identity and whether it is independent of the
 * primary reviewer. A non-independent configuration is reported so the caller
 * can record an advisory fallback instead of pretending it is decorrelated.
 */
function resolvePass({ primaryProvider = null, primaryModel = null } = {}) {
  const cfg = config();
  const unknownPrimary = !primaryProvider && !primaryModel;
  const providerDiffers = Boolean(
    cfg.provider && String(cfg.provider) !== String(primaryProvider || '')
  );
  const modelDiffers = Boolean(
    cfg.model && String(cfg.model) !== String(primaryModel || '')
  );
  // A different model on the same provider is an independent pass. The agent
  // records `provider_unavailable` when a configured different provider has no
  // credential; it never silently reuses the primary provider there. Without
  // the primary identity the pass cannot claim independence.
  const independent = Boolean(
    !unknownPrimary && cfg.model && (providerDiffers || modelDiffers));
  let fallback = null;
  if (!independent) {
    fallback = unknownPrimary ? 'unknown_primary'
      : (cfg.model || cfg.provider ? 'same_family' : 'unconfigured');
  }
  return {
    provider: cfg.provider,
    model: cfg.model,
    promptVersion: cfg.promptVersion,
    mode: cfg.mode,
    trigger: cfg.trigger,
    enabled: cfg.mode !== 'off' && cfg.trigger !== 'off',
    independent,
    fallback,
  };
}

function nonNegative(value, field) {
  if (value == null) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ValidationError(`${field} must be a finite non-negative number`);
  }
  return parsed;
}

/** FR8/NFR4: per-pass caps. Returns a recorded reason or null. */
function capExceeded({ tokens = null, durationMs = null } = {}, env = process.env) {
  const cfg = config(env);
  const inputTokens = nonNegative(tokens, 'tokens');
  const inputDuration = nonNegative(durationMs, 'durationMs');
  if (inputTokens != null && inputTokens > cfg.maxTokens) return 'token_cap';
  if (inputDuration != null && inputDuration > cfg.maxDurationMinutes * 60_000) {
    return 'duration_cap';
  }
  return null;
}

module.exports = {
  MODES,
  TRIGGERS,
  DEFAULT_MODE,
  DEFAULT_TRIGGER,
  DEFAULT_PROMPT_VERSION,
  DEFAULT_MAX_TOKENS,
  DEFAULT_MAX_DURATION_MINUTES,
  HIGH_RISK_PATTERNS,
  config,
  isHighRiskFile,
  isDocsOnly,
  decide,
  resolvePass,
  capExceeded,
};
