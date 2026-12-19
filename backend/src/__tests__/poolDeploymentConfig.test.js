const fs = require('fs');
const path = require('path');
const { loadPoolConfig } = require('../services/PoolConfig');
const {
  assertDigestPinnedImage,
  DockerPoolDriver,
} = require('../services/DockerPoolDriver');

const ROOT = path.resolve(__dirname, '../../..');

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

describe('fg-155 pool deployment/security configuration', () => {
  test('NFR3 pool scheduler is off by default in config, compose and env example', () => {
    const defaults = loadPoolConfig({});
    expect(defaults.enabled).toBe(false);
    expect(defaults.maxWorkers).toBe(2);
    expect(defaults.maxQueued).toBe(4);
    expect(defaults.tokenTtlSeconds).toBe(3600);
    expect(defaults.maxLeaseLifetimeSeconds).toBe(21600);
    expect(defaults.containerImage).toBe('');
    expect(defaults.containerUser).not.toBe('root');
    expect(defaults.containerUser).not.toBe('0');

    const compose = read('docker-compose.yml');
    expect(compose).toContain('POOL_SCHEDULER_ENABLED=${POOL_SCHEDULER_ENABLED:-false}');
    expect(compose).toContain('POOL_AGENT_IMAGE=${POOL_AGENT_IMAGE:-}');
    expect(compose).toContain('POOL_CONTAINER_NETWORK=${POOL_CONTAINER_NETWORK:-${COMPOSE_PROJECT_NAME:-vibecode}_pool-workers}');
    expect(compose).toContain('POOL_MAX_WORKERS=${POOL_MAX_WORKERS:-2}');
    expect(compose).toContain('POOL_PROJECT_MAX_WORKERS=${POOL_PROJECT_MAX_WORKERS:-0}');
    expect(compose).toContain('DOCKER_API_URL=http://docker-proxy:2375');

    const envExample = read('.env.example');
    expect(envExample).toContain('POOL_SCHEDULER_ENABLED=false');
    expect(envExample).toContain('POOL_AGENT_IMAGE');
    expect(envExample).toContain('sha256:');
    expect(envExample).not.toContain('POOL_CLEANUP_RETRY_SECONDS');
  });

  test('NFR1 agent images are digest-pinned and pool driver rejects mutable tags', () => {
    const dockerfile = read('agent/Dockerfile');
    const fromLines = dockerfile.split('\n').filter((line) => /^FROM\s+/i.test(line.trim()));
    expect(fromLines.length).toBeGreaterThan(0);
    for (const line of fromLines) {
      expect(line).toMatch(/@sha256:[0-9a-f]{64}/i);
    }

    expect(() => assertDigestPinnedImage('vibecode-agent:latest')).toThrow(/digest-pinned/);
    expect(() => assertDigestPinnedImage('vibecode-agent@sha256:abc')).toThrow(/digest-pinned/);
    expect(() => loadPoolConfig({ POOL_CONTAINER_USER: 'root' })).toThrow(/non-root/);
    expect(() => loadPoolConfig({ POOL_CONTAINER_USER: '0:0' })).toThrow(/non-root/);

    const config = loadPoolConfig({
      POOL_SCHEDULER_ENABLED: 'true',
      POOL_AGENT_IMAGE: `vibecode-agent@sha256:${'c'.repeat(64)}`,
      POOL_CONTAINER_NETWORK: 'vibecode_default',
    });
    const driver = new DockerPoolDriver({ config, client: {} });
    const request = driver.buildContainerRequest({
      id: '11111111-1111-4111-8111-111111111111',
      project_id: 10,
      ticket_id: 42,
      role: 'worker',
    }, {
      token: `pl_${'t'.repeat(43)}`,
      runtimeId: 71,
      nodeId: 51,
    });
    expect(request.Image).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(request.HostConfig.Privileged).toBe(false);
    expect(request.HostConfig.ReadonlyRootfs).toBe(true);
    expect(request.HostConfig.CapDrop).toEqual(['ALL']);
    expect(request.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    expect(JSON.stringify(request)).not.toContain('/var/run/docker.sock');
    expect(JSON.stringify(request.Labels)).not.toContain(`pl_${'t'.repeat(43)}`);
  });

  test('NFR3 fixed-runtime supervisor config/compose remains enabled and independent of pool mode', () => {
    const compose = read('docker-compose.yml');
    expect(compose).toContain('AGENT_ENROLLMENT_ENABLED=${AGENT_ENROLLMENT_ENABLED:-false}');
    const agentCompose = read('agent/docker-compose.yml');
    expect(agentCompose).toContain('SUPERVISOR_CONFIG=/config/agent.ini');
    expect(agentCompose).toContain('SANDBOX_MODE=${SANDBOX_MODE:-host}');
    expect(agentCompose).not.toContain('POOL_SCHEDULER_ENABLED');
    expect(agentCompose).not.toMatch(/\/var\/run\/docker\.sock:\/var\/run\/docker\.sock/);
  });

  test('NFR1 compose keeps pool manager off host network and on restricted proxy control', () => {
    const compose = read('docker-compose.yml');
    expect(compose).toContain('docker-proxy');
    expect(compose).toContain('sandbox-control');
    expect(compose).not.toContain('network_mode: host');
    // Pool workers join a dedicated network shared only with the API, so
    // they cannot reach Postgres/Redis on the default compose network.
    expect(compose).toContain('pool-workers:');
    expect(compose).toContain('name: ${POOL_CONTAINER_NETWORK:-${COMPOSE_PROJECT_NAME:-vibecode}_pool-workers}');
    // Pool workers are spawned by the driver; no static pool container is
    // defined with a raw socket or host bind.
    expect(compose).not.toMatch(/POOL_AGENT_IMAGE[\s\S]{0,200}\/var\/run\/docker\.sock/);
    // The only raw socket mount remains on the restricted proxy.
    const socketMounts = compose.match(/\/var\/run\/docker\.sock:\/var\/run\/docker\.sock:ro/g) || [];
    expect(socketMounts.length).toBe(1);
  });
});
