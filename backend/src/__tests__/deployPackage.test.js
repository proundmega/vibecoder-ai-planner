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
    expect(envEntry(server.services.api, 'POOL_AGENT_IMAGE')).toBe(image('vibecode-agent', 'c'));
    expect(envEntry(server.services.manager, 'POOL_AGENT_IMAGE')).toBe(image('vibecode-agent', 'c'));
    expect(envEntry(server.services.api, 'AGENT_IMAGE')).toBe(image('vibecode-agent', 'c'));
    expect(envEntry(server.services.api, 'SANDBOX_IMAGE'))
      .toBe(image('vibecode-agent-sandbox', 'd'));
    expect(envEntry(server.services.api, 'SANDBOX_PROXY_IMAGE'))
      .toBe(image('vibecode-sandbox-proxy', 'e'));

    const serverEnv = fs.readFileSync(path.join(outDir, 'server/.env.example'), 'utf8');
    expect(serverEnv).toMatch(/^NODE_ENV=production$/m);
    expect(serverEnv).toContain('COMPOSE_PROJECT_NAME=vibecode');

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
    expect(zip.includes(Buffer.from('vibecode-deploy-test-1/server/env-migrate.sh'))).toBe(true);
    expect(zip.includes(Buffer.from('vibecode-deploy-test-1/agent/env-migrate.sh'))).toBe(true);
    expect(zip.includes(Buffer.from('vibecode-deploy-test-1/agent/deploy.sh'))).toBe(true);
  });

  test('FR3 generated packages ship env-migrate and deploy scripts warn without rewriting .env', () => {
    const envPath = path.join(tmp, 'release.env');
    fs.writeFileSync(envPath, releaseEnv());
    const outDir = path.join(tmp, 'package');
    const built = runNode([
      'scripts/build-deploy-package.js',
      '--release-env', envPath,
      '--out-dir', outDir,
    ]);
    expect(built.status).toBe(0);

    for (const rel of ['server/env-migrate.sh', 'agent/env-migrate.sh']) {
      const full = path.join(outDir, rel);
      expect(fs.existsSync(full)).toBe(true);
      const mode = fs.statSync(full).mode & 0o777;
      expect(mode & 0o111).not.toBe(0);
      expect(fs.readFileSync(full, 'utf8'))
        .toBe(fs.readFileSync(path.join(ROOT, 'scripts/env-migrate.sh'), 'utf8'));
    }

    const packageReadme = fs.readFileSync(path.join(outDir, 'README.md'), 'utf8');
    expect(packageReadme).toContain('env-migrate.sh');
    expect(packageReadme).toContain('--diff');
    expect(packageReadme).toContain('--write');
    expect(packageReadme).toContain('must not be edited directly');

    // Generated server template must be mergeable with an existing env file.
    const serverEnv = path.join(tmp, 'legacy-server.env');
    fs.writeFileSync(serverEnv,
      'POSTGRES_PASSWORD=keep-server-secret\n'
      + 'COMPOSE_PROJECT_NAME=custom-proj\n'
      + 'LEGACY_CUSTOM=keep-extra\n');
    const preview = spawnSync('bash', [
      path.join(outDir, 'server/env-migrate.sh'),
      '--template', path.join(outDir, 'server/.env.example'),
      '--target', serverEnv,
      '--diff',
    ], { encoding: 'utf8', timeout: 30000 });
    expect(preview.status).toBe(0);
    expect(preview.stdout).toContain('+ API_PORT=3001');
    expect(preview.stdout).toContain('[REDACTED]');
    expect(preview.stdout).not.toContain('keep-server-secret');
    expect(fs.readFileSync(serverEnv, 'utf8')).not.toContain('API_PORT=');

    const serverWrite = spawnSync('bash', [
      path.join(outDir, 'server/env-migrate.sh'),
      '--template', path.join(outDir, 'server/.env.example'),
      '--target', serverEnv,
      '--write',
    ], { encoding: 'utf8', timeout: 30000 });
    expect(serverWrite.status).toBe(0);
    const migratedServer = fs.readFileSync(serverEnv, 'utf8');
    expect(migratedServer).toContain('POSTGRES_PASSWORD=keep-server-secret');
    expect(migratedServer).toContain('COMPOSE_PROJECT_NAME=custom-proj');
    expect(migratedServer).toContain('LEGACY_CUSTOM=keep-extra');
    expect(migratedServer).toMatch(/^NODE_ENV=production$/m);
    expect(migratedServer).toMatch(/^API_PORT=3001$/m);
    expect(migratedServer).toMatch(/^FRONTEND_PORT=3002$/m);
    expect(fs.statSync(serverEnv).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(tmp).some((name) => name.startsWith('legacy-server.env.bak.')))
      .toBe(true);
    expect(serverWrite.stdout).not.toContain('template-secret-value');
    expect(serverWrite.stdout).not.toContain('keep-server-secret');

    // Generated agent template must merge existing values and add required keys.
    const agentEnv = path.join(tmp, 'legacy-agent.env');
    fs.writeFileSync(agentEnv,
      'BACKEND_URL=http://old-backend:3001\n'
      + 'CUSTOM_AGENT_KEY=keep-agent\n');
    const agentCheck = spawnSync('bash', [
      path.join(outDir, 'agent/env-migrate.sh'),
      '--check',
      '--template', path.join(outDir, 'agent/.env.example'),
      '--target', agentEnv,
    ], { encoding: 'utf8', timeout: 30000 });
    expect(agentCheck.status).toBe(1);
    const agentWrite = spawnSync('bash', [
      path.join(outDir, 'agent/env-migrate.sh'),
      '--template', path.join(outDir, 'agent/.env.example'),
      '--target', agentEnv,
      '--write',
    ], { encoding: 'utf8', timeout: 30000 });
    expect(agentWrite.status).toBe(0);
    const migratedAgent = fs.readFileSync(agentEnv, 'utf8');
    expect(migratedAgent).toContain('BACKEND_URL=http://old-backend:3001');
    expect(migratedAgent).toContain('CUSTOM_AGENT_KEY=keep-agent');
    expect(migratedAgent).toMatch(/^SUPERVISOR_CONFIG=\/config\/agent\.ini$/m);
    expect(migratedAgent).toMatch(/^ENROLLMENT_TOKEN=.*$/m);

    // Deploy scripts must warn about stale .env but leave it untouched.
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const fakeDocker = path.join(bin, 'docker');
    fs.writeFileSync(fakeDocker, `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "inspect" ]; then
  echo healthy
  exit 0
fi
if [ "\${1:-}" = "compose" ]; then
  case " $* " in
    *" ps -q api "*) echo api-container; exit 0 ;;
    *" ps -q frontend "*) echo frontend-container; exit 0 ;;
    *) exit 0 ;;
  esac
fi
exit 0
`);
    fs.chmodSync(fakeDocker, 0o755);
    const deployEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
    };

    const serverDir = path.join(outDir, 'server');
    const staleServerEnv = 'POSTGRES_PASSWORD=keep-deploy-secret\n';
    fs.writeFileSync(path.join(serverDir, '.env'), staleServerEnv);
    const serverDeploy = spawnSync('bash', ['deploy.sh'], {
      cwd: serverDir,
      env: deployEnv,
      encoding: 'utf8',
      timeout: 30000,
    });
    if (serverDeploy.status !== 0) {
      throw new Error(`server deploy failed: ${serverDeploy.stderr || serverDeploy.stdout}`);
    }
    expect(serverDeploy.stderr).toContain('warning: .env is missing new keys');
    expect(serverDeploy.stderr).toContain('env-migrate.sh');
    expect(serverDeploy.stderr).toContain('--write');
    expect(serverDeploy.stderr).not.toContain('keep-deploy-secret');
    expect(fs.readFileSync(path.join(serverDir, '.env'), 'utf8')).toBe(staleServerEnv);
    expect(fs.readdirSync(serverDir).some((name) => name.includes('.env.bak.'))).toBe(false);

    // After migration, deploy runs with no drift warning.
    const serverMigrate = spawnSync('bash', [
      path.join(serverDir, 'env-migrate.sh'),
      '--template', path.join(serverDir, '.env.example'),
      '--target', path.join(serverDir, '.env'),
      '--write',
    ], { encoding: 'utf8', timeout: 30000 });
    expect(serverMigrate.status).toBe(0);
    const cleanServerDeploy = spawnSync('bash', ['deploy.sh'], {
      cwd: serverDir,
      env: deployEnv,
      encoding: 'utf8',
      timeout: 30000,
    });
    expect(cleanServerDeploy.status).toBe(0);
    expect(cleanServerDeploy.stderr).not.toContain('warning: .env is missing new keys');

    // A malformed/ambiguous env makes the pre-deploy check abort deployment.
    const brokenEnv = 'DUPLICATE_KEY=1\nDUPLICATE_KEY=2\n';
    fs.writeFileSync(path.join(serverDir, '.env'), brokenEnv);
    const brokenDeploy = spawnSync('bash', ['deploy.sh'], {
      cwd: serverDir,
      env: deployEnv,
      encoding: 'utf8',
      timeout: 30000,
    });
    expect(brokenDeploy.status).not.toBe(0);
    expect(brokenDeploy.stderr).toContain('env migration check failed');
    expect(fs.readFileSync(path.join(serverDir, '.env'), 'utf8')).toBe(brokenEnv);

    const agentDir = path.join(outDir, 'agent');
    fs.writeFileSync(path.join(agentDir, 'agent.ini'), '');
    const staleAgentEnv = 'BACKEND_URL=http://old-backend:3001\n';
    fs.writeFileSync(path.join(agentDir, '.env'), staleAgentEnv);
    const agentDeploy = spawnSync('bash', ['deploy.sh'], {
      cwd: agentDir,
      env: deployEnv,
      encoding: 'utf8',
      timeout: 30000,
    });
    if (agentDeploy.status !== 0) {
      throw new Error(`agent deploy failed: ${agentDeploy.stderr || agentDeploy.stdout}`);
    }
    expect(agentDeploy.stderr).toContain('warning: .env is missing new keys');
    expect(agentDeploy.stderr).toContain('env-migrate.sh');
    expect(fs.readFileSync(path.join(agentDir, '.env'), 'utf8')).toBe(staleAgentEnv);
    expect(fs.readdirSync(agentDir).some((name) => name.includes('.env.bak.'))).toBe(false);

    const agentMigrate = spawnSync('bash', [
      path.join(agentDir, 'env-migrate.sh'),
      '--template', path.join(agentDir, '.env.example'),
      '--target', path.join(agentDir, '.env'),
      '--write',
    ], { encoding: 'utf8', timeout: 30000 });
    expect(agentMigrate.status).toBe(0);
    const cleanAgentDeploy = spawnSync('bash', ['deploy.sh'], {
      cwd: agentDir,
      env: deployEnv,
      encoding: 'utf8',
      timeout: 30000,
    });
    expect(cleanAgentDeploy.status).toBe(0);
    expect(cleanAgentDeploy.stderr).not.toContain('warning: .env is missing new keys');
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
