const {
  DockerPoolDriver,
  assertDigestPinnedImage,
  assertSafeNetwork,
  assertWorkspaceRoot,
  buildWorkerEnv,
  resourceLabels,
} = require('../services/DockerPoolDriver');

const IMAGE = `vibecode-agent@sha256:${'b'.repeat(64)}`;
const TOKEN_A = `pl_${'a'.repeat(43)}`;
const TOKEN_B = `pl_${'b'.repeat(43)}`;

function config(overrides = {}) {
  return {
    containerImage: IMAGE,
    containerNetwork: 'vibecode_default',
    backendUrl: 'http://api:3001',
    workspaceRoot: '/repos',
    containerUser: '100:101',
    cpus: 1.5,
    memoryMb: 1024,
    pidsLimit: 256,
    tmpfsMb: 128,
    dockerUrl: 'http://docker-proxy:2375',
    ...overrides,
  };
}

function lease(id, projectId, ticketId, overrides = {}) {
  return {
    id,
    project_id: projectId,
    ticket_id: ticketId,
    role: 'worker',
    workspace_key: `lease-${id}`,
    ...overrides,
  };
}

function fakeDocker() {
  const created = { volumes: [], containers: [] };
  const container = {
    id: 'container-id-1',
    start: jest.fn().mockResolvedValue(),
    remove: jest.fn().mockResolvedValue(),
  };
  const volume = { remove: jest.fn().mockResolvedValue() };
  const client = {
    createVolume: jest.fn(async (spec) => {
      created.volumes.push(spec);
      return { Name: spec.Name };
    }),
    createContainer: jest.fn(async (spec) => {
      created.containers.push(spec);
      return container;
    }),
    getContainer: jest.fn(() => container),
    getVolume: jest.fn(() => volume),
    listContainers: jest.fn().mockResolvedValue([]),
    listVolumes: jest.fn().mockResolvedValue({ Volumes: [] }),
  };
  return { client, container, volume, created };
}

describe('fg-155 Docker pool driver', () => {
  test('NFR1 accepts only digest-pinned images, safe networks and workspace roots', () => {
    expect(assertDigestPinnedImage(IMAGE)).toBe(IMAGE);
    expect(() => assertDigestPinnedImage('vibecode-agent:latest'))
      .toThrow(/digest-pinned/i);
    expect(() => assertDigestPinnedImage(`vibecode agent@sha256:${'a'.repeat(64)}`))
      .toThrow(/whitespace/);
    expect(assertSafeNetwork('vibecode_default')).toBe('vibecode_default');
    expect(() => assertSafeNetwork('host')).toThrow(/host/);
    expect(() => assertSafeNetwork('bad network')).toThrow(/network name/);
    expect(assertWorkspaceRoot('/repos')).toBe('/repos');
    expect(() => assertWorkspaceRoot('/')).toThrow(/safe absolute/);
    expect(() => assertWorkspaceRoot('/repos/../etc')).toThrow(/safe absolute/);
  });

  test('FR3/NFR1 builds fresh isolated containers with no shared mounts or Docker socket', () => {
    process.env.POOL_UNRELATED_SENTINEL = 'SENTINEL_HOST_SECRET_123456789';
    const driver = new DockerPoolDriver({ config: config(), client: fakeDocker().client });
    const a = driver.buildContainerRequest(
      lease('11111111-1111-4111-8111-111111111111', 10, 42),
      { token: TOKEN_A, runtimeId: 71, nodeId: 51, modelRef: 'acme/model' }
    );
    const b = driver.buildContainerRequest(
      lease('22222222-2222-4222-8222-222222222222', 20, 43),
      { token: TOKEN_B, runtimeId: 72, nodeId: 52, modelRef: 'acme/model' }
    );

    expect(a.name).not.toBe(b.name);
    expect(a.Image).toBe(IMAGE);
    expect(a.HostConfig.Mounts).toHaveLength(1);
    expect(a.HostConfig.Mounts[0]).toMatchObject({
      Type: 'volume',
      Target: '/repos',
    });
    expect(a.HostConfig.Mounts[0].Source).not.toBe(b.HostConfig.Mounts[0].Source);
    expect(a.HostConfig.Mounts.some((mount) => mount.Type === 'bind')).toBe(false);
    expect(a.HostConfig.ReadonlyRootfs).toBe(true);
    expect(a.User).toBe('100:101');
    expect(a.HostConfig.User).toBeUndefined();
    expect(a.HostConfig.Privileged).toBe(false);
    expect(a.HostConfig.CapDrop).toEqual(['ALL']);
    expect(a.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    expect(a.HostConfig.NetworkMode).toBe('vibecode_default');
    expect(a.HostConfig.Memory).toBe(1024 * 1024 * 1024);
    expect(a.HostConfig.PidsLimit).toBe(256);
    expect(Object.keys(a.HostConfig.Tmpfs)).toEqual(
      expect.arrayContaining(['/tmp', '/home/agent', '/run'])
    );

    const envA = Object.fromEntries(a.Env.map((entry) => {
      const index = entry.indexOf('=');
      return [entry.slice(0, index), entry.slice(index + 1)];
    }));
    const envB = Object.fromEntries(b.Env.map((entry) => {
      const index = entry.indexOf('=');
      return [entry.slice(0, index), entry.slice(index + 1)];
    }));
    expect(envA.POOL_LEASE_TOKEN).toBe(TOKEN_A);
    expect(envB.POOL_LEASE_TOKEN).toBe(TOKEN_B);
    expect(envA.POOL_LEASE_PROJECT_ID).toBeUndefined();
    expect(envA.AGENT_PROJECT_ID).toBe('10');
    expect(envB.AGENT_PROJECT_ID).toBe('20');
    expect(envA.POOL_LEASE_TICKET_ID).toBe('42');
    expect(envB.POOL_LEASE_TICKET_ID).toBe('43');
    expect(envA.HOME).toBe('/home/agent');
    expect(envA.TMPDIR).toBe('/tmp');
    expect(envA).not.toHaveProperty('AI_API_KEY');
    expect(envA).not.toHaveProperty('GITHUB_TOKEN');
    expect(envA).not.toHaveProperty('DATABASE_URL');
    expect(envA).not.toHaveProperty('ENCRYPTION_KEY');

    const combined = JSON.stringify({ a, b });
    expect(combined).not.toContain('/var/run/docker.sock');
    expect(combined).not.toContain('SENTINEL_HOST_SECRET_123456789');
    // Labels are for cleanup only and never contain credentials.
    expect(JSON.stringify(resourceLabels(a))).not.toContain(TOKEN_A);
    expect(JSON.stringify(a.Labels)).not.toContain(TOKEN_A);
    expect(JSON.stringify(a.Env)).not.toContain('SENTINEL_HOST_SECRET_123456789');
    delete process.env.POOL_UNRELATED_SENTINEL;
  });

  test('NFR1 rejects unpinned image / host network at spawn time before Docker calls', async () => {
    const { client } = fakeDocker();
    const unpinned = new DockerPoolDriver({
      config: config({ containerImage: 'vibecode-agent:latest' }),
      client,
    });
    await expect(unpinned.spawn(lease('11111111-1111-4111-8111-111111111111', 1, 2), {
      token: TOKEN_A,
    })).rejects.toThrow(/digest-pinned/);
    expect(client.createVolume).not.toHaveBeenCalled();

    const hostNet = new DockerPoolDriver({
      config: config({ containerNetwork: 'host' }),
      client,
    });
    await expect(hostNet.spawn(lease('11111111-1111-4111-8111-111111111111', 1, 2), {
      token: TOKEN_A,
    })).rejects.toThrow(/host/);
    expect(client.createVolume).not.toHaveBeenCalled();
  });

  test('FR2 spawn creates a fresh volume/container and cleanup removes both', async () => {
    const docker = fakeDocker();
    const driver = new DockerPoolDriver({ config: config(), client: docker.client });
    const l = lease('11111111-1111-4111-8111-111111111111', 10, 42);
    const spawned = await driver.spawn(l, { token: TOKEN_A, runtimeId: 71 });

    expect(spawned.containerId).toBe('container-id-1');
    expect(spawned.volumeName).toBe('vibecode-pool-11111111-1111-4111-8111-111111111111');
    expect(docker.created.volumes[0].Labels['vibecode.pool.lease_id']).toBe(l.id);
    expect(docker.created.containers[0].HostConfig.Mounts[0].Source)
      .toBe(spawned.volumeName);
    expect(docker.container.start).toHaveBeenCalled();

    const cleaned = await driver.cleanup({ ...l, container_id: spawned.containerId });
    expect(cleaned).toEqual({
      containerRemoved: true,
      volumeRemoved: true,
      workspaceRemoved: true,
    });
    expect(docker.container.remove).toHaveBeenCalledWith({ force: true, v: true });
    expect(docker.volume.remove).toHaveBeenCalledWith({ force: true });
  });

  test('FR2 spawn failure removes partial resources and cleanup is idempotent on 404', async () => {
    const docker = fakeDocker();
    docker.container.start.mockRejectedValueOnce(new Error('start failed'));
    const driver = new DockerPoolDriver({ config: config(), client: docker.client });
    const l = lease('33333333-3333-4333-8333-333333333333', 10, 42);
    await expect(driver.spawn(l, { token: TOKEN_A })).rejects.toThrow('start failed');
    expect(docker.container.remove).toHaveBeenCalled();
    expect(docker.volume.remove).toHaveBeenCalled();

    const notFound = Object.assign(new Error('no such volume'), { statusCode: 404 });
    docker.volume.remove.mockRejectedValueOnce(notFound);
    docker.container.remove.mockRejectedValueOnce(notFound);
    await expect(driver.cleanup(l)).resolves.toEqual({
      containerRemoved: true,
      volumeRemoved: true,
      workspaceRemoved: true,
    });
  });

  test('FR2/NFR2 lists only pool-labeled resources and removes orphans by kind', async () => {
    const docker = fakeDocker();
    docker.client.listContainers.mockResolvedValue([{
      Id: 'c1',
      Names: ['/vibecode-pool-lease-a'],
      Labels: {
        'vibecode.pool.lease_id': 'lease-a',
        'vibecode.pool.project_id': '10',
      },
    }]);
    docker.client.listVolumes.mockResolvedValue({
      Volumes: [{
        Name: 'vibecode-pool-lease-b',
        Labels: {
          'vibecode.pool.lease_id': 'lease-b',
          'vibecode.pool.project_id': '20',
        },
      }],
    });
    const driver = new DockerPoolDriver({ config: config(), client: docker.client });
    const resources = await driver.listPoolResources();
    expect(resources).toEqual([
      expect.objectContaining({ kind: 'container', id: 'c1', leaseId: 'lease-a' }),
      expect.objectContaining({ kind: 'volume', id: 'vibecode-pool-lease-b', leaseId: 'lease-b' }),
    ]);
    expect(docker.client.listContainers).toHaveBeenCalledWith(expect.objectContaining({
      all: true,
      filters: { label: ['vibecode.pool=true'] },
    }));
    await driver.removeOrphanResource(resources[0]);
    await driver.removeOrphanResource(resources[1]);
    expect(docker.container.remove).toHaveBeenCalled();
    expect(docker.volume.remove).toHaveBeenCalled();
  });

  test('FR3 worker env is an explicit allowlist', () => {
    const env = buildWorkerEnv(
      lease('11111111-1111-4111-8111-111111111111', 10, 42),
      { token: TOKEN_A, runtimeId: 71, nodeId: 51 },
      config()
    );
    const keys = env.map((entry) => entry.slice(0, entry.indexOf('=')));
    for (const key of keys) {
      expect([
        'BACKEND_URL', 'POOL_LEASE_MODE', 'POOL_LEASE_ID', 'POOL_LEASE_TOKEN',
        'AGENT_PROJECT_ID', 'PROJECT_ID', 'POOL_LEASE_TICKET_ID', 'AGENT_ROLE',
        'AGENT_RUNTIME_ID', 'AGENT_NODE_ID', 'REPO_CLONE_DIR', 'HOME', 'TMPDIR',
        'TMP', 'TEMP', 'HARNESS_BIN', 'HARNESS_OPENCODE_API', 'AGENT_LLM_MODEL',
      ]).toContain(key);
    }
  });
});
