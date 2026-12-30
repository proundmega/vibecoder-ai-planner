/**
 * fg-155: opt-in configuration for the ephemeral multi-project worker pool.
 *
 * Pool mode is off by default. Defaults are intentionally conservative and
 * every value is bounded so a malformed environment cannot create an
 * unbounded number of containers or leases.
 */

function boolEnv(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

function intEnv(raw, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function validContainerUser(raw) {
  const value = String(raw || '').trim();
  if (!value) return '100:101';
  if (/^root(:|$)/i.test(value) || /^0(:|$)/.test(value)) {
    throw new Error('POOL_CONTAINER_USER must be a non-root user identity');
  }
  if (!/^[A-Za-z0-9_.-]+(:[A-Za-z0-9_.-]+)?$/.test(value)) {
    throw new Error('POOL_CONTAINER_USER must be user or user:group');
  }
  return value;
}

function loadPoolConfig(env = process.env) {
  const maxWorkers = intEnv(env.POOL_MAX_WORKERS, 2, { min: 1, max: 500 });
  const maxQueued = intEnv(
    env.POOL_MAX_QUEUED,
    maxWorkers * 2,
    { min: 1, max: 1000 }
  );
  const tickIntervalSeconds = intEnv(
    env.POOL_TICK_INTERVAL_SECONDS,
    10,
    { min: 1, max: 3600 }
  );
  const leaseTtlSeconds = intEnv(
    env.POOL_LEASE_TTL_SECONDS,
    1800,
    { min: 30, max: 86_400 }
  );
  const tokenTtlSeconds = intEnv(
    env.POOL_LEASE_TOKEN_TTL_SECONDS,
    3600,
    { min: 60, max: 86_400 }
  );
  const maxLeaseLifetimeSeconds = intEnv(
    env.POOL_MAX_LEASE_LIFETIME_SECONDS,
    6 * 60 * 60,
    { min: 60, max: 7 * 24 * 60 * 60 }
  );
  const containerUser = validContainerUser(env.POOL_CONTAINER_USER);

  return {
    enabled: boolEnv(env.POOL_SCHEDULER_ENABLED, false),
    workOrchestrationEnabled: boolEnv(env.WORK_ORCHESTRATION_ENABLED, false),
    maxWorkers,
    projectMaxWorkers: intEnv(env.POOL_PROJECT_MAX_WORKERS, 0, { min: 0, max: 500 }),
    taskMaxParallelPerProject: intEnv(
      env.WORK_TASK_MAX_PARALLEL_PER_PROJECT,
      2,
      { min: 1, max: 100 }
    ),
    handoffDir: env.WORK_HANDOFF_DIR || '/tmp/work-handoffs',
    maxQueued,
    maxReapPerTick: intEnv(env.POOL_MAX_REAP_PER_TICK, 20, { min: 1, max: 500 }),
    maxCleanupAttempts: intEnv(env.POOL_MAX_CLEANUP_ATTEMPTS, 5, { min: 1, max: 50 }),
    tickIntervalMs: tickIntervalSeconds * 1000,
    leaseTtlSeconds,
    tokenTtlSeconds,
    maxLeaseLifetimeSeconds,
    eventRetentionDays: intEnv(env.POOL_EVENT_RETENTION_DAYS, 30, { min: 1, max: 3650 }),
    containerImage: env.POOL_AGENT_IMAGE || '',
    containerNetwork: env.POOL_CONTAINER_NETWORK || env.CONTAINER_NETWORK || 'bridge',
    dockerUrl: env.DOCKER_API_URL || env.AGENT_DOCKER_HOST || 'http://docker-proxy:2375',
    backendUrl: env.POOL_BACKEND_URL || env.BACKEND_URL || 'http://api:3001',
    workspaceRoot: env.POOL_CONTAINER_WORKSPACE_ROOT || '/repos',
    containerUser,
    cpus: Number(env.POOL_CONTAINER_CPUS || 2),
    memoryMb: intEnv(env.POOL_CONTAINER_MEMORY_MB, 2048, { min: 128, max: 65_536 }),
    pidsLimit: intEnv(env.POOL_CONTAINER_PIDS, 512, { min: 16, max: 65_536 }),
    tmpfsMb: intEnv(env.POOL_CONTAINER_TMPFS_MB, 256, { min: 16, max: 8192 }),
    maxProjectsPerTick: intEnv(env.POOL_MAX_PROJECTS_PER_TICK, 100, { min: 1, max: 1000 }),
  };
}

module.exports = {
  boolEnv,
  intEnv,
  loadPoolConfig,
};
