package com.vibecode.agent.service;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.RedactionRegistry;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * fg-140: typed backend broker client for Jenkins CI status/log context.
 *
 * <p>Runtimes never receive Jenkins URLs, tokens or webhook secrets. A worker
 * runtime may request an idempotent trigger/retry; worker and reviewer
 * runtimes may read status and bounded redacted log excerpts. Reviewer
 * trigger calls are refused locally and the backend enforces the same rule.
 * Every call fails soft (returns empty/null) when CI is disabled or the
 * backend/Jenkins is unavailable.</p>
 */
public final class CiClient {

    static final int DEFAULT_MAX_EXCERPT_CHARS = 8_000;
    static final int DEFAULT_LOG_LIMIT = 2_048;
    static final int MIN_LOG_LIMIT = 256;
    static final int MAX_LOG_LIMIT = 8_192;
    private static final int MAX_BUILDS = 20;

    private final ApiService apiService;
    private final String role;
    private final int maxExcerptChars;
    private final int logLimit;

    public CiClient(ApiService apiService, AgentConfig config) {
        this(apiService, config == null ? null : config.getRole());
    }

    public CiClient(ApiService apiService, String role) {
        this(
            apiService,
            role,
            boundedEnv("CI_CONTEXT_MAX_CHARS", DEFAULT_MAX_EXCERPT_CHARS, 256, 32_000),
            boundedEnv("CI_LOG_FETCH_LIMIT", DEFAULT_LOG_LIMIT, MIN_LOG_LIMIT, MAX_LOG_LIMIT)
        );
    }

    CiClient(ApiService apiService, String role, int maxExcerptChars, int logLimit) {
        if (apiService == null) {
            throw new IllegalArgumentException("apiService is required");
        }
        this.apiService = apiService;
        this.role = role == null ? "" : role.trim().toLowerCase();
        this.maxExcerptChars = Math.max(128, Math.min(maxExcerptChars, 32_000));
        this.logLimit = Math.max(MIN_LOG_LIMIT, Math.min(logLimit, MAX_LOG_LIMIT));
    }

    static int boundedEnv(String name, int fallback, int min, int max) {
        String raw = System.getenv(name);
        if (raw == null || raw.isBlank()) return fallback;
        try {
            int parsed = Integer.parseInt(raw.trim());
            return Math.max(min, Math.min(parsed, max));
        } catch (NumberFormatException error) {
            return fallback;
        }
    }

    boolean isWorker() {
        return "worker".equals(role);
    }

    boolean canRead() {
        return isWorker() || "reviewer".equals(role);
    }

    /**
     * Request an idempotent worker trigger/retry for a ticket head. Reviewer,
     * planner and merger runtimes are refused before any request is sent.
     */
    public Map<String, Object> triggerRetry(long ticketId, String job, String sha) {
        if (!isWorker() || ticketId <= 0) {
            return null;
        }
        try {
            return apiService.triggerCiBuild(ticketId, job, sha);
        } catch (IOException | RuntimeException error) {
            // CI is optional for the harness flow; never fail a ticket run.
            return null;
        }
    }

    /**
     * Build a bounded, redacted CI context excerpt for prompt injection.
     * Returns null when CI is disabled/empty/unavailable or the runtime role
     * is not allowed to read CI results.
     */
    public String buildContext(long ticketId, String headSha) {
        if (!canRead() || ticketId <= 0) {
            return null;
        }
        try {
            Map<String, Object> listed = apiService.listCiBuilds(ticketId, MAX_BUILDS, 0);
            if (listed == null) return null;
            // Fail closed unless the backend reports both configured and enabled.
            if (!enabledFlag(listed.get("configured")) || !enabledFlag(listed.get("enabled"))) {
                return null;
            }
            Object rawBuilds = listed.get("builds");
            if (!(rawBuilds instanceof List<?> builds) || builds.isEmpty()) {
                return null;
            }
            Map<?, ?> build = selectBuild(builds, headSha);
            if (build == null) {
                return null;
            }
            String buildId = text(build.get("id"));
            if (buildId == null || buildId.isBlank()) {
                return null;
            }
            StringBuilder context = new StringBuilder();
            context.append("CI check: ").append(safe(text(build.get("checkName"))))
                .append("\nStatus: ").append(safe(text(build.get("status"))))
                .append("\nJob: ").append(safe(text(build.get("jobPath"))))
                .append("\nHead SHA: ").append(safe(text(build.get("headSha"))));
            String buildNumber = text(build.get("buildNumber"));
            if (buildNumber != null && !buildNumber.isBlank()) {
                context.append("\nBuild number: ").append(safe(buildNumber));
            }
            String queueId = text(build.get("queueId"));
            if (queueId != null && !queueId.isBlank()) {
                context.append("\nQueue id: ").append(safe(queueId));
            }
            String errorCode = text(build.get("errorCode"));
            if (errorCode != null && !errorCode.isBlank()) {
                context.append("\nError code: ").append(safe(errorCode));
            }
            String errorMessage = text(build.get("errorMessage"));
            if (errorMessage != null && !errorMessage.isBlank()) {
                context.append("\nError: ").append(safe(errorMessage));
            }
            if (buildNumber != null && !buildNumber.isBlank()) {
                String logs = fetchExcerpt(ticketId, buildId);
                if (logs != null && !logs.isBlank()) {
                    context.append("\nConsole excerpt (redacted):\n").append(logs);
                }
            }
            return bound(RedactionRegistry.redact(context.toString()));
        } catch (IOException | RuntimeException error) {
            return null;
        }
    }

    private String fetchExcerpt(long ticketId, String buildId) {
        try {
            Map<String, Object> page = apiService.getCiBuildLogs(
                ticketId, buildId, 0, logLimit);
            if (page == null) return null;
            String text = text(page.get("text"));
            if (text == null) return null;
            return RedactionRegistry.redact(text);
        } catch (IOException | RuntimeException error) {
            return null;
        }
    }

    private static Map<?, ?> selectBuild(List<?> builds, String headSha) {
        String wanted = headSha == null ? "" : headSha.trim().toLowerCase();
        Map<?, ?> latest = null;
        for (Object raw : builds) {
            if (!(raw instanceof Map<?, ?> build)) continue;
            if (latest == null) latest = build;
            if (wanted.isBlank()) continue;
            String sha = text(build.get("headSha"));
            if (sha != null && sha.trim().toLowerCase().equals(wanted)) {
                return build;
            }
        }
        // A non-blank head SHA must match exactly; never fall back to a stale
        // build for some other commit.
        return wanted.isBlank() ? latest : null;
    }

    private static boolean enabledFlag(Object value) {
        if (value instanceof Boolean bool) return bool;
        if (value instanceof Number number) return number.intValue() == 1;
        if (value instanceof String text) {
            String normalized = text.trim();
            return "true".equalsIgnoreCase(normalized) || "1".equals(normalized);
        }
        return false;
    }

    private String bound(String value) {
        if (value == null) return null;
        if (value.length() <= maxExcerptChars) return value;
        return value.substring(0, maxExcerptChars) + "\n[CI context truncated]";
    }

    private static String safe(String value) {
        if (value == null) return "";
        String singleLine = value.replace('\r', ' ').replace('\n', ' ');
        return singleLine.length() > 500 ? singleLine.substring(0, 500) + "[truncated]" : singleLine;
    }

    private static String text(Object value) {
        return value == null ? null : String.valueOf(value);
    }
}
