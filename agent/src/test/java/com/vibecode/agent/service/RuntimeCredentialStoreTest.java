package com.vibecode.agent.service;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** fg-177 FR5, NFR1, NFR3: 0600 atomic storage and secret redaction. */
class RuntimeCredentialStoreTest {

    @TempDir
    Path tempDir;

    private RuntimeCredentialStore.Credential credential() {
        return new RuntimeCredentialStore.Credential(
            "3", "rt_runtime-secret-token-value", Instant.parse("2026-12-31T00:00:00Z"));
    }

    @Test
    void savesLoadsAndRedactsTheToken() throws IOException {
        Path file = RuntimeCredentialStore.pathFor(tempDir.resolve("runtime-credentials"), "3");
        RuntimeCredentialStore store = new RuntimeCredentialStore(file);

        store.save(credential());

        assertTrue(store.exists());
        RuntimeCredentialStore.Credential loaded = store.load();
        assertEquals("3", loaded.runtimeId());
        assertEquals("rt_runtime-secret-token-value", loaded.token());
        assertEquals(Instant.parse("2026-12-31T00:00:00Z"), loaded.expiresAt());
        assertFalse(loaded.toString().contains("rt_runtime-secret-token-value"));
        assertTrue(loaded.toString().contains("<redacted>"));
    }

    @Test
    void writesOwnerOnlyPermissionsAndLeavesNoTempFile() throws IOException {
        Path file = RuntimeCredentialStore.pathFor(tempDir, "3");
        new RuntimeCredentialStore(file).save(credential());

        try {
            Set<PosixFilePermission> mode = Files.getPosixFilePermissions(file);
            assertTrue(mode.contains(PosixFilePermission.OWNER_READ));
            assertTrue(mode.contains(PosixFilePermission.OWNER_WRITE));
            assertFalse(mode.contains(PosixFilePermission.GROUP_READ));
            assertFalse(mode.contains(PosixFilePermission.OTHERS_READ));
        } catch (UnsupportedOperationException ignored) {
            // Non-POSIX filesystem in the test runner.
        }
        try (Stream<Path> entries = Files.list(tempDir)) {
            assertFalse(entries.anyMatch(path -> path.getFileName().toString().endsWith(".tmp")));
        }
    }

    @Test
    void refusesUnsafeRuntimeIdsAndMalformedFilesWithoutEchoingSecrets() throws IOException {
        assertThrows(IllegalArgumentException.class,
            () -> RuntimeCredentialStore.pathFor(tempDir, "../escape"));
        assertThrows(IllegalArgumentException.class,
            () -> RuntimeCredentialStore.pathFor(tempDir, "a/b"));
        assertThrows(IllegalArgumentException.class,
            () -> RuntimeCredentialStore.pathFor(tempDir, ""));
        assertThrows(IllegalArgumentException.class,
            () -> new RuntimeCredentialStore(null));

        Path file = tempDir.resolve("bad.json");
        Files.writeString(file, "{\"runtimeId\":\"3\"}");
        IOException error = assertThrows(IOException.class,
            () -> new RuntimeCredentialStore(file).load());
        assertFalse(error.getMessage().contains("3"));

        Path secretFile = tempDir.resolve("secret.json");
        Files.writeString(secretFile, "not-json-rt_super_secret_value");
        IOException parseError = assertThrows(IOException.class,
            () -> new RuntimeCredentialStore(secretFile).load());
        assertFalse(parseError.getMessage().contains("rt_super_secret_value"));
    }

    @Test
    void computesRefreshByExpiryMargin() {
        Instant now = Instant.parse("2026-12-30T00:00:00Z");
        RuntimeCredentialStore.Credential fresh = new RuntimeCredentialStore.Credential(
            "3", "rt_x", now.plus(Duration.ofHours(1)));
        RuntimeCredentialStore.Credential near = new RuntimeCredentialStore.Credential(
            "3", "rt_x", now.plus(Duration.ofMinutes(5)));
        RuntimeCredentialStore.Credential missing = new RuntimeCredentialStore.Credential(
            "3", "rt_x", null);

        assertFalse(fresh.needsRefresh(now, Duration.ofMinutes(10)));
        assertTrue(near.needsRefresh(now, Duration.ofMinutes(10)));
        assertTrue(missing.needsRefresh(now, Duration.ofMinutes(10)));
        assertEquals("rt_x", fresh.token());
        assertDoesNotThrow(() -> fresh.token().length());
    }
}
