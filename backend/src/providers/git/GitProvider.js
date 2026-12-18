const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const { ValidationError } = require('../../errors/HttpError');

/**
 * Provider-neutral Git contract. A provider instance exposes the same
 * operations regardless of host: parseRepoUrl, validateRepoAccess,
 * validateCredential, getFileContent, createBranch, deleteBranch,
 * listBranches, createReviewRequest, listReviewRequests, getReviewDiff, and
 * (where supported) getReviewChecks/mergeReview.
 *
 * Webhook ingestion is optional: `supportsWebhooks` requires both
 * `verifyWebhook(headers, rawBody, secret)` and
 * `normalizeWebhookEvent(headers, payload)` (see supportsWebhookIngestion).
 */
function capabilities(id, label, options = {}) {
  const {
    review = true,
    installations = false,
    requiresBase = false,
    reviewName = 'pull request',
    authModes = ['pat'],
    branchUpdate = false,
    webhooks = true,
    checks = false,
    merge = false,
    commitChecks = false,
    deployments = false,
    revert = false,
    mergeMethods = ['merge'],
  } = options;
  return Object.freeze({
    id,
    label,
    supportsReviewRequests: review,
    supportsInstallations: installations,
    supportsWebhooks: webhooks,
    requiresBaseUrl: requiresBase,
    reviewRequestName: reviewName,
    authModes: Object.freeze(authModes),
    // fg-36b: whether the provider can merge the base into a review branch
    // without rewriting history. GitLab's rebase API rewrites the source
    // branch, so GitLab branch updates use the agent path (fg-36b2).
    supportsBranchUpdate: branchUpdate,
    // fg-36c: required checks and review merge. Only providers with a native
    // checks/merge API opt in; a provider without them fails closed in the
    // merge gate instead of merging without evidence.
    supportsChecks: checks,
    supportsMerge: merge,
    // fg-36d1: the provider can report checks for an arbitrary commit, which
    // post-merge verification uses.
    supportsCommitChecks: commitChecks,
    // fg-114: the provider can report a deployment status for a commit and
    // environment, which post-merge verification polls after checks pass.
    supportsDeployments: deployments,
    // fg-36d2: the provider can open a revert PR/MR for a merged review.
    supportsRevert: revert,
    mergeMethods: Object.freeze([...mergeMethods]),
  });
}

const PROVIDERS = Object.freeze({
  github: capabilities('github', 'GitHub', {
    installations: true,
    authModes: ['app', 'pat'],
    branchUpdate: true,
    checks: true,
    merge: true,
    commitChecks: true,
    deployments: true,
    revert: true,
    mergeMethods: ['merge', 'squash', 'rebase'],
  }),
  forgejo: capabilities('forgejo', 'Forgejo', {
    requiresBase: true,
    authModes: ['pat', 'project_token'],
    merge: true,
    mergeMethods: ['merge', 'squash', 'rebase'],
  }),
  gitea: capabilities('gitea', 'Gitea', {
    requiresBase: true,
    authModes: ['pat', 'project_token'],
    merge: true,
    mergeMethods: ['merge', 'squash', 'rebase'],
  }),
  gitlab: capabilities('gitlab', 'GitLab', {
    requiresBase: true,
    reviewName: 'merge request',
    authModes: ['pat', 'project_token'],
    checks: true,
    merge: true,
    commitChecks: true,
    deployments: true,
    revert: true,
    // GitLab has no rebase merge method; use a merge commit or squash.
    mergeMethods: ['merge', 'squash'],
  }),
  local: capabilities('local', 'Local repository', {
    review: false,
    webhooks: false,
    reviewName: 'branch',
    authModes: ['ssh', 'none'],
  }),
});

const PROVIDER_IDS = Object.freeze(Object.keys(PROVIDERS));

function normalizeProviderId(providerId) {
  if (typeof providerId !== 'string' || !providerId.trim()) {
    throw new ValidationError('Git provider is required');
  }
  const id = providerId.trim().toLowerCase();
  if (!PROVIDERS[id]) throw new ValidationError(`Unsupported Git provider: ${providerId}`);
  return id;
}

function getCapabilities(providerId) {
  const provider = PROVIDERS[normalizeProviderId(providerId)];
  return { ...provider, authModes: [...provider.authModes] };
}

/** The capability flag alone is not enough: both contract methods must exist. */
function supportsWebhookIngestion(provider) {
  return Boolean(
    provider
    && provider.capabilities
    && provider.capabilities.supportsWebhooks === true
    && typeof provider.verifyWebhook === 'function'
    && typeof provider.normalizeWebhookEvent === 'function'
  );
}

/** Case-insensitive header lookup for Node and fixture/proxy casing. */
function webhookHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  const wanted = String(name).toLowerCase();
  const key = Object.keys(headers).find(candidate => candidate.toLowerCase() === wanted);
  if (!key) return null;
  const value = headers[key];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first : null;
}

/** Verify a hex HMAC-SHA256 (optionally prefixed, e.g. `sha256=`) in constant time. */
function verifyHmacSha256(rawBody, secret, signature, { prefix = 'sha256=' } = {}) {
  if (typeof secret !== 'string' || !secret || typeof signature !== 'string') return false;
  let provided = signature.trim();
  if (prefix) {
    if (!provided.toLowerCase().startsWith(prefix.toLowerCase())) return false;
    provided = provided.slice(prefix.length);
  }
  if (!/^[0-9a-f]{64}$/i.test(provided)) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
  const expected = crypto.createHmac('sha256', secret).update(body).digest();
  return crypto.timingSafeEqual(Buffer.from(provided, 'hex'), expected);
}

/** Constant-time equality for providers that send a shared token, not an HMAC. */
function verifySharedSecret(provided, secret) {
  if (typeof provided !== 'string' || typeof secret !== 'string') return false;
  if (!provided || !secret) return false;
  const actual = Buffer.from(provided, 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function normalizeHostname(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

/**
 * Expand an IPv6 literal to eight hextets. Handles compressed (`::`),
 * fully expanded and IPv4-tail forms; returns null for malformed input.
 */
function expandIPv6(host) {
  if (host.indexOf('::') !== host.lastIndexOf('::')) return null;
  const toHextets = (part) => {
    if (!part) return [];
    const values = part.split(':');
    const last = values[values.length - 1];
    if (last && net.isIPv4(last)) {
      values.pop();
      const [a, b, c, d] = last.split('.').map(Number);
      values.push(((a << 8) | b).toString(16), ((c << 8) | d).toString(16));
    }
    return values;
  };
  const [head, tail] = host.split('::');
  const headParts = toHextets(head);
  const tailParts = toHextets(tail);
  const missing = 8 - headParts.length - tailParts.length;
  if (missing < 0 || (host.includes('::') ? missing < 1 : missing !== 0)) return null;
  const parts = [...headParts, ...Array(missing).fill('0'), ...tailParts];
  const values = parts.map(part => (/^[0-9a-f]{1,4}$/.test(part) ? Number.parseInt(part, 16) : NaN));
  return values.length === 8 && values.every(value => Number.isInteger(value)) ? values : null;
}

/**
 * Node normalises IPv4-mapped literals such as ::ffff:127.0.0.1 to
 * ::ffff:7f00:1 before it reaches us, so decode the hex form back to IPv4.
 * Fully expanded forms (0:0:0:0:0:ffff:7f00:1) and the deprecated
 * IPv4-compatible ::/96 form (::127.0.0.1) are handled too.
 */
function ipv4FromEmbedded(host) {
  const hextets = expandIPv6(host);
  if (!hextets) return null;
  const mapped = hextets.slice(0, 5).every(value => value === 0) && hextets[5] === 0xffff;
  const compatible = hextets.slice(0, 6).every(value => value === 0);
  if (!mapped && !compatible) return null;
  return [hextets[6] >> 8, hextets[6] & 0xff, hextets[7] >> 8, hextets[7] & 0xff].join('.');
}

function isPrivateAddress(address) {
  const embedded = ipv4FromEmbedded(String(address).toLowerCase());
  const value = embedded || address;
  if (net.isIPv4(value)) {
    const [a, b] = value.split('.').map(Number);
    return a === 0 || a === 10 || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127);
  }
  if (net.isIPv6(value)) {
    const host = value.toLowerCase();
    return host === '::' || host === '::1'
      || /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
  }
  // Unknown address shapes fail closed.
  return true;
}

function isPrivateHostname(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (net.isIP(host)) return isPrivateAddress(host);
  if (host.includes(':')) return true;
  return false;
}

/**
 * Validate a self-hosted provider base URL. Private hosts stay blocked unless
 * the existing host policy (`ALLOW_PRIVATE_HOSTS=1`) allows them. Hostnames are
 * resolved and rejected when any address is private; a failed lookup rejects
 * (fail closed) instead of silently allowing the host. Validation is a
 * point-in-time check; fg-57 D12 tracks pinning/revalidating the address at
 * connect time for DNS rebinding.
 */
async function assertSafeBaseUrl(raw, {
  allowPrivateHosts = process.env.ALLOW_PRIVATE_HOSTS === '1',
  lookup = dns.promises.lookup,
} = {}) {
  if (typeof raw !== 'string' || !raw.trim()) throw new ValidationError('baseUrl is required');
  const value = raw.trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError('baseUrl must be an absolute URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new ValidationError('baseUrl must use http or https');
  }
  if (url.username || url.password) {
    throw new ValidationError('baseUrl must not embed credentials');
  }
  if (url.search || url.hash) {
    throw new ValidationError('baseUrl must not include a query or fragment');
  }
  const host = normalizeHostname(url.hostname);
  if (!allowPrivateHosts) {
    if (isPrivateHostname(host)) {
      throw new ValidationError('baseUrl host is not allowed by the host policy');
    }
    if (!net.isIP(host)) {
      let addresses;
      try {
        addresses = await lookup(host, { all: true, verbatim: true });
      } catch {
        throw new ValidationError('baseUrl host could not be resolved');
      }
      if (!Array.isArray(addresses) || addresses.length === 0) {
        throw new ValidationError('baseUrl host could not be resolved');
      }
      if (addresses.some(entry => isPrivateAddress(entry.address))) {
        throw new ValidationError('baseUrl host is not allowed by the host policy');
      }
    }
  }
  return value.replace(/\/+$/, '');
}

function createRegistry() {
  const factories = new Map();

  return {
    register(providerId, factory) {
      const id = normalizeProviderId(providerId);
      if (typeof factory !== 'function') {
        throw new ValidationError(`Git provider ${id} factory must be a function`);
      }
      factories.set(id, factory);
      return id;
    },
    has(providerId) {
      if (typeof providerId !== 'string') return false;
      const id = providerId.trim().toLowerCase();
      return Boolean(PROVIDERS[id]) && factories.has(id);
    },
    get(providerId, ...args) {
      const id = normalizeProviderId(providerId);
      const factory = factories.get(id);
      if (!factory) throw new ValidationError(`Git provider is not registered: ${id}`);
      return factory(...args);
    },
    list() {
      return Object.values(PROVIDERS).map(provider => ({
        ...provider,
        authModes: [...provider.authModes],
        registered: factories.has(provider.id),
      }));
    },
  };
}

/**
 * A provider is hostile input: only absolute http(s) review URLs are exposed
 * to the UI, and self-hosted rows must stay on the connected provider origin.
 * Anything else is dropped (the ticket stays branch-only) instead of being
 * stored in `tickets.pr_url` or rendered as a link.
 */
function safeReviewUrl(rawUrl, baseUrl = null) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (baseUrl) {
    let base;
    try {
      base = new URL(baseUrl);
    } catch {
      return null;
    }
    if (url.origin !== base.origin) return null;
  }
  return url.toString();
}

module.exports = {
  PROVIDERS,
  PROVIDER_IDS,
  normalizeProviderId,
  getCapabilities,
  supportsWebhookIngestion,
  webhookHeader,
  verifyHmacSha256,
  verifySharedSecret,
  isPrivateHostname,
  assertSafeBaseUrl,
  safeReviewUrl,
  createRegistry,
};
