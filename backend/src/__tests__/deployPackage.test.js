const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '../../..');

function digest(hex) {
  return `sha256:${hex.repeat(64)}`;
}

function image(name, hex) {
  return `192.168.3.51:3300/gitadmin/${name}@${digest(hex)}`;
}

function releaseEnv(overrides = {}) {
  const values = {
    RELEASE_TAG: 'test-1',
    REGISTRY_URL: '192.168.3.51:3300',
    VIBECODE_BACKEND_IMAGE: image('vibecode-backend', 'a'),
    VIBECODE_FRONTEND_IMAGE: image('vibecode-frontend', 'b'),
    AGENT_IMAGE: image('vibecode-agent', 'c'),
    SANDBOX_IMAGE: image('vibecode-agent-sandbox', 'd'),
    SANDBOX_PROXY_IMAGE: image('vibecode-sandbox-proxy', 'e'),
    ...overrides,
  };
  if (values.POOL_AGENT_IMAGE === undefined && !('POOL_AGENT_IMAGE' in overrides)) {
    values.POOL_AGENT_IMAGE = values.AGENT_IMAGE;
  }
  return Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n') + '\n';
}

function runNode(args, options = {}) {
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
    ...options,
  });
}

function envEntry(service, key) {
  const entry = (service.environment || []).find(
    (item) => typeof item === 'string' && item.startsWith(`${key}=`));
  return entry === undefined ? undefined : entry.slice(key.length + 1);
}

describe('deployment package release tooling', () => {
  let tmp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-package-'));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('builds digest-pinned server and agent Compose files without build sections', () => {
    const envPath = path.join(tmp, 'release.env');
    fs.writeFileSync(envPath, `${releaseEnv()}\nEXTRA_SECRET=should-not-leak\n`);
    const outDir = path.join(tmp, 'package');
    const result = runNode([
      'scripts/build-deploy-package.js',
      '--release-env', envPath,
      '--out-dir', outDir,
    ]);
    expect(result.status).toBe(0);

    const server = yaml.load(fs.readFileSync(path.join(outDir, 'server/docker-compose.yml'), 'utf8'));
    for (const name of ['migrate', 'api', 'manager']) {
      expect(server.services[name].build).toBeUndefined();
      expect(server.services[name].image).toBe(image('vibecode-backend', 'a'));
    }
    expect(server.services.frontend.build).toBeUndefined();
    expect(server.services.frontend.image).toBe(image('vibecode-frontend', 'b'));
    expect(server.services.api.ports).toEqual(['${API_PORT:-3001}:3001']);
    expect(server.services.frontend.ports).toEqual(['${FRONTEND_PORT:-3002}:80']);
    expect(envEntry(server.services.api, 'NODE_ENV')).toBe('${NODE_ENV:-production}');
    expect(envEntry(server.services.manager, 'NODE_ENV')).toBe('${NODE_ENV:-production}');
    expect(envEntry(server.services.api, 'AGENT_ENROLLMENT_ENABLED'))
      .toBe('${AGENT_ENROLLMENT_ENABLED:-true}');
    expect(envEntry(server.services.api, 'POOL_AGENT_IMAGE')).toBe(image('vibecode-agent', 'c'));
    expect(envEntry(server.services.manager, 'POOL_AGENT_IMAGE')).toBe(image('vibecode-agent', 'c'));
    expect(envEntry(server.services.api, 'AGENT_IMAGE')).toBe(image('vibecode-agent', 'c'));
    expect(envEntry(server.services.api, 'SANDBOX_IMAGE'))
      .toBe(image('vibecode-agent-sandbox', 'd'));
    expect(envEntry(server.services.api, 'SANDBOX_PROXY_IMAGE'))
      .toBe(image('vibecode-sandbox-proxy', 'e'));

    const serverEnv = fs.readFileSync(path.join(outDir, 'server/.env.example'), 'utf8');
    expect(serverEnv).toMatch(/^NODE_ENV=production$/m);
    expect(serverEnv).toMatch(/^AGENT_ENROLLMENT_ENABLED=true$/m);
    expect(serverEnv).toContain('COMPOSE_PROJECT_NAME=vibecode');
    expect(serverEnv).toContain('ALLOW_INSECURE_AGENT_ENROLLMENT=1');

    const agent = yaml.load(fs.readFileSync(path.join(outDir, 'agent/docker-compose.yml'), 'utf8'));
    expect(agent.services.supervisor.build).toBeUndefined();
    expect(agent.services.supervisor.image).toBe(image('vibecode-agent', 'c'));
    expect(agent.networks).toBeUndefined();
    expect(agent.services.supervisor.networks).toBeUndefined();
    expect(envEntry(agent.services.supervisor, 'SANDBOX_MODE')).toBe('host');
    expect(envEntry(agent.services.supervisor, 'SANDBOX_REQUIRE')).toBe('false');
    expect(envEntry(agent.services.supervisor, 'SANDBOX_NETWORK')).toBe('none');
    const agentEnvKeys = agent.services.supervisor.environment
      .filter((entry) => typeof entry === 'string')
      .map((entry) => entry.split('=', 1)[0]);
    expect(agentEnvKeys).not.toContain('SANDBOX_IMAGE');
    expect(agentEnvKeys).not.toContain('SANDBOX_PROXY_IMAGE');
    expect(agentEnvKeys).not.toContain('DOCKER_HOST');

    const agentEnv = fs.readFileSync(path.join(outDir, 'agent/.env.example'), 'utf8');
    expect(agentEnv).toContain('HOST-MODE-ONLY / TRUSTED REPOSITORIES ONLY');
    expect(agentEnv).toContain('NOT a security boundary');

    const packageReadme = fs.readFileSync(path.join(outDir, 'README.md'), 'utf8');
    expect(packageReadme).toContain('host-mode-only');
    expect(packageReadme).toContain('not a security boundary');
    expect(packageReadme).toContain('Upstream\nservices');
    expect(packageReadme).toContain('AGENT_ENROLLMENT_ENABLED=true');
    expect(packageReadme).toContain('ALLOW_INSECURE_AGENT_ENROLLMENT=1 on both the server');
    expect(fs.readFileSync(path.join(outDir, 'agent/deploy.sh'), 'utf8'))
      .toContain('HOST-MODE-ONLY');

    const metadata = fs.readFileSync(path.join(outDir, 'release.env'), 'utf8');
    expect(metadata).toContain(`VIBECODE_BACKEND_IMAGE=${image('vibecode-backend', 'a')}`);
    expect(metadata).not.toContain('should-not-leak');
    expect(metadata).not.toContain('EXTRA_SECRET');
    expect(fs.readFileSync(path.join(outDir, 'server/deploy.sh'), 'utf8'))
      .toContain('--no-build');
    expect(fs.readFileSync(path.join(outDir, 'agent/deploy.sh'), 'utf8'))
      .toContain('--no-build');

    const zipPath = path.join(tmp, 'package.zip');
    const zipped = runNode([
      'scripts/build-deploy-package.js',
      '--release-env', envPath,
      '--out', zipPath,
    ]);
    expect(zipped.status).toBe(0);
    const zip = fs.readFileSync(zipPath);
    expect(zip.subarray(0, 2).toString()).toBe('PK');
    expect(zip.includes(Buffer.from('vibecode-deploy-test-1/server/docker-compose.yml'))).toBe(true);
    expect(zip.includes(Buffer.from('vibecode-deploy-test-1/agent/deploy.sh'))).toBe(true);
  });

  test('rejects unpinned image references instead of emitting mutable tags', () => {
    const envPath = path.join(tmp, 'release.env');
    fs.writeFileSync(envPath, releaseEnv({ AGENT_IMAGE: '192.168.3.51:3300/gitadmin/vibecode-agent:latest' }));
    const result = runNode([
      'scripts/build-deploy-package.js',
      '--release-env', envPath,
      '--out', path.join(tmp, 'bad.zip'),
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('AGENT_IMAGE must be a digest-pinned image reference');

    fs.writeFileSync(envPath, releaseEnv({
      POOL_AGENT_IMAGE: '192.168.3.51:3300/gitadmin/vibecode-agent:latest',
    }));
    const poolResult = runNode([
      'scripts/build-deploy-package.js',
      '--release-env', envPath,
      '--out', path.join(tmp, 'bad-pool.zip'),
    ]);
    expect(poolResult.status).not.toBe(0);
    expect(poolResult.stderr).toContain('POOL_AGENT_IMAGE must be a digest-pinned image reference');
  });

  test('rejects malformed registry host metadata', () => {
    const envPath = path.join(tmp, 'release.env');
    fs.writeFileSync(envPath, releaseEnv({ REGISTRY_URL: 'http://attacker.example:5000' }));
    const result = runNode([
      'scripts/build-deploy-package.js',
      '--release-env', envPath,
      '--out', path.join(tmp, 'bad-registry.zip'),
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('REGISTRY_URL must be HOST or HOST:PORT');
  });

  test('publish-release builds and pushes all images, resolves digests, and packages them', () => {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const digestHex = '9'.repeat(64);
    const fakeDocker = path.join(bin, 'docker');
    const callLog = path.join(tmp, 'docker.log');
    fs.writeFileSync(fakeDocker, `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$DOCKER_CALL_LOG"
case "\${1:-}" in
  build) exit 0 ;;
  push)
    printf 'latest: digest: sha256:${digestHex} size: 1234\\n'
    ;;
  *) echo "unexpected docker command" >&2; exit 1 ;;
esac
`);
    fs.chmodSync(fakeDocker, 0o755);
    const outDir = path.join(tmp, 'release');
    const result = spawnSync(
      'bash',
      [
        'scripts/publish-release.sh',
        '--registry', '192.168.3.51:3300',
        '--namespace', 'gitadmin',
        '--tag', 'test-1',
        '--output-dir', outDir,
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          DOCKER_CALL_LOG: callLog,
        },
      }
    );
    if (result.status !== 0) {
      throw new Error(`publish-release failed: ${result.stderr || result.stdout}`);
    }
    expect(result.status).toBe(0);

    const calls = fs.readFileSync(callLog, 'utf8');
    for (const name of [
      'vibecode-backend',
      'vibecode-frontend',
      'vibecode-agent',
      'vibecode-agent-sandbox',
      'vibecode-sandbox-proxy',
    ]) {
      expect(calls).toContain(`push 192.168.3.51:3300/gitadmin/${name}:test-1`);
      expect(calls).toContain(`vibecode-${name.replace(/^vibecode-/, '')}:test-1`);
    }
    expect((calls.match(/^build /gm) || []).length).toBe(5);
    expect((calls.match(/^push /gm) || []).length).toBe(5);

    const envText = fs.readFileSync(path.join(outDir, 'vibecode-release-test-1.env'), 'utf8');
    for (const name of [
      'vibecode-backend',
      'vibecode-frontend',
      'vibecode-agent',
      'vibecode-agent-sandbox',
      'vibecode-sandbox-proxy',
    ]) {
      expect(envText).toContain(`192.168.3.51:3300/gitadmin/${name}@sha256:${digestHex}`);
    }
    expect(envText).toContain(`POOL_AGENT_IMAGE=192.168.3.51:3300/gitadmin/vibecode-agent@sha256:${digestHex}`);
    const zipPath = path.join(outDir, 'vibecode-deploy-test-1.zip');
    expect(fs.existsSync(zipPath)).toBe(true);
    expect(fs.readFileSync(zipPath).subarray(0, 2).toString()).toBe('PK');

    for (const script of [
      'scripts/deploy-templates/server/deploy.sh',
      'scripts/deploy-templates/agent/deploy.sh',
    ]) {
      expect(spawnSync('bash', ['-n', path.join(ROOT, script)]).status).toBe(0);
    }
  });
});
