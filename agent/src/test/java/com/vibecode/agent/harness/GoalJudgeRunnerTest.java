package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.vibecode.agent.model.Ticket;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class GoalJudgeRunnerTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private Ticket ticket() {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setTitle("Add filtering");
        ticket.setDescription("Filter tickets by status");
        return ticket;
    }

    private GoalJudgePromptBuilder.Request request() {
        return new GoalJudgePromptBuilder.Request(
            ticket(),
            List.of("FR1: filtering works"),
            List.of("=== 01 ===\nFR1: filter by status"),
            "Implemented filtering and tests pass",
            List.of("npm test completed"),
            List.of("filter.js edited"),
            "files=1 additions=4 deletions=0"
        );
    }

    private HarnessConfig config(GoalJudgeConfig judge) {
        return new HarnessConfig(
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of(),
            List.of(".env*"),
            null,
            "restart",
            HarnessConfig.QuestionLoopConfig.disabled(),
            HarnessConfig.StuckPatternConfig.defaults(),
            false,
            judge);
    }

    static final class ScriptedHarness implements HarnessClient {
        final Deque<String> responses = new ArrayDeque<>();
        final List<String> prompts = new ArrayList<>();
        Consumer<HarnessEvent> listener;
        boolean closed;
        IOException failure;
        boolean emitNothing;

        @Override
        public void start(Path workspace) {
        }

        @Override
        public String createSession(String title) {
            return "judge-session";
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) throws IOException {
            prompts.add(prompt);
            if (failure != null) {
                throw failure;
            }
            if (emitNothing) {
                return;
            }
            String response = responses.isEmpty() ? "" : responses.removeFirst();
            ObjectNode payload = MAPPER.createObjectNode();
            payload.put("type", "message.part.updated");
            ObjectNode part = payload.putObject("properties").putObject("part");
            part.put("type", "text");
            part.put("messageID", "msg-judge");
            part.put("text", response);
            if (listener != null) {
                listener.accept(new HarnessEvent("message.part.updated", payload, 0));
                listener.accept(new HarnessEvent(
                    "session.idle", MAPPER.createObjectNode(), 0));
            }
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> listener) {
            this.listener = listener;
        }

        @Override
        public DiffSummary getDiff(String sessionId) {
            return null;
        }

        @Override
        public boolean isHealthy() {
            return true;
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    @Test
    void evaluatesCompleteVerdictWithModelOverrideAndObserverEvents() {
        ScriptedHarness harness = new ScriptedHarness();
        harness.responses.add("{\"complete\":true,\"score\":0.9,\"missing\":\"\"}");
        AtomicInteger opens = new AtomicInteger();
        HarnessConfig[] captured = new HarnessConfig[1];
        GoalJudgeRunner runner = new GoalJudgeRunner(
            (tempDir, workspace, config) -> {
                opens.incrementAndGet();
                captured[0] = config;
                assertTrue(Files.isDirectory(tempDir));
                assertTrue(Files.isDirectory(workspace));
                return harness;
            },
            new GoalJudgePromptBuilder(SecretRedactor.patternsOnly(), () -> "testnonce"),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly()
        );
        List<HarnessEvent> observed = new ArrayList<>();

        GoalJudgeRunner.Outcome outcome = runner.evaluate(
            config(new GoalJudgeConfig(true, 2, "opencode-go/judge-model")),
            request(),
            observed::add);

        assertEquals(GoalJudgeRunner.Status.COMPLETE, outcome.status());
        assertEquals(0.9, outcome.score());
        assertEquals("", outcome.missing());
        assertEquals(1, opens.get());
        assertEquals("opencode-go/judge-model", captured[0].modelOverride());
        assertEquals(1, harness.prompts.size());
        assertTrue(harness.prompts.get(0).contains("independent completion judge"));
        assertTrue(harness.closed);
        assertTrue(observed.size() >= 2);
    }

    @Test
    void returnsIncompleteVerdictWithMissingWork() {
        ScriptedHarness harness = new ScriptedHarness();
        harness.responses.add(
            "{\"complete\":false,\"score\":0.4,\"missing\":\"FR1 tests were not run\"}");
        GoalJudgeRunner runner = new GoalJudgeRunner(
            (tempDir, workspace, config) -> harness,
            new GoalJudgePromptBuilder(),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly()
        );

        GoalJudgeRunner.Outcome outcome = runner.evaluate(
            config(new GoalJudgeConfig(true, 2, null)), request(), null);

        assertEquals(GoalJudgeRunner.Status.INCOMPLETE, outcome.status());
        assertEquals(0.4, outcome.score());
        assertEquals("FR1 tests were not run", outcome.missing());
        assertTrue(harness.closed);
    }

    @Test
    void invalidVerdictAndSessionErrorsFailClosed() {
        ScriptedHarness invalid = new ScriptedHarness();
        invalid.responses.add("not json");
        GoalJudgeRunner runner = new GoalJudgeRunner(
            (tempDir, workspace, config) -> invalid,
            new GoalJudgePromptBuilder(),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly()
        );
        GoalJudgeRunner.Outcome invalidOutcome = runner.evaluate(
            config(new GoalJudgeConfig(true, 2, null)), request(), null);
        assertEquals(GoalJudgeRunner.Status.FAILED, invalidOutcome.status());
        assertTrue(invalidOutcome.error().contains("invalid goal verdict"));

        ScriptedHarness broken = new ScriptedHarness();
        broken.failure = new IOException("503 provider unavailable token ghp_abcdefghijklmnopqrstuvwxyz123456");
        GoalJudgeRunner redacting = new GoalJudgeRunner(
            (tempDir, workspace, config) -> broken,
            new GoalJudgePromptBuilder(),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly()
        );
        GoalJudgeRunner.Outcome failed = redacting.evaluate(
            config(new GoalJudgeConfig(true, 2, null)), request(), null);
        assertEquals(GoalJudgeRunner.Status.FAILED, failed.status());
        assertTrue(failed.error().contains("503 provider unavailable"));
        assertFalse(failed.error().contains("ghp_"));
    }

    static final class BlockingHarness implements HarnessClient {
        Duration maxDuration;
        int prompts;
        boolean closed;

        @Override
        public void start(Path workspace) {
        }

        @Override
        public String createSession(String title) {
            return "judge-session";
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) throws IOException {
            prompts++;
            // Simulate the real blocking transport: V2 sendPrompt waits for
            // config.maxDuration() and legacy POST times out at that bound.
            long waitMs = Math.min(
                maxDuration == null ? 60_000L : maxDuration.toMillis(), 1_000L);
            try {
                Thread.sleep(waitMs);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IOException("interrupted while waiting for OpenCode");
            }
            throw new IOException(
                "OpenCode did not report a terminal event within " + maxDuration);
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> listener) {
        }

        @Override
        public DiffSummary getDiff(String sessionId) {
            return null;
        }

        @Override
        public boolean isHealthy() {
            return false;
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    @Test
    void blockingPromptIsBoundedByJudgeTimeoutAndDisablesQuestionLoop() {
        BlockingHarness blocking = new BlockingHarness();
        HarnessConfig[] passed = new HarnessConfig[1];
        GoalJudgeRunner runner = new GoalJudgeRunner(
            (tempDir, workspace, config) -> {
                passed[0] = config;
                blocking.maxDuration = config.maxDuration();
                return blocking;
            },
            new GoalJudgePromptBuilder(),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly(),
            Duration.ofMillis(120)
        );
        HarnessConfig workerConfig = new HarnessConfig(
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of(),
            List.of(".env*"),
            null,
            "restart",
            new HarnessConfig.QuestionLoopConfig(
                true, Duration.ofMinutes(60), Duration.ofSeconds(5), 3, 3),
            HarnessConfig.StuckPatternConfig.defaults(),
            false,
            new GoalJudgeConfig(true, 2, "opencode-go/judge-model"));

        long started = System.nanoTime();
        GoalJudgeRunner.Outcome outcome = runner.evaluate(
            workerConfig, request(), null);
        long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

        assertEquals(GoalJudgeRunner.Status.FAILED, outcome.status());
        assertTrue(outcome.error().contains("did not report a terminal event"));
        assertTrue(blocking.closed);
        assertEquals(1, blocking.prompts);
        assertEquals(Duration.ofMillis(120), passed[0].maxDuration());
        assertFalse(passed[0].questionLoop().enabled());
        assertEquals("opencode-go/judge-model", passed[0].modelOverride());
        assertTrue(elapsedMs < 900, "blocking judge prompt was not bounded: " + elapsedMs + "ms");
    }

    @Test
    void disabledJudgeDoesNotOpenASession() {
        AtomicInteger opens = new AtomicInteger();
        GoalJudgeRunner runner = new GoalJudgeRunner(
            (tempDir, workspace, config) -> {
                opens.incrementAndGet();
                return new ScriptedHarness();
            },
            new GoalJudgePromptBuilder(),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly()
        );

        GoalJudgeRunner.Outcome outcome = runner.evaluate(
            config(GoalJudgeConfig.disabled()), request(), null);

        assertEquals(GoalJudgeRunner.Status.FAILED, outcome.status());
        assertEquals(0, opens.get());
    }
}
