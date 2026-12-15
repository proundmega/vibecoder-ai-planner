package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.ApiService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * fg-139: the merger runtime's merge-only client (FR2/FR4).
 *
 * <p>A merger requests one merge through the backend merge queue, pinned to
 * the ticket's reviewed head SHA. It has no edit, push, review, estimate or
 * approval operations: the backend enforces the merger role server-side with
 * the node/runtime identity, and {@code AutoMergeService.requestMerge}
 * re-checks policy, actor separation, the reviewed SHA, the final-diff
 * re-score, the daily cap and the merge queue before any provider merge.</p>
 *
 * <p>The D11 final-diff re-score and the {@code allow} decision are recorded
 * by that same backend call; the merger credential is not granted the
 * reviewer-only autonomy read/final-diff routes. Any error or backend
 * rejection returns {@link Status#BLOCKED} and leaves the ticket to a
 * human.</p>
 */
public final class AutoMergeClient {

    private static final Logger log = LoggerFactory.getLogger(AutoMergeClient.class);

    private final ApiService apiService;

    public AutoMergeClient(AgentConfig config, ApiService apiService) {
        if (config == null) {
            throw new IllegalArgumentException("AgentConfig is required");
        }
        if (apiService == null) {
            throw new IllegalArgumentException("ApiService is required");
        }
        if (!config.isMerger()) {
            throw new IllegalStateException(
                "AutoMergeClient is only available to a merger runtime");
        }
        this.apiService = apiService;
    }

    /**
     * Request a merge pinned to the reviewed head SHA. The backend merge route
     * still re-checks the merger role/grant, policy, kill switch, actor
     * separation, allow decision, final-diff re-score and queue.
     */
    public Map<String, Object> requestMerge(long ticketId, String expectedHeadSha)
        throws IOException {
        if (expectedHeadSha == null || expectedHeadSha.isBlank()) {
            throw new IllegalArgumentException("expectedHeadSha is required for a merge request");
        }
        return apiService.requestReviewMerge(ticketId, expectedHeadSha.trim());
    }

    /**
     * End-to-end merger step: request the merge for the reviewed SHA. Every
     * backend rejection or error returns BLOCKED and the provider merge never
     * runs.
     */
    public AttemptResult attemptMerge(long ticketId, String expectedHeadSha) {
        if (ticketId <= 0) {
            return AttemptResult.blocked("invalid_ticket", null);
        }
        if (expectedHeadSha == null || expectedHeadSha.isBlank()) {
            return AttemptResult.blocked("reviewed_sha_missing", null);
        }
        String reviewedSha = expectedHeadSha.trim();
        Map<String, Object> merge;
        try {
            merge = apiService.requestReviewMerge(ticketId, reviewedSha);
        } catch (IOException | RuntimeException error) {
            log.debug("Merge request failed for ticket {}: {}",
                ticketId, safe(error));
            return AttemptResult.blocked("merge_error", reviewedSha);
        }
        Status status;
        if (Boolean.TRUE.equals(merge == null ? null : merge.get("queued"))) {
            status = Status.QUEUED;
        } else if (Boolean.TRUE.equals(merge == null ? null : merge.get("merged"))
                || Boolean.TRUE.equals(merge == null ? null : merge.get("alreadyMerged"))) {
            status = Status.MERGED;
        } else {
            status = Status.REQUESTED;
        }
        return new AttemptResult(status, null, reviewedSha,
            merge == null ? Map.of() : merge);
    }

    private static String safe(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        return RedactionRegistry.redact(message == null || message.isBlank()
            ? error.getClass().getSimpleName()
            : message);
    }

    public enum Status {
        BLOCKED,
        REQUESTED,
        QUEUED,
        MERGED
    }

    /** Result of one merger attempt; blocked attempts never merged. */
    public record AttemptResult(
        Status status,
        String reason,
        String reviewedSha,
        Map<String, Object> merge
    ) {
        public AttemptResult {
            merge = immutableCopy(merge);
        }

        private static Map<String, Object> immutableCopy(Map<String, Object> value) {
            if (value == null || value.isEmpty()) {
                return Map.of();
            }
            return Collections.unmodifiableMap(new LinkedHashMap<>(value));
        }

        static AttemptResult blocked(String reason, String reviewedSha) {
            return new AttemptResult(
                Status.BLOCKED, reason, reviewedSha, Map.of());
        }

        public boolean blocked() {
            return status == Status.BLOCKED;
        }
    }
}
