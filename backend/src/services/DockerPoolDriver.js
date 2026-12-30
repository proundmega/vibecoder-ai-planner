const { loadPoolConfig } = require('./PoolConfig');
const { sanitizeMetadata } = require('./PoolLeaseService');
const logger = require('../utils/logger');

/**
 * fg-155: Docker driver for ephemeral project-isolated pool workers.
 *
 * The manager talks to Docker through the restricted control connection
 * (DOCKER_API_URL/docker-proxy). A worker container receives:
 *   - one fresh named workspace volume mounted at /repos;
 *   - tmpfs for /tmp, /home/agent and /run;
 *   - read-only root filesystem, non-root user, all capabilities dropped;
 *   - only the allowlisted lease config and a short-lived lease token.
 *
 * It never receives the Docker socket, host binds, provider API keys, git
 * tokens or another project's mount/env/volume. All resources carry
 * vibecode.pool.* labels for label-scoped cleanup only.
 */

const DIGEST_IMAGE_PATTERN = /@sha256:[0-9a-f]{64}$/i;
const LABEL_PREFIX = 'vibecode.pool';
const RESOURCE_PREFIX = 'vibecode-pool';
const ALLOWED_NETWORK = /^[A-Za-z0-9_.-]+$/;

function assertDigestPinnedImage(image) {
  if (typeof image !== 'string' || !DIGEST_IMAGE_PATTERN.test(image.trim())) {
    throw new Error(
      'POOL_AGENT_IMAGE must be digest-pinned (image@sha256:<64 hex>); refusing to spawn a mutable image'
    );
  }
  if (/\s/.test(image.trim())) {
    throw new Error('POOL_AGENT_IMAGE must not contain whitespace');
  }
  return image.trim();
}

function assertSafeNetwork(network) {
  const value = String(network || '').trim();
  if (!value) throw new Error('POOL_CONTAINER_NETWORK is required');
  if (value === 'host') {
    throw new Error('POOL_CONTAINER_NETWORK=host is not allowed for ephemeral workers');
  }
  if (!ALLOWED_NETWORK.test(value)) {
    throw new Error('POOL_CONTAINER_NETWORK must be a Docker network name');
  }
  return value;
}

function assertSafeContainerUser(value) {
  const user = String(value || '').trim() || '100:101';
  if (/^root(:|$)/i.test(user) || /^0(:|$)/.test(user)) {
    throw new Error('Pool container user must not be root');
  }
  if (!/^[A-Za-z0-9_.-]+(:[A-Za-z0-9_.-]+)?$/.test(user)) {
    throw new Error('Pool container user must be user or user:group');
  }
  return user;
}

function assertWorkspaceRoot(root) {
  const value = String(root || '').trim();
  if (!value.startsWith('/') || value === '/' || value.includes('..')) {
    throw new Error('POOL_CONTAINER_WORKSPACE_ROOT must be a safe absolute path');
  }
  return value;
}

function resourceNames(leaseId) {
  const safe = String(leaseId || '').replace(/[^A-Za-z0-9_.-]/g, '');
  if (!safe) throw new Error('lease id is required');
  return {
    containerName: `${RESOURCE_PREFIX}-${safe}`,
    volumeName: `${RESOURCE_PREFIX}-${safe}`,
  };
}

function resourceLabels(lease) {
  const labels = {
    [`${LABEL_PREFIX}`]: 'true',
    [`${LABEL_PREFIX}.lease_id`]: String(lease.id),
    [`${LABEL_PREFIX}.project_id`]: String(lease.project_id),
    [`${LABEL_PREFIX}.ticket_id`]: String(lease.ticket_id),
    [`${LABEL_PREFIX}.owner`]: 'pool-manager',
  };
  if (lease.work_task_id || lease.workTaskId) {
    labels[`${LABEL_PREFIX}.work_task_id`] = String(lease.work_task_id || lease.workTaskId);
  }
  return labels;
}

function safeEnvValue(value, max = 300) {
  if (value === undefined || value === null) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (/[\r\n\u0000]/.test(text)) return '';
  return text.slice(0, max);
}

/**
 * Build the worker environment from an explicit allowlist. No host secrets
 * are inherited: provider/git credentials are fetched by the worker after
 * lease authentication. The lease token is the only secret in the environment.
 */
function buildWorkerEnv(lease, spec, config) {
  const env = {
    BACKEND_URL: config.backendUrl,
    POOL_LEASE_MODE: 'true',
    POOL_LEASE_ID: String(lease.id),
    POOL_LEASE_TOKEN: String(spec.token || ''),
    AGENT_PROJECT_ID: String(lease.project_id),
    PROJECT_ID: String(lease.project_id),
    POOL_LEASE_TICKET_ID: String(lease.ticket_id),
    AGENT_ROLE: String(lease.role || 'worker'),
    AGENT_RUNTIME_ID: spec.runtimeId != null ? String(spec.runtimeId) : '',
    AGENT_NODE_ID: spec.nodeId != null ? String(spec.nodeId) : '',
    REPO_CLONE_DIR: config.workspaceRoot,
    HOME: '/home/agent',
    TMPDIR: '/tmp',
    TMP: '/tmp',
    TEMP: '/tmp',
    HARNESS_BIN: process.env.HARNESS_BIN || 'opencode',
    HARNESS_OPENCODE_API: process.env.HARNESS_OPENCODE_API || 'v2',
  };
  if (spec.modelRef) env.AGENT_LLM_MODEL = String(spec.modelRef);
  const taskId = lease.work_task_id || lease.workTaskId || null;
  if (taskId) {
    const metadata = lease.metadata && typeof lease.metadata === 'object'
      ? lease.metadata
      : {};
    env.WORK_TASK_ID = safeEnvValue(taskId, 80);
    env.WORK_TASK_ROLE = safeEnvValue(metadata.task_role || lease.role || '', 40);
    env.WORK_TASK_PLAN_ID = safeEnvValue(metadata.plan_id || '', 80);
    env.WORK_TASK_BRANCH = safeEnvValue(metadata.task_branch || '', 240);
    env.WORK_TASK_BASE_BRANCH = safeEnvValue(metadata.base_branch || '', 200);
    env.WORK_TASK_BASE_SHA = safeEnvValue(metadata.base_sha || '', 80);
    env.WORK_TASK_WRITE_SCOPE = safeEnvValue(metadata.write_scope || [], 2048);
    env.WORK_TASK_HANDOFF_PATH = safeEnvValue(metadata.handoff_path || '', 500);
    env.WORK_TASK_ATTEMPT = safeEnvValue(metadata.attempt || '', 10);
  }
  // Drop empty optional entries so the container config stays minimal.
  return Object.entries(env)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}=${value}`);
}

function buildHostConfig(lease, spec, config) {
  const workspaceRoot = assertWorkspaceRoot(config.workspaceRoot);
  const network = assertSafeNetwork(spec.network || config.containerNetwork);
  const tmpfsMb = Math.max(16, Number(config.tmpfsMb) || 256);
  const { volumeName } = resourceNames(lease.id);
  return {
    ReadonlyRootfs: true,
    Privileged: false,
    CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges:true'],
    NetworkMode: network,
    Memory: Math.max(128, Number(config.memoryMb) || 2048) * 1024 * 1024,
    NanoCpus: Math.max(0.1, Number(config.cpus) || 2) * 1e9,
    PidsLimit: Math.max(16, Number(config.pidsLimit) || 512),
    Mounts: [{
      Type: 'volume',
      Source: volumeName,
      Target: workspaceRoot,
      ReadOnly: false,
    }],
    Tmpfs: {
      '/tmp': `rw,noexec,nosuid,size=${tmpfsMb}m,uid=100,gid=101,mode=1777`,
      '/home/agent': 'rw,nosuid,size=128m,uid=100,gid=101,mode=0700',
      '/run': 'rw,noexec,nosuid,size=64m,uid=100,gid=101,mode=0700',
    },
  };
}

function isNotFound(error) {
  if (!error) return false;
  if (error.statusCode === 404) return true;
  const message = String(error.message || '').toLowerCase();
  return message.includes('no such container')
    || message.includes('no such volume')
    || message.includes('no such object')
    || message.includes('not found');
}

function createDockerClient(url) {
  // Lazy require keeps dockerode out of unrelated service imports and tests.
  const Docker = require('dockerode');
  const value = String(url || '').trim();
  if (value.startsWith('/')) return new Docker({ socketPath: value });
  if (value.startsWith('tcp://')) {
    const parsed = new URL(value);
    return new Docker({
      host: parsed.hostname,
      port: Number(parsed.port) || 2375,
      protocol: 'http',
    });
  }
  if (value.startsWith('http://') || value.startsWith('https://')) {
    const parsed = new URL(value);
    return new Docker({
      host: parsed.hostname,
      port: Number(parsed.port) || (parsed.protocol === 'https:' ? 2376 : 2375),
      protocol: parsed.protocol === 'https:' ? 'https' : 'http',
    });
  }
  return new Docker({ socketPath: '/var/run/docker.sock' });
}

class DockerPoolDriver {
  constructor({ config = loadPoolConfig(), client = null } = {}) {
    this.config = config;
    this._client = client;
    this._ownsClient = client === null;
  }

  get client() {
    if (!this._client) {
      this._client = createDockerClient(this.config.dockerUrl);
    }
    return this._client;
  }

  /**
   * Build the container request body without side effects. Exported behavior
   * via this method makes isolation/config assertions deterministic in tests.
   */
  buildContainerRequest(lease, spec = {}) {
    const config = { ...this.config, ...(spec.config || {}) };
    const image = assertDigestPinnedImage(spec.image || config.containerImage);
    const { containerName } = resourceNames(lease.id);
    const labels = resourceLabels(lease);
    const hostConfig = buildHostConfig(lease, spec, config);
    return {
      name: containerName,
      Image: image,
      User: assertSafeContainerUser(config.containerUser),
      Labels: labels,
      Env: buildWorkerEnv(lease, spec, config),
      HostConfig: hostConfig,
    };
  }

  async spawn(lease, spec = {}) {
    if (!lease || !lease.id) throw new Error('lease is required');
    const request = this.buildContainerRequest(lease, spec);
    const { volumeName, containerName } = resourceNames(lease.id);
    const labels = resourceLabels(lease);
    const docker = this.client;

    let volume = null;
    let container = null;
    try {
      volume = await docker.createVolume({
        Name: volumeName,
        Labels: labels,
        Driver: 'local',
      });
      container = await docker.createContainer({
        name: request.name,
        Image: request.Image,
        User: request.User,
        Labels: request.Labels,
        Env: request.Env,
        HostConfig: request.HostConfig,
      });
      const containerId = container.id || container.Id || containerName;
      await container.start();
      logger.info('Pool worker spawned', sanitizeMetadata({
        lease_id: lease.id,
        project_id: lease.project_id,
        ticket_id: lease.ticket_id,
        container_id: containerId,
        image: request.Image,
      }));
      return {
        containerId,
        containerName,
        volumeName,
        workspaceKey: String(lease.workspace_key || `lease-${lease.id}`),
      };
    } catch (error) {
      // Best-effort cleanup of a partial spawn. Orphan labels let the reaper
      // retry anything that survives this failure.
      if (container) {
        await this.removeContainer(container.id || containerName).catch(() => {});
      }
      if (volume) {
        await this.removeVolume(volumeName).catch(() => {});
      }
      logger.warn('Pool worker spawn failed', sanitizeMetadata({
        lease_id: lease.id,
        project_id: lease.project_id,
        ticket_id: lease.ticket_id,
        error: error.message,
      }));
      throw error;
    }
  }

  async removeContainer(identifier) {
    if (!identifier) return true;
    try {
      await this.client.getContainer(identifier).remove({ force: true, v: true });
      return true;
    } catch (error) {
      if (isNotFound(error)) return true;
      throw error;
    }
  }

  async removeVolume(name) {
    if (!name) return true;
    try {
      await this.client.getVolume(name).remove({ force: true });
      return true;
    } catch (error) {
      if (isNotFound(error)) return true;
      throw error;
    }
  }

  async cleanup(lease) {
    if (!lease || !lease.id) throw new Error('lease is required');
    const { containerName, volumeName } = resourceNames(lease.id);
    let containerRemoved = false;
    let volumeRemoved = false;
    let containerError = null;
    let volumeError = null;

    try {
      const identifier = lease.container_id || containerName;
      await this.removeContainer(identifier);
      // Also remove by deterministic name in case the stored id pointed at a
      // replacement or the create response lacked an id.
      if (identifier !== containerName) {
        await this.removeContainer(containerName).catch(() => {});
      }
      containerRemoved = true;
    } catch (error) {
      containerError = error;
    }

    try {
      await this.removeVolume(volumeName);
      volumeRemoved = true;
    } catch (error) {
      volumeError = error;
    }

    if (containerError || volumeError) {
      const error = new Error(
        `Pool cleanup failed: ${[containerError, volumeError]
          .filter(Boolean)
          .map((item) => item.message)
          .join('; ')}`
      );
      error.containerRemoved = containerRemoved;
      error.volumeRemoved = volumeRemoved;
      throw error;
    }

    logger.info('Pool worker cleaned up', sanitizeMetadata({
      lease_id: lease.id,
      project_id: lease.project_id,
      ticket_id: lease.ticket_id,
    }));
    return {
      containerRemoved,
      volumeRemoved,
      workspaceRemoved: volumeRemoved,
    };
  }

  async listPoolResources() {
    const docker = this.client;
    const filter = { label: [`${LABEL_PREFIX}=true`] };
    const [containersResult, volumesResult] = await Promise.all([
      docker.listContainers({ all: true, filters: filter }),
      docker.listVolumes({ filters: filter }),
    ]);
    const containers = Array.isArray(containersResult) ? containersResult : [];
    const volumes = Array.isArray(volumesResult)
      ? volumesResult
      : (Array.isArray(volumesResult?.Volumes) ? volumesResult.Volumes : []);
    const resources = [];
    for (const container of containers) {
      const labels = container.Labels || container.labels || {};
      resources.push({
        kind: 'container',
        id: container.Id || container.id,
        name: (container.Names && container.Names[0]) || container.name || '',
        leaseId: labels[`${LABEL_PREFIX}.lease_id`] || null,
        projectId: labels[`${LABEL_PREFIX}.project_id`] || null,
      });
    }
    for (const volume of volumes) {
      const labels = volume.Labels || volume.labels || {};
      resources.push({
        kind: 'volume',
        id: volume.Name || volume.name,
        name: volume.Name || volume.name,
        leaseId: labels[`${LABEL_PREFIX}.lease_id`] || null,
        projectId: labels[`${LABEL_PREFIX}.project_id`] || null,
      });
    }
    return resources;
  }

  async removeOrphanResource(resource) {
    if (!resource || !resource.kind) return false;
    if (resource.kind === 'container') {
      return this.removeContainer(resource.id || resource.name);
    }
    if (resource.kind === 'volume') {
      return this.removeVolume(resource.id || resource.name);
    }
    throw new Error(`Unsupported pool resource kind: ${resource.kind}`);
  }
}

module.exports = {
  DockerPoolDriver,
  DIGEST_IMAGE_PATTERN,
  LABEL_PREFIX,
  RESOURCE_PREFIX,
  assertDigestPinnedImage,
  assertSafeContainerUser,
  assertSafeNetwork,
  assertWorkspaceRoot,
  buildWorkerEnv,
  buildHostConfig,
  createDockerClient,
  resourceLabels,
  resourceNames,
};
