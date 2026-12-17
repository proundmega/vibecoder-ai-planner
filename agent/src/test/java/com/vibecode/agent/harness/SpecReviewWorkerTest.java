package com.vibecode.agent.harness;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SpecReviewWorkerTest {

    private static final long TICKET_ID = 42L;
    private static final String REVISION = "abcdef1234567890";
    private static final String SECRET = "supersecretvalue!";

    private final ApiService api = mock(ApiService.class);
    private final AtomicInteger runs = new AtomicInteger();

    private Ticket ticket() {
        return ticket(TICKET_ID);
    }

    private Ticket ticket(long id) {
        Ticket ticket = new Ticket();
        ticket.setId(id);
        ticket.setTitle("Add filtering");
        ticket.setDescription("Filter tickets by status");
        ticket.setStatus("backlog");
        return ticket;
    }

    private Map<String, Object> policy(String mode, boolean killSwitch) {
        Map<String, Object> policy = new HashMap<>();
        policy.put("mode", mode);
        policy.put("killSwitch", killSwitch);
        return policy;
    }

    private Map<String, Object> state(
        String mode,
        Map<String, Object> review,
        Map<String, Object> assessment
    ) {
        return state(mode, review, assessment, false);
    }

    private Map<String, Object> state(
        String mode,
        Map<String, Object> review,
        Map<String, Object> assessment,
        boolean killSwitchActive
    ) {
        Map<String, Object> state = new HashMap<>();
        state.put("specRevision", REVISION);
        state.put("policy", policy(mode, false));
        state.put("review", review);
        state.put("assessment", assessment);
        state.put("killSwitch", Map.of(
            "active", killSwitchActive, "env", false, "global", killSwitchActive,
            "project", false));
        return state;
    }

    private SpecReviewWorker worker(String reviewerOutput, String estimatorOutput) {
        return worker(reviewerOutput, estimatorOutput, List.of("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"));
    }

    private SpecReviewWorker worker(
        String reviewerOutput,
        String estimatorOutput,
        List<String> documents
    ) {
        return new SpecReviewWorker(
            api,
            ticketId -> documents,
            (ticket, title, prompt) -> {
                runs.incrementAndGet();
                return title.startsWith("spec-assessment") ? estimatorOutput : reviewerOutput;
            },
            new SecretRedactor(List.of(SECRET)),
            "runtime-9",
            "review/model"
        );
    }

    private static String approvedReview() {
        return """
            {"verdict":"approve","findings":[
              {"severity":"warning","section":"Test plan","message":"Name the command"}
            ]}
            """;
    }

    private static String assessmentOutput() {
        return """
            {"effort":12,"risk":8,"confidence":0.9,
             "signals":{"files":1,"auth":false},
             "missingInfo":["Which test command runs in CI"],
             "rationale":"One backend file and no migration; secret token %s"}
            """.formatted(SECRET);
    }

    @Test
    void offPolicySkipsWithoutRunningTheModel() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("off", null, null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
    }

    @Test
    void killSwitchSkips() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        Map<String, Object> state = state("shadow", null, null);
        state.put("policy", policy("shadow", true));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state);

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void aMissingRevisionSkips() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        Map<String, Object> state = state("shadow", null, null);
        state.put("specRevision", null);
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state);

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void requestChangesPostsTheReviewAndDoesNotEstimate() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));

        worker("""
            {"verdict":"request_changes","findings":[
              {"severity":"blocking","section":"Acceptance criteria","message":"Not testable"}
            ]}
            """, assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        ArgumentCaptor<Map<String, Object>> body = mapCaptor();
        verify(api).recordSpecReview(org.mockito.ArgumentMatchers.eq(TICKET_ID), body.capture());
        assertEquals("request_changes", body.getValue().get("verdict"));
        assertEquals(REVISION, body.getValue().get("specRevision"));
        assertEquals("runtime-9", body.getValue().get("reviewerAgent"));
        assertEquals("review/model", body.getValue().get("reviewerModel"));
        verify(api, never()).recordAutonomyAssessment(anyLong(), anyMap());
    }

    @Test
    void approvePostsTheReviewAndDefersTheAssessment() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        ArgumentCaptor<Map<String, Object>> review = mapCaptor();
        verify(api).recordSpecReview(org.mockito.ArgumentMatchers.eq(TICKET_ID), review.capture());
        assertEquals("approve", review.getValue().get("verdict"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> findings =
            (List<Map<String, Object>>) review.getValue().get("findings");
        assertEquals("Test plan", findings.get(0).get("section"));
        verify(api, never()).recordAutonomyAssessment(anyLong(), anyMap());
    }

    @Test
    void anApprovedReviewWithoutAssessmentRunsTheRedactedEstimatorOnTheNextPoll() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
        ArgumentCaptor<Map<String, Object>> assessment = mapCaptor();
        verify(api).recordAutonomyAssessment(
            org.mockito.ArgumentMatchers.eq(TICKET_ID), assessment.capture());
        assertEquals(12, assessment.getValue().get("effort"));
        assertEquals(8, assessment.getValue().get("risk"));
        assertEquals(0.9, assessment.getValue().get("confidence"));
        assertEquals("runtime-9", assessment.getValue().get("estimatorAgent"));
        assertEquals("review/model", assessment.getValue().get("estimatorModel"));
        assertFalse(String.valueOf(assessment.getValue().get("rationale")).contains(SECRET));
        assertTrue(String.valueOf(assessment.getValue().get("rationale"))
            .contains(SecretRedactor.REDACTED));
        assertEquals(1, ((List<?>) assessment.getValue().get("missingInfo")).size());
    }

    @Test
    void completedWorkSkips() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), Map.of("effort", 12)));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void aRequestChangesReviewWaitsForASpecRevision() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "request_changes"), null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void invalidOutputPersistsNothing() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));

        worker("not json", assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
        verify(api, never()).recordAutonomyAssessment(anyLong(), anyMap());
    }

    @Test
    void oneModelCallPerCycle() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L), ticket(44L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state("shadow", null, null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(org.mockito.ArgumentMatchers.eq(43L), anyMap());
    }

    @Test
    void aMalformedReviewStillConsumesTheCycleBudget() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L), ticket(44L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state("shadow", null, null));

        worker("not json", assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
    }

    @Test
    void aFailedPersistenceStillConsumesTheCycleBudget() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L), ticket(44L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state("shadow", null, null));
        when(api.recordSpecReview(anyLong(), anyMap()))
            .thenThrow(new IOException("review rejected"));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
    }

    @Test
    void aListFailureDoesNotEscape() throws Exception {
        when(api.listPhasePlanningTickets()).thenThrow(new IOException("backend down"));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void anAssessmentFailureIsCountedAndDoesNotEscape() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));
        when(api.recordAutonomyAssessment(anyLong(), anyMap()))
            .thenThrow(new IOException("assessment rejected"));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
    }

    @Test
    void aGlobalKillSwitchStopsThePasses() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", null, null, true));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void deeplyNestedSignalSecretsAreRedacted() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));
        String nested = "\"a\":{\"b\":{\"c\":{\"d\":{\"e\":\"" + SECRET + "\"}}}}";
        String output = assessmentOutput().replace(
            "\"signals\":{\"files\":1,\"auth\":false}", "\"signals\":{" + nested + "}");

        worker(approvedReview(), output).pollOnce();

        ArgumentCaptor<Map<String, Object>> body = mapCaptor();
        verify(api).recordAutonomyAssessment(
            org.mockito.ArgumentMatchers.eq(TICKET_ID), body.capture());
        assertFalse(String.valueOf(body.getValue().get("signals")).contains(SECRET),
            String.valueOf(body.getValue().get("signals")));
    }

    @Test
    void overDeepSignalsFailClosedInsteadOfLeaking() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));
        StringBuilder nested = new StringBuilder();
        int depth = SpecReviewWorker.MAX_REDACTION_DEPTH + 3;
        for (int i = 0; i < depth; i++) {
            nested.append("{\"n\":");
        }
        nested.append("\"").append(SECRET).append("\"");
        for (int i = 0; i < depth; i++) {
            nested.append("}");
        }
        String output = assessmentOutput().replace(
            "\"signals\":{\"files\":1,\"auth\":false}",
            "\"signals\":" + nested);

        worker(approvedReview(), output).pollOnce();

        ArgumentCaptor<Map<String, Object>> body = mapCaptor();
        verify(api).recordAutonomyAssessment(
            org.mockito.ArgumentMatchers.eq(TICKET_ID), body.capture());
        assertFalse(String.valueOf(body.getValue().get("signals")).contains(SECRET),
            String.valueOf(body.getValue().get("signals")));
        assertTrue(String.valueOf(body.getValue().get("signals")).contains("[REDACTED]"));
    }

    @SuppressWarnings("unchecked")
    private static ArgumentCaptor<Map<String, Object>> mapCaptor() {
        return ArgumentCaptor.forClass((Class<Map<String, Object>>) (Class<?>) Map.class);
    }

    private SpecReviewWorker workerWithClock(
        LongSupplierClock clock,
        SpecReviewWorker.PassRunner runner
    ) {
        return new SpecReviewWorker(
            api,
            ticketId -> List.of("spec"),
            runner,
            SecretRedactor.patternsOnly(),
            "runtime-9",
            "review/model",
            clock::get
        );
    }

    /** Small mutable clock so backoff expiry is deterministic in tests. */
    private static final class LongSupplierClock {
        private final AtomicLong now = new AtomicLong(1_000_000L);

        long get() {
            return now.get();
        }

        void advance(long delta) {
            now.addAndGet(delta);
        }
    }

    private ListAppender<ILoggingEvent> captureSpecWorkerLogs() {
        Logger logger = (Logger) LoggerFactory.getLogger(SpecReviewWorker.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        return appender;
    }

    @Test
    void aFailingTicketBacksOffEmitsAnEventAndDoesNotStarveOtherTickets() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(42L), ticket(43L), ticket(44L)));
        when(api.getAutonomyState(anyLong()))
            .thenReturn(state("shadow", null, null));
        LongSupplierClock clock = new LongSupplierClock();
        ListAppender<ILoggingEvent> appender = captureSpecWorkerLogs();
        Logger logger = (Logger) LoggerFactory.getLogger(SpecReviewWorker.class);
        AtomicInteger calls = new AtomicInteger();
        SpecReviewWorker worker = workerWithClock(clock, (ticket, title, prompt) -> {
            calls.incrementAndGet();
            if (Long.valueOf(42L).equals(ticket.getId())) {
                throw new IOException("model unavailable");
            }
            return "{\"verdict\":\"request_changes\",\"findings\":[]}";
        });
        try {
            worker.pollOnce();

            assertEquals(1, calls.get());
            verify(api, never()).recordSpecReview(org.mockito.ArgumentMatchers.eq(42L), anyMap());
            List<String> logs = appender.list.stream()
                .map(ILoggingEvent::getFormattedMessage).toList();
            assertTrue(logs.stream().anyMatch(line ->
                line.contains("spec_pass.backoff") && line.contains("ticket=42")),
                logs.toString());

            // The next poll skips the backed-off ticket without consuming the
            // single-call budget; the next ticket runs in the same poll.
            worker.pollOnce();

            assertEquals(2, calls.get());
            verify(api).recordSpecReview(
                org.mockito.ArgumentMatchers.eq(43L), anyMap());
            verify(api, never()).recordSpecReview(org.mockito.ArgumentMatchers.eq(42L), anyMap());
        } finally {
            logger.detachAppender(appender);
            appender.stop();
        }
    }

    @Test
    void backoffExpiresWithBoundedExponentialGrowth() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket(42L)));
        when(api.getAutonomyState(42L)).thenReturn(state("shadow", null, null));
        LongSupplierClock clock = new LongSupplierClock();
        ListAppender<ILoggingEvent> appender = captureSpecWorkerLogs();
        Logger logger = (Logger) LoggerFactory.getLogger(SpecReviewWorker.class);
        AtomicInteger calls = new AtomicInteger();
        SpecReviewWorker worker = workerWithClock(clock, (ticket, title, prompt) -> {
            calls.incrementAndGet();
            throw new IOException("model unavailable");
        });
        try {
            worker.pollOnce();
            assertEquals(1, calls.get());

            clock.advance(SpecReviewWorker.BASE_BACKOFF_MS - 1);
            worker.pollOnce();
            assertEquals(1, calls.get(), "the ticket must be skipped during backoff");

            clock.advance(1);
            worker.pollOnce();
            assertEquals(2, calls.get(), "the ticket retries once the backoff expires");

            // Second failure backs off for 2x the base interval.
            clock.advance(SpecReviewWorker.BASE_BACKOFF_MS * 2 - 1);
            worker.pollOnce();
            assertEquals(2, calls.get());
            clock.advance(1);
            worker.pollOnce();
            assertEquals(3, calls.get());

            List<String> logs = appender.list.stream()
                .map(ILoggingEvent::getFormattedMessage).toList();
            assertTrue(logs.stream().anyMatch(line ->
                line.contains("spec_pass.backoff") && line.contains("failures=1")
                    && line.contains("retryInMs=" + SpecReviewWorker.BASE_BACKOFF_MS)),
                logs.toString());
            assertTrue(logs.stream().anyMatch(line ->
                line.contains("spec_pass.backoff") && line.contains("failures=2")
                    && line.contains("retryInMs=" + (SpecReviewWorker.BASE_BACKOFF_MS * 2))),
                logs.toString());
        } finally {
            logger.detachAppender(appender);
            appender.stop();
        }
    }

    @Test
    void aSuccessfulPassClearsTheFailureCounter() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket(42L)));
        when(api.getAutonomyState(42L)).thenReturn(state("shadow", null, null));
        LongSupplierClock clock = new LongSupplierClock();
        ListAppender<ILoggingEvent> appender = captureSpecWorkerLogs();
        Logger logger = (Logger) LoggerFactory.getLogger(SpecReviewWorker.class);
        AtomicInteger calls = new AtomicInteger();
        SpecReviewWorker worker = workerWithClock(clock, (ticket, title, prompt) -> {
            calls.incrementAndGet();
            if (calls.get() == 1) {
                throw new IOException("transient model error");
            }
            if (calls.get() == 2) {
                return "{\"verdict\":\"request_changes\",\"findings\":[]}";
            }
            throw new IOException("model unavailable again");
        });
        try {
            worker.pollOnce();
            clock.advance(SpecReviewWorker.BASE_BACKOFF_MS);
            worker.pollOnce();
            assertEquals(2, calls.get());
            // The successful pass must reset the counter. Clear the first
            // failure's log so the next assertion cannot pass on stale output.
            appender.list.clear();
            clock.advance(10);
            worker.pollOnce();
            assertEquals(3, calls.get());

            List<String> logs = appender.list.stream()
                .map(ILoggingEvent::getFormattedMessage).toList();
            assertTrue(logs.stream().anyMatch(line ->
                line.contains("spec_pass.backoff") && line.contains("failures=1")
                    && line.contains("ticket=42")),
                logs.toString());
            assertTrue(logs.stream().noneMatch(line ->
                line.contains("spec_pass.backoff") && line.contains("failures=2")),
                "a successful pass must reset the failure counter: " + logs);
        } finally {
            logger.detachAppender(appender);
            appender.stop();
        }
    }

    @Test
    void malformedModelOutputBacksOffAndEmitsTheEvent() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(42L), ticket(43L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state("shadow", null, null));
        LongSupplierClock clock = new LongSupplierClock();
        ListAppender<ILoggingEvent> appender = captureSpecWorkerLogs();
        Logger logger = (Logger) LoggerFactory.getLogger(SpecReviewWorker.class);
        AtomicInteger calls = new AtomicInteger();
        SpecReviewWorker worker = workerWithClock(clock, (ticket, title, prompt) -> {
            calls.incrementAndGet();
            if (Long.valueOf(42L).equals(ticket.getId())) {
                return "not json";
            }
            return "{\"verdict\":\"request_changes\",\"findings\":[]}";
        });
        try {
            worker.pollOnce();
            assertEquals(1, calls.get());

            worker.pollOnce();
            assertEquals(2, calls.get(), "the backed-off ticket must not consume the next poll");
            verify(api).recordSpecReview(
                org.mockito.ArgumentMatchers.eq(43L), anyMap());

            List<String> logs = appender.list.stream()
                .map(ILoggingEvent::getFormattedMessage).toList();
            assertTrue(logs.stream().anyMatch(line ->
                line.contains("spec_pass.backoff") && line.contains("ticket=42")),
                logs.toString());
            verify(api, never()).recordSpecReview(
                org.mockito.ArgumentMatchers.eq(42L), anyMap());
        } finally {
            logger.detachAppender(appender);
            appender.stop();
        }
    }

    @Test
    void backoffDelayIsCappedAtOneHour() {
        assertEquals(SpecReviewWorker.BASE_BACKOFF_MS,
            SpecReviewWorker.backoffDelayMs(1));
        assertEquals(SpecReviewWorker.BASE_BACKOFF_MS * 2,
            SpecReviewWorker.backoffDelayMs(2));
        assertEquals(SpecReviewWorker.MAX_BACKOFF_MS,
            SpecReviewWorker.backoffDelayMs(30));
        assertEquals(SpecReviewWorker.MAX_BACKOFF_MS,
            SpecReviewWorker.backoffDelayMs(Integer.MAX_VALUE));
    }

    @Test
    void thePassTitleCarriesTheRevisionPrefix() throws Exception {
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));
        List<String> titles = new ArrayList<>();
        SpecReviewWorker worker = new SpecReviewWorker(
            api,
            ticketId -> List.of("spec"),
            (ticket, title, prompt) -> {
                titles.add(title);
                return "{\"verdict\":\"request_changes\",\"findings\":[]}";
            },
            SecretRedactor.patternsOnly(),
            "runtime-9",
            "review/model"
        );

        assertTrue(worker.processTicket(ticket()));
        assertTrue(titles.contains("spec-review-42-abcdef1"));
    }

    @Test
    void openWorkspaceClonesTheRepositoryAtTheBaseBranchAndCleansUp(@TempDir Path tempDir)
            throws Exception {
        Path source = tempDir.resolve("source");
        Files.createDirectories(source);
        runGit(source, "init");
        runGit(source, "config", "user.email", "test@example.com");
        runGit(source, "config", "user.name", "Test User");
        Files.writeString(source.resolve("README.md"), "repo evidence\n");
        runGit(source, "add", ".");
        runGit(source, "commit", "-m", "initial");
        Path bare = tempDir.resolve("repo.git");
        Files.createDirectories(bare);
        runGit(bare, "init", "--bare");
        runGit(source, "remote", "add", "origin", bare.toString());
        runGit(source, "push", "origin", "HEAD:refs/heads/main");
        runGit(bare, "symbolic-ref", "HEAD", "refs/heads/main");

        WorkspaceConfig config = new WorkspaceConfig(
            tempDir.resolve("clones"), tempDir.toString(), bare.toUri().toString());
        when(api.getBaseBranch("1")).thenReturn("main");

        Path repoPath;
        try (SpecReviewWorker.WorkspaceLease lease = SpecReviewWorker.openWorkspace(
                config, api, null, null, 42L, "review")) {
            repoPath = lease.path();
            assertEquals("repo evidence\n",
                Files.readString(repoPath.resolve("README.md")));
            assertTrue(Files.exists(repoPath.resolve(".git")));
        }

        assertFalse(Files.exists(repoPath),
            "the disposable review workspace must be cleaned up");
        verify(api).getBaseBranch("1");
    }

    @Test
    void openWorkspaceFallsBackToAnEmptyWorkspaceWithoutARepository(@TempDir Path tempDir)
            throws Exception {
        WorkspaceConfig config = new WorkspaceConfig(
            tempDir.resolve("clones"), tempDir.toString(), null);

        Path repoPath;
        try (SpecReviewWorker.WorkspaceLease lease = SpecReviewWorker.openWorkspace(
                config, api, null, null, 42L, "assessment")) {
            repoPath = lease.path();
            assertTrue(Files.isDirectory(repoPath));
            assertFalse(Files.exists(repoPath.resolve(".git")));
        }
        assertFalse(Files.exists(repoPath));
    }

    private static final class WorkspaceConfig extends AgentConfig {
        private final Path cloneDir;
        private final String localRoot;
        private final String repoUrl;

        WorkspaceConfig(Path cloneDir, String localRoot, String repoUrl) {
            this.cloneDir = cloneDir;
            this.localRoot = localRoot;
            this.repoUrl = repoUrl;
        }

        @Override public String getRepoCloneDir() { return cloneDir.toString(); }
        @Override public String getLocalRepoRoot() { return localRoot; }
        @Override public String getRepoUrl() { return repoUrl; }
        @Override public String getRepoName() { return "repo"; }
        @Override public String getProjectId() { return "1"; }
        @Override public boolean hasRepoCoordinates() { return false; }
        @Override public boolean isDryRun() { return false; }
    }

    private static void runGit(Path directory, String... args) throws Exception {
        List<String> command = new ArrayList<>();
        command.add("git");
        command.addAll(List.of(args));
        Process process = new ProcessBuilder(command)
            .directory(directory.toFile())
            .redirectErrorStream(true)
            .start();
        String output = new String(process.getInputStream().readAllBytes(),
            StandardCharsets.UTF_8);
        int exit = process.waitFor();
        assertEquals(0, exit,
            "git " + String.join(" ", args) + " failed: " + output);
    }
}
