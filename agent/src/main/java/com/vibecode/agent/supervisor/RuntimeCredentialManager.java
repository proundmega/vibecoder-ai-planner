package com.vibecode.agent.supervisor;

import com.vibecode.agent.service.RuntimeApi;
import com.vibecode.agent.service.RuntimeCredentialStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Objects;

/**
 * Obtains and stores per-runtime credentials for the supervisor's declared
 * runtimes (fg-177).
 *
 * <p>The node credential authenticates this control-plane call; the returned
 * secret is written to a 0600 per-runtime file and only the file path is passed
 * to the child. A child falls back to the legacy node credential + header when
 * no runtime credential file is present, preserving compatibility with older
 * backends/tests. Set {@code AGENT_RUNTIME_CREDENTIALS_ENABLED=false} as a
 * rollback kill switch.</p>
 */
public final class RuntimeCredentialManager {

    private static final Logger log = LoggerFactory.getLogger(RuntimeCredentialManager.class);
    static final Duration DEFAULT_REFRESH_MARGIN = Duration.ofMinutes(10);
    private static final int DEFAULT_REFRESH_MARGIN_SECONDS = 600;

    private RuntimeCredentialManager() {
    }

    public static boolean enabled(Map<String, String> env) {
        String raw = env == null ? null : env.get("AGENT_RUNTIME_CREDENTIALS_ENABLED");
        if (raw == null || raw.isBlank()) return true;
        String value = raw.trim().toLowerCase();
        return !(value.equals("0") || value.equals("false") || value.equals("off") || value.equals("no"));
    }

    /**
     * Resolve the directory where per-runtime credential files live.
     * {@code AGENT_RUNTIME_CREDENTIAL_DIR} wins; otherwise a sibling
     * {@code runtime-credentials} directory beside the node credentials file.
     */
    public static Path directory(Map<String, String> env) {
        if (env == null) return null;
        String explicit = env.get("AGENT_RUNTIME_CREDENTIAL_DIR");
        if (explicit != null && !explicit.isBlank()) {
            return Path.of(explicit.trim()).toAbsolutePath();
        }
        String nodeCredentials = env.get("AGENT_CREDENTIALS_FILE");
        if (nodeCredentials == null || nodeCredentials.isBlank()) return null;
        Path nodePath = Path.of(nodeCredentials.trim()).toAbsolutePath();
        Path parent = nodePath.getParent();
        if (parent == null) return null;
        return parent.resolve("runtime-credentials");
    }

    public static Path directory() {
        return directory(System.getenv());
    }

    /** Path for a runtime's credential file when the file already exists. */
    public static Path existingCredentialFile(Path directory, Long runtimeId) {
        if (directory == null || runtimeId == null) return null;
        Path path;
        try {
            path = RuntimeCredentialStore.pathFor(directory, String.valueOf(runtimeId));
        } catch (IllegalArgumentException e) {
            return null;
        }
        return Files.isRegularFile(path) ? path : null;
    }

    static Duration refreshMargin() {
        String raw = System.getenv("AGENT_RUNTIME_CREDENTIAL_REFRESH_MARGIN_SECONDS");
        if (raw == null || raw.isBlank()) return DEFAULT_REFRESH_MARGIN;
        try {
            long seconds = Long.parseLong(raw.trim());
            if (seconds < 0) return DEFAULT_REFRESH_MARGIN;
            return Duration.ofSeconds(Math.min(seconds, 24 * 60 * 60));
        } catch (NumberFormatException e) {
            return DEFAULT_REFRESH_MARGIN;
        }
    }

    /**
     * Ensure each declared runtime has a fresh credential file. Rotates when
     * the file is missing, malformed, bound to another runtime id, or within
     * the refresh margin. Returns the number of newly stored credentials.
     * Individual issuance failures are logged without secrets and leave the
     * child on the legacy credential path instead of crashing the supervisor.
     */
    public static int sync(RuntimeApi api, Map<String, Long> runtimeIds, Path directory) {
        return sync(api, runtimeIds, directory, Instant.now(), refreshMargin(),
            enabled(System.getenv()));
    }

    static int sync(RuntimeApi api, Map<String, Long> runtimeIds, Path directory,
                    Instant now, Duration margin, boolean enabled) {
        if (!enabled || api == null || directory == null || runtimeIds == null) return 0;
        int stored = 0;
        for (Map.Entry<String, Long> entry : runtimeIds.entrySet()) {
            Long runtimeId = entry.getValue();
            if (runtimeId == null) continue;
            String id = String.valueOf(runtimeId);
            Path file;
            try {
                file = RuntimeCredentialStore.pathFor(directory, id);
            } catch (IllegalArgumentException e) {
                log.warn("Skipping runtime credential for invalid runtime id");
                continue;
            }
            RuntimeCredentialStore store = new RuntimeCredentialStore(file);
            if (store.exists()) {
                try {
                    RuntimeCredentialStore.Credential existing = store.load();
                    if (Objects.equals(existing.runtimeId(), id)
                            && !existing.needsRefresh(now, margin)) {
                        continue;
                    }
                } catch (IOException e) {
                    log.warn("Replacing unreadable runtime credential file for runtime {}", id);
                }
            }
            try {
                RuntimeApi.IssuedRuntimeCredential issued =
                    api.issueRuntimeCredential(id);
                if (issued == null || issued.token() == null || issued.token().isBlank()) {
                    continue;
                }
                store.save(new RuntimeCredentialStore.Credential(id, issued.token(), issued.expiresAt()));
                stored++;
                log.info("Stored per-runtime credential for runtime {} (expiresAt={})",
                    id, issued.expiresAt());
            } catch (Exception e) {
                // Never log the token; HTTP errors only carry the status.
                log.warn("Could not obtain per-runtime credential for runtime {}: {}",
                    id, e.getMessage());
            }
        }
        return stored;
    }
}
