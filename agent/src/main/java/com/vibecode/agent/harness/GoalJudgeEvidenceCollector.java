package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Function;

/**
 * fg-161/fg-166/fg-174: thread-safe completion-judge evidence collector shared
 * by the ticket-level (taskless) and task-boundary judge paths.
 *
 * <p>Owns the bounded, redacted evidence snapshot handed to the tool-less
 * judge: a bounded completion-claim tail, bounded command-outcome and key
 * tool-result lists, and deduped terminal tool call ids. Redaction is injected
 * and always runs before any truncation so a credential that straddles a bound
 * cannot survive as a partial token.</p>
 */
public final class GoalJudgeEvidenceCollector {

    static final int MAX_COMPLETION_CLAIM_CHARS = 8_000;
    static final int MAX_EVIDENCE_ENTRIES = 20;
    static final int MAX_RECORDED_CALL_IDS = 200;
    static final int MAX_TOOL_ENTRY_CHARS = 500;
    static final int MAX_TOOL_OUTPUT_CHARS = 400;
    static final String TRUNCATED_SUFFIX = " [truncated]";

    private final Object lock = new Object();
    private final Function<String, String> redactor;
    private String completionClaim = "";
    private final List<String> commandOutcomes = new ArrayList<>();
    private final List<String> keyToolResults = new ArrayList<>();
    private final Set<String> recordedToolCalls = new LinkedHashSet<>();

    public GoalJudgeEvidenceCollector(Function<String, String> redactor) {
        this.redactor = redactor == null
            ? SecretRedactor.patternsOnly()::redact
            : redactor;
    }

    /**
     * Immutable view of the evidence captured for the next judge request.
     */
    public record Snapshot(
        String completionClaim,
        List<String> commandOutcomes,
        List<String> keyToolResults
    ) {
        public Snapshot {
            commandOutcomes = commandOutcomes == null
                ? List.of() : List.copyOf(commandOutcomes);
            keyToolResults = keyToolResults == null
                ? List.of() : List.copyOf(keyToolResults);
        }
    }

    /**
     * Observe one worker-session harness event. Terminal tool events update
     * the bounded outcome/tool lists (deduped by call id); assistant text
     * updates the bounded completion-claim tail.
     */
    public void observe(HarnessEvent event) {
        if (event == null || event.payload() == null) {
            return;
        }
        JsonNode payload = event.payload();
        OpenCodeUsage.ToolCall call = OpenCodeUsage.toolCall(payload);
        if (call != null) {
            String status = toolStatus(payload);
            boolean terminal = call.failed()
                || "completed".equalsIgnoreCase(status)
                || "error".equalsIgnoreCase(status)
                || "failed".equalsIgnoreCase(status);
            if (!terminal) {
                return;
            }
            synchronized (lock) {
                String callId = call.callId();
                if (callId != null && !callId.isBlank()) {
                    if (!recordedToolCalls.add(callId)) {
                        return;
                    }
                    if (recordedToolCalls.size() > MAX_RECORDED_CALL_IDS) {
                        var iterator = recordedToolCalls.iterator();
                        if (iterator.hasNext()) {
                            iterator.next();
                            iterator.remove();
                        }
                    }
                }
                String summary = bounded(
                    redact(toolEvidenceSummary(call, payload, redactor)),
                    MAX_TOOL_ENTRY_CHARS);
                List<String> target = call.command() != null && !call.command().isBlank()
                    ? commandOutcomes
                    : keyToolResults;
                target.add(summary);
                while (target.size() > MAX_EVIDENCE_ENTRIES) {
                    target.remove(0);
                }
            }
            return;
        }
        String evidenceText = assistantEvidenceText(event);
        if (evidenceText != null && !evidenceText.isBlank()) {
            recordCompletionClaim(evidenceText);
        }
    }

    /**
     * Record the worker's latest completion claim, redacted before the bounded
     * tail is selected.
     */
    public void recordCompletionClaim(String text) {
        if (text == null || text.isBlank()) {
            return;
        }
        String redacted = redact(text.trim());
        synchronized (lock) {
            completionClaim = tail(redacted, MAX_COMPLETION_CLAIM_CHARS);
        }
    }

    public void reset() {
        synchronized (lock) {
            completionClaim = "";
            commandOutcomes.clear();
            keyToolResults.clear();
            recordedToolCalls.clear();
        }
    }

    public String completionClaim() {
        synchronized (lock) {
            return completionClaim;
        }
    }

    public List<String> commandOutcomes() {
        synchronized (lock) {
            return List.copyOf(commandOutcomes);
        }
    }

    public List<String> keyToolResults() {
        synchronized (lock) {
            return List.copyOf(keyToolResults);
        }
    }

    public Snapshot snapshot() {
        synchronized (lock) {
            return new Snapshot(
                completionClaim,
                List.copyOf(commandOutcomes),
                List.copyOf(keyToolResults));
        }
    }

    private String redact(String value) {
        return apply(redactor, value);
    }

    public static String toolStatus(JsonNode payload) {
        if (payload == null) {
            return null;
        }
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        String status = firstEvidenceText(part.path("state"), "status");
        if (status == null) {
            status = firstEvidenceText(part, "status");
        }
        if (status == null) {
            status = firstEvidenceText(payload.path("data"), "status");
        }
        if (status == null) {
            status = firstEvidenceText(payload, "status");
        }
        return status;
    }

    public static String toolEvidenceSummary(
        OpenCodeUsage.ToolCall call,
        JsonNode payload,
        Function<String, String> redactor
    ) {
        Function<String, String> safe = safeRedactor(redactor);
        StringBuilder summary = new StringBuilder();
        summary.append(call.tool() == null ? "tool" : apply(safe, call.tool()))
            .append(call.failed() ? " failed" : " completed");
        if (call.command() != null && !call.command().isBlank()) {
            summary.append(" command=").append(apply(safe, call.command()));
        }
        if (call.filePath() != null && !call.filePath().isBlank()) {
            summary.append(" path=").append(apply(safe, call.filePath()));
        }
        String output = toolOutputSnippet(payload, safe);
        if (!output.isBlank()) {
            summary.append(" result=").append(output);
        }
        return summary.toString();
    }

    public static String toolOutputSnippet(
        JsonNode payload,
        Function<String, String> redactor
    ) {
        if (payload == null) {
            return "";
        }
        Function<String, String> safe = safeRedactor(redactor);
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        String text = firstEvidenceText(part.path("state"), "output", "error", "text");
        if (text == null) {
            text = firstEvidenceText(part, "output", "error", "text");
        }
        if (text == null) {
            text = firstEvidenceText(payload.path("data"), "output", "error", "text");
        }
        if (text == null) {
            return "";
        }
        // Redact before whitespace compaction/truncation: truncating raw text
        // first can cut a credential so the pattern no longer matches.
        String compact = apply(safe, text).replaceAll("\\s+", " ").trim();
        return bounded(compact, MAX_TOOL_OUTPUT_CHARS);
    }

    public static String assistantEvidenceText(HarnessEvent event) {
        if (event == null) {
            return null;
        }
        JsonNode payload = event.payload();
        if (payload == null) {
            return null;
        }
        String role = firstEvidenceText(payload.path("properties").path("info"), "role");
        if (role == null) {
            role = firstEvidenceText(payload.path("info"), "role");
        }
        if (role != null && !"assistant".equalsIgnoreCase(role)) {
            return null;
        }
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        if (part.isObject()) {
            String type = part.path("type").asText("");
            if (!type.isBlank() && !"text".equalsIgnoreCase(type)) {
                return null;
            }
            JsonNode text = part.path("text");
            if (text.isTextual()) {
                return text.asText();
            }
        }
        String type = event.type();
        if ("session.text.ended".equals(type)
            || "session.text.ended".equals(payload.path("type").asText(""))) {
            return payload.path("data").path("text").asText("");
        }
        return null;
    }

    private static Function<String, String> safeRedactor(Function<String, String> redactor) {
        return redactor == null ? SecretRedactor.patternsOnly()::redact : redactor;
    }

    private static String apply(Function<String, String> redactor, String value) {
        if (value == null) {
            return "";
        }
        String redacted = redactor == null ? value : redactor.apply(value);
        return redacted == null ? "" : redacted;
    }

    private static String firstEvidenceText(JsonNode node, String... names) {
        if (node == null) {
            return null;
        }
        for (String name : names) {
            String value = node.path(name).asText("");
            if (!value.isBlank()) {
                return value;
            }
        }
        return null;
    }

    private static String bounded(String value, int max) {
        if (value == null) {
            return "";
        }
        return value.length() <= max
            ? value
            : value.substring(0, max) + TRUNCATED_SUFFIX;
    }

    private static String tail(String value, int max) {
        if (value == null) {
            return "";
        }
        return value.length() > max
            ? value.substring(value.length() - max)
            : value;
    }
}
