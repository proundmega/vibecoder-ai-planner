package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.Function;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class GoalJudgeEvidenceCollectorTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String GITHUB_TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz123456";

    private static Function<String, String> patterns() {
        return SecretRedactor.patternsOnly()::redact;
    }

    private static Function<String, String> replace(String token, String replacement) {
        return value -> value == null ? "" : value.replace(token, replacement);
    }

    private static HarnessEvent toolEvent(
        String callId,
        String tool,
        String command,
        String filePath,
        String status,
        String output
    ) {
        ObjectNode root = JSON.createObjectNode();
        root.put("type", "message.part.updated");
        ObjectNode part = root.putObject("properties").putObject("part");
        part.put("type", "tool");
        part.put("tool", tool);
        if (callId != null) {
            part.put("callID", callId);
        }
        ObjectNode state = part.putObject("state");
        if (status != null) {
            state.put("status", status);
        }
        ObjectNode input = state.putObject("input");
        if (command != null) {
            input.put("command", command);
        }
        if (filePath != null) {
            input.put("filePath", filePath);
        }
        if (output != null) {
            state.put("output", output);
        }
        return new HarnessEvent("message.part.updated", root, 0);
    }

    private static HarnessEvent assistantEvent(String role, String partType, String text) {
        ObjectNode root = JSON.createObjectNode();
        root.put("type", "message.part.updated");
        ObjectNode properties = root.putObject("properties");
        if (role != null) {
            properties.putObject("info").put("role", role);
        }
        ObjectNode part = properties.putObject("part");
        if (partType != null) {
            part.put("type", partType);
        }
        if (text != null) {
            part.put("text", text);
        }
        return new HarnessEvent("message.part.updated", root, 0);
    }

    @Test
    @DisplayName("FR2 toolOutputSnippetRedactsBeforeTruncationAtTheBoundary")
    void FR2_toolOutputSnippetRedactsBeforeTruncationAtTheBoundary() {
        String prefix = "x".repeat(380) + " ";
        String rawOutput = prefix + GITHUB_TOKEN + " tail";
        JsonNode payload = toolEvent(
            "call-1", "bash", "npm test", null, "completed", rawOutput).payload();

        String snippet = GoalJudgeEvidenceCollector.toolOutputSnippet(payload, patterns());

        assertEquals(prefix + "[REDACTED] tail", snippet);
        assertFalse(snippet.contains(GITHUB_TOKEN));
        assertFalse(snippet.contains("ghp_"));

        // Without the redaction-before-truncation ordering, the raw 400-char
        // cut would retain a partial "ghp_..." prefix that no longer matches.
        String truncatedRaw = rawOutput.substring(0, 400);
        assertTrue(truncatedRaw.contains("ghp_"));
    }

    @Test
    @DisplayName("FR2 toolEntryRedactsBeforeBoundingAt500Chars")
    void FR2_toolEntryRedactsBeforeBoundingAt500Chars() {
        String token = "SECRET-TOKEN-ZZZ9";
        Function<String, String> redactor = replace(token, "[REDACTED]");
        GoalJudgeEvidenceCollector collector = new GoalJudgeEvidenceCollector(redactor);
        String command = "c".repeat(460) + " " + token;

        collector.observe(toolEvent(
            "call-1", "bash", command, null, "completed", "ok"));

        List<String> outcomes = collector.commandOutcomes();
        assertEquals(1, outcomes.size());
        String entry = outcomes.get(0);
        assertTrue(entry.contains("[REDACTED]"), entry);
        assertFalse(entry.contains(token), entry);
        assertFalse(entry.contains("ZZZ9"), entry);
        assertTrue(entry.length() <= 500 + " [truncated]".length(), entry);
    }

    @Test
    @DisplayName("FR2 completionClaimRedactsBeforeKeepingTheBoundedTail")
    void FR2_completionClaimRedactsBeforeKeepingTheBoundedTail() {
        String token = "SECRET-TOKEN-ZZZ9";
        GoalJudgeEvidenceCollector collector =
            new GoalJudgeEvidenceCollector(replace(token, "[REDACTED]"));
        // 4 chars of the token straddle the start of the 8,000-char tail.
        String text = "a".repeat(100) + token + "b".repeat(7_996);

        collector.recordCompletionClaim(text);

        String claim = collector.completionClaim();
        assertEquals(8_000, claim.length());
        assertTrue(claim.endsWith("b".repeat(7_996)));
        assertFalse(claim.contains("ZZZ9"));
        assertFalse(claim.contains(token));
    }

    @Test
    @DisplayName("FR1 recordedCallIdsDedupeAndEvictAtCap")
    void FR1_recordedCallIdsDedupeAndEvictAtCap() {
        GoalJudgeEvidenceCollector collector = new GoalJudgeEvidenceCollector(patterns());
        collector.observe(toolEvent(
            "call-1", "bash", null, null, "completed", "first"));
        collector.observe(toolEvent(
            "call-1", "bash", null, null, "completed", "second"));
        assertEquals(1, collector.keyToolResults().size());
        assertTrue(collector.keyToolResults().get(0).contains("result=first"));

        for (int i = 1; i <= 201; i++) {
            collector.observe(toolEvent(
                "cap-" + i, "bash", null, null, "completed", "out-" + i));
        }
        List<String> results = collector.keyToolResults();
        assertEquals(20, results.size());
        assertTrue(results.get(19).contains("result=out-201"));

        // cap-1 was the oldest recorded id and was evicted; it is accepted
        // again as a fresh observation, while a still-recorded id is ignored.
        collector.observe(toolEvent(
            "cap-1", "bash", null, null, "completed", "again"));
        assertEquals(20, collector.keyToolResults().size());
        assertTrue(collector.keyToolResults().get(19).contains("result=again"));

        collector.observe(toolEvent(
            "cap-201", "bash", null, null, "completed", "duplicate"));
        assertTrue(collector.keyToolResults().get(19).contains("result=again"));
    }

    @Test
    @DisplayName("FR1 commandOutcomesAndKeyToolResultsAreBoundedTo20Entries")
    void FR1_commandOutcomesAndKeyToolResultsAreBoundedTo20Entries() {
        GoalJudgeEvidenceCollector collector = new GoalJudgeEvidenceCollector(patterns());
        for (int i = 1; i <= 25; i++) {
            collector.observe(toolEvent(
                "cmd-" + i, "bash", "npm test " + i, null, "completed", "ok " + i));
            collector.observe(toolEvent(
                "key-" + i, "sandbox_read", null, "src/File" + i + ".java",
                "completed", "content " + i));
        }
        List<String> outcomes = collector.commandOutcomes();
        List<String> results = collector.keyToolResults();
        assertEquals(20, outcomes.size());
        assertEquals(20, results.size());
        assertTrue(outcomes.get(0).contains("npm test 6"));
        assertTrue(outcomes.get(19).contains("npm test 25"));
        assertTrue(results.get(0).contains("src/File6.java"));
        assertTrue(results.get(19).contains("src/File25.java"));
    }

    @Test
    @DisplayName("FR1 toolStatusHandlesAllPayloadShapes")
    void FR1_toolStatusHandlesAllPayloadShapes() throws Exception {
        assertEquals("completed", GoalJudgeEvidenceCollector.toolStatus(
            JSON.readTree("{\"properties\":{\"part\":{\"state\":{\"status\":\"completed\"}}}}")));
        assertEquals("error", GoalJudgeEvidenceCollector.toolStatus(
            JSON.readTree("{\"part\":{\"state\":{\"status\":\"error\"}}}")));
        assertEquals("failed", GoalJudgeEvidenceCollector.toolStatus(
            JSON.readTree("{\"part\":{\"status\":\"failed\"}}")));
        assertEquals("completed", GoalJudgeEvidenceCollector.toolStatus(
            JSON.readTree("{\"data\":{\"status\":\"completed\"}}")));
        assertEquals("running", GoalJudgeEvidenceCollector.toolStatus(
            JSON.readTree("{\"status\":\"running\"}")));
        assertNull(GoalJudgeEvidenceCollector.toolStatus(
            JSON.readTree("{\"properties\":{\"part\":{}}}")));
        assertNull(GoalJudgeEvidenceCollector.toolStatus(null));
    }

    @Test
    @DisplayName("FR1 toolOutputSnippetReadsAllSupportedResultShapes")
    void FR1_toolOutputSnippetReadsAllSupportedResultShapes() throws Exception {
        Function<String, String> redactor = patterns();
        assertEquals("state output", GoalJudgeEvidenceCollector.toolOutputSnippet(
            JSON.readTree("{\"properties\":{\"part\":{\"state\":{\"output\":\"state output\"}}}}"),
            redactor));
        assertEquals("part error", GoalJudgeEvidenceCollector.toolOutputSnippet(
            JSON.readTree("{\"part\":{\"error\":\"part error\"}}"), redactor));
        assertEquals("part text", GoalJudgeEvidenceCollector.toolOutputSnippet(
            JSON.readTree("{\"properties\":{\"part\":{\"text\":\"part\\n  text\"}}}"), redactor));
        assertEquals("data output", GoalJudgeEvidenceCollector.toolOutputSnippet(
            JSON.readTree("{\"data\":{\"output\":\"data output\"}}"), redactor));
        assertEquals("", GoalJudgeEvidenceCollector.toolOutputSnippet(
            JSON.readTree("{\"properties\":{\"part\":{}}}"), redactor));
        assertEquals("", GoalJudgeEvidenceCollector.toolOutputSnippet(null, redactor));
    }

    @Test
    @DisplayName("FR1 assistantEvidenceTextExtractsOnlyAssistantText")
    void FR1_assistantEvidenceTextExtractsOnlyAssistantText() throws Exception {
        assertEquals("assistant claim", GoalJudgeEvidenceCollector.assistantEvidenceText(
            assistantEvent("assistant", "text", "assistant claim")));
        assertNull(GoalJudgeEvidenceCollector.assistantEvidenceText(
            assistantEvent("user", "text", "user claim")));
        assertNull(GoalJudgeEvidenceCollector.assistantEvidenceText(
            assistantEvent("assistant", "tool", "not text")));
        assertEquals("ended text", GoalJudgeEvidenceCollector.assistantEvidenceText(
            new HarnessEvent("session.text.ended", JSON.readTree(
                "{\"type\":\"session.text.ended\",\"data\":{\"text\":\"ended text\"}}"), 0)));
        assertEquals("payload ended", GoalJudgeEvidenceCollector.assistantEvidenceText(
            new HarnessEvent("other", JSON.readTree(
                "{\"type\":\"session.text.ended\",\"data\":{\"text\":\"payload ended\"}}"), 0)));
        assertNull(GoalJudgeEvidenceCollector.assistantEvidenceText(null));
    }

    @Test
    @DisplayName("FR1 observeIgnoresNonTerminalToolsAndNonAssistantText")
    void FR1_observeIgnoresNonTerminalToolsAndNonAssistantText() {
        GoalJudgeEvidenceCollector collector = new GoalJudgeEvidenceCollector(patterns());
        collector.observe(toolEvent(
            "running-1", "bash", "npm test", null, "running", "partial"));
        assertEquals(0, collector.commandOutcomes().size());
        assertTrue(collector.completionClaim().isEmpty());

        collector.observe(toolEvent(
            "done-1", "bash", "npm test", null, "completed", "ok"));
        assertEquals(1, collector.commandOutcomes().size());
        assertTrue(collector.commandOutcomes().get(0).contains("npm test"));
        assertTrue(collector.commandOutcomes().get(0).contains("result=ok"));

        collector.observe(assistantEvent("assistant", "text", "  done  "));
        assertEquals("done", collector.completionClaim());

        collector.observe(assistantEvent("user", "text", "ignored"));
        assertEquals("done", collector.completionClaim());
    }

    @Test
    @DisplayName("FR1 snapshotIsIsolatedAndResetClearsStateAndCallIdDedupe")
    void FR1_snapshotIsIsolatedAndResetClearsStateAndCallIdDedupe() {
        GoalJudgeEvidenceCollector collector = new GoalJudgeEvidenceCollector(patterns());
        collector.observe(toolEvent(
            "call-1", "bash", "npm test", null, "completed", "ok"));
        collector.observe(assistantEvent("assistant", "text", "first claim"));
        GoalJudgeEvidenceCollector.Snapshot before = collector.snapshot();
        assertEquals("first claim", before.completionClaim());
        assertEquals(1, before.commandOutcomes().size());
        assertThrows(UnsupportedOperationException.class,
            () -> before.commandOutcomes().add("mutated"));

        collector.observe(toolEvent(
            "call-2", "bash", "npm run lint", null, "completed", "ok"));
        collector.observe(assistantEvent("assistant", "text", "second claim"));
        assertEquals("first claim", before.completionClaim());
        assertEquals(1, before.commandOutcomes().size());
        assertEquals("second claim", collector.completionClaim());
        assertEquals(2, collector.commandOutcomes().size());

        collector.reset();
        assertTrue(collector.completionClaim().isEmpty());
        assertTrue(collector.commandOutcomes().isEmpty());
        assertTrue(collector.keyToolResults().isEmpty());
        GoalJudgeEvidenceCollector.Snapshot empty = collector.snapshot();
        assertTrue(empty.completionClaim().isEmpty());
        assertTrue(empty.commandOutcomes().isEmpty());
        assertTrue(empty.keyToolResults().isEmpty());

        collector.observe(toolEvent(
            "call-1", "bash", "npm test", null, "completed", "after reset"));
        assertEquals(1, collector.commandOutcomes().size());
        assertTrue(collector.commandOutcomes().get(0).contains("after reset"));
    }

    @Test
    @DisplayName("NFR1 collectorIsThreadSafeAndBoundedUnderConcurrentObservation")
    void NFR1_collectorIsThreadSafeAndBoundedUnderConcurrentObservation() throws Exception {
        GoalJudgeEvidenceCollector collector = new GoalJudgeEvidenceCollector(patterns());
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            List<Future<?>> futures = new ArrayList<>();
            for (int worker = 0; worker < 4; worker++) {
                int workerId = worker;
                futures.add(pool.submit(() -> {
                    for (int i = 0; i < 60; i++) {
                        try {
                            collector.observe(toolEvent(
                                "w" + workerId + "-" + i,
                                "bash",
                                i % 2 == 0 ? "npm test " + i : null,
                                null,
                                "completed",
                                "out-" + i + " " + (i % 3 == 0 ? GITHUB_TOKEN : "ok")));
                            collector.observe(assistantEvent(
                                "assistant", "text", "claim-" + workerId + "-" + i));
                        } catch (RuntimeException error) {
                            throw new AssertionError(error);
                        }
                    }
                }));
            }
            for (Future<?> future : futures) {
                future.get();
            }
        } finally {
            pool.shutdownNow();
        }
        GoalJudgeEvidenceCollector.Snapshot snapshot = collector.snapshot();
        assertNotNull(snapshot);
        assertTrue(snapshot.commandOutcomes().size() <= 20);
        assertTrue(snapshot.keyToolResults().size() <= 20);
        assertEquals(20, snapshot.commandOutcomes().size());
        assertEquals(20, snapshot.keyToolResults().size());
        assertFalse(snapshot.commandOutcomes().stream().anyMatch(s -> s.contains(GITHUB_TOKEN)));
        assertFalse(snapshot.keyToolResults().stream().anyMatch(s -> s.contains(GITHUB_TOKEN)));
        assertTrue(snapshot.completionClaim().startsWith("claim-"));
        assertTrue(snapshot.completionClaim().length() <= 8_000);
    }
}
