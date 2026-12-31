package com.vibecode.agent.supervisor;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-180 FR4/NFR1: bounded, read-only Docker image/container/log inventory
 * and graceful degradation when Docker or logs are unavailable.
 */
class DockerStorageInventoryTest {

    @TempDir
    Path tempDir;

    @Test
    void collectsImagesContainersAndContainerLogsReadOnly() throws Exception {
        Path logDir = tempDir.resolve("containers");
        Files.createDirectories(logDir.resolve("c1"));
        Files.createDirectories(logDir.resolve("c2"));
        Files.writeString(logDir.resolve("c1/c1-json.log"), "a".repeat(123));
        Files.writeString(logDir.resolve("c2/c2-json.log"), "b".repeat(456));
        Files.writeString(logDir.resolve("c2/other.log"), "ignored");

        List<List<String>> commands = new ArrayList<>();
        DockerStorageInventory.CommandRunner runner = (command, timeout, maxBytes, maxLines) -> {
            commands.add(List.copyOf(command));
            if (command.get(1).equals("images")) {
                return new DockerStorageInventory.Result(0, List.of(
                    "sha1|1MB", "sha2|512kB"), false);
            }
            return new DockerStorageInventory.Result(0, List.of(
                "c1|10MB (virtual 20MB)", "c2|0B"), false);
        };
        Map<String, String> env = Map.of(
            "AGENT_DOCKER_LOG_DIR", logDir.toString(),
            "AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS", "7",
            "AGENT_DOCKER_INVENTORY_MAX_ENTRIES", "10");

        DockerStorageInventory.Snapshot snapshot =
            DockerStorageInventory.collect(env, runner);

        assertTrue(snapshot.dockerAvailable());
        assertEquals(2, snapshot.imageCount());
        assertEquals(1_048_576L + 512L * 1024L, snapshot.imageBytes());
        assertEquals(2, snapshot.containerCount());
        assertEquals(10L * 1024L * 1024L, snapshot.containerBytes());
        assertEquals(579L, snapshot.logBytes());
        assertTrue(snapshot.logsAvailable());
        assertFalse(snapshot.truncated());
        assertEquals(2, commands.size());
        for (List<String> command : commands) {
            assertEquals("docker", command.get(0));
            assertTrue(command.get(1).equals("images") || command.get(1).equals("ps"),
                "only read-only docker commands: " + command);
            assertFalse(command.contains("prune"));
            assertFalse(command.contains("rm"));
            assertFalse(command.contains("rmi"));
            assertFalse(command.contains("--force") || command.contains("-f"));
        }
        Map<String, Object> payload = snapshot.toPayload();
        assertEquals(true, payload.get("dockerAvailable"));
        assertEquals(579L, payload.get("logBytes"));
        assertFalse(payload.containsKey("warning"));
    }

    @Test
    void boundsEntriesAndFlagsTruncation() throws Exception {
        Path logDir = tempDir.resolve("containers");
        for (int i = 0; i < 4; i++) {
            Path container = Files.createDirectories(logDir.resolve("c" + i));
            Files.writeString(container.resolve("c" + i + "-json.log"), "12345");
        }
        DockerStorageInventory.CommandRunner runner = (command, timeout, maxBytes, maxLines) -> {
            if (command.get(1).equals("images")) {
                return new DockerStorageInventory.Result(0, List.of(
                    "a|1MB", "b|1MB", "c|1MB"), true);
            }
            return new DockerStorageInventory.Result(0, List.of(
                "c1|1MB", "c2|1MB", "c3|1MB"), true);
        };
        Map<String, String> env = Map.of(
            "AGENT_DOCKER_LOG_DIR", logDir.toString(),
            "AGENT_DOCKER_INVENTORY_MAX_ENTRIES", "2");

        DockerStorageInventory.Snapshot snapshot =
            DockerStorageInventory.collect(env, runner);

        assertEquals(2, snapshot.imageCount());
        assertEquals(2, snapshot.containerCount());
        assertTrue(snapshot.truncated());
        assertEquals(2L * 1024L * 1024L, snapshot.imageBytes());
        assertTrue(snapshot.warning().contains("truncated"));
    }

    @Test
    void countsOnlyLogFilesAgainstEntryLimit() throws Exception {
        Path logDir = tempDir.resolve("containers-limit");
        for (int i = 0; i < 2; i++) {
            Path container = Files.createDirectories(logDir.resolve("c" + i));
            Files.writeString(container.resolve("c" + i + "-json.log"), "x".repeat(10));
        }
        Files.writeString(logDir.resolve("ignored.log"), "y".repeat(1000));
        DockerStorageInventory.Snapshot snapshot = DockerStorageInventory.collect(
            Map.of(
                "AGENT_DOCKER_LOG_DIR", logDir.toString(),
                "AGENT_DOCKER_INVENTORY_MAX_ENTRIES", "2"),
            (command, timeout, maxBytes, maxLines) ->
                new DockerStorageInventory.Result(0, List.of(), false));

        assertTrue(snapshot.logsAvailable());
        assertFalse(snapshot.truncated(),
            "root/container directories and non-matching logs must not consume the entry cap");
        assertEquals(20L, snapshot.logBytes());
    }

    @Test
    void boundsLogTraversalEvenWhenNoFilesMatch() throws Exception {
        Path logDir = tempDir.resolve("containers-wide");
        Files.createDirectories(logDir);
        for (int i = 0; i < 20; i++) {
            Files.writeString(logDir.resolve("noise-" + i + ".txt"), "x");
        }

        DockerStorageInventory.LogTotals totals =
            DockerStorageInventory.scanLogs(logDir, 5, 5);

        assertTrue(totals.available());
        assertTrue(totals.truncated());
        assertEquals(0L, totals.bytes());
    }

    @Test
    void degradesWhenDockerIsUnavailableOrTimesOut() throws Exception {
        Path logDir = Files.createDirectories(tempDir.resolve("containers"));
        Map<String, String> env = Map.of("AGENT_DOCKER_LOG_DIR", logDir.toString());

        DockerStorageInventory.Snapshot missing = DockerStorageInventory.collect(
            env,
            (command, timeout, maxBytes, maxLines) -> {
                throw new IOException("docker: not found");
            });
        assertFalse(missing.dockerAvailable());
        assertEquals(0, missing.imageCount());
        assertEquals(0, missing.containerCount());
        assertTrue(missing.logsAvailable());
        assertTrue(missing.warning().contains("docker inventory unavailable"));
        assertEquals(false, missing.toPayload().get("dockerAvailable"));

        DockerStorageInventory.Snapshot failed = DockerStorageInventory.collect(
            env,
            (command, timeout, maxBytes, maxLines) ->
                new DockerStorageInventory.Result(1, List.of("daemon error"), false));
        assertFalse(failed.dockerAvailable());
        assertTrue(failed.warning().contains("docker image inventory failed"));

        try {
            DockerStorageInventory.Snapshot interrupted = DockerStorageInventory.collect(
                env,
                (command, timeout, maxBytes, maxLines) -> {
                    throw new InterruptedException("stop");
                });
            assertFalse(interrupted.dockerAvailable());
            assertTrue(interrupted.warning().contains("interrupted"));
            assertTrue(Thread.currentThread().isInterrupted());
        } finally {
            Thread.interrupted();
        }
    }

    @Test
    void reportsMissingContainerLogDirectoryWithoutCrashing() {
        DockerStorageInventory.Snapshot snapshot = DockerStorageInventory.collect(
            Map.of("AGENT_DOCKER_LOG_DIR", tempDir.resolve("missing").toString()),
            (command, timeout, maxBytes, maxLines) ->
                new DockerStorageInventory.Result(0, List.of(), false));

        assertTrue(snapshot.dockerAvailable());
        assertFalse(snapshot.logsAvailable());
        assertEquals(0L, snapshot.logBytes());
        assertNotNull(snapshot.warning());
        assertTrue(snapshot.warning().contains("container log inventory unavailable"));
    }

    @Test
    void ignoresSymlinkContainerLogs() throws Exception {
        Path logDir = tempDir.resolve("containers");
        Path container = Files.createDirectories(logDir.resolve("c1"));
        Path outside = tempDir.resolve("outside.log");
        Files.writeString(outside, "x".repeat(4096));
        try {
            Files.createSymbolicLink(container.resolve("c1-json.log"), outside);
        } catch (UnsupportedOperationException | IOException e) {
            return;
        }
        DockerStorageInventory.Snapshot snapshot = DockerStorageInventory.collect(
            Map.of("AGENT_DOCKER_LOG_DIR", logDir.toString()),
            (command, timeout, maxBytes, maxLines) ->
                new DockerStorageInventory.Result(0, List.of(), false));

        assertTrue(snapshot.logsAvailable());
        assertEquals(0L, snapshot.logBytes(), "symlink logs are not followed");
    }

    @Test
    void parsesDockerSizeUnitsAndRejectsGarbage() {
        assertEquals(0L, DockerStorageInventory.parseSizeBytes("0B"));
        assertEquals(1024L * 1024L, DockerStorageInventory.parseSizeBytes("1MB"));
        assertEquals(1_258_291L, DockerStorageInventory.parseSizeBytes("1.2MB"));
        assertEquals(10L * 1024L, DockerStorageInventory.parseSizeBytes("10kB"));
        assertEquals(0L, DockerStorageInventory.parseSizeBytes("nonsense"));
        assertEquals(0L, DockerStorageInventory.parseSizeBytes(null));
        assertEquals(Long.MAX_VALUE,
            DockerStorageInventory.parseSizeBytes("9999999999PB"));
    }

    @Test
    void boundsCommandOutputAndTimeout() throws Exception {
        DockerStorageInventory.Result bounded = DockerStorageInventory.runCommand(
            List.of("bash", "-c", "for i in 1 2 3 4 5; do echo line$i; done"),
            3, 64, 2);
        assertTrue(bounded.lines().size() <= 2);
        assertTrue(bounded.truncated());

        long started = System.nanoTime();
        assertThrows(IOException.class, () -> DockerStorageInventory.runCommand(
            List.of("sleep", "5"), 1, 64, 10));
        long elapsedMs = (System.nanoTime() - started) / 1_000_000L;
        assertTrue(elapsedMs < 4000, "timeout must bound the command: " + elapsedMs + "ms");
    }

    @Test
    void availabilitySnapshotPayloadHasStableSchema() {
        DockerStorageInventory.Snapshot snapshot = new DockerStorageInventory.Snapshot(
            true, 3, 100, 2, 50, 25, true, false, null);
        Map<String, Object> payload = snapshot.toPayload();
        assertEquals(Map.of(
            "dockerAvailable", true,
            "imageCount", 3L,
            "imageBytes", 100L,
            "containerCount", 2L,
            "containerBytes", 50L,
            "logBytes", 25L,
            "logsAvailable", true,
            "truncated", false
        ), payload);
    }
}
