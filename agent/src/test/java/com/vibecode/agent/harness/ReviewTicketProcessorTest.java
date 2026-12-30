package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.vibecode.agent.model.Ticket;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ReviewTicketProcessorTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String SHA = "a".repeat(40);

    @TempDir
    Path workspace;

    @Test
    void skipsTicketsThatAreNotInReview() {
        FakeHarness harness = new FakeHarness(approveJson());
        AtomicBoolean opened = new AtomicBoolean();
        ReviewTicketProcessor processor = processor(
            harness, opened, ReviewTicketProcessor.AttemptGate.none(), passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(
            job(ticket("in_progress", "https://github.com/example/repo/pull/7"), SHA));

        assertEquals(ReviewTicketProcessor.Status.SKIPPED, outcome.status());
        assertTrue(outcome.reason().contains("not review"));
        assertFalse(opened.get());
    }

    @Test
    void skipsTicketsWithoutAPullRequest() {
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(), passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(
            job(ticket("review", null), SHA));

        assertEquals(ReviewTicketProcessor.Status.SKIPPED, outcome.status());
        assertTrue(outcome.reason().contains("pr_url"));
    }

    @Test
    void skipsACompletedReviewForTheSameSha() {
        AtomicBoolean opened = new AtomicBoolean();
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), opened,
            (ticketId, reviewedSha) -> true, passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.SKIPPED, outcome.status());
        assertTrue(outcome.reason().contains("already completed"));
        assertFalse(opened.get());
    }

    @Test
    void failsOnInvalidShaOrMissingWorkspace() {
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(), passingVerification());

        ReviewTicketProcessor.Outcome badSha = processor.process(job(reviewTicket(), "abc1234"));
        assertEquals(ReviewTicketProcessor.Status.FAILED, badSha.status());
        assertTrue(badSha.reason().contains("40 or 64"));

        ReviewTicketProcessor.Job missingWorkspace = new ReviewTicketProcessor.Job(
            reviewTicket(), promptRequest(), workspace.resolve("missing"), SHA);
        ReviewTicketProcessor.Outcome missing = processor.process(missingWorkspace);
        assertEquals(ReviewTicketProcessor.Status.FAILED, missing.status());
        assertTrue(missing.reason().contains("workspace"));
    }

    @Test
    void failsClosedWhenVerificationCannotRun() {
        AtomicBoolean opened = new AtomicBoolean();
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), opened, ReviewTicketProcessor.AttemptGate.none(),
            ignored -> {
                throw new IOException("verification explosion");
            });

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.FAILED, outcome.status());
        assertTrue(outcome.reason().contains("verification failed to run"));
        assertFalse(opened.get());
    }

    @Test
    void failsClosedWhenTheHarnessFails() {
        FakeHarness harness = new FakeHarness(approveJson());
        harness.failStart = true;
        ReviewTicketProcessor processor = processor(
            harness, new AtomicBoolean(), ReviewTicketProcessor.AttemptGate.none(),
            passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.FAILED, outcome.status());
        assertTrue(outcome.reason().contains("review harness failed"));
        assertTrue(harness.closed);
    }

    @Test
    void failsClosedOnMalformedModelOutput() {
        ReviewTicketProcessor processor = processor(
            new FakeHarness("I cannot approve this."),
            new AtomicBoolean(), ReviewTicketProcessor.AttemptGate.none(),
            passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.FAILED, outcome.status());
        assertTrue(outcome.reason().contains("invalid review output"));
    }

    @Test
    void failsClosedWhenTheParserThrowsAnUnexpectedRuntimeError() {
        ReviewTicketProcessor processor = new ReviewTicketProcessor(
            new ReviewPromptBuilder(),
            (raw, files) -> {
                throw new NullPointerException("parser bug");
            },
            ReviewTicketProcessor.AttemptGate.none(),
            passingVerification(),
            () -> new ReviewHarnessClient(new FakeHarness(approveJson())));

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.FAILED, outcome.status());
        assertTrue(outcome.reason().contains("invalid review output"));
    }

    @Test
    void fg162D7DurationCapSkipsTheProviderCallWhenVerificationExhaustsIt() {
        AtomicBoolean opened = new AtomicBoolean();
        ReviewTicketProcessor.Verification slowVerification = ignored -> {
            try {
                Thread.sleep(15);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
            return passingVerification().run(workspace);
        };
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), opened,
            ReviewTicketProcessor.AttemptGate.none(), slowVerification);
        ReviewTicketProcessor.Job capped = new ReviewTicketProcessor.Job(
            reviewTicket(), promptRequest(), workspace, SHA, Duration.ofMillis(1));

        ReviewTicketProcessor.Outcome outcome = processor.process(capped);

        assertEquals(ReviewTicketProcessor.Status.FAILED, outcome.status());
        assertTrue(outcome.reason().startsWith("cost_capped:duration_cap"));
        assertFalse(opened.get());
    }

    @Test
    void fg162D7CompletedOutcomeCarriesReportedTokens() {
        FakeHarness harness = new FakeHarness(approveJson());
        harness.tokensIn = 120L;
        harness.tokensOut = 30L;
        ReviewTicketProcessor processor = processor(
            harness, new AtomicBoolean(), ReviewTicketProcessor.AttemptGate.none(),
            passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.COMPLETED, outcome.status());
        assertEquals(120L, outcome.tokensIn());
        assertEquals(30L, outcome.tokensOut());
        assertEquals(150L, outcome.totalTokens());
    }

    @Test
    void hostVerificationKeepsInstallsSeparateAndSharesOneDeadline() throws Exception {
        Duration timeout = Duration.ofSeconds(10);

        FakeRunner installOnly = new FakeRunner(
            List.of(new VerificationResult("npm ci", 0, "ok", false)),
            List.of());
        ReviewTicketProcessor.VerificationOutcome installOutcome =
            ReviewTicketProcessor.runHostVerification(installOnly, workspace, timeout);
        assertFalse(installOutcome.approved());
        assertTrue(installOutcome.commands().isEmpty());

        FakeRunner failedInstall = new FakeRunner(
            List.of(new VerificationResult("npm ci", 1, "install failed", false)),
            List.of(new VerificationResult("npm test", 0, "ok", false)));
        assertFalse(ReviewTicketProcessor
            .runHostVerification(failedInstall, workspace, timeout)
            .approved());

        FakeRunner passing = new FakeRunner(
            List.of(new VerificationResult("npm ci", 0, "ok", false)),
            List.of(new VerificationResult("npm test", 0, "ok", false)));
        passing.installSleepMs = 100;
        assertTrue(ReviewTicketProcessor
            .runHostVerification(passing, workspace, timeout)
            .approved());
        assertEquals(2, passing.durations.size());
        assertTrue(passing.durations.get(0).compareTo(timeout) <= 0);
        assertTrue(passing.durations.get(1).compareTo(timeout) <= 0);
        assertTrue(
            passing.durations.get(1).compareTo(passing.durations.get(0)) < 0,
            "the verification command must get the remaining deadline: "
                + passing.durations);
    }

    @Test
    void completesAnApproveWhenVerificationPasses() {
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(), passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(
            job(reviewTicket(), SHA.toUpperCase()));

        assertEquals(ReviewTicketProcessor.Status.COMPLETED, outcome.status());
        assertEquals(SHA, outcome.reviewedSha());
        assertEquals("approve", outcome.result().verdict());
        assertTrue(outcome.approved());
        assertEquals(1, outcome.verification().commands().size());
        assertTrue(outcome.verification().installs().isEmpty());
        assertNull(outcome.reason());
    }

    @Test
    void downgradesApproveWhenVerificationFailsOrIsEmpty() {
        ReviewTicketProcessor failed = processor(
            new FakeHarness(approveJson()), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(),
            ignored -> new ReviewTicketProcessor.VerificationOutcome(
                List.of(),
                List.of(new VerificationResult("npm test", 1, "failure", false))));

        ReviewTicketProcessor.Outcome failedOutcome = failed.process(job(reviewTicket(), SHA));
        assertEquals(ReviewTicketProcessor.Status.COMPLETED, failedOutcome.status());
        assertEquals("comment", failedOutcome.result().verdict());
        assertFalse(failedOutcome.approved());
        assertTrue(failedOutcome.result().summary().contains("verification did not pass"));

        ReviewTicketProcessor empty = processor(
            new FakeHarness(approveJson()), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(),
            ignored -> new ReviewTicketProcessor.VerificationOutcome(List.of(), List.of()));

        ReviewTicketProcessor.Outcome emptyOutcome = empty.process(job(reviewTicket(), SHA));
        assertEquals("comment", emptyOutcome.result().verdict());
        assertFalse(emptyOutcome.approved());
    }

    @Test
    void doesNotApproveOnAnInstallOnlyOutcome() {
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(),
            ignored -> new ReviewTicketProcessor.VerificationOutcome(
                List.of(new VerificationResult("npm ci", 0, "ok", false)),
                List.of()));

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals("comment", outcome.result().verdict());
        assertFalse(outcome.approved());
        assertTrue(outcome.result().summary().contains("verification did not pass"));
    }

    @Test
    void doesNotApproveWhenAnInstallFails() {
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(),
            ignored -> new ReviewTicketProcessor.VerificationOutcome(
                List.of(new VerificationResult("npm ci", 1, "install failed", false)),
                List.of(new VerificationResult("npm test", 0, "ok", false))));

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals("comment", outcome.result().verdict());
        assertFalse(outcome.approved());
    }

    @Test
    void downgradesApproveWithCriticalFindings() {
        String text = """
            {"verdict": "approve", "summary": "ok", "findings": [
              {"severity": "critical", "file": "backend/src/App.js", "line": 4,
               "message": "This path drops the error."}]}
            """;
        ReviewTicketProcessor processor = processor(
            new FakeHarness(text), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(), passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals("request_changes", outcome.result().verdict());
        assertFalse(outcome.approved());
        assertTrue(outcome.result().summary().contains("critical findings"));
        assertEquals(1, outcome.result().findings().size());
    }

    @Test
    void normalizesACommentWithCriticalFindingsToRequestChanges() {
        String text = """
            {"verdict": "comment", "summary": "needs a look", "findings": [
              {"severity": "critical", "file": "backend/src/App.js", "line": 4,
               "message": "This path drops the error."}]}
            """;
        ReviewTicketProcessor processor = processor(
            new FakeHarness(text), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(), passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals("request_changes", outcome.result().verdict());
        assertFalse(outcome.approved());
        assertTrue(outcome.result().summary().contains("Critical findings require changes"));
        assertEquals(1, outcome.result().findings().size());
    }

    @Test
    void redactsSecretsInTheParsedResult() {
        String secret = "sk-" + "a".repeat(24);
        String text = """
            {"verdict": "comment", "summary": "token %s", "findings": [
              {"severity": "info", "message": "leaked %s"}],
             "residual_risks": ["risk %s"]}
            """.formatted(secret, secret, secret);
        ReviewTicketProcessor processor = processor(
            new FakeHarness(text), new AtomicBoolean(),
            ReviewTicketProcessor.AttemptGate.none(), passingVerification());

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.COMPLETED, outcome.status());
        assertFalse(outcome.result().summary().contains(secret));
        assertFalse(outcome.result().findings().get(0).message().contains(secret));
        assertFalse(outcome.result().residualRisks().get(0).contains(secret));
        assertTrue(outcome.result().summary().contains("[REDACTED]"));
    }

    @Test
    void redactsKnownProjectSecretsWhenSupplied() {
        String secret = "project-secret-123";
        String text = """
            {"verdict": "comment", "summary": "token %s", "findings": [
              {"severity": "info", "message": "leaked %s"}],
             "residual_risks": ["risk %s"]}
            """.formatted(secret, secret, secret);
        ReviewTicketProcessor processor = new ReviewTicketProcessor(
            new ReviewPromptBuilder(),
            new ReviewResultParser(),
            ReviewTicketProcessor.AttemptGate.none(),
            passingVerification(),
            () -> new ReviewHarnessClient(new FakeHarness(text)),
            new SecretRedactor(List.of(secret)));

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.COMPLETED, outcome.status());
        assertFalse(outcome.result().summary().contains(secret));
        assertFalse(outcome.result().findings().get(0).message().contains(secret));
        assertFalse(outcome.result().residualRisks().get(0).contains(secret));
        assertTrue(outcome.result().summary().contains("[REDACTED]"));
    }

    private ReviewTicketProcessor processor(
        FakeHarness harness,
        AtomicBoolean opened,
        ReviewTicketProcessor.AttemptGate gate,
        ReviewTicketProcessor.Verification verification
    ) {
        return new ReviewTicketProcessor(
            new ReviewPromptBuilder(),
            new ReviewResultParser(),
            gate,
            verification,
            () -> {
                opened.set(true);
                return new ReviewHarnessClient(harness);
            }
        );
    }

    private static ReviewTicketProcessor.Verification passingVerification() {
        return ignored -> new ReviewTicketProcessor.VerificationOutcome(
            List.of(),
            List.of(new VerificationResult("npm test", 0, "ok", false)));
    }

    private ReviewTicketProcessor.Job job(Ticket ticket, String sha) {
        return new ReviewTicketProcessor.Job(ticket, promptRequest(), workspace, sha);
    }

    private static Ticket reviewTicket() {
        return ticket("review", "https://github.com/example/repo/pull/77");
    }

    private static Ticket ticket(String status, String prUrl) {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setTitle("Add ticket filtering");
        ticket.setDescription("Filter tickets by status.");
        ticket.setStatus(status);
        ticket.setPriority("high");
        ticket.setPrUrl(prUrl);
        return ticket;
    }

    private static ReviewPromptBuilder.Request promptRequest() {
        return new ReviewPromptBuilder.Request(
            reviewTicket(),
            "review",
            List.of(),
            List.of(),
            List.of(),
            new ReviewPromptBuilder.PullRequest(
                "77",
                "https://github.com/example/repo/pull/77",
                "master",
                "feat/filtering",
                SHA,
                List.of(new ReviewPromptBuilder.ChangedFile("backend/src/App.js", "modified")),
                "diff --git a/backend/src/App.js b/backend/src/App.js"
            ),
            0,
            List.of()
        );
    }

    private static String approveJson() {
        return "{\"verdict\":\"approve\",\"summary\":\"Looks good.\",\"findings\":[]}";
    }

    private static final class FakeRunner extends VerificationRunner {

        private final List<VerificationResult> installs;
        private final List<VerificationResult> commands;
        private final List<Duration> durations = new ArrayList<>();
        private long installSleepMs;

        private FakeRunner(
            List<VerificationResult> installs,
            List<VerificationResult> commands
        ) {
            this.installs = installs;
            this.commands = commands;
        }

        @Override
        public List<String> resolveInstallCommands(Path workspace) {
            return List.of("install");
        }

        @Override
        public List<String> resolveCommands(Path workspace) {
            return List.of("verify");
        }

        @Override
        public List<VerificationResult> run(
            Path workspace,
            List<String> commands,
            Duration timeout
        ) {
            durations.add(timeout);
            if (commands.contains("install") && installSleepMs > 0) {
                try {
                    Thread.sleep(installSleepMs);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                }
            }
            return commands.contains("install") ? installs : this.commands;
        }
    }

    @Test
    void skipsAConflictedBranchBeforeVerificationOrTheModel() {
        AtomicBoolean opened = new AtomicBoolean();
        AtomicBoolean verified = new AtomicBoolean();
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), opened,
            ReviewTicketProcessor.AttemptGate.none(),
            workspace -> {
                verified.set(true);
                return passingVerification().run(workspace);
            },
            ticketId -> "conflict");

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.SKIPPED, outcome.status());
        assertTrue(outcome.reason().contains("not reviewable"));
        assertTrue(outcome.reason().contains("conflict"));
        assertFalse(verified.get());
        assertFalse(opened.get());
    }

    @Test
    void skipsDraftAndUnknownMergeability() {
        for (String state : List.of("draft", "unknown")) {
            AtomicBoolean opened = new AtomicBoolean();
            ReviewTicketProcessor processor = processor(
                new FakeHarness(approveJson()), opened,
                ReviewTicketProcessor.AttemptGate.none(), passingVerification(),
                ticketId -> state);

            ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

            assertEquals(ReviewTicketProcessor.Status.SKIPPED, outcome.status(), state);
            assertTrue(outcome.reason().contains(state), state);
            assertFalse(opened.get(), state);
        }
    }

    @Test
    void reviewsWhenMergeabilityDoesNotBlock() {
        for (String state : List.of("clean", "behind", "blocked", "unstable", "unsupported", "")) {
            AtomicBoolean opened = new AtomicBoolean();
            ReviewTicketProcessor processor = processor(
                new FakeHarness(approveJson()), opened,
                ReviewTicketProcessor.AttemptGate.none(), passingVerification(),
                ticketId -> state);

            ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

            assertEquals(ReviewTicketProcessor.Status.COMPLETED, outcome.status(), state);
            assertTrue(opened.get(), state);
        }
    }

    @Test
    void failsClosedWhenTheMergeabilityCheckFails() {
        AtomicBoolean opened = new AtomicBoolean();
        ReviewTicketProcessor processor = processor(
            new FakeHarness(approveJson()), opened,
            ReviewTicketProcessor.AttemptGate.none(), passingVerification(),
            ticketId -> {
                throw new IOException("mergeability read failed");
            });

        ReviewTicketProcessor.Outcome outcome = processor.process(job(reviewTicket(), SHA));

        assertEquals(ReviewTicketProcessor.Status.FAILED, outcome.status());
        assertTrue(outcome.reason().contains("mergeability check failed"));
        assertFalse(opened.get());
    }

    @Test
    void classifiesBlockingMergeabilityStates() {
        for (String state : List.of("conflict", " CONFLICT ", "draft", "unknown")) {
            assertTrue(ReviewTicketProcessor.MergeabilityGate.blocksReview(state), state);
        }
        for (String state : List.of("clean", "behind", "blocked", "unstable", "unsupported", "", "  ")) {
            assertFalse(
                ReviewTicketProcessor.MergeabilityGate.blocksReview(state),
                String.valueOf(state));
        }
        assertFalse(ReviewTicketProcessor.MergeabilityGate.blocksReview(null));
    }

    private ReviewTicketProcessor processor(
        FakeHarness harness,
        AtomicBoolean opened,
        ReviewTicketProcessor.AttemptGate gate,
        ReviewTicketProcessor.Verification verification,
        ReviewTicketProcessor.MergeabilityGate mergeability
    ) {
        return new ReviewTicketProcessor(
            new ReviewPromptBuilder(),
            new ReviewResultParser(),
            gate,
            mergeability,
            verification,
            () -> {
                opened.set(true);
                return new ReviewHarnessClient(harness);
            }
        );
    }

    private static final class FakeHarness implements HarnessClient {

        private final String text;
        private Consumer<HarnessEvent> listener;
        private boolean failStart;
        private boolean healthy = true;
        private boolean closed;
        private Long tokensIn;
        private Long tokensOut;

        private FakeHarness(String text) {
            this.text = text;
        }

        @Override
        public void start(Path workspace) throws IOException {
            if (failStart) {
                throw new IOException("cannot start harness");
            }
        }

        @Override
        public String createSession(String title) {
            return "ses_test";
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) {
            if (tokensIn != null || tokensOut != null) {
                ObjectNode usage = MAPPER.createObjectNode();
                usage.put("type", "message.updated");
                ObjectNode info = usage.putObject("properties").putObject("info");
                info.put("id", "msg_1");
                info.put("role", "assistant");
                ObjectNode tokens = info.putObject("tokens");
                tokens.put("input", tokensIn == null ? 0 : tokensIn);
                tokens.put("output", tokensOut == null ? 0 : tokensOut);
                listener.accept(HarnessEvent.of("message.updated", usage));
            }
            ObjectNode payload = MAPPER.createObjectNode();
            payload.put("type", "message.part.updated");
            ObjectNode part = payload.putObject("properties").putObject("part");
            part.put("id", "p1");
            part.put("messageID", "msg_1");
            part.put("type", "text");
            part.put("text", text);
            listener.accept(HarnessEvent.of("message.part.updated", payload));
            ObjectNode idle = MAPPER.createObjectNode();
            idle.put("type", "session.idle");
            idle.putObject("properties").put("sessionID", "ses_test");
            listener.accept(HarnessEvent.of("session.idle", idle));
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> listener) {
            this.listener = listener;
        }

        @Override
        public DiffSummary getDiff(String sessionId) {
            return DiffSummary.empty();
        }

        @Override
        public boolean isHealthy() {
            return healthy;
        }

        @Override
        public void close() {
            closed = true;
        }
    }
}
