package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Signature counting, continue/reset and cap (fg-55 FR5).
 */
class DoomLoopDetectorTest {

    private final ObjectMapper mapper = new ObjectMapper();

    private HarnessEvent tool(String name, String inputJson) {
        return tool(name, inputJson, "call-1", "running");
    }

    private HarnessEvent tool(String name, String inputJson, String callId, String status) {
        try {
            return new HarnessEvent("message.part.updated", mapper.readTree(
                "{\"type\":\"message.part.updated\",\"properties\":{\"part\":{"
                    + "\"type\":\"tool\",\"tool\":\"" + name + "\",\"callID\":\"" + callId + "\","
                    + "\"state\":{\"status\":\"" + status + "\",\"input\":" + inputJson + "}}}}"),
                System.currentTimeMillis());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void escalatesAtTheConfiguredRepeatCount() {
        DoomLoopDetector detector = new DoomLoopDetector(3, 3);
        String args = "{\"command\":\"npm test\"}";

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "running")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-2", "running")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", args, "call-3", "running")));
        // Still the same run of calls, but only one question is asked.
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-4", "running")));
    }

    @Test
    void diagnosticsIdentifyTheRepeatedCallWithoutItsArguments() {
        DoomLoopDetector detector = new DoomLoopDetector(2, 3);
        String args = "{\"command\":\"cat secret.txt\"}";

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("sandbox_bash", args, "call-1", "running")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("sandbox_bash", args, "call-2", "running")));

        Map<String, Object> diagnostics = detector.diagnostics();
        assertEquals("sandbox_bash", diagnostics.get("tool"));
        assertEquals("call-2", diagnostics.get("callId"));
        assertEquals(2, diagnostics.get("repeats"));
        assertEquals(12, ((String) diagnostics.get("signature")).length());
        assertFalse(diagnostics.toString().contains("secret.txt"),
            "tool arguments must not be exposed");
    }

    @Test
    void aDifferentSignatureResetsTheCount() {
        DoomLoopDetector detector = new DoomLoopDetector(2, 3);

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-1", "running")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-2", "running")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-3", "running")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-4", "running")));
    }

    @Test
    void canonicalArgumentsIgnoreFieldOrder() {
        DoomLoopDetector detector = new DoomLoopDetector(3, 3);

        String first = detector.signature(tool("edit", "{\"b\":2,\"a\":1}"));
        String second = detector.signature(tool("edit", "{\"a\":1,\"b\":2}"));

        assertEquals(first, second);
        assertNotEquals(first, detector.signature(tool("edit", "{\"a\":2,\"b\":1}")));
    }

    @Test
    void continueResetsAndTheContinueCapAborts() {
        DoomLoopDetector detector = new DoomLoopDetector(1, 2);

        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", "{\"command\":\"loop\"}", "call-1", "running")));
        assertEquals(DoomLoopDetector.Decision.NONE, detector.continueAfterHuman());
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", "{\"command\":\"loop\"}", "call-2", "running")));
        assertEquals(DoomLoopDetector.Decision.ABORT, detector.continueAfterHuman());
        assertEquals(2, detector.continues());
    }

    @Test
    void lifecycleUpdatesForOneCallDoNotCountAsRepeats() {
        DoomLoopDetector detector = new DoomLoopDetector(2, 3);
        String args = "{\"command\":\"npm test\"}";

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "running")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "completed")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", args, "call-2", "running")));
    }

    @Test
    void nonToolEventsDoNotContribute() {
        DoomLoopDetector detector = new DoomLoopDetector(1, 1);

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(new HarnessEvent("message.updated", mapper.createObjectNode(), 0)));
    }
    private HarnessConfig.StuckPatternConfig patterns(
        int errorRepeatMax,
        int pingPongCycles,
        int monologueMax,
        int contextErrorMax
    ) {
        return new HarnessConfig.StuckPatternConfig(
            errorRepeatMax, pingPongCycles, monologueMax, contextErrorMax);
    }

    private HarnessEvent assistantText(String messageId, String text) {
        try {
            return new HarnessEvent("message.part.updated", mapper.readTree(
                "{\"type\":\"message.part.updated\",\"properties\":{"
                    + "\"info\":{\"role\":\"assistant\"},"
                    + "\"part\":{\"type\":\"text\",\"messageID\":\"" + messageId
                    + "\",\"text\":\"" + text + "\"}}}"),
                System.currentTimeMillis());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private HarnessEvent userText(String messageId, String text) {
        try {
            return new HarnessEvent("message.part.updated", mapper.readTree(
                "{\"type\":\"message.part.updated\",\"properties\":{"
                    + "\"info\":{\"role\":\"user\"},"
                    + "\"part\":{\"type\":\"text\",\"messageID\":\"" + messageId
                    + "\",\"text\":\"" + text + "\"}}}"),
                System.currentTimeMillis());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private HarnessEvent sessionError(String message) {
        try {
            return new HarnessEvent("session.error", mapper.readTree(
                "{\"type\":\"session.error\",\"properties\":{"
                    + "\"error\":{\"message\":\"" + message + "\"}}}"),
                System.currentTimeMillis());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void repeatedActionErrorsEscalateWithTheErrorPattern() {
        DoomLoopDetector detector = new DoomLoopDetector(
            10, 3, patterns(3, 0, 0, 0));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"npm test\"}", "call-1", "error")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"npm test\"}", "call-2", "error")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", "{\"command\":\"npm test\"}", "call-3", "error")));

        Map<String, Object> diagnostics = detector.diagnostics();
        assertEquals(DoomLoopDetector.PATTERN_ERROR_REPEAT, diagnostics.get("pattern"));
        assertEquals(3, diagnostics.get("repeats"));
        assertEquals("bash", diagnostics.get("tool"));
        assertFalse(diagnostics.toString().contains("npm test"),
            "tool arguments must not be exposed");
    }

    @Test
    void runningToErrorLifecycleUpdatesCountOneFailedInvocation() {
        DoomLoopDetector detector = new DoomLoopDetector(
            10, 3, patterns(2, 0, 0, 0));
        String args = "{\"command\":\"npm test\"}";

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "running")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "error")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "error")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-2", "running")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", args, "call-2", "error")));
    }

    @Test
    void successfulOutcomeResetsTheSameActionErrorStreak() {
        DoomLoopDetector detector = new DoomLoopDetector(
            10, 3, patterns(2, 0, 0, 0));
        String args = "{\"command\":\"npm test\"}";

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "error")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-2", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-3", "error")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", args, "call-4", "error")));
    }

    @Test
    void alternatingPingPongEscalatesAtCycleThreshold() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(0, 3, 0, 0));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-1", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-2", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-3", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-4", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-5", "completed")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-6", "completed")));

        Map<String, Object> diagnostics = detector.diagnostics();
        assertEquals(DoomLoopDetector.PATTERN_PINGPONG, diagnostics.get("pattern"));
        assertEquals(3, diagnostics.get("repeats"));
        // Still alternating after the escalation stays latched until continue.
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-7", "completed")));
    }

    @Test
    void variedToolSequencesDoNotEscalateAsPingPong() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(0, 2, 0, 0));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-1", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-2", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"c\"}", "call-3", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-4", "completed")));
    }

    @Test
    void assistantMonologueCountsDistinctMessagesAndIgnoresStreamingUpdates() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(0, 0, 2, 0));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(assistantText("msg-1", "thinking")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(assistantText("msg-1", "thinking more")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(assistantText("msg-2", "still thinking")));

        Map<String, Object> diagnostics = detector.diagnostics();
        assertEquals(DoomLoopDetector.PATTERN_MONOLOGUE, diagnostics.get("pattern"));
        assertEquals(2, diagnostics.get("repeats"));
        assertFalse(diagnostics.toString().contains("thinking"));
    }

    @Test
    void toolProgressResetsMonologueAndUserMessagesAreIgnored() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(0, 0, 2, 0));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(userText("user-1", "please continue")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(assistantText("msg-1", "thinking")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"ls\"}", "call-1", "completed")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(assistantText("msg-2", "thinking")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(assistantText("msg-3", "thinking")));
    }

    @Test
    void repeatedContextWindowErrorsEscalateWithoutExposingTheErrortext() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 3));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(sessionError("maximum context length exceeded secret-token")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(sessionError("maximum context length exceeded secret-token")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(sessionError("maximum context length exceeded secret-token")));

        Map<String, Object> diagnostics = detector.diagnostics();
        assertEquals(DoomLoopDetector.PATTERN_CONTEXT_ERROR, diagnostics.get("pattern"));
        assertEquals(3, diagnostics.get("repeats"));
        assertFalse(diagnostics.toString().contains("secret-token"));
        assertFalse(diagnostics.toString().contains("context length"));
    }

    @Test
    void zeroThresholdsDisableEveryPattern() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 0));

        for (int i = 0; i < 5; i++) {
            assertEquals(DoomLoopDetector.Decision.NONE,
                detector.observe(tool("bash", "{\"command\":\"npm test\"}",
                    "fail-" + i, "error")));
            assertEquals(DoomLoopDetector.Decision.NONE,
                detector.observe(assistantText("msg-" + i, "thinking")));
            assertEquals(DoomLoopDetector.Decision.NONE,
                detector.observe(sessionError("context window exceeded")));
        }
        for (int i = 0; i < 8; i++) {
            String command = i % 2 == 0 ? "a" : "b";
            assertEquals(DoomLoopDetector.Decision.NONE,
                detector.observe(tool("bash", "{\"command\":\"" + command + "\"}",
                    "alt-" + i, "completed")));
        }
        assertTrue(detector.state().containsKey("repeats"));
    }

    @Test
    void continueResetsAllPatternWindows() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(2, 0, 0, 0));
        String args = "{\"command\":\"npm test\"}";

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-1", "error")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", args, "call-2", "error")));
        assertEquals(DoomLoopDetector.Decision.NONE, detector.continueAfterHuman());
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", args, "call-3", "error")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", args, "call-4", "error")));
    }

    @Test
    void ordinaryTextMentioningContextLimitsIsNotAContextError() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 2));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(assistantText("msg-1", "we should watch the context length")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(assistantText("msg-2", "the context window limit matters")));
        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(assistantText("msg-3", "context window")));
    }

    @Test
    void providerPromptTooLongAndInputTokenCountErrorsAreRecognized() {
        DoomLoopDetector tooLong = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 2));
        assertEquals(DoomLoopDetector.Decision.NONE,
            tooLong.observe(sessionError("prompt is too long: 201000 tokens > 200000 maximum")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            tooLong.observe(sessionError("prompt is too long: 201000 tokens > 200000 maximum")));
        assertEquals(DoomLoopDetector.PATTERN_CONTEXT_ERROR, tooLong.diagnostics().get("pattern"));

        DoomLoopDetector tokenCount = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 2));
        String error = "The input token count (150001) exceeds the maximum number of tokens allowed (128000)";
        assertEquals(DoomLoopDetector.Decision.NONE, tokenCount.observe(sessionError(error)));
        assertEquals(DoomLoopDetector.Decision.ESCALATE, tokenCount.observe(sessionError(error)));
        assertEquals(DoomLoopDetector.PATTERN_CONTEXT_ERROR, tokenCount.diagnostics().get("pattern"));
    }

    @Test
    void continueCapAbortKeepsTheTriggeringPatternMetadata() {
        DoomLoopDetector detector = new DoomLoopDetector(
            100, 1, patterns(0, 1, 0, 0));

        assertEquals(DoomLoopDetector.Decision.NONE,
            detector.observe(tool("bash", "{\"command\":\"a\"}", "call-1", "completed")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            detector.observe(tool("bash", "{\"command\":\"b\"}", "call-2", "completed")));
        assertEquals(DoomLoopDetector.Decision.ABORT, detector.continueAfterHuman());

        Map<String, Object> diagnostics = detector.diagnostics();
        assertEquals(DoomLoopDetector.PATTERN_PINGPONG, diagnostics.get("pattern"));
        assertEquals(1, diagnostics.get("repeats"));
        assertEquals("bash", diagnostics.get("tool"));
        assertEquals("call-2", diagnostics.get("callId"));
        assertEquals(12, ((String) diagnostics.get("signature")).length());
    }

    @Test
    void nonToolPatternDiagnosticsDoNotCarryStaleToolMetadata() {
        DoomLoopDetector monologue = new DoomLoopDetector(
            100, 3, patterns(0, 0, 1, 0));
        assertEquals(DoomLoopDetector.Decision.NONE,
            monologue.observe(tool("bash", "{\"command\":\"cat secret.txt\"}",
                "call-1", "completed")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            monologue.observe(assistantText("msg-1", "thinking")));
        Map<String, Object> monologueDiagnostics = monologue.diagnostics();
        assertEquals(DoomLoopDetector.PATTERN_MONOLOGUE, monologueDiagnostics.get("pattern"));
        assertEquals("", monologueDiagnostics.get("tool"));
        assertEquals("", monologueDiagnostics.get("callId"));
        assertEquals("", monologueDiagnostics.get("signature"));
        assertFalse(monologueDiagnostics.toString().contains("secret.txt"));

        DoomLoopDetector context = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 1));
        assertEquals(DoomLoopDetector.Decision.NONE,
            context.observe(tool("bash", "{\"command\":\"secret-cmd\"}", "call-2", "completed")));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            context.observe(sessionError("prompt is too long: 300000 tokens")));
        Map<String, Object> contextDiagnostics = context.diagnostics();
        assertEquals(DoomLoopDetector.PATTERN_CONTEXT_ERROR, contextDiagnostics.get("pattern"));
        assertEquals("", contextDiagnostics.get("tool"));
        assertEquals("", contextDiagnostics.get("callId"));
        assertEquals("", contextDiagnostics.get("signature"));
        assertFalse(contextDiagnostics.toString().contains("secret-cmd"));
    }

    private HarnessEvent messageUpdatedInfoError(String messageId, Object errorMessage) {
        try {
            String errorJson = errorMessage instanceof String
                ? "\"" + errorMessage + "\""
                : "{\"message\":\"" + errorMessage + "\"}";
            return new HarnessEvent("message.updated", mapper.readTree(
                "{\"type\":\"message.updated\",\"properties\":{\"info\":{"
                    + "\"id\":\"" + messageId + "\",\"role\":\"assistant\","
                    + "\"error\":" + errorJson + "}}}"),
                System.currentTimeMillis());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void messageUpdatedProviderErrorsInInfoErrorAreRecognized() {
        DoomLoopDetector objectError = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 2));
        String tooLong = "prompt is too long: 201000 tokens > 200000 maximum";
        assertEquals(DoomLoopDetector.Decision.NONE,
            objectError.observe(messageUpdatedInfoError("msg-1", tooLong)));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            objectError.observe(messageUpdatedInfoError("msg-2", tooLong)));
        assertEquals(DoomLoopDetector.PATTERN_CONTEXT_ERROR,
            objectError.diagnostics().get("pattern"));
        assertEquals("", objectError.diagnostics().get("tool"));

        DoomLoopDetector stringError = new DoomLoopDetector(
            100, 3, patterns(0, 0, 0, 2));
        String tokens = "The input token count (150001) exceeds the maximum number of tokens allowed (128000)";
        assertEquals(DoomLoopDetector.Decision.NONE,
            stringError.observe(messageUpdatedInfoError("msg-3", tokens)));
        assertEquals(DoomLoopDetector.Decision.ESCALATE,
            stringError.observe(messageUpdatedInfoError("msg-4", tokens)));
        assertEquals(DoomLoopDetector.PATTERN_CONTEXT_ERROR,
            stringError.diagnostics().get("pattern"));
    }

}
