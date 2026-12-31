package com.vibecode.agent.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermission;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Persists one backend-issued per-runtime credential ({@code rt_…}) in a
 * supervisor-managed file.
 *
 * <p>Writes are atomic (temp file + move) and the file mode is narrowed to
 * 0600, matching {@link AgentCredentialStore}. The token is never included in
 * logs, prompts, process arguments or exception messages; {@link Credential}
 * redacts it in {@code toString()}. A child reads the fresh file on each
 * request so a supervisor rotation propagates without a restart.</p>
 */
public class RuntimeCredentialStore {

    private static final ObjectMapper MAPPER = new ObjectMapper().registerModule(new JavaTimeModule());
    private static final Pattern SAFE_RUNTIME_ID = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");

    private final Path path;

    public RuntimeCredentialStore(Path path) {
        if (path == null) throw new IllegalArgumentException("path is required");
        this.path = path.toAbsolutePath();
    }

    public Path path() {
        return path;
    }

    public boolean exists() {
        return Files.isRegularFile(path);
    }

    /**
     * Remove the local credential file so the supervisor can issue a fresh
     * credential on its next sync (401/revoke invalidate or rollback sweep).
     */
    public boolean invalidate() {
        try {
            return Files.deleteIfExists(path);
        } catch (IOException e) {
            return false;
        }
    }

    public static Path pathFor(Path directory, String runtimeId) {
        if (directory == null) throw new IllegalArgumentException("directory is required");
        if (runtimeId == null || !SAFE_RUNTIME_ID.matcher(runtimeId).matches()
                || runtimeId.equals(".") || runtimeId.equals("..")) {
            throw new IllegalArgumentException("invalid runtime id for credential file");
        }
        return directory.resolve("runtime-" + runtimeId + ".json");
    }

    public Credential load() throws IOException {
        JsonNode node = MAPPER.readTree(Files.readString(path, StandardCharsets.UTF_8));
        String runtimeId = text(node, "runtimeId");
        String token = text(node, "token");
        Instant expiresAt = instant(node, "expiresAt");
        return new Credential(runtimeId, token, expiresAt);
    }

    public void save(Credential credential) throws IOException {
        if (credential == null || credential.runtimeId() == null
                || !SAFE_RUNTIME_ID.matcher(credential.runtimeId()).matches()) {
            throw new IOException("Runtime credential is missing a valid runtime id");
        }
        if (credential.token() == null || credential.token().isBlank()) {
            throw new IOException("Runtime credential is missing a token");
        }
        Path parent = path.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("runtimeId", credential.runtimeId());
        json.put("token", credential.token());
        json.put("expiresAt", credential.expiresAt() == null ? null : credential.expiresAt().toString());
        Path tmp = Files.createTempFile(parent, ".runtime-credential", ".tmp");
        try {
            Files.writeString(tmp, MAPPER.writeValueAsString(json), StandardCharsets.UTF_8);
            restrictPermissions(tmp);
            try {
                Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException e) {
                Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING);
            }
            restrictPermissions(path);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    private static void restrictPermissions(Path file) {
        try {
            Set<PosixFilePermission> mode = EnumSet.of(
                PosixFilePermission.OWNER_READ,
                PosixFilePermission.OWNER_WRITE);
            Files.setPosixFilePermissions(file, mode);
        } catch (UnsupportedOperationException | IOException ignored) {
            // Non-POSIX filesystems: the volume permissions are the operator's
            // responsibility; never fail startup because chmod is unavailable.
        }
    }

    private static String text(JsonNode node, String field) throws IOException {
        JsonNode value = node.get(field);
        if (value == null || value.isNull() || value.asText().isBlank()) {
            throw new IOException("Runtime credential file is missing " + field);
        }
        return value.asText();
    }

    private static Instant instant(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull() || value.asText().isBlank()) return null;
        try {
            return Instant.parse(value.asText());
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** One runtime credential. The token is redacted from {@code toString()}. */
    public record Credential(String runtimeId, String token, Instant expiresAt) {

        public boolean needsRefresh(Instant now, Duration margin) {
            if (expiresAt == null) return true;
            Instant effectiveNow = now == null ? Instant.now() : now;
            Duration effectiveMargin = margin == null ? Duration.ZERO : margin;
            return !effectiveNow.plus(effectiveMargin).isBefore(expiresAt);
        }

        @Override
        public String toString() {
            return "Credential[runtimeId=" + runtimeId + ", token=<redacted>, expiresAt="
                + expiresAt + "]";
        }
    }
}
