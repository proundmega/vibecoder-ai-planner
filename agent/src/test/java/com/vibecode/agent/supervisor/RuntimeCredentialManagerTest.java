package com.vibecode.agent.supervisor;

import com.vibecode.agent.service.RuntimeApi;
import com.vibecode.agent.service.RuntimeCredentialStore;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** fg-177 FR5, NFR1, NFR2, NFR3: supervisor issuance, rotation and fallback. */
class RuntimeCredentialManagerTest {

    @TempDir
    Path tempDir;

    private static RuntimeApi.IssuedRuntimeCredential issued(String runtimeId, String token, Instant expiresAt) {
        return new RuntimeApi.IssuedRuntimeCredential(runtimeId, token, expiresAt);
    }

    @Test
    void syncsEachRuntimeToAnOwnerOnlyFileAndSkipsFreshFiles() throws Exception {
        RuntimeApi api = mock(RuntimeApi.class);
        Instant now = Instant.parse("2026-12-30T00:00:00Z");
        Instant future = now.plus(Duration.ofHours(12));
        when(api.issueRuntimeCredential("1")).thenReturn(issued("1", "rt_one", future));
        when(api.issueRuntimeCredential("2")).thenReturn(issued("2", "rt_two", future));
        Map<String, Long> ids = new LinkedHashMap<>();
        ids.put("workers", 1L);
        ids.put("reviewers", 2L);

        int stored = RuntimeCredentialManager.sync(
            api, ids, tempDir, now, Duration.ofMinutes(10), true);
        assertEquals(2, stored);

        Path first = RuntimeCredentialStore.pathFor(tempDir, "1");
        Path second = RuntimeCredentialStore.pathFor(tempDir, "2");
        assertTrue(Files.isRegularFile(first));
        assertTrue(Files.isRegularFile(second));
        assertEquals("rt_one", new RuntimeCredentialStore(first).load().token());
        try {
            Set<PosixFilePermission> mode = Files.getPosixFilePermissions(first);
            assertFalse(mode.contains(PosixFilePermission.GROUP_READ));
            assertFalse(mode.contains(PosixFilePermission.OTHERS_READ));
        } catch (UnsupportedOperationException ignored) {
            // Non-POSIX test runner.
        }

        // Still fresh: no network call.
        int secondSync = RuntimeCredentialManager.sync(
            api, ids, tempDir, now.plus(Duration.ofMinutes(1)), Duration.ofMinutes(10), true);
        assertEquals(0, secondSync);
        verify(api, org.mockito.Mockito.times(1)).issueRuntimeCredential("1");
    }

    @Test
    void rotatesNearExpiryAndWhenTheFileIsBoundToAnotherRuntime() throws Exception {
        RuntimeApi api = mock(RuntimeApi.class);
        Instant now = Instant.parse("2026-12-30T00:00:00Z");
        when(api.issueRuntimeCredential("1")).thenReturn(issued("1", "rt_first", now.plus(Duration.ofHours(1))));
        when(api.issueRuntimeCredential("2")).thenReturn(issued("2", "rt_fresh", now.plus(Duration.ofHours(1))));
        Map<String, Long> ids = Map.of("workers", 1L, "reviewers", 2L);

        assertEquals(2, RuntimeCredentialManager.sync(
            api, ids, tempDir, now, Duration.ofMinutes(10), true));

        // Runtime 1 is near expiry; runtime 2 was tampered to another runtime id.
        when(api.issueRuntimeCredential("1")).thenReturn(issued("1", "rt_rotated", now.plus(Duration.ofHours(12))));
        new RuntimeCredentialStore(RuntimeCredentialStore.pathFor(tempDir, "2"))
            .save(new RuntimeCredentialStore.Credential(
                "99", "rt_wrong", now.plus(Duration.ofHours(12))));
        when(api.issueRuntimeCredential("2")).thenReturn(issued("2", "rt_rebound", now.plus(Duration.ofHours(12))));

        int rotated = RuntimeCredentialManager.sync(
            api, ids, tempDir, now.plus(Duration.ofMinutes(55)), Duration.ofMinutes(10), true);
        assertEquals(2, rotated);
        assertEquals("rt_rotated",
            new RuntimeCredentialStore(RuntimeCredentialStore.pathFor(tempDir, "1")).load().token());
        RuntimeCredentialStore.Credential rebound =
            new RuntimeCredentialStore(RuntimeCredentialStore.pathFor(tempDir, "2")).load();
        assertEquals("2", rebound.runtimeId());
        assertEquals("rt_rebound", rebound.token());
    }

    @Test
    void failedIssuanceIsNonFatalAndDisabledIsANoOp() throws Exception {
        RuntimeApi api = mock(RuntimeApi.class);
        when(api.issueRuntimeCredential(anyString())).thenThrow(new IOException("HTTP 404"));
        Instant now = Instant.parse("2026-12-30T00:00:00Z");

        assertEquals(0, RuntimeCredentialManager.sync(
            api, Map.of("workers", 1L), tempDir, now, Duration.ofMinutes(10), true));
        assertFalse(Files.exists(RuntimeCredentialStore.pathFor(tempDir, "1")));

        RuntimeApi unused = mock(RuntimeApi.class);
        assertEquals(0, RuntimeCredentialManager.sync(
            unused, Map.of("workers", 1L), tempDir, now, Duration.ofMinutes(10), false));
        verify(unused, never()).issueRuntimeCredential(anyString());
    }

    @Test
    void resolvesTheCredentialDirectoryAndOnlyReturnsExistingFiles() throws Exception {
        Path nodeCreds = tempDir.resolve("volume/node.json");
        Map<String, String> env = new LinkedHashMap<>();
        env.put("AGENT_CREDENTIALS_FILE", nodeCreds.toString());
        assertEquals(tempDir.resolve("volume/runtime-credentials").toAbsolutePath(),
            RuntimeCredentialManager.directory(env));

        env.put("AGENT_RUNTIME_CREDENTIAL_DIR", tempDir.resolve("explicit").toString());
        assertEquals(tempDir.resolve("explicit").toAbsolutePath(),
            RuntimeCredentialManager.directory(env));
        assertNull(RuntimeCredentialManager.directory(Map.of()));
        assertTrue(RuntimeCredentialManager.enabled(Map.of()));
        assertTrue(RuntimeCredentialManager.enabled(Map.of("AGENT_RUNTIME_CREDENTIALS_ENABLED", "true")));
        assertFalse(RuntimeCredentialManager.enabled(Map.of("AGENT_RUNTIME_CREDENTIALS_ENABLED", "false")));
        assertFalse(RuntimeCredentialManager.enabled(Map.of("AGENT_RUNTIME_CREDENTIALS_ENABLED", "0")));

        assertNull(RuntimeCredentialManager.existingCredentialFile(tempDir, 1L));
        Path file = RuntimeCredentialStore.pathFor(tempDir, "1");
        new RuntimeCredentialStore(file).save(
            new RuntimeCredentialStore.Credential("1", "rt_existing", Instant.now().plusSeconds(600)));
        assertEquals(file, RuntimeCredentialManager.existingCredentialFile(tempDir, 1L));
        assertNull(RuntimeCredentialManager.existingCredentialFile(tempDir, 1L, false),
            "disabled kill switch must ignore pre-existing credential files");
        assertEquals(file, RuntimeCredentialManager.existingCredentialFile(tempDir, 1L, true));
    }

    @Test
    void disabledRollbackClearsPreExistingFilesAndResumeReissues() throws Exception {
        RuntimeApi api = mock(RuntimeApi.class);
        Instant now = Instant.parse("2026-12-30T00:00:00Z");
        Instant future = now.plus(Duration.ofHours(12));
        when(api.issueRuntimeCredential("1")).thenReturn(
            issued("1", "rt_before", future),
            issued("1", "rt_after", future));
        Map<String, Long> ids = Map.of("workers", 1L);

        assertEquals(1, RuntimeCredentialManager.sync(
            api, ids, tempDir, now, Duration.ofMinutes(10), true));
        Path file = RuntimeCredentialStore.pathFor(tempDir, "1");
        assertTrue(Files.isRegularFile(file));

        // Kill switch off with a pre-existing fresh file: no issuance and the
        // stale file is removed so children take the legacy node credential.
        assertEquals(0, RuntimeCredentialManager.sync(
            api, ids, tempDir, now, Duration.ofMinutes(10), false));
        assertFalse(Files.exists(file));
        verify(api, org.mockito.Mockito.times(1)).issueRuntimeCredential("1");

        // Re-enabling (or resuming a runtime) issues a fresh credential even
        // though the old file had a future expiry.
        assertEquals(1, RuntimeCredentialManager.sync(
            api, ids, tempDir, now.plusSeconds(1), Duration.ofMinutes(10), true));
        assertEquals("rt_after", new RuntimeCredentialStore(file).load().token());
    }

    @Test
    void invalidationAfterRevocationTriggersReissueEvenWithFutureExpiry() throws Exception {
        RuntimeApi api = mock(RuntimeApi.class);
        Instant now = Instant.parse("2026-12-30T00:00:00Z");
        Instant future = now.plus(Duration.ofHours(12));
        when(api.issueRuntimeCredential("1")).thenReturn(
            issued("1", "rt_revoked", future),
            issued("1", "rt_reissued", future));
        Map<String, Long> ids = Map.of("workers", 1L);

        assertEquals(1, RuntimeCredentialManager.sync(
            api, ids, tempDir, now, Duration.ofMinutes(10), true));
        Path file = RuntimeCredentialStore.pathFor(tempDir, "1");
        assertEquals("rt_revoked", new RuntimeCredentialStore(file).load().token());

        // Simulate a child terminal 401 or supervisor/stop invalidation.
        assertTrue(RuntimeCredentialManager.invalidate(tempDir, 1L));
        assertFalse(Files.exists(file));

        assertEquals(1, RuntimeCredentialManager.sync(
            api, ids, tempDir, now.plusSeconds(1), Duration.ofMinutes(10), true));
        assertEquals("rt_reissued", new RuntimeCredentialStore(file).load().token());
        verify(api, org.mockito.Mockito.times(2)).issueRuntimeCredential("1");
    }

    @Test
    void suspendedSectionsInvalidateTheirFilesOnStopAndResume() throws Exception {
        RuntimeApi api = mock(RuntimeApi.class);
        Instant now = Instant.parse("2026-12-30T00:00:00Z");
        Instant future = now.plus(Duration.ofHours(12));
        when(api.issueRuntimeCredential("1")).thenReturn(issued("1", "rt_workers", future));
        when(api.issueRuntimeCredential("2")).thenReturn(issued("2", "rt_reviewers", future));
        Map<String, Long> ids = new LinkedHashMap<>();
        ids.put("workers", 1L);
        ids.put("reviewers", 2L);
        assertEquals(2, RuntimeCredentialManager.sync(
            api, ids, tempDir, now, Duration.ofMinutes(10), true));

        Path workers = RuntimeCredentialStore.pathFor(tempDir, "1");
        Path reviewers = RuntimeCredentialStore.pathFor(tempDir, "2");
        assertEquals(1, RuntimeCredentialManager.invalidateSuspended(
            tempDir, ids, Set.of("workers")));
        assertFalse(Files.exists(workers));
        assertTrue(Files.exists(reviewers));

        // Resume reissues only the stopped runtime.
        when(api.issueRuntimeCredential("1")).thenReturn(issued("1", "rt_workers_new", future));
        assertEquals(1, RuntimeCredentialManager.sync(
            api, Map.of("workers", 1L), tempDir, now.plusSeconds(1), Duration.ofMinutes(10), true),
            "only the missing workers credential is reissued");
        assertEquals("rt_workers_new", new RuntimeCredentialStore(workers).load().token());
        assertTrue(Files.exists(reviewers));
    }
}
