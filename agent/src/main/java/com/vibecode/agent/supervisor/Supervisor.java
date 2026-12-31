package com.vibecode.agent.supervisor;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.DirectoryStream;
import java.nio.file.FileStore;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/**
 * Reconciles declared runtime slots ({@link RuntimeConfig}) against the child
 * JVMs actually running on this host.
 *
 * <p>Each child is identified by a deterministic name ({@code <section>-<i>})
 * and a JSON PID file in a single directory:</p>
 *
 * <pre>{@code
 * {"pid":1234,"name":"workers-1","specHash":"…","startedAt":"2026-11-20T10:00:00Z"}
 * }</pre>
 *
 * <p>{@link #reconcile()} spawns missing children, adopts live children whose
 * spec hash still matches, drains changed or removed children (SIGTERM, a
 * bounded wait, then SIGKILL) and deletes stale PID files. Applying the same
 * declarations twice performs no work. A supervisor crash leaves the children
 * alive because PID files are written before reconcile returns; the next
 * supervisor adopts them on boot.</p>
 *
 * <p>No secret is written to the config, PID files or process argv. Runtime
 * credentials are delivered over the authenticated node channel.</p>
 */
public final class Supervisor implements AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(Supervisor.class);

    /** Default graceful-stop timeout before a child is killed. */
    public static final Duration DEFAULT_STOP_TIMEOUT = Duration.ofSeconds(10);

    /** Default reconcile interval for {@link #start()}. */
    public static final Duration DEFAULT_POLL_INTERVAL = Duration.ofSeconds(2);

    private static final Duration FORCE_KILL_TIMEOUT = Duration.ofSeconds(2);
    private static final ObjectMapper MAPPER = new ObjectMapper()
        .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private static final String DEFAULT_JAR = "/app/agent.jar";
    private static final String MAIN_CLASS = "com.vibecode.agent.AgentApp";

    private final Path pidDir;
    private final int heapMb;
    private final ChildLauncher launcher;
    private volatile Map<String, Long> runtimeIds;
    private volatile String nodeId;
    private volatile java.util.Set<String> suspendedSections = java.util.Set.of();
    private volatile java.util.Set<String> hardSuspendedSections = java.util.Set.of();
    private final Duration stopTimeout;
    private final Duration pollInterval;
    private final Object lock = new Object();
    private final Map<String, TrackedChild> tracked = new LinkedHashMap<>();

    private volatile RuntimeConfig config;
    private volatile boolean closed;
    private volatile java.util.function.BooleanSupplier healthGate = () -> true;
    private volatile StoragePolicy storagePolicy = StoragePolicy.fromEnv(System.getenv());
    private volatile StoragePolicy.Usage storageUsage = new StoragePolicy.Usage(0, 0);
    private volatile StorageUsage lastStorageSample;
    private volatile boolean storageMetricsKnown;
    private volatile java.util.function.Supplier<StorageUsage> storageUsageSampler;
    private final StorageCounters storageCounters = new StorageCounters();
    private volatile long lastStorageCheckMs;
    private volatile Long storageCheckIntervalSecondsOverride;
    private volatile long lastImagePruneMs = System.currentTimeMillis();
    private final java.util.concurrent.atomic.AtomicBoolean imagePruneRunning =
        new java.util.concurrent.atomic.AtomicBoolean();
    private volatile long lastDockerInventoryMs;
    private final java.util.concurrent.atomic.AtomicBoolean dockerInventoryRunning =
        new java.util.concurrent.atomic.AtomicBoolean();
    private volatile boolean dockerInventoryEnabled = dockerInventoryDefault(System.getenv());
    private volatile boolean manualRecovery;
    private volatile boolean imagePruneEnabled = imagePruneDefault(System.getenv());
    private volatile StorageEventSink storageEventSink = (type, payload) ->
        log.info("{} {}", type, payload);
    private volatile Path repoBaseOverride;
    private Thread loopThread;

    /**
     * Create a supervisor and immediately sweep the PID directory.
     *
     * @param pidDir  directory holding {@code <child>.pid} files
     * @param config  declared runtimes
     * @param heapMb  per-child JVM heap limit in MiB
     * @param launcher child launcher (the default launcher starts the agent JAR)
     */
    public Supervisor(Path pidDir, RuntimeConfig config, int heapMb, ChildLauncher launcher) {
        this(pidDir, config, heapMb, launcher, Map.of(),
            DEFAULT_STOP_TIMEOUT, DEFAULT_POLL_INTERVAL);
    }

    /**
     * Create a supervisor with explicit runtime ids, stop timeout and poll
     * interval. Runtime ids are optional and normally resolved from the backend
     * node config.
     */
    public Supervisor(
        Path pidDir,
        RuntimeConfig config,
        int heapMb,
        ChildLauncher launcher,
        Map<String, Long> runtimeIds,
        Duration stopTimeout,
        Duration pollInterval
    ) {
        this.pidDir = Objects.requireNonNull(pidDir, "pidDir").toAbsolutePath().normalize();
        this.config = Objects.requireNonNull(config, "config");
        this.heapMb = heapMb;
        this.launcher = Objects.requireNonNull(launcher, "launcher");
        this.runtimeIds = runtimeIds == null ? Map.of() : Map.copyOf(runtimeIds);
        this.stopTimeout = Objects.requireNonNull(stopTimeout, "stopTimeout");
        this.pollInterval = Objects.requireNonNull(pollInterval, "pollInterval");
        if (heapMb <= 0) {
            throw new IllegalArgumentException("heapMb must be positive");
        }
        if (stopTimeout.isNegative() || stopTimeout.isZero()) {
            throw new IllegalArgumentException("stopTimeout must be positive");
        }
        if (pollInterval.isNegative() || pollInterval.isZero()) {
            throw new IllegalArgumentException("pollInterval must be positive");
        }
        try {
            Files.createDirectories(this.pidDir);
        } catch (IOException e) {
            throw new IllegalStateException("Cannot create supervisor PID directory " + this.pidDir, e);
        }
        synchronized (lock) {
            sweep(this.config.expandedSlots());
        }
    }

    /** Reconcile against the current declarations. */
    public void reconcile() {
        reconcile(config);
    }

    /**
     * Reconcile against a new declaration set. The new set becomes the current
     * configuration, so a later {@link #reconcile()} uses it.
     */
    public void reconcile(RuntimeConfig desired) {
        Objects.requireNonNull(desired, "desired");
        synchronized (lock) {
            ensureOpen();
            this.config = desired;
            // fg-56: direct callers (SIGHUP reload, manual reconcile) also
            // honor the health gate, not only runLoop().
            if (!healthGate.getAsBoolean()) {
                log.debug("Backend is unhealthy; reconcile paused");
                return;
            }
            List<RuntimeConfig.RuntimeSlot> slots = activeSlots(desired);
            Map<String, RuntimeConfig.RuntimeSlot> desiredByName = byName(slots);

            refreshIdleSlots();
            // Sample and apply storage pressure before the first spawn so a
            // full host does not spawn a child before it is measured.
            storageTick();
            sweep(slots);

            for (TrackedChild child : new ArrayList<>(tracked.values())) {
                RuntimeConfig.RuntimeSlot want = desiredByName.get(child.name);
                boolean stillWanted = want != null
                    && want.specHash().equals(child.specHash)
                    && child.process.isAlive();
                if (!stillWanted) {
                    log.info("Draining runtime child {} (pid {})", child.name, child.process.pid());
                    stopTracked(child);
                }
            }

            for (RuntimeConfig.RuntimeSlot slot : slots) {
                TrackedChild existing = tracked.get(slot.name());
                if (existing != null && existing.process.isAlive()
                        && existing.specHash.equals(slot.specHash())) {
                    continue;
                }
                if (existing != null) {
                    stopTracked(existing);
                }
                if (!storageAllowsSpawn()) {
                    log.warn("Storage pressure: not spawning runtime child {}", slot.name());
                    continue;
                }
                spawn(slot);
            }
        }
    }

    private boolean storageAllowsSpawn() {
        if (manualRecovery) return false;
        // fg-180: before the first complete host sample, unknown pressure fails
        // closed instead of assuming a free disk. Disabled sampling (interval
        // <= 0) has no sample by design and must not permanently block spawns.
        if (!storageMetricsKnown && storageCheckIntervalMs() > 0) return false;
        StoragePolicy.Usage usage = storageUsage;
        if (usage == null) return true;
        double worst = Math.max(usage.usedPct(), usage.inodePct());
        return worst < storagePolicy.stopPct();
    }

    private long storageCheckIntervalMs() {
        Long override = storageCheckIntervalSecondsOverride;
        long seconds = override != null
            ? override
            : longEnv("AGENT_STORAGE_CHECK_SECONDS", 60);
        return seconds * 1000L;
    }

    /** fg-180 test seam: override the host storage sampling interval. */
    void setStorageCheckIntervalSeconds(long seconds) {
        this.storageCheckIntervalSecondsOverride = Math.max(0L, seconds);
    }

    private void storageTick() {
        long now = System.currentTimeMillis();
        long interval = storageCheckIntervalMs();
        if (interval <= 0 || now - lastStorageCheckMs < interval) {
            return;
        }
        lastStorageCheckMs = now;
        try {
            Path repoBase = repoBase();
            StorageUsage sample = sampleStorageUsage(repoBase);
            lastStorageSample = sample;
            if (sample.available()) {
                storageMetricsKnown = true;
            }
            // fg-180: a failed probe must never clear known pressure. Retain the
            // previous value for each unavailable metric and report degraded
            // observability through a bounded warning event.
            StoragePolicy.Usage previous = storageUsage;
            double diskPct = sample.diskAvailable() ? sample.diskPct() : previous.usedPct();
            double inodePct = sample.inodeAvailable() ? sample.inodePct() : previous.inodePct();
            StoragePolicy.Usage usage = new StoragePolicy.Usage(diskPct, inodePct);
            setStorageUsage(usage);
            if (!sample.available()) {
                log.warn("storage.sample_failed source=host_df diskAvailable={} inodeAvailable={} warning={}",
                    sample.diskAvailable(), sample.inodeAvailable(), sample.warning());
                java.util.Map<String, Object> failed = new LinkedHashMap<>();
                failed.put("source", "host_df");
                failed.put("diskAvailable", sample.diskAvailable());
                failed.put("inodeAvailable", sample.inodeAvailable());
                if (sample.warning() != null && !sample.warning().isBlank()) {
                    failed.put("warning", sample.warning());
                }
                emitStorage("storage.sample_failed", failed);
            }
            StoragePolicy.StorageAction action = storagePolicy.evaluate(usage,
                new StoragePolicy.RuntimeState(
                    "worker", 0, false, false, false, false, Instant.now(), Instant.now()));
            manualRecovery = action == StoragePolicy.StorageAction.MANUAL_RECOVERY;
            if (action != StoragePolicy.StorageAction.OK) {
                log.warn("storage.watermark action={} diskPct={} inodePct={}",
                    action,
                    String.format(java.util.Locale.ROOT, "%.1f", diskPct),
                    String.format(java.util.Locale.ROOT, "%.1f", inodePct));
                java.util.Map<String, Object> watermark = new LinkedHashMap<>();
                watermark.put("level", action.name());
                watermark.put("diskPct", diskPct);
                watermark.put("inodePct", inodePct);
                watermark.put("diskAvailable", sample.diskAvailable());
                watermark.put("inodeAvailable", sample.inodeAvailable());
                if (sample.diskAvailable() && sample.freeBytes() >= 0) {
                    watermark.put("freeBytes", sample.freeBytes());
                }
                if (sample.inodeAvailable() && sample.freeInodes() >= 0) {
                    watermark.put("freeInodes", sample.freeInodes());
                }
                if (sample.warning() != null && !sample.warning().isBlank()) {
                    watermark.put("warning", sample.warning());
                }
                emitStorage("storage.watermark", watermark);
            }
            if (action == StoragePolicy.StorageAction.MANUAL_RECOVERY) {
                log.error("Storage is at manual-recovery pressure; new spawns are blocked");
            }
            applyStorageAction(action);
            // fg-58: the sweep is periodic, independent of the watermark level.
            sweepStorage();
            maybePruneImages();
            maybeInventoryDocker();
        } catch (RuntimeException e) {
            log.debug("Storage watermark sample skipped: {}", e.getMessage());
        }
    }

    private StorageUsage sampleStorageUsage(Path repoBase) {
        try {
            java.util.function.Supplier<StorageUsage> sampler = storageUsageSampler;
            StorageUsage sample = sampler == null
                ? StorageUsage.sample(repoBase)
                : sampler.get();
            return sample == null ? StorageUsage.unavailable("metrics unavailable") : sample;
        } catch (RuntimeException e) {
            return StorageUsage.unavailable("metrics unavailable");
        }
    }

    /** fg-180 test seam: inject the bounded host sampler. */
    void setStorageUsageSampler(java.util.function.Supplier<StorageUsage> sampler) {
        this.storageUsageSampler = sampler;
    }

    /** fg-58: perform the 85/90/95 actions, not just report them. */
    void applyStorageAction(StoragePolicy.StorageAction action) {
        if (action == null) return;
        manualRecovery = action == StoragePolicy.StorageAction.MANUAL_RECOVERY;
        switch (action) {
            case CLEAN_IDLE -> stopIdleRuntimes(Integer.MAX_VALUE, "watermark_clean");
            case RECYCLE_OLDEST -> stopIdleRuntimes(1, "watermark_recycle");
            default -> {
                // WARN/STOP_SPAWN/MANUAL_RECOVERY are enforced elsewhere.
            }
        }
    }

    /** Stop and remove idle runtime roots, oldest first, up to limit. */
    private void stopIdleRuntimes(int limit, String reason) {
        StoragePolicy policy = storagePolicy;
        Duration markerTtl = Duration.ofHours(Math.max(1, policy.workspaceTtlHours()));
        Instant now = Instant.now();
        java.util.List<TrackedChild> idle = new ArrayList<>();
        for (TrackedChild child : new ArrayList<>(tracked.values())) {
            Path root = runtimeRoot(child);
            if (StorageSweeper.hasActiveMarker(root, markerTtl)) continue;
            idle.add(child);
        }
        idle.sort((a, b) -> childStartOrEpoch(a).compareTo(childStartOrEpoch(b)));
        int stopped = 0;
        for (TrackedChild child : idle) {
            if (stopped >= limit) break;
            Path root = runtimeRoot(child);
            storageCounters.incrementRefresh();
            emitStorage("storage.refresh", Map.of(
                "runtime", child.name,
                "reason", reason));
            log.info("storage.refresh runtime={} reason={}", child.name, reason);
            stopTracked(child);
            stopped++;
            if (root != null) {
                try {
                    StorageSweeper.deleteTree(root);
                } catch (IOException e) {
                    log.warn("storage.refresh_failed runtime={} error={}",
                        child.name, e.getMessage());
                    storageCounters.incrementRefreshFailed();
                    emitStorage("storage.refresh_failed", Map.of(
                        "runtime", child.name, "error", e.getMessage()));
                }
            }
        }
    }

    private static Instant childStartOrEpoch(TrackedChild child) {
        Instant started = childStart(child);
        return started == null ? Instant.EPOCH : started;
    }

    private void refreshIdleSlots() {
        StoragePolicy policy = storagePolicy;
        if (policy == null || policy.idleRefreshMs() <= 0) return;
        Duration markerTtl = Duration.ofHours(Math.max(1, policy.workspaceTtlHours()));
        Instant now = Instant.now();
        for (TrackedChild child : new ArrayList<>(tracked.values())) {
            Path root = runtimeRoot(child);
            boolean active = StorageSweeper.hasActiveMarker(root, markerTtl);
            Instant rootMtime = null;
            if (root != null && Files.isDirectory(root)) {
                try {
                    rootMtime = Files.getLastModifiedTime(root).toInstant();
                } catch (IOException ignored) {
                    // Treat an unreadable root as not idle-expired.
                }
            }
            Instant started = childStart(child);
            if (!StoragePolicy.refreshDue(active, started, rootMtime, now,
                    policy.idleRefreshMs(), policy.maxLifetimeHours())) {
                continue;
            }
            boolean lifetime = started != null
                && Duration.between(started, now).toHours() >= policy.maxLifetimeHours();
            log.info("storage.refresh runtime={} reason={}",
                child.name, lifetime ? "max_lifetime" : "idle");
            storageCounters.incrementRefresh();
            emitStorage("storage.refresh", Map.of(
                "runtime", child.name,
                "reason", lifetime ? "max_lifetime" : "idle"));
            stopTracked(child);
            if (root == null) continue;
            try {
                StorageSweeper.deleteTree(root);
            } catch (IOException e) {
                log.warn("storage.refresh_failed runtime={} error={}",
                    child.name, e.getMessage());
                storageCounters.incrementRefreshFailed();
                emitStorage("storage.refresh_failed", Map.of(
                    "runtime", child.name, "error", e.getMessage()));
            }
        }
    }

    int sweepStorage() {
        Path base = repoBase();
        Path runtimeBase = base.resolve("runtimes");
        Path orphans = base.resolve("orphans");
        Duration ttl = Duration.ofHours(Math.max(1, storagePolicy.workspaceTtlHours()));
        Duration orphanTtl = Duration.ofHours(Math.max(1, storagePolicy.orphanTtlHours()));
        Set<String> active = new java.util.HashSet<>();
        for (TrackedChild child : tracked.values()) {
            Long id = resolveRuntimeId(child.slot);
            active.add(id == null ? child.name : String.valueOf(id));
        }
        int removed = StorageSweeper.sweepRuntimeRoots(
            runtimeBase, orphans, ttl, ttl, active);
        removed += StorageSweeper.sweepLegacy(base,
            Paths.get(System.getenv().getOrDefault("AGENT_TMPDIR",
                System.getProperty("java.io.tmpdir"))), ttl);
        removed += StorageSweeper.sweepOrphans(orphans, orphanTtl);
        if (removed > 0) {
            storageCounters.addOrphanRemoved(removed);
            log.info("storage.orphan removed={} action=sweep", removed);
            emitStorage("storage.orphan", Map.of("removed", removed, "action", "sweep"));
        }
        return removed;
    }

    /** fg-180 (fg-59 D1): read-only Docker image/container/log inventory. */
    private void maybeInventoryDocker() {
        if (!dockerInventoryEnabled) return;
        long now = System.currentTimeMillis();
        long interval = longEnv("AGENT_DOCKER_INVENTORY_INTERVAL_SECONDS", 300) * 1000L;
        if (interval <= 0 || now - lastDockerInventoryMs < interval) {
            return;
        }
        if (!dockerInventoryRunning.compareAndSet(false, true)) {
            return;
        }
        lastDockerInventoryMs = now;
        Thread worker = new Thread(() -> {
            try {
                collectDockerInventory(() -> DockerStorageInventory.collect(System.getenv()));
            } finally {
                dockerInventoryRunning.set(false);
            }
        }, "storage-docker-inventory");
        worker.setDaemon(true);
        worker.start();
    }

    /** fg-180 test seam: collect and emit one bounded Docker inventory snapshot. */
    void collectDockerInventory(
        java.util.function.Supplier<DockerStorageInventory.Snapshot> collector
    ) {
        DockerStorageInventory.Snapshot snapshot;
        try {
            snapshot = collector == null ? null : collector.get();
        } catch (RuntimeException e) {
            snapshot = null;
        }
        if (snapshot == null) {
            snapshot = DockerStorageInventory.Snapshot.unavailable("docker inventory unavailable");
        }
        Map<String, Object> payload = snapshot.toPayload();
        if (snapshot.dockerAvailable()) {
            log.info("storage.inventory images={} imageBytes={} containers={} containerBytes={} logBytes={} logsAvailable={} truncated={}",
                snapshot.imageCount(), snapshot.imageBytes(),
                snapshot.containerCount(), snapshot.containerBytes(),
                snapshot.logBytes(), snapshot.logsAvailable(), snapshot.truncated());
        } else {
            log.warn("storage.inventory unavailable: {}", snapshot.warning());
        }
        emitStorage("storage.inventory", payload);
    }

    private void maybePruneImages() {
        if (!imagePruneEnabled) return;
        long now = System.currentTimeMillis();
        if (now - lastImagePruneMs < Duration.ofDays(7).toMillis()) {
            return;
        }
        if (!imagePruneRunning.compareAndSet(false, true)) {
            return;
        }
        lastImagePruneMs = now;
        Thread worker = new Thread(() -> {
            try {
                pruneDanglingImages();
            } finally {
                imagePruneRunning.set(false);
            }
        }, "storage-image-prune");
        worker.setDaemon(true);
        worker.start();
    }

    private void pruneDanglingImages() {
        long timeoutSeconds = longEnv("AGENT_IMAGE_PRUNE_TIMEOUT_SECONDS", 30);
        try {
            ProcessBuilder builder = new ProcessBuilder("docker", "image", "prune", "-f");
            builder.redirectErrorStream(true);
            Process process = builder.start();
            // Drain the pipe while waiting: waiting first can deadlock when
            // prune writes more than the pipe buffer.
            java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
            Thread drainer = new Thread(() -> {
                try (var in = process.getInputStream()) {
                    in.transferTo(buffer);
                } catch (IOException ignored) {
                    // The process was killed on timeout; no output remains.
                }
            }, "storage-image-prune-output");
            drainer.setDaemon(true);
            drainer.start();
            boolean finished = process.waitFor(Math.max(1, timeoutSeconds), TimeUnit.SECONDS);
            if (!finished) {
                process.destroyForcibly();
                process.waitFor(2, TimeUnit.SECONDS);
                drainer.join(2000);
                log.warn("storage.image_prune timed out after {}s", timeoutSeconds);
                emitStorage("storage.image_prune", Map.of(
                    "removed", 0, "error", "timeout"));
                return;
            }
            drainer.join(2000);
            String output = buffer.toString(java.nio.charset.StandardCharsets.UTF_8);
            if (process.exitValue() == 0) {
                emitStorage("storage.image_prune", Map.of(
                    "removed", output.contains("Deleted Images") || output.contains("deleted") ? 1 : 0,
                    "reclaimed", output.strip()));
            } else {
                emitStorage("storage.image_prune", Map.of(
                    "removed", 0, "error", "exit " + process.exitValue()));
            }
        } catch (IOException | InterruptedException e) {
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            log.debug("Dangling image prune skipped: {}", e.getMessage());
        }
    }

    private Path repoBase() {
        Path override = repoBaseOverride;
        if (override != null) {
            return override;
        }
        return Paths.get(System.getenv().getOrDefault("REPO_CLONE_DIR", "/repos"));
    }

    private Path runtimeRoot(TrackedChild child) {
        Long id = resolveRuntimeId(child.slot);
        String key = id == null ? child.name : String.valueOf(id);
        return repoBase().resolve("runtimes").resolve(key);
    }

    private static Instant childStart(TrackedChild child) {
        try {
            return Instant.parse(child.startedAt);
        } catch (RuntimeException e) {
            return null;
        }
    }

    /**
     * fg-56 slice B: pause spawn/drain reconciliation while the backend is
     * unhealthy. The supplier is checked on every tick; a healthy child keeps
     * running, a dead child is not respawned until health returns.
     */
    public void setHealthGate(java.util.function.BooleanSupplier gate) {
        this.healthGate = gate == null ? () -> true : gate;
    }

    /** Reconcile in a loop until {@link #close()} or thread interruption. */
    public void runLoop() {
        while (!closed) {
            try {
                if (healthGate.getAsBoolean()) {
                    reconcile();
                }
            } catch (RuntimeException e) {
                log.warn("Supervisor reconcile failed: {}", e.getMessage());
            }
            try {
                Thread.sleep(pollInterval.toMillis());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    /** Start the periodic reconcile loop in a daemon thread. */
    public void start() {
        synchronized (lock) {
            ensureOpen();
            if (loopThread != null && loopThread.isAlive()) {
                return;
            }
            loopThread = new Thread(this::runLoop, "supervisor-reconcile");
            loopThread.setDaemon(true);
            loopThread.start();
        }
    }

    /** Snapshot of currently tracked children, including their live state. */
    public List<ChildState> snapshot() {
        synchronized (lock) {
            List<ChildState> states = new ArrayList<>(tracked.size());
            for (TrackedChild child : tracked.values()) {
                states.add(new ChildState(
                    child.name,
                    child.process.pid(),
                    child.specHash,
                    child.slot.role().wireName(),
                    child.slot.modelRef(),
                    child.slot.effort() == null ? null : child.slot.effort().wireName(),
                    child.slot.project(),
                    child.process.isAlive()));
            }
            return List.copyOf(states);
        }
    }

    /** Alias for {@link #snapshot()} used by tests and health endpoints. */
    public List<ChildState> trackedChildren() {
        return snapshot();
    }

    /**
     * Suspend or resume whole sections after an admin drain/stop. Suspended
     * sections are stopped and not spawned until the server reports them
     * running/pending again.
     */
    public void updateSuspendedSections(java.util.Set<String> sections) {
        synchronized (lock) {
            this.suspendedSections = sections == null ? java.util.Set.of() : java.util.Set.copyOf(sections);
        }
    }

    /**
     * Sections that are skipped on re-declaration (admin stop/drain or a
     * removed runtime row), as opposed to soft grant-denied sections.
     */
    public void updateHardSuspendedSections(java.util.Set<String> sections) {
        synchronized (lock) {
            this.hardSuspendedSections = sections == null
                ? java.util.Set.of() : java.util.Set.copyOf(sections);
        }
    }

    /** Snapshot of the sections skipped on re-declaration. */
    public java.util.Set<String> hardSuspendedSectionsSnapshot() {
        return hardSuspendedSections;
    }

    private List<RuntimeConfig.RuntimeSlot> activeSlots(RuntimeConfig desired) {
        java.util.Set<String> suspended = new java.util.LinkedHashSet<>(suspendedSections);
        suspended.addAll(sectionsWithStopMarkers());
        if (suspended.isEmpty()) {
            return desired.expandedSlots();
        }
        return desired.expandedSlots().stream()
            .filter(slot -> !suspended.contains(slot.runtimeName()))
            .toList();
    }

    /** A child writes this marker when its runtime is permanently denied. */
    public void clearStopMarker(String sectionName) {
        try {
            Files.deleteIfExists(stopMarkerPath(sectionName));
        } catch (IOException e) {
            log.debug("Could not clear stop marker for {}: {}", sectionName, e.getMessage());
        }
    }

    private Path stopMarkerPath(String sectionName) {
        return pidDir.resolve(sectionName + ".stop");
    }

    private java.util.Set<String> sectionsWithStopMarkers() {
        java.util.Set<String> sections = new java.util.LinkedHashSet<>();
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(pidDir, "*.stop")) {
            for (Path file : stream) {
                String name = file.getFileName().toString();
                sections.add(name.substring(0, name.length() - ".stop".length()));
            }
        } catch (IOException e) {
            log.debug("Could not list supervisor stop markers: {}", e.getMessage());
        }
        return sections;
    }

    /** Snapshot of the currently suspended sections. */
    public java.util.Set<String> suspendedSectionsSnapshot() {
        return suspendedSections;
    }

    /** Snapshot of section-name → runtime-id mappings. */
    public Map<String, Long> runtimeIdsSnapshot() {
        return runtimeIds;
    }

    /** Replace the section/runtime id map after a successful re-declaration. */
    public void updateRuntimeIds(Map<String, Long> ids) {
        synchronized (lock) {
            this.runtimeIds = ids == null ? Map.of() : Map.copyOf(ids);
        }
    }

    /** Stop every managed child and end the periodic loop. Idempotent. */
    @Override
    public void close() {
        Thread loop;
        synchronized (lock) {
            if (closed) {
                return;
            }
            closed = true;
            loop = loopThread;
            for (TrackedChild child : new ArrayList<>(tracked.values())) {
                stopTracked(child);
            }
        }
        if (loop != null && loop != Thread.currentThread()) {
            loop.interrupt();
        }
    }

    // ---------------------------------------------------------------------
    // Sweep / reconcile internals
    // ---------------------------------------------------------------------

    private void sweep(List<RuntimeConfig.RuntimeSlot> slots) {
        Map<String, RuntimeConfig.RuntimeSlot> desired = byName(slots);
        for (Path pidFile : listPidFiles()) {
            String stem = pidFile.getFileName().toString();
            stem = stem.substring(0, stem.length() - ".pid".length());
            PidRecord record = readPidRecord(pidFile);
            if (record == null || !stem.equals(record.name())) {
                log.warn("Ignoring malformed supervisor PID file {}", pidFile.getFileName());
                deleteQuietly(pidFile);
                continue;
            }

            TrackedChild existing = tracked.get(record.name());
            if (existing != null) {
                if (existing.process.isAlive()) {
                    continue;
                }
                tracked.remove(record.name());
            }

            Optional<ProcessHandle> handle = ProcessHandle.of(record.pid());
            if (handle.isEmpty() || !handle.get().isAlive()) {
                log.debug("Removing stale PID file for {} (pid {})", record.name(), record.pid());
                deleteQuietly(pidFile);
                continue;
            }

            RuntimeConfig.RuntimeSlot want = desired.get(record.name());
            if (want != null && want.specHash().equals(record.specHash())) {
                if (pidReused(record, handle.get())) {
                    log.warn("PID file {} refers to a process started at a different time; "
                        + "leaving it untouched", pidFile.getFileName());
                    deleteQuietly(pidFile);
                    continue;
                }
                adopt(record, want, handle.get());
            } else {
                log.info("Stopping unmanaged runtime child {} (pid {})", record.name(), record.pid());
                terminate(new HandleProcess(handle.get()), record.name());
                deleteQuietly(pidFile);
            }
        }
    }

    private void adopt(PidRecord record, RuntimeConfig.RuntimeSlot slot, ProcessHandle handle) {
        tracked.put(record.name(), new TrackedChild(
            record.name(), slot, new HandleProcess(handle), slot.specHash(), record.startedAt()));
        log.info("Adopted runtime child {} (pid {})", record.name(), record.pid());
    }

    private void spawn(RuntimeConfig.RuntimeSlot slot) {
        Long runtimeId = resolveRuntimeId(slot);
        SpawnSpec spec = new SpawnSpec(
            slot.name(),
            slot.role(),
            slot.modelRef(),
            slot.effort(),
            slot.project(),
            runtimeId,
            heapMb,
            buildEnvironment(slot, runtimeId));
        Process process;
        try {
            process = launcher.launch(spec);
        } catch (IOException e) {
            throw new IllegalStateException("Failed to launch runtime child " + slot.name(), e);
        }
        if (process == null) {
            throw new IllegalStateException("Child launcher returned null for " + slot.name());
        }
        PidRecord record = new PidRecord(
            process.pid(), slot.name(), slot.specHash(), processStart(process).toString());
        try {
            writePidFile(record);
        } catch (IOException e) {
            process.destroyForcibly();
            throw new IllegalStateException("Failed to write PID file for " + slot.name(), e);
        }
        tracked.put(slot.name(), new TrackedChild(
            slot.name(), slot, new ProcessAdapter(process), slot.specHash(), record.startedAt()));
        java.util.Map<String, Object> workspace = new LinkedHashMap<>();
        workspace.put("runtimeId", runtimeId);
        workspace.put("runtimeName", slot.name());
        workspace.put("path", buildEnvironment(slot, runtimeId).get("REPO_CLONE_DIR"));
        emitStorage("storage.workspace", workspace);
        log.info("Started runtime child {} (pid {}, role {})",
            slot.name(), process.pid(), slot.role().wireName());
    }

    /** fg-44: install the storage policy used by the supervisor tick. */
    public void setStoragePolicy(StoragePolicy policy) {
        this.storagePolicy = policy == null ? StoragePolicy.fromEnv(System.getenv()) : policy;
    }

    /** fg-44: update the latest disk/inode sample. */
    public void setStorageUsage(StoragePolicy.Usage usage) {
        this.storageUsage = usage == null ? new StoragePolicy.Usage(0, 0) : usage;
    }

    /** fg-44: the current storage decision for a runtime state. */
    public StoragePolicy.StorageAction storageAction(StoragePolicy.RuntimeState state) {
        return storagePolicy.evaluate(storageUsage, state);
    }

    /** fg-58: test seam for the runtime base used by refresh/sweep. */
    void setRepoBase(Path base) {
        this.repoBaseOverride = base;
    }

    private Map<String, String> buildEnvironment(RuntimeConfig.RuntimeSlot slot, Long runtimeId) {
        return buildEnvironment(slot, runtimeId, System.getenv(), this.nodeId);
    }

    Map<String, String> buildEnvironment(RuntimeConfig.RuntimeSlot slot, Long runtimeId,
                                         Map<String, String> hostEnv, String resolvedNodeId) {
        Map<String, String> source = hostEnv == null ? Map.of() : hostEnv;
        Map<String, String> env = new LinkedHashMap<>();
        putIfPresent(env, "BACKEND_URL", source.get("BACKEND_URL"));
        putIfPresent(env, "AGENT_NODE_ID",
            resolvedNodeId != null ? resolvedNodeId : source.get("AGENT_NODE_ID"));
        env.put("AGENT_RUNTIME_NAME", slot.runtimeName());
        env.put("AGENT_ROLE", slot.role().wireName());
        env.put("AGENT_LLM_MODEL", slot.modelRef());
        if (slot.effort() != null) {
            env.put("AGENT_EFFORT", slot.effort().wireName());
        }
        if (slot.project() != null) {
            env.put("AGENT_PROJECT_ID", slot.project());
        }
        if (runtimeId != null) {
            env.put("AGENT_RUNTIME_ID", String.valueOf(runtimeId));
            // Pass only the 0600 credential file path (never the token) to the
            // child; this is what makes its runtime calls authenticatable as
            // that exact runtime (fg-177). When runtime credentials are active
            // the node credential file env is intentionally omitted: the child
            // must not load or reuse the supervisor's shared node credential.
            boolean runtimeCredentialsEnabled = RuntimeCredentialManager.enabled(source);
            java.nio.file.Path credentialFile =
                RuntimeCredentialManager.existingCredentialFile(
                    RuntimeCredentialManager.directory(source), runtimeId,
                    runtimeCredentialsEnabled);
            if (credentialFile != null) {
                env.put("AGENT_RUNTIME_CREDENTIAL_FILE", credentialFile.toString());
            } else {
                // Legacy fallback or explicit rollback (disabled kill switch):
                // the child uses the node credential + runtime header.
                putIfPresent(env, "AGENT_CREDENTIALS_FILE", source.get("AGENT_CREDENTIALS_FILE"));
            }
        } else {
            putIfPresent(env, "AGENT_CREDENTIALS_FILE", source.get("AGENT_CREDENTIALS_FILE"));
        }
        env.put("AGENT_RUNTIME_CONCURRENCY", String.valueOf(concurrencyFor(slot.runtimeName())));
        env.put("AGENT_RUNTIME_STOP_FILE", stopMarkerPath(slot.runtimeName()).toString());
        String baseRoot = repoBase().toString();
        String runtimeKey = runtimeId == null ? slot.name() : String.valueOf(runtimeId);
        env.put("REPO_CLONE_DIR", baseRoot.replaceAll("/+$", "") + "/runtimes/" + runtimeKey);
        putIfPresent(env, "AGENT_DISK_BUDGET_GB", source.get("AGENT_DISK_BUDGET_GB"));
        putIfPresent(env, "HARNESS_WORKSPACE_RETENTION_HOURS",
            source.get("HARNESS_WORKSPACE_RETENTION_HOURS"));
        return env;
    }

    /** Node id (non-secret) passed to children for provider-config paths. */
    public void setNodeId(String nodeId) {
        this.nodeId = nodeId == null || nodeId.isBlank() ? null : nodeId;
    }

    private int concurrencyFor(String runtimeName) {
        RuntimeConfig current = config;
        if (current == null) return 1;
        for (RuntimeConfig.DeclaredRuntime runtime : current.runtimes()) {
            if (runtime.name().equals(runtimeName)) return runtime.count();
        }
        return 1;
    }

    private Long resolveRuntimeId(RuntimeConfig.RuntimeSlot slot) {
        Long id = runtimeIds.get(slot.name());
        return id != null ? id : runtimeIds.get(slot.runtimeName());
    }

    /**
     * Prefer the child's real start instant so a restarted supervisor can tell
     * its child from a recycled PID. Fake processes in tests may not expose a
     * handle; the wall clock is a safe fallback there.
     */
    private static Instant processStart(Process process) {
        try {
            return process.toHandle().info().startInstant().orElseGet(Instant::now);
        } catch (RuntimeException e) {
            return Instant.now();
        }
    }

    private void stopTracked(TrackedChild child) {
        long pid = child.process.pid();
        terminate(child.process, child.name);
        deletePidFileIfOwned(pidPath(child.name), pid);
        tracked.remove(child.name);
    }

    private void terminate(ManagedProcess process, String name) {
        if (!process.isAlive()) {
            return;
        }
        try {
            process.destroy();
        } catch (RuntimeException e) {
            log.debug("Could not send SIGTERM to {}: {}", name, e.getMessage());
        }
        if (process.awaitExit(stopTimeout)) {
            return;
        }
        log.warn("Runtime child {} did not stop within {}s; killing", name, stopTimeout.toSeconds());
        try {
            process.destroyForcibly();
        } catch (RuntimeException e) {
            log.debug("Could not send SIGKILL to {}: {}", name, e.getMessage());
        }
        if (!process.awaitExit(FORCE_KILL_TIMEOUT)) {
            log.warn("Runtime child {} is still alive after SIGKILL", name);
        }
    }

    private boolean pidReused(PidRecord record, ProcessHandle handle) {
        if (record.startedAt() == null || record.startedAt().isBlank()) {
            return false;
        }
        try {
            Instant recorded = Instant.parse(record.startedAt());
            Optional<Instant> actual = handle.info().startInstant();
            return actual.isPresent()
                && Math.abs(Duration.between(recorded, actual.get()).toSeconds()) > 5;
        } catch (RuntimeException e) {
            // An unparseable timestamp is not a reason to kill an unrelated process.
            return false;
        }
    }

    private Map<String, RuntimeConfig.RuntimeSlot> byName(List<RuntimeConfig.RuntimeSlot> slots) {
        Map<String, RuntimeConfig.RuntimeSlot> map = new LinkedHashMap<>();
        for (RuntimeConfig.RuntimeSlot slot : slots) {
            map.put(slot.name(), slot);
        }
        return map;
    }

    // ---------------------------------------------------------------------
    // PID files
    // ---------------------------------------------------------------------

    private Path pidPath(String childName) {
        return pidDir.resolve(childName + ".pid");
    }

    private List<Path> listPidFiles() {
        List<Path> files = new ArrayList<>();
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(pidDir, "*.pid")) {
            for (Path file : stream) {
                if (Files.isRegularFile(file)) {
                    files.add(file);
                }
            }
        } catch (IOException e) {
            throw new IllegalStateException("Cannot list supervisor PID directory " + pidDir, e);
        }
        files.sort(Comparator.comparing(path -> path.getFileName().toString()));
        return files;
    }

    private void writePidFile(PidRecord record) throws IOException {
        Path target = pidPath(record.name());
        byte[] bytes = MAPPER.writeValueAsBytes(record);
        Path temp = Files.createTempFile(pidDir, target.getFileName().toString() + ".", ".tmp");
        try {
            Files.write(temp, bytes, StandardOpenOption.TRUNCATE_EXISTING);
            try {
                Files.move(temp, target,
                    StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException e) {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
            }
        } finally {
            Files.deleteIfExists(temp);
        }
    }

    private PidRecord readPidRecord(Path file) {
        try {
            PidRecord record = MAPPER.readValue(Files.readAllBytes(file), PidRecord.class);
            if (record == null || record.pid() <= 0
                    || record.name() == null || record.name().isBlank()
                    || record.specHash() == null || record.specHash().isBlank()) {
                return null;
            }
            return record;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    private void deletePidFileIfOwned(Path file, long expectedPid) {
        PidRecord record = readPidRecord(file);
        if (record != null && record.pid() != expectedPid) {
            return;
        }
        deleteQuietly(file);
    }

    private void deleteQuietly(Path file) {
        try {
            Files.deleteIfExists(file);
        } catch (IOException e) {
            log.warn("Could not delete supervisor PID file {}: {}", file.getFileName(), e.getMessage());
        }
    }

    private void ensureOpen() {
        if (closed) {
            throw new IllegalStateException("Supervisor is closed");
        }
    }

    private static void putIfPresent(Map<String, String> env, String key, String value) {
        if (value != null && !value.isBlank()) {
            env.put(key, value);
        }
    }

    // ---------------------------------------------------------------------
    // Default launcher
    // ---------------------------------------------------------------------

    /**
     * Build a launcher that starts the agent JAR ({@code AGENT_JAR}, default
     * {@code /app/agent.jar}) on the current JVM, or falls back to the current
     * classpath when the JAR is not present. Arguments contain no secrets.
     */
    public static ChildLauncher defaultLauncher() {
        return spec -> {
            ProcessBuilder builder = new ProcessBuilder(buildCommand(spec.heapMb()));
            builder.environment().clear();
            builder.environment().putAll(childEnvironment(System.getenv(), spec.environment()));
            builder.inheritIO();
            return builder.start();
        };
    }

    /**
     * Build the child environment from the supervisor's environment plus the
     * runtime overrides. The supervisor control-plane variables must not be
     * inherited: a child that sees {@code SUPERVISOR_CONFIG} would run
     * {@code SupervisorMain} again instead of the ticket worker, and the
     * one-time enrollment token must not reach a child process.
     */
    static Map<String, String> childEnvironment(
        Map<String, String> inherited,
        Map<String, String> overrides
    ) {
        Map<String, String> env = new LinkedHashMap<>(inherited);
        // Never leak supervisor credential-file paths through inherited env.
        // Legacy fallback/rollback adds AGENT_CREDENTIALS_FILE explicitly in
        // overrides; runtime-credential children only get the runtime file.
        env.remove("AGENT_CREDENTIALS_FILE");
        env.remove("AGENT_RUNTIME_CREDENTIAL_FILE");
        if (overrides != null) {
            env.putAll(overrides);
        }
        env.remove("SUPERVISOR_CONFIG");
        env.remove("ENROLLMENT_TOKEN");
        return env;
    }

    /** Build the child argv. Package-private so tests can assert no secrets leak. */
    static List<String> buildCommand(int heapMb) {
        List<String> command = new ArrayList<>();
        command.add(javaBinary());
        command.add("-Xmx" + heapMb + "m");
        Path jar = Path.of(System.getenv().getOrDefault("AGENT_JAR", DEFAULT_JAR));
        if (Files.isRegularFile(jar)) {
            command.add("-jar");
            command.add(jar.toString());
        } else {
            command.add("-cp");
            command.add(System.getProperty("java.class.path", "."));
            command.add(MAIN_CLASS);
        }
        return command;
    }

    private static long longEnv(String name, long fallback) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) return fallback;
        try {
            long parsed = Long.parseLong(value.trim());
            return parsed >= 0 ? parsed : fallback;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static String javaBinary() {
        String home = System.getProperty("java.home");
        if (home != null) {
            Path executable = Path.of(home, "bin", "java");
            if (Files.isExecutable(executable)) {
                return executable.toString();
            }
        }
        return "java";
    }

    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------

    /**
     * fg-59: image pruning is on by default only when the sandbox uses Docker.
     * An explicit AGENT_IMAGE_PRUNE_ENABLED value always wins.
     */
    static boolean imagePruneDefault(Map<String, String> env) {
        Map<String, String> source = env == null ? Map.of() : env;
        String explicit = source.get("AGENT_IMAGE_PRUNE_ENABLED");
        if (explicit != null && !explicit.isBlank()) {
            return explicitBoolean(explicit);
        }
        return "docker".equalsIgnoreCase(source.getOrDefault("SANDBOX_MODE", "host"));
    }

    /** fg-180: read-only Docker inventory follows the same default as prune. */
    static boolean dockerInventoryDefault(Map<String, String> env) {
        Map<String, String> source = env == null ? Map.of() : env;
        String explicit = source.get("AGENT_DOCKER_INVENTORY_ENABLED");
        if (explicit != null && !explicit.isBlank()) {
            return explicitBoolean(explicit);
        }
        return "docker".equalsIgnoreCase(source.getOrDefault("SANDBOX_MODE", "host"));
    }

    private static boolean explicitBoolean(String value) {
        String normalised = value.trim().toLowerCase(java.util.Locale.ROOT);
        return normalised.equals("true") || normalised.equals("1")
            || normalised.equals("yes") || normalised.equals("on");
    }

    /** fg-58 structured storage event destination. */
    @FunctionalInterface
    public interface StorageEventSink {
        void emit(String type, Map<String, Object> payload);
    }

    public void setStorageEventSink(StorageEventSink sink) {
        this.storageEventSink = sink == null
            ? (type, payload) -> log.info("{} {}", type, payload)
            : sink;
    }

    private void emitStorage(String type, Map<String, Object> payload) {
        Map<String, Object> safe;
        try {
            safe = StorageEventPayload.enrich(
                payload, storageCounters.snapshot(), lastStorageSample);
        } catch (RuntimeException e) {
            safe = payload == null ? Map.of() : payload;
        }
        try {
            storageEventSink.emit(type, safe);
        } catch (RuntimeException e) {
            log.debug("storage event {} failed: {}", type, e.getMessage());
        }
    }

    /** Launches one child process. */
    @FunctionalInterface
    public interface ChildLauncher {
        Process launch(SpawnSpec spec) throws IOException;
    }

    /**
     * Immutable description of a child to launch.
     *
     * @param name        deterministic child name
     * @param role        runtime role
     * @param modelRef    model reference
     * @param effort      optional effort
     * @param project     optional project
     * @param runtimeId   backend runtime id, when known
     * @param heapMb      child JVM heap limit
     * @param environment environment entries for the child
     */
    public record SpawnSpec(
        String name,
        RuntimeConfig.Role role,
        String modelRef,
        RuntimeConfig.Effort effort,
        String project,
        Long runtimeId,
        int heapMb,
        Map<String, String> environment
    ) {
        public SpawnSpec {
            Objects.requireNonNull(name, "name");
            Objects.requireNonNull(role, "role");
            Objects.requireNonNull(modelRef, "modelRef");
            if (heapMb <= 0) {
                throw new IllegalArgumentException("heapMb must be positive");
            }
            environment = environment == null ? Map.of() : Map.copyOf(environment);
        }
    }

    /** Public snapshot of a tracked child. */
    public record ChildState(
        String name,
        long pid,
        String specHash,
        String role,
        String modelRef,
        String effort,
        String project,
        boolean alive
    ) {
    }

    /** JSON body of a PID file. */
    public record PidRecord(long pid, String name, String specHash, String startedAt) {
    }

    private record TrackedChild(
        String name,
        RuntimeConfig.RuntimeSlot slot,
        ManagedProcess process,
        String specHash,
        String startedAt
    ) {
    }

    private interface ManagedProcess {
        long pid();
        boolean isAlive();
        void destroy();
        void destroyForcibly();
        boolean awaitExit(Duration timeout);
    }

    private static final class ProcessAdapter implements ManagedProcess {
        private final Process process;

        private ProcessAdapter(Process process) {
            this.process = process;
        }

        @Override
        public long pid() {
            return process.pid();
        }

        @Override
        public boolean isAlive() {
            return process.isAlive();
        }

        @Override
        public void destroy() {
            process.destroy();
        }

        @Override
        public void destroyForcibly() {
            process.destroyForcibly();
        }

        @Override
        public boolean awaitExit(Duration timeout) {
            try {
                return process.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return !process.isAlive();
            }
        }
    }

    private static final class HandleProcess implements ManagedProcess {
        private final ProcessHandle handle;

        private HandleProcess(ProcessHandle handle) {
            this.handle = handle;
        }

        @Override
        public long pid() {
            return handle.pid();
        }

        @Override
        public boolean isAlive() {
            return handle.isAlive();
        }

        @Override
        public void destroy() {
            handle.destroy();
        }

        @Override
        public void destroyForcibly() {
            handle.destroyForcibly();
        }

        @Override
        public boolean awaitExit(Duration timeout) {
            try {
                handle.onExit().get(timeout.toMillis(), TimeUnit.MILLISECONDS);
                return true;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return !handle.isAlive();
            } catch (java.util.concurrent.TimeoutException e) {
                return !handle.isAlive();
            } catch (java.util.concurrent.ExecutionException e) {
                return !handle.isAlive();
            }
        }
    }
}
