#!/usr/bin/env node
'use strict';

/**
 * fg-184: enforce env-only configuration for production Compose files.
 *
 * - Every ${VAR}/$VAR referenced by a production Compose file must be
 *   documented (active or commented) in the matching env example.
 * - New hardcoded service environment literals are rejected unless explicitly
 *   allowlisted below as fixed internal/security constants with a reason.
 *
 * Usage: node scripts/check-env-policy.js [--root DIR]
 * Exits 0 clean, 1 policy violations, 2 usage/tool errors.
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');

const COMPOSE_SPECS = [
  { compose: 'docker-compose.yml', env: '.env.example' },
  { compose: 'agent/docker-compose.yml', env: 'agent/.env.example' },
  { compose: 'agent/docker-compose.sandbox.yml', env: 'agent/.env.example' },
];

// Fixed internal/security constants that are intentionally not operator flags.
// Any new literal here should be rare; operator settings belong in .env.example
// and should use ${VAR:-default} interpolation.
const ALLOWED_LITERALS = {
  'docker-compose.yml': {
    'docker-proxy': {
      POST: 'fixed socket-proxy permission switch',
      CONTAINERS: 'fixed socket-proxy permission switch',
      EXEC: 'fixed socket-proxy permission switch',
      IMAGES: 'fixed socket-proxy permission switch',
      INFO: 'fixed socket-proxy permission switch',
      NETWORKS: 'fixed socket-proxy permission switch',
      VOLUMES: 'fixed socket-proxy permission switch',
      ALLOW_START: 'fixed socket-proxy permission switch',
      ALLOW_STOP: 'fixed socket-proxy permission switch',
      ALLOW_RESTARTS: 'fixed socket-proxy permission switch',
      ALLOW_PAUSE: 'fixed socket-proxy permission switch',
      ALLOW_UNPAUSE: 'fixed socket-proxy permission switch',
    },
    migrate: {
      REDIS_URL: 'fixed internal service URL',
    },
    api: {
      PORT: 'fixed container listen port',
      DOCKER_API_URL: 'fixed internal proxy endpoint',
      REDIS_URL: 'fixed internal service URL',
    },
    manager: {
      MANAGER_PORT: 'fixed internal manager port',
    },
    frontend: {
      API_URL: 'fixed internal API service URL',
    },
    postgres: {
      POSTGRES_DB: 'fixed internal database name',
      POSTGRES_USER: 'fixed internal database role',
    },
    pgadmin: {
      PGADMIN_DEFAULT_EMAIL: 'fixed non-secret admin login UI default',
    },
  },
  'agent/docker-compose.yml': {
    supervisor: {
      SUPERVISOR_CONFIG: 'fixed container config path',
      AGENT_JAR: 'fixed container jar path',
    },
  },
  'agent/docker-compose.sandbox.yml': {
    supervisor: {
      SANDBOX_MODE: 'fixed Docker-mode overlay selector',
    },
  },
};

function loadYaml() {
  const candidates = [
    path.join(REPO_ROOT, 'backend', 'node_modules', 'js-yaml'),
    path.join(REPO_ROOT, 'node_modules', 'js-yaml'),
    'js-yaml',
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (error) {
      // Try the next location.
    }
  }
  throw new Error('js-yaml is required (run npm ci in backend first)');
}

function parseArgs(argv) {
  const options = { root: REPO_ROOT, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--root') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--root requires a directory path');
      }
      options.root = path.resolve(value);
      i += 1;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function envDocumentedKeys(text) {
  const documented = new Set();
  const activeSeen = new Set();
  const duplicates = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const active = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (active) {
      if (activeSeen.has(active[1])) duplicates.push({ key: active[1], line: index + 1 });
      activeSeen.add(active[1]);
      documented.add(active[1]);
      continue;
    }
    const commented = line.match(/^\s*#\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (commented) documented.add(commented[1]);
  }
  return { documented, duplicates };
}

function referencedVariables(text) {
  const found = new Set();
  // Ignore full-line YAML comments; only actual configuration text matters.
  const activeText = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  // Scan $ tokens with Compose escaping semantics: $$ is a literal dollar, so
  // $$$VAR has one escaped $$ followed by a real $VAR reference. Match only
  // the ${NAME/$NAME prefix so nested ${OUTER:-${INNER}} references are all
  // found while escaped $$LITERAL/$${LITERAL} forms are ignored.
  for (let index = 0; index < activeText.length; index += 1) {
    if (activeText[index] !== '$') continue;
    if (activeText[index + 1] === '$') {
      index += 1;
      continue;
    }
    const rest = activeText.slice(index + 1);
    if (rest.startsWith('{')) {
      const match = /^\{([A-Za-z_][A-Za-z0-9_]*)/.exec(rest);
      if (match) {
        found.add(match[1]);
        index += match[0].length;
      }
    } else {
      const match = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(rest);
      if (match) {
        found.add(match[1]);
        index += match[0].length;
      }
    }
  }
  return [...found].sort();
}

function collectStringValues(value, output = []) {
  if (typeof value === 'string') {
    output.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, output);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      output.push(key);
      collectStringValues(item, output);
    }
  }
  return output;
}

function environmentEntries(serviceName, environment) {
  if (!environment) return [];
  if (Array.isArray(environment)) {
    return environment.flatMap((entry) => {
      if (typeof entry !== 'string') return [];
      const eq = entry.indexOf('=');
      if (eq === -1) return [{ key: entry.trim(), value: '', explicit: false }];
      return [{ key: entry.slice(0, eq).trim(), value: entry.slice(eq + 1), explicit: true }];
    });
  }
  if (typeof environment === 'object') {
    return Object.entries(environment).map(([key, value]) => ({
      key,
      value: value === null || value === undefined ? '' : String(value),
      explicit: value !== null && value !== undefined,
    }));
  }
  return [];
}

function hasEnvInterpolation(value) {
  // Treat Compose-escaped $$... as literal text, not interpolation; use the
  // same scanner semantics as referencedVariables.
  return referencedVariables(value).length > 0;
}

function checkPolicy(root) {
  const yaml = loadYaml();
  const findings = [];
  const envCache = new Map();

  function loadEnvDocs(envRel) {
    if (envCache.has(envRel)) return envCache.get(envRel);
    const envPath = path.join(root, envRel);
    let text;
    try {
      text = fs.readFileSync(envPath, 'utf8');
    } catch (error) {
      throw new Error(`could not read env example ${envRel}: ${error.code || error.message}`);
    }
    const parsed = envDocumentedKeys(text);
    if (parsed.duplicates.length > 0) {
      for (const duplicate of parsed.duplicates) {
        findings.push(
          `${envRel}:${duplicate.line}: duplicate active key ${duplicate.key} in env example`
        );
      }
    }
    envCache.set(envRel, parsed.documented);
    return parsed.documented;
  }

  for (const spec of COMPOSE_SPECS) {
    const composePath = path.join(root, spec.compose);
    let text;
    try {
      text = fs.readFileSync(composePath, 'utf8');
    } catch (error) {
      throw new Error(`could not read compose file ${spec.compose}: ${error.code || error.message}`);
    }

    let doc;
    try {
      doc = yaml.load(text);
    } catch (error) {
      throw new Error(
        `${spec.compose}: invalid YAML: ${error.reason || error.name || 'parse error'}`
      );
    }
    if (!doc || typeof doc !== 'object') {
      throw new Error(`${spec.compose}: compose file is not a YAML mapping`);
    }

    const documented = loadEnvDocs(spec.env);
    const docVariables = new Set();
    for (const scalar of collectStringValues(doc)) {
      for (const variable of referencedVariables(scalar)) docVariables.add(variable);
    }
    for (const variable of [...docVariables].sort()) {
      if (!documented.has(variable)) {
        findings.push(
          `${spec.compose}: \${${variable}} is not documented in ${spec.env}`
        );
      }
    }

    const allowedForFile = ALLOWED_LITERALS[spec.compose] || {};
    const services = doc.services && typeof doc.services === 'object' ? doc.services : {};
    for (const [serviceName, service] of Object.entries(services)) {
      if (!service || typeof service !== 'object') continue;
      const allowedForService = allowedForFile[serviceName] || {};
      for (const entry of environmentEntries(serviceName, service.environment)) {
        if (!entry.key) continue;
        if (entry.explicit === false) {
          if (entry.key.includes('$')) continue;
          findings.push(
            `${spec.compose}: ${serviceName}.${entry.key}: pass-through environment entry has no value; `
            + `use ${entry.key}=\${${entry.key}:-default} and document it in ${spec.env}`
          );
          continue;
        }
        if (entry.key.includes('${') || entry.key.includes('$')) continue;
        if (hasEnvInterpolation(entry.value)) continue;
        if (Object.prototype.hasOwnProperty.call(allowedForService, entry.key)) continue;
        findings.push(
          `${spec.compose}: ${serviceName}.${entry.key}: hardcoded environment value; `
          + `move it to ${spec.env} and interpolate with \${${entry.key}:-default}`
        );
      }
    }
  }
  return findings;
}

function usage() {
  console.log('Usage: node scripts/check-env-policy.js [--root DIR]');
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
  if (options.help) {
    usage();
    return;
  }
  if (!fs.existsSync(options.root) || !fs.statSync(options.root).isDirectory()) {
    console.error(`error: root is not a directory: ${options.root}`);
    process.exit(2);
  }
  let findings;
  try {
    findings = checkPolicy(options.root);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
  if (findings.length === 0) {
    console.log('compose env policy: clean');
    return;
  }
  for (const finding of findings) {
    console.log(finding);
  }
  console.log(`compose env policy: ${findings.length} violation(s)`);
  process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = {
  ALLOWED_LITERALS,
  COMPOSE_SPECS,
  checkPolicy,
  collectStringValues,
  envDocumentedKeys,
  referencedVariables,
};
