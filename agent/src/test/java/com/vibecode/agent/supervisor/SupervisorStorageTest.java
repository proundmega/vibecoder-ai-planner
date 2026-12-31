package com.vibecode.agent.supervisor;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** fg-44/fg-180: watermarks, idle/max lifetime, runtime-root/legacy sweep; FR1 FR2 FR3 FR4 NFR1. */
class SupervisorStorageTest {

    @TempDir
    Path pidDir;

    private static StoragePolicy.RuntimeState state(boolean idle, Instant startedAt) {
        return new StoragePolicy.RuntimeState(
            "worker", 20, false, false, false, false,
            Instant.now().minus(Duration.ofHours(3)),
            startedAt == null ? Instant.now() : startedAt);
    }

    @Test
    void parsesDefaultsAndWatermarks() {
        StoragePolicy policy = StoragePolicy.fromEnv(Map.of());
        assertEquals(Duration.ofHours(2).toMillis(), policy.idleRefreshMs());
        assertEquals(24, policy.maxLifetimeHours());
        assertEquals(StoragePolicy.StorageAction.WARN, policy.evaluate(
            new StoragePolicy.Usage(70, 0), state(false, Instant.now())));
        assertEquals(StoragePolicy.StorageAction.STOP_SPAWN, policy.evaluate(
            new StoragePolicy.Usage(80, 0), state(false, Instant.now())));
        assertEquals(StoragePolicy.StorageAction.CLEAN_IDLE, policy.evaluate(
            new StoragePolicy.Usage(85, 0), state(true, Instant.now())));
        assertEquals(StoragePolicy.StorageAction.RECYCLE_OLDEST, policy.evaluate(
            new StoragePolicy.Usage(90, 0), state(true, Instant.now())));
        assertEquals(StoragePolicy.StorageAction.MANUAL_RECOVERY, policy.evaluate(
            new StoragePolicy.Usage(95, 0), state(true, Instant.now())));
    }

    @Test
    void inodesUseTheSameThresholds() {
        StoragePolicy policy = StoragePolicy.fromEnv(Map.of());
        assertEquals(StoragePolicy.StorageAction.STOP_SPAWN, policy.evaluate(
            new StoragePolicy.Usage(10, 80), state(false, Instant.now())));
        assertEquals(StoragePolicy.StorageAction.MANUAL_RECOVERY, policy.evaluate(
            new StoragePolicy.Usage(10, 95), state(false, Instant.now())));
    }

    @Test
    void idleAndLifetimeOnlyApplyToIdleRuntimes() {
        StoragePolicy policy = StoragePolicy.fromEnv(Map.of());
        StoragePolicy.RuntimeState oldIdle = state(true, Instant.now().minus(Duration.ofHours(25)));
        StoragePolicy.RuntimeState oldBusy = new StoragePolicy.RuntimeState(
            "worker", 20, true, true, true, true,
            Instant.now().minus(Duration.ofHours(3)), Instant.now().minus(Duration.ofHours(25)));

        assertTrue(policy.lifetimeExpired(oldIdle));
        assertFalse(policy.lifetimeExpired(oldBusy));
        assertEquals(StoragePolicy.StorageAction.CLEAN_IDLE, policy.evaluate(
            new StoragePolicy.Usage(10, 10), oldIdle));

        Instant now = Instant.now();
        assertTrue(StoragePolicy.refreshDue(false, now.minus(Duration.ofHours(25)),
            now.minus(Duration.ofMinutes(1)), now, Duration.ofHours(2).toMillis(), 24));
        assertTrue(StoragePolicy.refreshDue(false, now,
            now.minus(Duration.ofHours(3)), now, Duration.ofHours(2).toMillis(), 24));
        assertFalse(StoragePolicy.refreshDue(true, now.minus(Duration.ofHours(25)),
            now.minus(Duration.ofHours(3)), now, Duration.ofHours(2).toMillis(), 24));
    }

    @Test
    void idleRuntimeIsStoppedAndItsRootRemoved() throws Exception {
        Path repoBase = pidDir.resolve("repos");
        RuntimeConfig config = RuntimeConfig.parse("""
            [runtime "workers"]
            role = worker
            model = acme/model
            count = 1
            project = 1
            """);
        AtomicInteger spawns = new AtomicInteger();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = new Supervisor(
            pidDir, config, 64,
            spec -> {
                spawns.incrementAndGet();
                return new ProcessBuilder("sleep", "60").start();
            },
            Map.of("workers", 12L),
            Duration.ofSeconds(2),
            Duration.ofMillis(50));
        supervisor.setRepoBase(repoBase);
        supervisor.setStoragePolicy(new StoragePolicy(
            1000L, 24, 70, 80, 85, 90, 95, 24, 24));
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();
            assertEquals(1, spawns.get());

            Path runtimeRoot = Files.createDirectories(repoBase.resolve("runtimes/12"));
            Files.setLastModifiedTime(runtimeRoot,
                FileTime.from(Instant.now().minus(Duration.ofHours(3))));

            supervisor.reconcile();

            assertTrue(events.containsKey("storage.refresh"), events.toString());
            assertEquals("idle", events.get("storage.refresh").get("reason"));
            assertEquals("workers-1", events.get("storage.refresh").get("runtime"));
            assertFalse(Files.exists(runtimeRoot), "idle runtime root removed");
            assertEquals(2, spawns.get(), "the runtime is respawned");
        } finally {
            supervisor.close();
        }
    }

    @Test
    void roleBudgetsAndOverrideAreApplied() {
        assertEquals(20, StoragePolicy.budgetGbFor("worker", null));
        assertEquals(10, StoragePolicy.budgetGbFor("reviewer", null));
        assertEquals(5, StoragePolicy.budgetGbFor("light", null));
        assertEquals(5, StoragePolicy.budgetGbFor("merger", null));
        assertEquals(7, StoragePolicy.budgetGbFor("worker", "7"));
    }

    @Test
    void supervisorPassesTheRuntimeScopedCloneRoot() throws Exception {
        RuntimeConfig config = RuntimeConfig.parse("""
            [runtime "workers"]
            role = worker
            model = acme/model
            count = 1
            project = 1
            """);
        AtomicReference<Supervisor.SpawnSpec> spawned = new AtomicReference<>();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = new Supervisor(
            pidDir, config, 64,
            spec -> {
                spawned.set(spec);
                return new ProcessBuilder("sleep", "60").start();
            },
            Map.of("workers", 12L),
            Duration.ofSeconds(2),
            Duration.ofMillis(50));
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();
            assertEquals("/repos/runtimes/12", spawned.get().environment().get("REPO_CLONE_DIR"));
            assertTrue(events.containsKey("storage.workspace"), events.toString());
            assertEquals(12L, events.get("storage.workspace").get("runtimeId"));
            assertEquals("workers-1", events.get("storage.workspace").get("runtimeName"));
            assertEquals("/repos/runtimes/12", events.get("storage.workspace").get("path"));
        } finally {
            supervisor.close();
        }
    }

    @Test
    void imagePruneDefaultsToDockerModeOnly() {
        assertFalse(Supervisor.imagePruneDefault(Map.of("SANDBOX_MODE", "host")));
        assertTrue(Supervisor.imagePruneDefault(Map.of("SANDBOX_MODE", "docker")));
        assertFalse(Supervisor.imagePruneDefault(Map.of(
            "SANDBOX_MODE", "docker", "AGENT_IMAGE_PRUNE_ENABLED", "false")));
        assertTrue(Supervisor.imagePruneDefault(Map.of(
            "SANDBOX_MODE", "host", "AGENT_IMAGE_PRUNE_ENABLED", "true")));
        assertTrue(Supervisor.imagePruneDefault(Map.of(
            "AGENT_IMAGE_PRUNE_ENABLED", "1")));
    }

    @Test
    void samplesDiskAndInodePercentages() {
        StorageUsage usage = StorageUsage.sample(pidDir);
        assertTrue(usage.diskPct() >= 0 && usage.diskPct() <= 100);
        assertTrue(usage.inodePct() >= 0 && usage.inodePct() <= 100);
    }

    @Test
    void storageActionUsesTheLatestUsageSample() {
        Supervisor supervisor = new Supervisor(
            pidDir, RuntimeConfig.parse("""
                [runtime "workers"]
                role = worker
                model = acme/model
                count = 1
                project = 1
                """), 64,
            spec -> new ProcessBuilder("sleep", "60").start(),
            Map.of("workers", 12L),
            Duration.ofSeconds(1),
            Duration.ofSeconds(1));
        try {
            supervisor.setStorageUsage(new StoragePolicy.Usage(96, 0));
            assertEquals(StoragePolicy.StorageAction.MANUAL_RECOVERY,
                supervisor.storageAction(state(true, Instant.now())));
        } finally {
            supervisor.close();
        }
    }

    private Supervisor supervisorFor(Path repoBase, java.util.List<Process> processes,
            AtomicInteger spawns) throws Exception {
        return new Supervisor(
            pidDir, RuntimeConfig.parse("""
                [runtime "workers"]
                role = worker
                model = acme/model
                count = 1
                project = 1
                """), 64,
            spec -> {
                Process process = new ProcessBuilder("sleep", "60").start();
                processes.add(process);
                spawns.incrementAndGet();
                return process;
            },
            Map.of("workers", 12L),
            Duration.ofSeconds(2),
            Duration.ofMillis(50));
    }

    @Test
    void sweepRunsPeriodicallyWithoutWatermarkPressure() throws Exception {
        Path repoBase = pidDir.resolve("repos-sweep");
        Path legacy = Files.createDirectories(repoBase.resolve("abcdef12-old"));
        Files.setLastModifiedTime(legacy,
            FileTime.from(Instant.now().minus(Duration.ofHours(30))));
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();

            assertFalse(Files.exists(legacy), "periodic sweep removes old legacy roots");
            assertEquals(1, events.get("storage.orphan").get("removed"));
            assertEquals("sweep", events.get("storage.orphan").get("action"));
        } finally {
            supervisor.close();
        }
    }

    @Test
    void cleanIdleStopsTheIdleChild() throws Exception {
        Path repoBase = pidDir.resolve("repos-clean");
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        try {
            supervisor.reconcile();
            assertEquals(1, spawns.get());

            supervisor.applyStorageAction(StoragePolicy.StorageAction.CLEAN_IDLE);

            assertFalse(processes.get(0).isAlive(), "idle child stopped");
        } finally {
            supervisor.close();
        }
    }

    @Test
    void recycleOldestStopsTheIdleChildAndReconcileRespawns() throws Exception {
        Path repoBase = pidDir.resolve("repos-recycle");
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        try {
            supervisor.reconcile();

            supervisor.applyStorageAction(StoragePolicy.StorageAction.RECYCLE_OLDEST);
            assertFalse(processes.get(0).isAlive(), "oldest idle child stopped");

            supervisor.reconcile();
            assertEquals(2, spawns.get(), "a fresh child replaces it");
        } finally {
            supervisor.close();
        }
    }

    @Test
    void recycleOldestKeepsAFreshActiveRuntime() throws Exception {
        Path repoBase = pidDir.resolve("repos-active");
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        try {
            supervisor.reconcile();
            Files.createDirectories(repoBase.resolve("runtimes/12"));
            Files.createFile(repoBase.resolve("runtimes/12/.active"));

            supervisor.applyStorageAction(StoragePolicy.StorageAction.RECYCLE_OLDEST);

            assertTrue(processes.get(0).isAlive(), "active runtime is not recycled");
            assertEquals(1, spawns.get());
        } finally {
            supervisor.close();
        }
    }

    @Test
    void manualRecoveryBlocksNewSpawns() throws Exception {
        Path repoBase = pidDir.resolve("repos-manual");
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        try {
            supervisor.reconcile();
            supervisor.applyStorageAction(StoragePolicy.StorageAction.MANUAL_RECOVERY);

            RuntimeConfig changed = RuntimeConfig.parse("""
                [runtime "workers"]
                role = worker
                model = acme/changed
                count = 1
                project = 1
                """);
            supervisor.reconcile(changed);

            assertEquals(1, spawns.get(), "no new spawn at manual recovery");
        } finally {
            supervisor.close();
        }
    }

    @Test
    void watermarkEventsIncludeHostFreeBytesInodesAndCounters() throws Exception {
        Path repoBase = pidDir.resolve("repos-watermark");
        Files.createDirectories(repoBase);
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageUsageSampler(() -> new StorageUsage(
            75.0, 5.0, 12_345L, 678L, true, true, null));
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();

            assertTrue(events.containsKey("storage.watermark"), events.toString());
            java.util.Map<String, Object> watermark = events.get("storage.watermark");
            assertEquals("WARN", watermark.get("level"));
            assertEquals(75.0, watermark.get("diskPct"));
            assertEquals(5.0, watermark.get("inodePct"));
            assertEquals(12_345L, watermark.get("freeBytes"));
            assertEquals(678L, watermark.get("freeInodes"));
            assertEquals(true, watermark.get("diskAvailable"));
            assertEquals(true, watermark.get("inodeAvailable"));
            @SuppressWarnings("unchecked")
            java.util.Map<String, Object> counters =
                (java.util.Map<String, Object>) watermark.get("counters");
            assertTrue(counters.containsKey("refresh"));
            assertTrue(counters.containsKey("cleanup"));
            assertTrue(counters.containsKey("orphanRemoved"));
            assertEquals(12_345L, events.get("storage.workspace").get("freeBytes"));
        } finally {
            supervisor.close();
        }
    }

    @Test
    void storageEventsAccumulateOrphanAndRefreshCounters() throws Exception {
        Path repoBase = pidDir.resolve("repos-counters");
        Files.createDirectories(repoBase);
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        java.util.List<java.util.Map<String, Object>> emitted =
            new java.util.ArrayList<>();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageEventSink((type, payload) -> {
            if (type.equals("storage.orphan") || type.equals("storage.refresh")) {
                emitted.add(new java.util.HashMap<>(payload));
            }
        });
        try {
            Path legacy1 = Files.createDirectories(repoBase.resolve("abcdef12-one"));
            Files.setLastModifiedTime(legacy1,
                FileTime.from(Instant.now().minus(Duration.ofHours(30))));
            supervisor.reconcile();
            assertFalse(Files.exists(legacy1));
            Path legacy2 = Files.createDirectories(repoBase.resolve("abcdef12-two"));
            Files.setLastModifiedTime(legacy2,
                FileTime.from(Instant.now().minus(Duration.ofHours(30))));
            assertEquals(1, supervisor.sweepStorage());

            java.util.Map<String, Object> lastOrphan = emitted.stream()
                .filter(event -> event.containsKey("removed"))
                .reduce((a, b) -> b).orElseThrow();
            @SuppressWarnings("unchecked")
            java.util.Map<String, Object> counters =
                (java.util.Map<String, Object>) lastOrphan.get("counters");
            assertEquals(1, lastOrphan.get("removed"));
            assertEquals(2, ((Number) counters.get("orphanRemoved")).intValue());

            Path runtimeRoot = Files.createDirectories(repoBase.resolve("runtimes/12"));
            Files.setLastModifiedTime(runtimeRoot,
                FileTime.from(Instant.now().minus(Duration.ofHours(3))));
            supervisor.reconcile();
            java.util.Map<String, Object> refresh = emitted.stream()
                .filter(event -> "idle".equals(event.get("reason")))
                .findFirst().orElseThrow();
            @SuppressWarnings("unchecked")
            java.util.Map<String, Object> refreshCounters =
                (java.util.Map<String, Object>) refresh.get("counters");
            assertTrue(((Number) refreshCounters.get("refresh")).longValue() >= 1);
            assertEquals(0, ((Number) refreshCounters.get("refreshFailed")).intValue());
            assertEquals(0, ((Number) refreshCounters.get("cleanup")).intValue());
        } finally {
            supervisor.close();
        }
    }

    @Test
    void unavailableHostMetricsDegradeGracefullyAndKeepPressure() throws Exception {
        Path repoBase = pidDir.resolve("repos-unavailable");
        Files.createDirectories(repoBase);
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageUsage(new StoragePolicy.Usage(96, 0));
        supervisor.setStorageUsageSampler(( ) -> StorageUsage.unavailable("df unavailable"));
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();

            assertTrue(events.containsKey("storage.sample_failed"), events.toString());
            java.util.Map<String, Object> failed = events.get("storage.sample_failed");
            assertEquals("host_df", failed.get("source"));
            assertEquals(false, failed.get("diskAvailable"));
            assertEquals(false, failed.get("inodeAvailable"));
            assertEquals("df unavailable", failed.get("warning"));
            assertTrue(failed.containsKey("counters"));
            assertEquals(0, spawns.get(),
                "a failed probe must not clear known manual-recovery pressure");
        } finally {
            supervisor.close();
        }
    }

    @Test
    void disabledStorageSamplingDoesNotBlockSpawns() throws Exception {
        Path repoBase = pidDir.resolve("repos-disabled-sampling");
        Files.createDirectories(repoBase);
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageCheckIntervalSeconds(0);
        try {
            supervisor.reconcile();

            assertEquals(1, spawns.get(),
                "AGENT_STORAGE_CHECK_SECONDS=0 disables sampling and must not fail closed forever");
        } finally {
            supervisor.close();
        }
    }

    @Test
    void samplerExceptionDoesNotCrashTheStorageTick() throws Exception {
        Path repoBase = pidDir.resolve("repos-sampler-throws");
        Files.createDirectories(repoBase);
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageUsageSampler(() -> {
            throw new IllegalStateException("boom");
        });
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();
            assertTrue(events.containsKey("storage.sample_failed"));
            assertEquals(0, spawns.get(),
                "unknown host pressure fails closed before a valid sample");
        } finally {
            supervisor.close();
        }
    }

    @Test
    void dockerInventoryDefaultsToDockerModeOnly() {
        assertFalse(Supervisor.dockerInventoryDefault(Map.of("SANDBOX_MODE", "host")));
        assertTrue(Supervisor.dockerInventoryDefault(Map.of("SANDBOX_MODE", "docker")));
        assertFalse(Supervisor.dockerInventoryDefault(Map.of(
            "SANDBOX_MODE", "docker", "AGENT_DOCKER_INVENTORY_ENABLED", "false")));
        assertTrue(Supervisor.dockerInventoryDefault(Map.of(
            "SANDBOX_MODE", "host", "AGENT_DOCKER_INVENTORY_ENABLED", "true")));
    }

    @Test
    void dockerInventoryEmitsRedactedEventWithHostFields() throws Exception {
        Path repoBase = pidDir.resolve("repos-inventory");
        Files.createDirectories(repoBase);
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageUsageSampler(() -> new StorageUsage(
            10.0, 10.0, 500_000L, 4000L, true, true, null));
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();
            supervisor.collectDockerInventory(() -> new DockerStorageInventory.Snapshot(
                false, 0, 0, 0, 0, 100, true, false,
                "daemon error ghp_abcdefghijklmnopqrstuvwxyz0123456789"));

            java.util.Map<String, Object> inventory = events.get("storage.inventory");
            assertTrue(inventory != null, events.toString());
            assertEquals(false, inventory.get("dockerAvailable"));
            assertEquals(100L, inventory.get("logBytes"));
            String warning = String.valueOf(inventory.get("warning"));
            assertFalse(warning.contains("ghp_"), warning);
            assertEquals(500_000L, inventory.get("freeBytes"));
            assertEquals(4000L, inventory.get("freeInodes"));
            assertTrue(inventory.containsKey("counters"));

            supervisor.collectDockerInventory(() -> {
                throw new IllegalStateException("unexpected");
            });
            assertEquals(false, events.get("storage.inventory").get("dockerAvailable"));
            assertTrue(events.get("storage.inventory").containsKey("warning"));
        } finally {
            supervisor.close();
        }
    }

    @Test
    void dockerInventorySnapshotEventKeepsExistingStorageEvents() throws Exception {
        Path repoBase = pidDir.resolve("repos-inventory-compat");
        Files.createDirectories(repoBase);
        java.util.List<Process> processes = new java.util.ArrayList<>();
        AtomicInteger spawns = new AtomicInteger();
        java.util.Map<String, java.util.Map<String, Object>> events = new java.util.HashMap<>();
        Supervisor supervisor = supervisorFor(repoBase, processes, spawns);
        supervisor.setRepoBase(repoBase);
        supervisor.setStorageEventSink(events::put);
        try {
            supervisor.reconcile();
            supervisor.collectDockerInventory(() -> new DockerStorageInventory.Snapshot(
                true, 2, 1024, 1, 512, 256, true, false, null));
            java.util.Map<String, Object> inventory = events.get("storage.inventory");
            assertEquals(true, inventory.get("dockerAvailable"));
            assertEquals(2L, inventory.get("imageCount"));
            assertEquals(1024L, inventory.get("imageBytes"));
            assertEquals(1L, inventory.get("containerCount"));
            assertEquals(512L, inventory.get("containerBytes"));
            assertEquals(256L, inventory.get("logBytes"));
            assertEquals(true, inventory.get("logsAvailable"));
            assertEquals(false, inventory.get("truncated"));
            assertFalse(inventory.containsKey("warning"));
            assertTrue(events.containsKey("storage.workspace"));
        } finally {
            supervisor.close();
        }
    }
}
