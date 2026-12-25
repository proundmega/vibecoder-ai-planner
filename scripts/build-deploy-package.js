#!/usr/bin/env node
'use strict';

/**
 * Build a self-contained deployment package from a release environment file.
 *
 * The package contains:
 *   - server/docker-compose.yml (production stack using digest-pinned images)
 *   - server/.env.example + server/deploy.sh
 *   - agent/docker-compose.yml (host-mode-only remote supervisor using the
 *     digest-pinned agent image; trusted repositories only)
 *   - agent/.env.example + agent/agent.ini.example + agent/deploy.sh
 *   - release.env (image references only; no secrets)
 *   - README.md
 *
 * Usage:
 *   node scripts/build-deploy-package.js --release-env FILE --out FILE.zip
 *   node scripts/build-deploy-package.js --release-env FILE --out-dir DIR
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');

function loadYaml() {
  const candidates = [
    path.join(ROOT, 'backend', 'node_modules', 'js-yaml'),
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

const yaml = loadYaml();

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}

function usage() {
  console.log(
    'Usage: node scripts/build-deploy-package.js --release-env FILE '
    + '(--out FILE.zip | --out-dir DIR)'
  );
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--release-env' || arg === '--out' || arg === '--out-dir') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) {
        fail(`${arg} requires a value`);
      }
      options[arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[i + 1];
      i += 1;
      continue;
    }
    fail(`unknown argument: ${arg}`);
  }
  if (!options.releaseEnv) fail('--release-env is required');
  if (!options.out && !options.outDir) fail('either --out or --out-dir is required');
  return options;
}

function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) fail(`invalid release env line: ${rawLine}`);
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

const DIGEST_IMAGE_RE = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]+)?\/)?[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*@sha256:[0-9a-f]{64}$/;
const REGISTRY_HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]+)?$/;

function requireImage(values, key) {
  const value = values[key];
  if (!value) fail(`${key} is required in release env`);
  if (value.length > 500 || /\s/.test(value) || value.includes('://')
      || !DIGEST_IMAGE_RE.test(value)) {
    fail(`${key} must be a digest-pinned image reference (repo@sha256:<64 hex>)`);
  }
  return value;
}

function sanitizeTag(value) {
  const tag = value || 'release';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(tag)) {
    fail(`invalid RELEASE_TAG: ${tag}`);
  }
  return tag;
}

function setEnvironmentEntry(environment, key, value, serviceName) {
  if (!Array.isArray(environment)) {
    fail(`${serviceName} environment is not a list`);
  }
  let replaced = false;
  const updated = environment.map((entry) => {
    if (typeof entry === 'string' && entry.startsWith(`${key}=`)) {
      replaced = true;
      return `${key}=${value}`;
    }
    return entry;
  });
  if (!replaced) updated.push(`${key}=${value}`);
  return updated;
}

function serverCompose(values) {
  const backend = requireImage(values, 'VIBECODE_BACKEND_IMAGE');
  const frontend = requireImage(values, 'VIBECODE_FRONTEND_IMAGE');
  const agentImage = requireImage(values, 'AGENT_IMAGE');
  const sandboxImage = requireImage(values, 'SANDBOX_IMAGE');
  const sandboxProxyImage = requireImage(values, 'SANDBOX_PROXY_IMAGE');
  const poolAgentImage = requireImage(values, 'POOL_AGENT_IMAGE');
  const doc = yaml.load(fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8'));
  if (!doc || !doc.services) fail('docker-compose.yml has no services');
  for (const [name, service] of Object.entries(doc.services)) {
    if (!service || typeof service !== 'object') continue;
    if (['migrate', 'api', 'manager'].includes(name)) {
      delete service.build;
      service.image = backend;
    } else if (name === 'frontend') {
      delete service.build;
      service.image = frontend;
    }
  }
  doc.services.api.ports = ['${API_PORT:-3001}:3001'];
  doc.services.frontend.ports = ['${FRONTEND_PORT:-3002}:80'];
  // Pin every Vibecode image referenced by the server stack instead of
  // leaving empty/mutable defaults that drift outside release.env.
  for (const serviceName of ['api', 'manager']) {
    const service = doc.services[serviceName];
    if (!service) fail(`docker-compose.yml has no ${serviceName} service`);
    service.environment = setEnvironmentEntry(
      service.environment, 'NODE_ENV', '${NODE_ENV:-production}', serviceName);
    service.environment = setEnvironmentEntry(
      service.environment, 'POOL_AGENT_IMAGE', poolAgentImage, serviceName);
  }
  const api = doc.services.api;
  api.environment = setEnvironmentEntry(api.environment, 'AGENT_IMAGE', agentImage, 'api');
  api.environment = setEnvironmentEntry(api.environment, 'SANDBOX_IMAGE', sandboxImage, 'api');
  api.environment = setEnvironmentEntry(
    api.environment, 'SANDBOX_PROXY_IMAGE', sandboxProxyImage, 'api');
  // The generated deployment package includes the remote-agent package and
  // the Agent Fleet UI, so enrollment routes must be enabled by default. An
  // explicit AGENT_ENROLLMENT_ENABLED=false in server/.env still disables them.
  api.environment = setEnvironmentEntry(
    api.environment, 'AGENT_ENROLLMENT_ENABLED', '${AGENT_ENROLLMENT_ENABLED:-true}', 'api');
  delete doc['x-ci-labels'];
  return yaml.dump(doc, {
    noRefs: true,
    lineWidth: -1,
    noCompatMode: true,
    quotingType: "'",
  });
}

function agentCompose(values) {
  const agentImage = requireImage(values, 'AGENT_IMAGE');
  const doc = yaml.load(fs.readFileSync(path.join(ROOT, 'agent', 'docker-compose.yml'), 'utf8'));
  if (!doc || !doc.services || !doc.services.supervisor) {
    fail('agent/docker-compose.yml has no supervisor service');
  }
  const supervisor = doc.services.supervisor;
  delete supervisor.build;
  supervisor.image = agentImage;
  delete supervisor.networks;
  if (doc.networks) delete doc.networks;
  if (!Array.isArray(supervisor.environment)) {
    fail('agent supervisor environment is not a list');
  }
  // This remote package is host-mode-only and for trusted repositories only.
  // Strip Docker-sandbox image settings and pin host mode in Compose so a
  // stale .env cannot silently enable an unsupported/unsafe configuration.
  const hostOnlyReplacements = {
    SANDBOX_MODE: 'host',
    SANDBOX_REQUIRE: 'false',
    SANDBOX_NETWORK: 'none',
  };
  const removedKeys = ['SANDBOX_IMAGE', 'SANDBOX_PROXY_IMAGE', 'DOCKER_HOST'];
  const seen = new Set();
  supervisor.environment = supervisor.environment
    .map((entry) => {
      if (typeof entry !== 'string') return entry;
      for (const key of removedKeys) {
        if (entry.startsWith(`${key}=`)) return null;
      }
      for (const [key, value] of Object.entries(hostOnlyReplacements)) {
        if (entry.startsWith(`${key}=`)) {
          seen.add(key);
          return `${key}=${value}`;
        }
      }
      return entry;
    })
    .filter((entry) => entry !== null);
  for (const [key, value] of Object.entries(hostOnlyReplacements)) {
    if (!seen.has(key)) supervisor.environment.push(`${key}=${value}`);
  }
  delete doc['x-ci-labels'];
  return yaml.dump(doc, {
    noRefs: true,
    lineWidth: -1,
    noCompatMode: true,
    quotingType: "'",
  });
}

function serverEnvExample() {
  const original = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const header = [
    '# Vibecode deployment package — server environment',
    '# Copy this file to .env and edit secrets, origins and ports before running deploy.sh.',
    '# Production mode is required: do not switch NODE_ENV back to development.',
    'NODE_ENV=production',
    'COMPOSE_PROJECT_NAME=vibecode',
    'API_PORT=3001',
    'FRONTEND_PORT=3002',
    '# Agent Fleet (mint/enroll/refresh and /api/v1/agent-nodes) requires this.',
    '# Set to false only if you intentionally want those routes to return 404.',
    'AGENT_ENROLLMENT_ENABLED=true',
    '# Enrollment requires HTTPS by default. For a plain-HTTP trusted LAN,',
    '# set this on the server AND on each remote agent host:',
    '# ALLOW_INSECURE_AGENT_ENROLLMENT=1',
    '# Public frontend origin for CORS/cookies, e.g.:',
    '# ALLOWED_ORIGINS=http://192.168.3.51:3002',
    '',
  ].join('\n');
  return `${header}${original}`;
}

function agentEnvExample() {
  const original = fs.readFileSync(path.join(ROOT, 'agent', '.env.example'), 'utf8');
  const header = [
    '# Vibecode deployment package — remote agent environment (host-mode only)',
    '# HOST-MODE-ONLY / TRUSTED REPOSITORIES ONLY: the generated docker-compose.yml',
    '# fixes SANDBOX_MODE=host, SANDBOX_NETWORK=none and SANDBOX_REQUIRE=false and',
    '# strips Docker sandbox image settings. Repository-controlled commands run on',
    '# the supervisor filesystem; this is NOT a security boundary. Do not use this',
    '# remote package for untrusted repositories.',
    '# Copy this file to .env and edit BACKEND_URL and enrollment values.',
    'COMPOSE_PROJECT_NAME=agent',
    '',
  ].join('\n');
  return `${header}${original}`;
}

function releaseEnv(values) {
  const tag = sanitizeTag(values.RELEASE_TAG);
  const keys = [
    'VIBECODE_BACKEND_IMAGE',
    'VIBECODE_FRONTEND_IMAGE',
    'AGENT_IMAGE',
    'SANDBOX_IMAGE',
    'SANDBOX_PROXY_IMAGE',
    'POOL_AGENT_IMAGE',
  ];
  const lines = [
    '# Vibecode deployment release metadata — image references only (no secrets)',
    `RELEASE_TAG=${tag}`,
  ];
  if (values.REGISTRY_URL) {
    if (!REGISTRY_HOST_RE.test(values.REGISTRY_URL)) {
      fail('REGISTRY_URL must be HOST or HOST:PORT');
    }
    lines.push(`REGISTRY_URL=${values.REGISTRY_URL}`);
  }
  for (const key of keys) {
    if (values[key] === undefined || values[key] === '') continue;
    if (key === 'POOL_AGENT_IMAGE') {
      const value = values[key];
      if (value.length > 500 || /\s/.test(value) || value.includes('://')
          || !DIGEST_IMAGE_RE.test(value)) {
        fail(`${key} must be a digest-pinned image reference`);
      }
      lines.push(`${key}=${value}`);
    } else {
      lines.push(`${key}=${requireImage(values, key)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function buildFiles(values) {
  if (!values.RELEASE_TAG) values.RELEASE_TAG = 'release';
  const tag = sanitizeTag(values.RELEASE_TAG);
  const files = new Map();
  const add = (relative, content, mode = 0o644) => {
    files.set(relative, { content: Buffer.isBuffer(content) ? content : Buffer.from(content), mode });
  };
  add('README.md', fs.readFileSync(path.join(__dirname, 'deploy-templates', 'README.md')));
  add('release.env', releaseEnv(values));
  add('server/docker-compose.yml', serverCompose(values));
  add('server/.env.example', serverEnvExample());
  add('server/deploy.sh', fs.readFileSync(path.join(__dirname, 'deploy-templates', 'server', 'deploy.sh')), 0o755);
  add('agent/docker-compose.yml', agentCompose(values));
  add('agent/.env.example', agentEnvExample());
  add('agent/agent.ini.example', fs.readFileSync(path.join(ROOT, 'agent', 'agent.ini.example')));
  add('agent/deploy.sh', fs.readFileSync(path.join(__dirname, 'deploy-templates', 'agent', 'deploy.sh')), 0o755);
  return { packageName: `vibecode-deploy-${tag}`, files };
}

// Minimal ZIP writer (deflate or store) so packaging does not depend on a zip CLI.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const time = ((date.getHours() & 0x1f) << 11)
    | ((date.getMinutes() & 0x3f) << 5)
    | Math.floor(date.getSeconds() / 2);
  const day = (((year - 1980) & 0x7f) << 9)
    | (((date.getMonth() + 1) & 0x0f) << 5)
    | (date.getDate() & 0x1f);
  return { time, day };
}

function writeZip(destination, packageName, files) {
  const now = new Date();
  const { time, day } = dosDateTime(now);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const names = [...files.keys()].sort();
  for (const relative of names) {
    const { content, mode } = files.get(relative);
    const name = Buffer.from(`${packageName}/${relative}`, 'utf8');
    const deflated = zlib.deflateRawSync(content, { level: 9 });
    const useDeflate = deflated.length < content.length;
    const payload = useDeflate ? deflated : content;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((((0o100000 | mode) & 0xffff) << 16) >>> 0), 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, Buffer.concat([...localParts, ...centralParts, end]));
}

function writeDirectory(destination, files) {
  fs.mkdirSync(destination, { recursive: true });
  for (const [relative, { content, mode }] of files) {
    const target = path.join(destination, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    fs.chmodSync(target, mode);
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  let text;
  try {
    text = fs.readFileSync(options.releaseEnv, 'utf8');
  } catch (error) {
    fail(`could not read release env: ${error.message}`);
  }
  const values = parseEnvFile(text);
  const { packageName, files } = buildFiles(values);

  if (options.outDir) {
    const target = path.resolve(options.outDir);
    if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
      fail(`--out-dir must be empty or new: ${target}`);
    }
    writeDirectory(target, files);
  }
  if (options.out) {
    const target = path.resolve(options.out);
    writeZip(target, packageName, files);
    console.log(target);
  } else if (options.outDir) {
    console.log(path.resolve(options.outDir));
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  parseEnvFile,
  serverCompose,
  agentCompose,
  buildFiles,
};
