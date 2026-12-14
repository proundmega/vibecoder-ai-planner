package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.ApiService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * fg-139: the merger runtime's merge-only client (FR2/FR4).
 *
 * <p>A merger can read the latest autonomy decision, call the D11 final-diff
 * re-score and request one merge through the backend merge queue. It has no
 * edit, push, review, estimate or approval operations: the backend also
 * enforces that role server-side with the node/runtime identity, and it
 * re-checks policy, actor separation, SHA, queue and final-diff before a merge
 * happens.</p>
 *
 * <p>The merge request is only attempted after an {@code allow} decision and a
 * clean {@code allow} final-diff result for the same reviewed SHA. Any error,
 * downgrade, missing SHA or moved head fails closed and leaves the ticket to a
 * human.</p>
 */
public final class AutoMergeClient {

    private static final Logger log = LoggerFactory.getLogger(AutoMergeClient.class);

    static final String ALLOW = "allow";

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
     * Read the latest autonomy decision row for a ticket. Backend errors fail
     * closed at the caller and never trigger a merge.
     */
    public Map<String, Object> readDecision(long ticketId) throws IOException {
        return latestDecision(apiService.getAutonomyState(ticketId));
    }

    /** Call the D11 final-diff re-score for the ticket's reviewed SHA. */
    public Map<String, Object> runFinalDiff(long ticketId) throws IOException {
        return apiService.runFinalDiff(ticketId);
    }

    /**
     * Request a merge pinned to the reviewed head SHA. The backend merge route
     * still re-checks the allow decision, role, policy and merge queue.
     */
    public Map<String, Object> requestMerge(long ticketId, String expectedHeadSha)
        throws IOException {
        if (expectedHeadSha == null || expectedHeadSha.isBlank()) {
            throw new IllegalArgumentException("expectedHeadSha is required for a merge request");
        }
        return apiService.requestReviewMerge(ticketId, expectedHeadSha);
    }

    /**
     * End-to-end merger step: read decision -> final-diff re-score -> merge
     * request. Every failure path returns BLOCKED and makes no merge request.
     */
    public AttemptResult attemptMerge(long ticketId) {
        if (ticketId <= 0) {
            return AttemptResult.blocked("invalid_ticket");
        }
        Map<String, Object> state;
        try {
            state = apiService.getAutonomyState(ticketId);
        } catch (IOException | RuntimeException error) {
            log.debug("Could not read autonomy state for ticket {}: {}",
                ticketId, safe(error));
            return AttemptResult.blocked("decision_error");
        }
        Map<String, Object> killSwitch = asMap(state == null ? null : state.get("killSwitch"));
        if (killSwitch != null && Boolean.TRUE.equals(killSwitch.get("active"))) {
            return AttemptResult.blocked("kill_switch");
        }
        Map<String, Object> decision = latestDecision(state);
        String decisionValue = text(decision.get("decision"));
        if (!ALLOW.equalsIgnoreCase(decisionValue == null ? "" : decisionValue)) {
            return AttemptResult.blocked("decision_not_allow")
                .withDecision(decision);
        }
        String reviewedSha = firstText(
            decision.get("reviewed_sha"),
            decision.get("reviewedSha"),
            state == null ? null : state.get("reviewedSha"),
            state == null ? null : state.get("reviewed_sha"));
        if (reviewedSha == null) {
            return AttemptResult.blocked("reviewed_sha_missing")
                .withDecision(decision);
        }

        Map<String, Object> finalDiff;
        try {
            finalDiff = apiService.runFinalDiff(ticketId);
        } catch (IOException | RuntimeException error) {
            log.debug("Final-diff re-score failed for ticket {}: {}",
                ticketId, safe(error));
            return AttemptResult.blocked("final_diff_error")
                .withDecision(decision)
                .withReviewedSha(reviewedSha);
        }
        String finalDecision = text(finalDiff == null ? null : finalDiff.get("decision"));
        if (!ALLOW.equalsIgnoreCase(finalDecision == null ? "" : finalDecision)) {
            return AttemptResult.blocked("final_diff_not_allow")
                .withDecision(decision)
                .withReviewedSha(reviewedSha)
                .withFinalDiff(finalDiff);
        }
        String finalSha = firstText(
            finalDiff == null ? null : finalDiff.get("reviewedSha"),
            finalDiff == null ? null : finalDiff.get("reviewed_sha"),
            finalDiff == null ? null : finalDiff.get("headSha"),
            finalDiff == null ? null : finalDiff.get("head_sha"));
        if (finalSha != null && !finalSha.equalsIgnoreCase(reviewedSha)) {
            return AttemptResult.blocked("final_diff_sha_mismatch")
                .withDecision(decision)
                .withReviewedSha(reviewedSha)
                .withFinalDiff(finalDiff);
        }

        Map<String, Object> merge;
        try {
            merge = apiService.requestReviewMerge(ticketId, reviewedSha);
        } catch (IOException | RuntimeException error) {
            log.debug("Merge request failed for ticket {}: {}",
                ticketId, safe(error));
            return AttemptResult.blocked("merge_error")
                .withDecision(decision)
                .withReviewedSha(reviewedSha)
                .withFinalDiff(finalDiff);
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
            decision, finalDiff == null ? Map.of() : finalDiff,
            merge == null ? Map.of() : merge);
    }

    private static Map<String, Object> latestDecision(Map<String, Object> state) {
        if (state == null) {
            return Map.of();
        }
        Object direct = state.get("decision");
        if (direct instanceof Map<?, ?> map) {
            Map<String, Object> copy = asMap(map);
            if (copy != null && !copy.isEmpty()) {
                return copy;
            }
        }
        if (direct instanceof String value && !value.isBlank()) {
            Map<String, Object> copy = new LinkedHashMap<>();
            copy.put("decision", value);
            Object sha = firstText(state.get("reviewedSha"), state.get("reviewed_sha"));
            if (sha != null) {
                copy.put("reviewed_sha", sha);
            }
            return copy;
        }
        Object decisions = state.get("decisions");
        if (decisions instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof Map<?, ?> map) {
                    Map<String, Object> row = asMap(map);
                    if (row != null && text(row.get("decision")) != null) {
                        return row;
                    }
                }
            }
        }
        return Map.of();
    }

    private static Map<String, Object> asMap(Object value) {
        if (!(value instanceof Map<?, ?> map)) {
            return null;
        }
        Map<String, Object> copy = new LinkedHashMap<>();
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            copy.put(String.valueOf(entry.getKey()), entry.getValue());
        }
        return copy;
    }

    private static String firstText(Object... values) {
        for (Object value : values) {
            String text = text(value);
            if (text != null) {
                return text;
            }
        }
        return null;
    }

    private static String text(Object value) {
        if (value == null) {
            return null;
        }
        String text = String.valueOf(value).trim();
        return text.isEmpty() ? null : text;
    }

    private static String safe(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        return message == null || message.isBlank()
            ? error.getClass().getSimpleName()
            : message;
    }

    public enum Status {
        BLOCKED,
        REQUESTED,
        QUEUED,
        MERGED
    }

    /** Result of one merger attempt; blocked attempts never requested a merge. */
    public record AttemptResult(
        Status status,
        String reason,
        String reviewedSha,
        Map<String, Object> decision,
        Map<String, Object> finalDiff,
        Map<String, Object> merge
    ) {
        public AttemptResult {
            decision = immutableCopy(decision);
            finalDiff = immutableCopy(finalDiff);
            merge = immutableCopy(merge);
        }

        private static Map<String, Object> immutableCopy(Map<String, Object> value) {
            if (value == null || value.isEmpty()) {
                return Map.of();
            }
            return Collections.unmodifiableMap(new LinkedHashMap<>(value));
        }

        static AttemptResult blocked(String reason) {
            return new AttemptResult(Status.BLOCKED, reason, null, Map.of(), Map.of(), Map.of());
        }

        public boolean blocked() {
            return status == Status.BLOCKED;
        }

        AttemptResult withDecision(Map<String, Object> value) {
            return new AttemptResult(status, reason, reviewedSha, value, finalDiff, merge);
        }

        AttemptResult withReviewedSha(String value) {
            return new AttemptResult(status, reason, value, decision, finalDiff, merge);
        }

        AttemptResult withFinalDiff(Map<String, Object> value) {
            return new AttemptResult(status, reason, reviewedSha, decision, value, merge);
        }
    }
}
