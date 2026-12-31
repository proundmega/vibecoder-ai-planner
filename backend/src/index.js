require('dotenv').config();
require('./utils/envValidation');
const express = require('express');
const helmet = require('helmet');
const cors = require('./middleware/cors');

const logger = require('./utils/logger');
const { gracefulShutdown } = require('./utils/shutdown');

logger.info('Starting Vibecode API...');

const app = express();

// Only honor X-Forwarded-Proto when the operator explicitly declares the
// reverse-proxy hops/IPs. Without this, req.secure stays false and a direct
// HTTP client cannot spoof the enrollment TLS check.
const trustProxy = require('./utils/trustProxy').parseTrustProxy(process.env.TRUST_PROXY);
if (trustProxy !== null) {
  app.set('trust proxy', trustProxy);
}

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:3000,http://localhost:3002')
  .split(',')
  .map(o => o.trim());

// Middleware
app.use(helmet({
  serverHeader: false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: [],
    },
  },
}));
app.use(cors(allowedOrigins));
// fg-63: the webhook receiver must verify signatures over the raw bytes; mount
// the raw parser before the global JSON parser for that path only.
app.use('/api/v1/git/webhooks', express.raw({ type: '*/*', limit: '1mb' }));
// fg-140: Jenkins webhooks are HMAC-verified over the raw bytes (bounded).
app.use('/api/v1/ci/jenkins/webhook', express.raw({ type: '*/*', limit: '256kb' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request ID tracking
const { requestId } = require('./middleware/requestId');
app.use(requestId);

// Request logging
const requestLogger = require('./middleware/requestLogger');
app.use(requestLogger);

// OpenAPI spec and Swagger UI
const swaggerUi = require('swagger-ui-express');
const specs = require('./api/openapi-spec');
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(specs, {
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'Vibecode API Docs',
}));
app.get('/api/openapi.json', (req, res) => {
  res.json(specs);
});

// Routes
const routes = require('./api/routes');
app.use('/api', routes);

// Prometheus metrics setup (collectDefaultMetrics + pool gauge updates)
const { register } = require('./metrics');
const { updatePoolMetrics } = require('./db');
if (process.env.NODE_ENV !== 'test') {
  const promClient = require('prom-client');
  promClient.collectDefaultMetrics({ register });
  setInterval(updatePoolMetrics, 5000).unref();
}

// Prometheus metrics endpoint (root level, not under /api)
// JSDoc annotations are in openapi-metrics.js for swagger-jsdoc discovery
app.get('/metrics', async (req, res, next) => {
  try {
    updatePoolMetrics();
    const metricsToken = process.env.METRICS_TOKEN;
    if (metricsToken) {
      const providedToken = req.headers['x-metrics-token'];
      if (!providedToken || providedToken !== metricsToken) {
        return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Metrics endpoint requires authentication' } });
      }
    }
    res.set('Content-Type', register.contentType);
    const metrics = await register.metrics();
    res.end(metrics);
  } catch (error) {
    next(error);
  }
});

// WebSocket upgrade handler for terminal proxy (only in non-test mode)
let server;
let wss;

// Error handler
const { errorHandler } = require('./middleware/errorHandler');
app.use(errorHandler);

// Start server (skip in test mode — supertest uses the app directly)
const PORT = process.env.PORT || 3001;
if (process.env.NODE_ENV !== 'test') {
  server = app.listen(PORT, () => {
    logger.info(`Vibecode API Server running on port ${PORT}`);
    logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  });

  server.on('error', (err) => {
    logger.error('Server error:', err);
    process.exit(1);
  });

  // WebSocket upgrade handler for terminal proxy
  const { createTerminalWSS, verifyTerminalToken } = require('./api/terminal');
  wss = createTerminalWSS();

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, 'http://localhost');

    if (!url.pathname.startsWith('/api/terminal/')) {
      socket.destroy();
      return;
    }

    const token = url.searchParams.get('token');

    try {
      const user = verifyTerminalToken(token);
      if (user.role !== 'super_admin') {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        ws.user = user;
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  const { pool } = require('./db');

  // Reap expired harness leases and safely return their tickets to backlog.
  // HARNESS_REAPER_INTERVAL_SECONDS=0 disables it (e.g. during rollout).
  const HarnessReaper = require('./services/HarnessReaper');
  const { reaperIntervalMs } = require('./utils/harnessReaper');
  const intervalMs = reaperIntervalMs(process.env.HARNESS_REAPER_INTERVAL_SECONDS);
  const reapTick = () => {
    HarnessReaper.runOnce().catch(err => {
      logger.error('Harness reaper sweep failed:', err.message);
    });
  };
  const reaperInterval = intervalMs ? setInterval(reapTick, intervalMs) : null;
  if (reaperInterval) {
    reaperInterval.unref();
    reapTick();
  } else {
    logger.info('Harness reaper disabled (HARNESS_REAPER_INTERVAL_SECONDS=0)');
  }

  // fg-45: clear ready_at for expired readiness waivers and emit one
  // override_expired event per waiver. READINESS_SWEEP_INTERVAL_MINUTES=0
  // disables it (e.g. before overrides are enabled).
  const TicketReadinessService = require('./services/TicketReadinessService');
  const readinessSweepMinutes = Number(
    process.env.READINESS_SWEEP_INTERVAL_MINUTES === undefined
      ? 60
      : process.env.READINESS_SWEEP_INTERVAL_MINUTES
  );
  const readinessSweepTick = () => {
    TicketReadinessService.sweepExpiredOverrides().catch(err => {
      logger.error('Readiness override sweep failed:', err.message);
    });
  };
  const readinessSweepInterval = readinessSweepMinutes > 0
    ? setInterval(readinessSweepTick, readinessSweepMinutes * 60 * 1000)
    : null;
  if (readinessSweepInterval) {
    readinessSweepInterval.unref();
    readinessSweepTick();
  }

  // fg-36d1: retry pending post-merge verifications. The merge itself runs the
  // first pass; this sweep handles base CI that was still starting.
  // fg-67: the same tick reconciles active rollback incidents with the revert
  // PR/MR, so a merged revert closes the incident and a closed one can retry.
  // fg-68: it also confirms expired merge-queue attempts with the provider.
  // fg-69: each verification pass drains up to MERGE_VERIFY_MAX_BATCHES full
  // batches. MERGE_VERIFY_INTERVAL_SECONDS=0 disables the background passes.
  const PostMergeVerificationService = require('./services/PostMergeVerificationService');
  const PostMergeRollbackService = require('./services/PostMergeRollbackService');
  const MergeQueueService = require('./services/MergeQueueService');
  const mergeVerifySeconds = Number(
    process.env.MERGE_VERIFY_INTERVAL_SECONDS === undefined
      ? 300
      : process.env.MERGE_VERIFY_INTERVAL_SECONDS
  );
  const mergeVerifyBatches = Number(
    process.env.MERGE_VERIFY_MAX_BATCHES === undefined
      ? 5
      : process.env.MERGE_VERIFY_MAX_BATCHES
  );
  const mergeVerifyTick = () => {
    PostMergeVerificationService.sweep({
      maxBatches: mergeVerifyBatches,
    }).catch(err => {
      logger.error('Post-merge verification sweep failed:', err.message);
    });
    PostMergeRollbackService.reconcile().catch(err => {
      logger.error('Post-merge rollback reconciliation failed:', err.message);
    });
    MergeQueueService.reconcileStale().catch(err => {
      logger.error('Merge queue reconciliation failed:', err.message);
    });
  };
  const mergeVerifyInterval = mergeVerifySeconds > 0
    ? setInterval(mergeVerifyTick, mergeVerifySeconds * 1000)
    : null;
  if (mergeVerifyInterval) mergeVerifyInterval.unref();

  // fg-73: opt-in merge-queue worker. Off by default; when enabled it drains
  // up to 5 projects per tick through the normal processNext path. A human
  // still has to enqueue and approve; this only changes when the merge runs.
  const mergeQueueSeconds = Number(
    process.env.MERGE_QUEUE_INTERVAL_SECONDS === undefined
      ? 0
      : process.env.MERGE_QUEUE_INTERVAL_SECONDS
  );
  const mergeQueueWorkerSeconds = Number.isFinite(mergeQueueSeconds)
    && mergeQueueSeconds > 0
    ? Math.max(10, Math.min(3600, Math.floor(mergeQueueSeconds)))
    : 0;
  const mergeQueueWorkerTick = () => {
    MergeQueueService.processDue().catch(err => {
      logger.error('Merge queue worker failed:', err.message);
    });
  };
  const mergeQueueWorkerInterval = mergeQueueWorkerSeconds > 0
    ? setInterval(mergeQueueWorkerTick, mergeQueueWorkerSeconds * 1000)
    : null;
  if (mergeQueueWorkerInterval) mergeQueueWorkerInterval.unref();

  // Bounded retention for the append-only event store (fg-41 FR5). Retention
  // is the only delete path and opts in to the trigger guard inside the
  // service transaction. Audit events keep a longer window.
  const HarnessEventService = require('./services/HarnessEventService');
  const eventRetentionDays = Number(process.env.HARNESS_EVENT_RETENTION_DAYS) || 30;
  const auditRetentionDays = Number(process.env.HARNESS_AUDIT_RETENTION_DAYS) || 365;
  const purgeTick = () => {
    HarnessEventService.purgeExpired({
      eventDays: eventRetentionDays,
      auditDays: auditRetentionDays,
    }).catch(err => {
      logger.error('Harness event retention failed:', err.message);
    });
  };
  const eventRetentionInterval = setInterval(purgeTick, 6 * 60 * 60 * 1000);
  eventRetentionInterval.unref();
  purgeTick();

  // Daily retention for fg-54 node enrollment/access/refresh tokens and node
  // auth events.
  const AgentTokenCleanupService = require('./services/AgentTokenCleanupService');
  const agentTokenPurgeTick = () => {
    AgentTokenCleanupService.purgeExpired().catch(err => {
      logger.error('Agent token retention failed:', err.message);
    });
  };
  const agentTokenRetentionInterval = setInterval(agentTokenPurgeTick, 24 * 60 * 60 * 1000);
  agentTokenRetentionInterval.unref();
  // Purge once at startup so a restarted/upgraded API does not wait a day.
  agentTokenPurgeTick();

  // fg-167 (fg-42 D8): bounded per-project artifact retention. Projects must
  // explicitly enable the policy; the worker runs once at startup and on the
  // configured cadence, with interval/batch/cap clamps. A top-level query error
  // fails closed without deleting anything.
  const ArtifactRetentionService = require('./services/ArtifactRetentionService');
  const stopArtifactRetention = ArtifactRetentionService.start();

  // fg-66/fg-74: bound git_webhook_deliveries and expose the retained
  // inventory. Runs once at startup and every configured interval (6h
  // default); GIT_WEBHOOK_DELIVERY_RETENTION_DAYS=0 disables deletion while
  // still refreshing the metrics.
  const GitWebhookDeliveryRetentionService = require('./services/GitWebhookDeliveryRetentionService');
  const stopGitWebhookDeliveryRetention = GitWebhookDeliveryRetentionService.start();

  // fg-169 (fg-39 D18): bounded retention for append-only repo profile audit
  // events. Runs once at startup and on the configured interval; retention
  // days=0 disables deletion.
  const RepoProfileEventService = require('./services/RepoProfileEventService');
  const stopRepoProfileEventRetention = RepoProfileEventService.start();

  // fg-78 (fg-72 D4): drop previous webhook secrets once their grace expires.
  const GitProjectService = require('./services/GitProjectService');
  const stopWebhookSecretCleanup = GitProjectService.startWebhookSecretCleanup();

  // fg-155: opt-in ephemeral multi-project worker pool scheduler/reaper. Off
  // by default (POOL_SCHEDULER_ENABLED=false); fixed-runtime deployments are
  // untouched when disabled.
  const PoolSchedulerService = require('./services/PoolSchedulerService');
  const poolSchedulerInterval = PoolSchedulerService.start();

  // fg-156: bounded periodic autonomy rollout pause evaluation and sample
  // expiry sweep. Both are idempotent and unref'd; no provider calls.
  const AutonomyRolloutService = require('./services/AutonomyRolloutService');
  const AutonomySamplingService = require('./services/AutonomySamplingService');
  const autonomyRolloutInterval = AutonomyRolloutService.startSweep();
  const autonomySampleExpiryInterval = AutonomySamplingService.startExpirySweep();

  gracefulShutdown(server, pool, [
    () => {
      if (reaperInterval) clearInterval(reaperInterval);
    },
    () => {
      if (readinessSweepInterval) clearInterval(readinessSweepInterval);
    },
    () => {
      if (mergeVerifyInterval) clearInterval(mergeVerifyInterval);
    },
    () => {
      if (mergeQueueWorkerInterval) clearInterval(mergeQueueWorkerInterval);
    },
    () => clearInterval(eventRetentionInterval),
    () => clearInterval(agentTokenRetentionInterval),
    () => stopArtifactRetention(),
    () => stopGitWebhookDeliveryRetention(),
    () => stopRepoProfileEventRetention(),
    () => stopWebhookSecretCleanup(),
    () => {
      if (poolSchedulerInterval) clearInterval(poolSchedulerInterval);
      return PoolSchedulerService.stop({ cleanup: true });
    },
    () => {
      if (autonomyRolloutInterval) clearInterval(autonomyRolloutInterval);
    },
    () => {
      if (autonomySampleExpiryInterval) clearInterval(autonomySampleExpiryInterval);
    },
  ]);
}

// Global unhandled exceptions and rejections
process.on('unhandledRejection', (reason, promise) => {
  logger.error('UNHANDLED REJECTION at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (err) => {
  logger.error('UNCAUGHT EXCEPTION:', err);
  process.exit(1);
});

module.exports = app;
