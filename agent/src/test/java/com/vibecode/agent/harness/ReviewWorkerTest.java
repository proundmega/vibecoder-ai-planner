package com.vibecode.agent.harness;

import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.GitService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ReviewWorkerTest {

    private static final String SHA = "a".repeat(40);
    private static final String ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";
    private static final String SECOND_ATTEMPT_ID = "22222222-2222-4222-8222-222222222222";

    @TempDir
    Path workspace;

    private final ApiService api = mock(ApiService.class);
    private final FakePhases phases = new FakePhases();
    private final ReviewPhaseReconciler reconciler = new ReviewPhaseReconciler(phases);
    private final AtomicReference<ReviewTicketProcessor.Job> capturedJob = new AtomicReference<>();
    private final AtomicReference<Integer> publishedPull = new AtomicReference<>();
    private final AtomicReference<String> publishedAttempt = new AtomicReference<>();
    private final AtomicReference<ReviewTicketProcessor.Job> capturedSecondJob = new AtomicReference<>();

    private Ticket ticket() {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setTitle("Review the change");
        ticket.setDescription("Make the change safe");
        ticket.setStatus("review");
        ticket.setPriority("high");
        ticket.setPrUrl("https://github.com/owner/repo/pull/7");
        return ticket;
    }

    private ReviewWorker worker(
        ReviewWorker.ReviewRunner runner,
        ReviewWorker.ReviewPublisher publisher,
        SecretRedactor redactor
    ) {
        return worker(runner, publisher, redactor, reconciler);
    }

    private ReviewWorker worker(
        ReviewWorker.ReviewRunner runner,
        ReviewWorker.ReviewPublisher publisher,
        SecretRedactor redactor,
        ReviewPhaseReconciler phaseReconciler
    ) {
        return new ReviewWorker(
            api,
            GitService.branchOnly("github", "https://github.com/owner/repo.git", "repo"),
            ticketId -> List.of("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"),
            runner,
            (ticketId, headRef, headSha) -> ReviewWorker.session(workspace),
            publisher,
            phaseReconciler,
            redactor,
            "opencode-go",
            "beam-free"
        );
    }

    private ReviewWorker.ReviewRunner completedRunner(String verdict) {
        return job -> {
            capturedJob.set(job);
            return completed(verdict);
        };
    }

    private ReviewWorker.ReviewPublisher publisher() {
        return (pullNumber, sha, attemptId, result) -> {
            publishedPull.set(pullNumber);
            publishedAttempt.set(attemptId);
            return new GitHubReviewService.PublishResult(77L, false);
        };
    }

    private ReviewWorker workerWithSpecConvergence(boolean specConvergence) {
        return new ReviewWorker(
            api,
            GitService.branchOnly("github", "https://github.com/owner/repo.git", "repo"),
            ticketId -> List.of("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"),
            completedRunner("approve"),
            (ticketId, headRef, headSha) -> ReviewWorker.session(workspace),
            publisher(),
            reconciler,
            SecretRedactor.patternsOnly(),
            null,
            "opencode-go",
            "beam-free",
            specConvergence
        );
    }

    private ReviewWorker workerWithSecond(
        ReviewWorker.ReviewRunner primary,
        ReviewWorker.ReviewRunner second
    ) {
        return workerWithSecond(primary, second, publisher());
    }

    private ReviewWorker workerWithSecond(
        ReviewWorker.ReviewRunner primary,
        ReviewWorker.ReviewRunner second,
        ReviewWorker.ReviewPublisher reviewPublisher
    ) {
        return new ReviewWorker(
            api,
            GitService.branchOnly("github", "https://github.com/owner/repo.git", "repo"),
            ticketId -> List.of("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"),
            primary,
            (ticketId, headRef, headSha) -> ReviewWorker.session(workspace),
            reviewPublisher,
            reconciler,
            SecretRedactor.patternsOnly(),
            (ticketId, parentAttemptId, provider, model) ->
                ReviewWorker.SecondPassRunner.available(second),
            "opencode-go",
            "beam-free"
        );
    }

    private ReviewWorker workerWithSecondPlan(
        ReviewWorker.ReviewRunner primary,
        ReviewWorker.SecondRunnerFactory factory
    ) {
        return new ReviewWorker(
            api,
            GitService.branchOnly("github", "https://github.com/owner/repo.git", "repo"),
            ticketId -> List.of("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"),
            primary,
            (ticketId, headRef, headSha) -> ReviewWorker.session(workspace),
            publisher(),
            reconciler,
            SecretRedactor.patternsOnly(),
            factory,
            "opencode-go",
            "beam-free"
        );
    }

    private static Map<String, Object> decision(String mode, boolean independent) {
        Map<String, Object> decision = new LinkedHashMap<>();
        decision.put("run", true);
        decision.put("reason", "high_risk");
        decision.put("mode", mode);
        decision.put("trigger", "high_risk");
        decision.put("independent", independent);
        decision.put("provider", "opencode-go");
        decision.put("model", "other-model");
        decision.put("promptVersion", "v1");
        decision.put("fallback", independent ? null : "unconfigured");
        decision.put("maxTokens", 120000);
        decision.put("maxDurationMinutes", 15);
        return decision;
    }

    private static Map<String, Object> aggregate(boolean block, boolean escalate) {
        Map<String, Object> decision = new LinkedHashMap<>();
        decision.put("block", block);
        decision.put("escalate", escalate);
        decision.put("mode", "blocking");
        decision.put("primaryBlocking", false);
        decision.put("secondBlocking", block);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("findings", block
            ? List.of(Map.of(
                "blocking", true,
                "severity", "critical",
                "file", "src/a.js",
                "line", 10,
                "message", "Broken auth path"))
            : List.of());
        result.put("decision", decision);
        return result;
    }

    private void stubSecondReview() throws IOException {
        stubReview();
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision("blocking", true));
        when(api.startSecondReviewAttempt(
            eq(42L), eq(SHA), eq(ATTEMPT_ID), eq("opencode-go"), eq("other-model"),
            eq("high_risk"), eq("v1")))
            .thenReturn(Map.of("completed", false, "attempt", Map.of("id", SECOND_ATTEMPT_ID)));
    }

    private static ReviewTicketProcessor.Outcome completed(String verdict) {
        ReviewResultParser.Result result = new ReviewResultParser.Result(
            verdict,
            "The change is safe",
            verdict.equals("approve")
                ? List.of()
                : List.of(new ReviewResultParser.Finding(
                    "warning", "src/a.js", 10, "Drops the error", "Rethrow")),
            List.of(),
            List.of()
        );
        ReviewTicketProcessor.VerificationOutcome verification =
            new ReviewTicketProcessor.VerificationOutcome(
                List.of(),
                List.of(new VerificationResult("npm test", 0, "ok", false))
            );
        return new ReviewTicketProcessor.Outcome(
            ReviewTicketProcessor.Status.COMPLETED, null, SHA, result, verification, 1234);
    }

    private void stubReview() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "clean", "headSha", SHA, "headRef", "feat/x", "baseBranch", "main"));
        when(api.startReviewAttempt(42L, SHA, "opencode-go", "beam-free")).thenReturn(Map.of(
            "completed", false,
            "attempt", Map.of("id", ATTEMPT_ID)));
        Map<String, Object> diff = new LinkedHashMap<>();
        diff.put("prNumber", 7);
        diff.put("files", List.of(Map.of(
            "filename", "src/a.js",
            "status", "modified",
            "patch", "@@ -1 +1 @@\n-old\n+new")));
        when(api.getPRDiff(42L)).thenReturn(diff);
    }

    @Test
    void pollsThePhaseScopedQueue() throws IOException {
        when(api.listPhaseReviewTickets()).thenReturn(List.of());

        worker(completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .pollOnce();

        verify(api).listPhaseReviewTickets();
        verify(api, never()).listReviewTickets();
    }

    @Test
    void skipsTicketsWithoutAReviewablePr() throws IOException {
        Ticket noPr = ticket();
        noPr.setPrUrl(null);

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(noPr);

        assertEquals(ReviewWorker.Status.SKIPPED, outcome.status());
        verify(api, never()).getReviewMergeability(anyLong());
    }

    @Test
    void skipsAConflictedBranchBeforeAnyAttempt() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "conflict", "headSha", SHA, "headRef", "feat/x"));

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.SKIPPED, outcome.status());
        assertTrue(outcome.reason().contains("conflict"));
        verify(api, never()).startReviewAttempt(anyLong(), anyString(), any(), any());
    }

    @Test
    void skipsWhenTheHeadIsUnavailable() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of("state", "clean"));

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.SKIPPED, outcome.status());
        assertTrue(outcome.reason().contains("head"));
    }

    @Test
    void skipsWhenTheShaIsAlreadyReviewed() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "clean", "headSha", SHA, "headRef", "feat/x", "baseBranch", "main"));
        when(api.startReviewAttempt(42L, SHA, "opencode-go", "beam-free")).thenReturn(Map.of(
            "completed", true,
            "attempt", Map.of("id", ATTEMPT_ID)));

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.SKIPPED, outcome.status());
        verify(api, never()).completeReviewAttempt(anyLong(), anyString(), anyMap());
    }

    @Test
    void reconcilesThePhaseBeforeReviewing() throws IOException {
        phases.phase = "in_progress";
        stubReview();

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("comment"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(1, phases.reconcileCalls);
    }

    @Test
    void failsWhenThePhaseCannotBeReconciled() throws IOException {
        phases.phase = "human_approval";
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "clean", "headSha", SHA, "headRef", "feat/x"));

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.FAILED, outcome.status());
        assertTrue(outcome.reason().contains("phase reconciliation"));
        verify(api, never()).startReviewAttempt(anyLong(), anyString(), any(), any());
    }

    @Test
    void publishesAndCompletesAnApprovalThenMovesToHumanApproval() throws IOException {
        stubReview();

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(7, publishedPull.get());
        assertEquals(ATTEMPT_ID, publishedAttempt.get());
        assertEquals(1, phases.approveCalls);
        assertEquals(ATTEMPT_ID, phases.approvedAttempt);

        ArgumentCaptor<Map<String, Object>> completion = ArgumentCaptor.forClass(Map.class);
        verify(api).completeReviewAttempt(eq(42L), eq(ATTEMPT_ID), completion.capture());
        assertEquals("approve", completion.getValue().get("verdict"));
        assertEquals(77L, completion.getValue().get("githubReviewId"));
        assertTrue(((Map<?, ?>) completion.getValue().get("verification"))
            .containsKey("commands"));

        ReviewTicketProcessor.Job job = capturedJob.get();
        assertEquals(workspace, job.workspace());
        assertEquals(SHA, job.headSha());
        assertEquals("feat/x", job.prompt().pullRequest().headRef());
        assertEquals("main", job.prompt().pullRequest().baseRef());
        assertEquals("src/a.js", job.prompt().pullRequest().files().get(0).path());
        assertTrue(job.prompt().pullRequest().diff().contains("+new"));
        assertEquals(1, job.prompt().planningDocs().size());
    }

    @Test
    void fg51FR9FetchesTraceabilityGapReportIntoTheReviewPrompt() throws IOException {
        stubReview();
        Map<String, Object> report = Map.of(
            "evidenceSha", "abc1234",
            "counts", Map.of("verified", 1, "partial", 1, "missing", 1, "waived", 0),
            "requirements", List.of(
                Map.of("id", "FR1", "status", "verified"),
                Map.of("id", "FR2", "status", "partial"),
                Map.of("id", "NFR1", "status", "missing")
            )
        );
        when(api.getTraceability(42L)).thenReturn(report);

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        verify(api).getTraceability(42L);
        assertEquals(report, capturedJob.get().prompt().traceability());
        String prompt = new ReviewPromptBuilder(() -> "testnonce")
            .build(capturedJob.get().prompt());
        assertTrue(prompt.contains("## Requirement traceability (untrusted data)"));
        assertTrue(prompt.contains("FR2: partial"));
        assertTrue(prompt.contains("NFR1: missing"));
    }

    @Test
    void fg51FR9TraceabilityFetchFailureDoesNotBlockTheReview() throws IOException {
        stubReview();
        when(api.getTraceability(42L)).thenThrow(new IOException("traceability down"));

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertNull(capturedJob.get().prompt().traceability());
    }

    @Test
    void requestChangesCompletesAndHandsOffToTheFixLoop() throws IOException {
        stubReview();

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("request_changes"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api).requestReviewChanges(42L, ATTEMPT_ID, "The change is safe");
    }

    @Test
    void aCommentStaysInReview() throws IOException {
        stubReview();

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("comment"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
    }

    @Test
    void aPublishFailureFailsTheAttemptAndStaysInReview() throws IOException {
        stubReview();
        ReviewWorker.ReviewPublisher failing = (pull, sha, attemptId, result) -> {
            throw new GitHubReviewService.HeadMovedException("head moved");
        };

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), failing, SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.FAILED, outcome.status());
        verify(api).failReviewAttempt(42L, ATTEMPT_ID, "publish failed: head moved");
        verify(api, never()).completeReviewAttempt(anyLong(), anyString(), anyMap());
        assertEquals(0, phases.approveCalls);
    }

    @Test
    void anUncertainPublishFailureKeepsTheAttemptOpen() throws IOException {
        stubReview();
        ReviewWorker.ReviewPublisher failing = (pull, sha, attemptId, result) -> {
            throw new IOException("response lost");
        };

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), failing, SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.FAILED, outcome.status());
        verify(api, never()).failReviewAttempt(anyLong(), anyString(), anyString());
        verify(api, never()).completeReviewAttempt(anyLong(), anyString(), anyMap());
    }

    @Test
    void aCompletedRequestChangesReviewRetriesTheFixHandoff() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "clean", "headSha", SHA, "headRef", "feat/x", "baseBranch", "main"));
        when(api.startReviewAttempt(42L, SHA, "opencode-go", "beam-free")).thenReturn(Map.of(
            "completed", true,
            "attempt", Map.of("id", ATTEMPT_ID, "verdict", "request_changes")));

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.SKIPPED, outcome.status());
        verify(api).requestReviewChanges(42L, ATTEMPT_ID, null);
    }

    @Test
    void aCompletedApprovalRetriesThePhaseMove() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "clean", "headSha", SHA, "headRef", "feat/x", "baseBranch", "main"));
        when(api.startReviewAttempt(42L, SHA, "opencode-go", "beam-free")).thenReturn(Map.of(
            "completed", true,
            "attempt", Map.of("id", ATTEMPT_ID, "verdict", "approve")));

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.SKIPPED, outcome.status());
        assertEquals(1, phases.approveCalls);
    }

    @Test
    void aRunnerFailureFailsTheAttemptWithoutPublishing() throws IOException {
        stubReview();

        ReviewWorker.CycleOutcome outcome = worker(
            job -> new ReviewTicketProcessor.Outcome(
                ReviewTicketProcessor.Status.FAILED,
                "verification failed",
                null,
                null,
                new ReviewTicketProcessor.VerificationOutcome(List.of(), List.of()),
                10),
            publisher(),
            SecretRedactor.patternsOnly()
        ).processTicket(ticket());

        assertEquals(ReviewWorker.Status.FAILED, outcome.status());
        verify(api).failReviewAttempt(42L, ATTEMPT_ID, "verification failed");
        assertNull(publishedPull.get());
    }

    @Test
    void redactsTheFailureReasonBeforeStorage() throws IOException {
        stubReview();
        String secret = "supersecret-token-value";

        new ReviewWorker(
            api,
            GitService.branchOnly("github", "https://github.com/owner/repo.git", "repo"),
            ticketId -> List.of(),
            job -> new ReviewTicketProcessor.Outcome(
                ReviewTicketProcessor.Status.FAILED,
                "provider rejected " + secret,
                null,
                null,
                new ReviewTicketProcessor.VerificationOutcome(List.of(), List.of()),
                10),
            (ticketId, headRef, headSha) -> ReviewWorker.session(workspace),
            publisher(),
            reconciler,
            new SecretRedactor(List.of(secret)),
            "opencode-go",
            "beam-free"
        ).processTicket(ticket());

        ArgumentCaptor<String> reason = ArgumentCaptor.forClass(String.class);
        verify(api).failReviewAttempt(eq(42L), eq(ATTEMPT_ID), reason.capture());
        assertFalse(reason.getValue().contains(secret));
        assertTrue(reason.getValue().contains("[REDACTED]"));
    }

    @Test
    void aMovedPhaseBeforeApprovalStaysInReview() throws IOException {
        stubReview();
        ReviewPhaseReconciler moved = new ReviewPhaseReconciler(new FakePhases() {
            @Override
            public String currentPhase(long ticketId) {
                return approveCalls == 0 ? "review" : "in_progress";
            }
        });

        ReviewWorker.CycleOutcome outcome = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly(), moved)
            .processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
    }

    @Test
    void aSecondPassBlockingFindingRequestsChangesFromTheSecondAttempt() throws IOException {
        stubSecondReview();
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(aggregate(true, false));

        ReviewWorker.ReviewRunner second = job -> {
            capturedSecondJob.set(job);
            return completed("request_changes");
        };

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"), second).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        ArgumentCaptor<String> feedback = ArgumentCaptor.forClass(String.class);
        verify(api).requestReviewChanges(
            eq(42L), eq(SECOND_ATTEMPT_ID), feedback.capture());
        assertTrue(feedback.getValue().contains("Broken auth path"));
        assertEquals("second", capturedSecondJob.get().prompt().reviewPass());
        assertEquals(SECOND_ATTEMPT_ID, publishedAttempt.get());
    }

    @Test
    void aSecondPassDisagreementEscalatesInsteadOfApproving() throws IOException {
        stubSecondReview();
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(aggregate(true, true));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api).escalateFix(eq(42L), eq("second_review_disagreement"), anyMap());
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "escalated".equals(body.get("event")) && SHA.equals(body.get("reviewedSha"))));
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
    }

    @Test
    void aSecondPassCarriesPriorSecondFindings() throws IOException {
        stubReview();
        Map<String, Object> decision = decision("advisory", true);
        decision.put("previousFindings", List.of(Map.of(
            "severity", "warning",
            "file", "src/old.js",
            "line", 4,
            "message", "Drops the old error")));
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision);
        when(api.startSecondReviewAttempt(
            eq(42L), eq(SHA), eq(ATTEMPT_ID), eq("opencode-go"), eq("other-model"),
            eq("high_risk"), eq("v1")))
            .thenReturn(Map.of("completed", false, "attempt", Map.of("id", SECOND_ATTEMPT_ID)));
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "advisory"))
            .thenReturn(aggregate(false, false));

        workerWithSecond(
            completedRunner("comment"),
            job -> {
                capturedSecondJob.set(job);
                return completed("comment");
            }).processTicket(ticket());

        List<ReviewPromptBuilder.PreviousFinding> previous =
            capturedSecondJob.get().prompt().previousFindings();
        assertEquals(1, previous.size());
        assertEquals("src/old.js", previous.get(0).file());
        assertEquals(4, previous.get(0).line());
        assertEquals("Drops the old error", previous.get(0).message());
    }

    @Test
    void aSecondPassWithoutIndependenceIsSkippedAndThePrimaryStillApproves() throws IOException {
        stubReview();
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision("advisory", false));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(1, phases.approveCalls);
        verify(api, never()).startSecondReviewAttempt(
            anyLong(), anyString(), anyString(), any(), any(), any(), any());
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "skipped".equals(body.get("event"))
                && "not_independent".equals(body.get("reason"))));
    }

    @Test
    void aSecondPassFailureInAdvisoryModeFallsBackToThePrimary() throws IOException {
        stubReview();
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision("advisory", true));
        when(api.startSecondReviewAttempt(
            eq(42L), eq(SHA), eq(ATTEMPT_ID), eq("opencode-go"), eq("other-model"),
            eq("high_risk"), eq("v1")))
            .thenReturn(Map.of("completed", false, "attempt", Map.of("id", SECOND_ATTEMPT_ID)));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> new ReviewTicketProcessor.Outcome(
                ReviewTicketProcessor.Status.FAILED,
                "second model failed",
                null, null,
                new ReviewTicketProcessor.VerificationOutcome(List.of(), List.of()),
                10)).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(1, phases.approveCalls);
        verify(api).failReviewAttempt(42L, SECOND_ATTEMPT_ID, "second model failed");
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "finalized".equals(body.get("event")) && SHA.equals(body.get("reviewedSha"))));
    }

    @Test
    void fg162NFR2FailedEscalationIsNotFinalized() throws IOException {
        stubSecondReview();
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(aggregate(true, true));
        doThrow(new IOException("escalation down"))
            .when(api).escalateFix(eq(42L), eq("second_review_disagreement"), anyMap());

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.FAILED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api, never()).recordReviewPassEvent(eq(42L), argThat(body ->
            "finalized".equals(body.get("event"))));
    }

    @Test
    void aSecondCompletionFailureKeepsTheAttemptOpen() throws IOException {
        stubReview();
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision("advisory", true));
        when(api.startSecondReviewAttempt(
            eq(42L), eq(SHA), eq(ATTEMPT_ID), eq("opencode-go"), eq("other-model"),
            eq("high_risk"), eq("v1")))
            .thenReturn(Map.of("completed", false, "attempt", Map.of("id", SECOND_ATTEMPT_ID)));
        when(api.completeReviewAttempt(eq(42L), eq(SECOND_ATTEMPT_ID), anyMap()))
            .thenThrow(new IOException("completion down"));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        verify(api, never()).failReviewAttempt(eq(42L), eq(SECOND_ATTEMPT_ID), anyString());
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "failed".equals(body.get("event"))
                && String.valueOf(body.get("reason")).contains("completion failed")));
    }

    @Test
    void aSecondPassFailureInBlockingModeDoesNotApprove() throws IOException {
        stubReview();
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision("blocking", true));
        when(api.startSecondReviewAttempt(
            eq(42L), eq(SHA), eq(ATTEMPT_ID), eq("opencode-go"), eq("other-model"),
            eq("high_risk"), eq("v1")))
            .thenReturn(Map.of("completed", false, "attempt", Map.of("id", SECOND_ATTEMPT_ID)));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> new ReviewTicketProcessor.Outcome(
                ReviewTicketProcessor.Status.FAILED,
                "second model failed",
                null, null,
                new ReviewTicketProcessor.VerificationOutcome(List.of(), List.of()),
                10)).processTicket(ticket());

        assertEquals(ReviewWorker.Status.FAILED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api).failReviewAttempt(42L, SECOND_ATTEMPT_ID, "second model failed");
    }

    @Test
    void aDecisionFailureLeavesTheTicketInReview() throws IOException {
        stubReview();
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenThrow(new IOException("backend down"));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.FAILED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
        verify(api, never()).escalateFix(anyLong(), anyString(), anyMap());
        verify(api, never()).startSecondReviewAttempt(
            anyLong(), anyString(), anyString(), any(), any(), any(), any());
    }

    @Test
    void fg175D11NoRunDecisionIgnoresACompletedSecondAttempt() throws IOException {
        stubReview();
        Map<String, Object> skipped = new LinkedHashMap<>();
        skipped.put("run", false);
        skipped.put("status", "skipped");
        skipped.put("reason", "mode_off");
        skipped.put("mode", "off");
        skipped.put("second", Map.of(
            "attemptId", SECOND_ATTEMPT_ID, "status", "completed", "verdict", "request_changes"));
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(skipped);

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(1, phases.approveCalls);
        verify(api, never()).aggregateReviewPasses(anyLong(), any(), any(), any());
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
        verify(api, never()).startSecondReviewAttempt(
            anyLong(), anyString(), anyString(), any(), any(), any(), any());
    }

    @Test
    void aFinalizedDecisionSkipsWithoutSideEffects() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "clean", "headSha", SHA, "headRef", "feat/x", "baseBranch", "main"));
        when(api.startReviewAttempt(42L, SHA, "opencode-go", "beam-free")).thenReturn(Map.of(
            "completed", true,
            "attempt", Map.of("id", ATTEMPT_ID, "verdict", "approve")));
        Map<String, Object> diff = new LinkedHashMap<>();
        diff.put("prNumber", 7);
        diff.put("files", List.of(Map.of("filename", "src/a.js")));
        when(api.getPRDiff(42L)).thenReturn(diff);
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(Map.of("run", false, "finalized", true, "reason", "already_finalized"));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.SKIPPED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
        verify(api, never()).aggregateReviewPasses(anyLong(), any(), any(), any());
    }

    @Test
    void aCommentSecondPassWithBlockingCriticalEscalatesInsteadOfLooping() throws IOException {
        stubSecondReview();
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(aggregate(true, false));

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("comment")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api).escalateFix(42L, "second_review_blocking_without_fix_request");
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
    }

    @Test
    void aCompletedSecondPassAggregatesWithoutRerunningTheModel() throws IOException {
        when(api.getReviewMergeability(42L)).thenReturn(Map.of(
            "state", "clean", "headSha", SHA, "headRef", "feat/x", "baseBranch", "main"));
        when(api.startReviewAttempt(42L, SHA, "opencode-go", "beam-free")).thenReturn(Map.of(
            "completed", true,
            "attempt", Map.of("id", ATTEMPT_ID, "verdict", "approve")));
        Map<String, Object> diff = new LinkedHashMap<>();
        diff.put("prNumber", 7);
        diff.put("files", List.of(Map.of("filename", "src/a.js")));
        when(api.getPRDiff(42L)).thenReturn(diff);
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision("blocking", true));
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(aggregate(true, false));

        Map<String, Object> decision = decision("blocking", true);
        decision.put("second", Map.of(
            "attemptId", SECOND_ATTEMPT_ID, "status", "completed", "verdict", "request_changes"));
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision);

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> {
                throw new AssertionError("the second model must not rerun");
            }).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api).requestReviewChanges(eq(42L), eq(SECOND_ATTEMPT_ID), anyString());
    }

    @Test
    void fg162D6UnavailableCrossProviderIsRecordedWithAReasonAndPrimaryStillApproves()
        throws IOException {
        stubReview();
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision("advisory", true));
        ReviewWorker worker = workerWithSecondPlan(
            completedRunner("approve"),
            (ticketId, parentAttemptId, provider, model) ->
                ReviewWorker.SecondPassRunner.unavailable("SECOND_PROVIDER_UNAVAILABLE"));

        ReviewWorker.CycleOutcome outcome = worker.processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(1, phases.approveCalls);
        verify(api, never()).startSecondReviewAttempt(
            anyLong(), anyString(), anyString(), any(), any(), any(), any());
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "skipped".equals(body.get("event"))
                && "provider_unavailable".equals(body.get("reason"))
                && body.get("detail") instanceof Map<?, ?> detail
                && "SECOND_PROVIDER_UNAVAILABLE".equals(detail.get("unavailableReason"))));
    }

    @Test
    void fg162D6MapsBackendProviderConfigWithoutExposingTheCredential() {
        ProviderSettings primary = new ProviderSettings(
            "opencode-go", "primary-key", null, "beam-free", 4096, "medium", true);
        Map<String, Object> config = new LinkedHashMap<>();
        config.put("provider_type", "openai");
        config.put("model", "gpt-second");
        config.put("base_url", "https://api.openai.com");
        config.put("max_tokens", 8192);
        config.put("effort", "high");
        config.put("api_key", "second-provider-secret");

        ProviderSettings second = ReviewWorker.secondProviderFromConfig(
            primary, "openai", "gpt-second", config);

        assertTrue(second != null);
        assertEquals("generic", second.normalizedType());
        assertEquals("gpt-second", second.model());
        assertEquals("second-provider-secret", second.apiKey());
        assertEquals(8192, second.maxTokens());
        assertEquals("high", second.effort());
        assertFalse(second.toString().contains("second-provider-secret"));
        assertNull(ReviewWorker.secondProviderFromConfig(
            primary, "openai", "gpt-second", Map.of("model", "gpt-second")));
        // The same-provider fallback still rejects a cross-provider request.
        assertNull(ReviewWorker.secondProvider(primary, "openai", "gpt-second"));
    }

    @Test
    void fg162D7CostCappedDecisionEscalatesInsteadOfApproving() throws IOException {
        stubReview();
        Map<String, Object> capped = decision("advisory", true);
        capped.put("run", false);
        capped.put("reason", "cost_capped");
        capped.put("costCapped", true);
        capped.put("capReason", "duration_cap");
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(capped);

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        ArgumentCaptor<Map<String, Object>> details = ArgumentCaptor.forClass(Map.class);
        verify(api).escalateFix(eq(42L), eq("second_review_cost_capped"), details.capture());
        assertEquals(List.of("cost_capped"), details.getValue().get("reasons"));
        assertEquals("duration_cap", details.getValue().get("capReason"));
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "escalated".equals(body.get("event"))
                && "cost_capped".equals(body.get("reason"))));
    }

    @Test
    void fg162D7PreCallDurationCapFailsWithoutStartingProviderCall() throws IOException {
        stubSecondReview();
        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> new ReviewTicketProcessor.Outcome(
                ReviewTicketProcessor.Status.FAILED,
                "cost_capped:duration_cap before provider call",
                null, null,
                new ReviewTicketProcessor.VerificationOutcome(List.of(), List.of()),
                900000)).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        verify(api).failReviewAttempt(
            42L, SECOND_ATTEMPT_ID, "cost_capped:duration_cap before provider call");
        verify(api).escalateFix(eq(42L), eq("second_review_cost_capped"), anyMap());
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "skipped".equals(body.get("event"))
                && "cost_capped".equals(body.get("reason"))));
    }

    @Test
    void fg162D9SecuritySensitiveFindingEscalatesWithBothEvidenceSets() throws IOException {
        stubSecondReview();
        Map<String, Object> result = aggregate(true, false);
        Map<String, Object> decisionMap = new LinkedHashMap<>();
        decisionMap.put("block", true);
        decisionMap.put("escalate", true);
        decisionMap.put("mode", "blocking");
        decisionMap.put("primaryBlocking", false);
        decisionMap.put("secondBlocking", true);
        decisionMap.put("escalationReasons", List.of("security_sensitive"));
        Map<String, Object> finding = new LinkedHashMap<>();
        finding.put("key", "SEC1");
        finding.put("severity", "critical");
        finding.put("blocking", true);
        finding.put("securitySensitive", true);
        finding.put("file", "backend/src/auth/session.js");
        finding.put("line", 10);
        finding.put("message", "Auth bypass");
        finding.put("passes", List.of("primary", "second"));
        finding.put("evidence", List.of(
            Map.of("pass", "primary", "attemptId", ATTEMPT_ID, "severity", "warning",
                "blocking", false, "message", "Token logged"),
            Map.of("pass", "second", "attemptId", SECOND_ATTEMPT_ID, "severity", "critical",
                "blocking", true, "message", "Auth bypass")));
        result.put("decision", decisionMap);
        result.put("findings", List.of(finding));
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(result);

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("request_changes")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        ArgumentCaptor<Map<String, Object>> details = ArgumentCaptor.forClass(Map.class);
        verify(api).escalateFix(eq(42L), eq("second_review_security_sensitive"), details.capture());
        assertEquals(List.of("security_sensitive"), details.getValue().get("reasons"));
        List<?> findings = (List<?>) details.getValue().get("findings");
        assertEquals(1, findings.size());
        List<?> evidence = (List<?>) ((Map<?, ?>) findings.get(0)).get("evidence");
        assertEquals(2, evidence.size());
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
        verify(api).recordReviewPassEvent(eq(42L), argThat(body ->
            "escalated".equals(body.get("event"))
                && "security_sensitive".equals(body.get("reason"))));
    }

    @Test
    void fg162D9CapExhaustionFromAggregateEscalatesWithReasonAndEvidence() throws IOException {
        stubSecondReview();
        Map<String, Object> result = aggregate(true, false);
        Map<String, Object> decisionMap = new LinkedHashMap<>();
        decisionMap.put("block", false);
        decisionMap.put("escalate", true);
        decisionMap.put("mode", "advisory");
        decisionMap.put("primaryBlocking", false);
        decisionMap.put("secondBlocking", true);
        decisionMap.put("escalationReasons", List.of("cost_capped"));
        decisionMap.put("capReason", "token_cap");
        result.put("decision", decisionMap);
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(result);

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> completed("comment")).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        ArgumentCaptor<Map<String, Object>> details = ArgumentCaptor.forClass(Map.class);
        verify(api).escalateFix(eq(42L), eq("second_review_cost_capped"), details.capture());
        assertEquals(List.of("cost_capped"), details.getValue().get("reasons"));
        assertEquals("token_cap", details.getValue().get("capReason"));
    }

    @Test
    void fg162D7LocalTokenCapEscalatesEvenWhenAggregateWouldNot() throws IOException {
        stubReview();
        Map<String, Object> decision = decision("advisory", true);
        decision.put("maxTokens", 100);
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision);
        when(api.startSecondReviewAttempt(
            eq(42L), eq(SHA), eq(ATTEMPT_ID), eq("opencode-go"), eq("other-model"),
            eq("high_risk"), eq("v1")))
            .thenReturn(Map.of("completed", false, "attempt", Map.of("id", SECOND_ATTEMPT_ID)));
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "advisory"))
            .thenReturn(aggregate(false, false));
        ReviewTicketProcessor.Outcome overCap = new ReviewTicketProcessor.Outcome(
            ReviewTicketProcessor.Status.COMPLETED,
            null,
            SHA,
            completed("comment").result(),
            completed("comment").verification(),
            1234,
            80L,
            30L);

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"),
            job -> overCap).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals(0, phases.approveCalls);
        ArgumentCaptor<Map<String, Object>> details = ArgumentCaptor.forClass(Map.class);
        verify(api).escalateFix(eq(42L), eq("second_review_cost_capped"), details.capture());
        assertEquals("token_cap", details.getValue().get("capReason"));
        assertEquals(110L, details.getValue().get("tokens"));
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
    }

    @Test
    void fg162D7CappedPassNeverPublishesOrFallsBackWhenPublishWouldFail()
        throws IOException {
        stubReview();
        Map<String, Object> decision = decision("advisory", true);
        decision.put("maxTokens", 100);
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision);
        when(api.startSecondReviewAttempt(
            eq(42L), eq(SHA), eq(ATTEMPT_ID), eq("opencode-go"), eq("other-model"),
            eq("high_risk"), eq("v1")))
            .thenReturn(Map.of("completed", false, "attempt", Map.of("id", SECOND_ATTEMPT_ID)));
        ReviewTicketProcessor.Outcome overCap = new ReviewTicketProcessor.Outcome(
            ReviewTicketProcessor.Status.COMPLETED,
            null,
            SHA,
            completed("comment").result(),
            completed("comment").verification(),
            1234,
            80L,
            30L);
        List<String> published = new ArrayList<>();
        ReviewWorker.ReviewPublisher publisher = (pullNumber, sha, attemptId, result) -> {
            published.add(attemptId);
            if (SECOND_ATTEMPT_ID.equals(attemptId)) {
                throw new IOException("publish down for capped pass");
            }
            return new GitHubReviewService.PublishResult(77L, false);
        };

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"), job -> overCap, publisher).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals("second_review_cost_capped", outcome.reason());
        assertEquals(0, phases.approveCalls);
        assertEquals(List.of(ATTEMPT_ID), published,
            "a capped pass must not be published after the cap is enforced");
        verify(api).failReviewAttempt(eq(42L), eq(SECOND_ATTEMPT_ID),
            argThat(reason -> String.valueOf(reason).startsWith("cost_capped:token_cap")));
        ArgumentCaptor<Map<String, Object>> details = ArgumentCaptor.forClass(Map.class);
        verify(api).escalateFix(eq(42L), eq("second_review_cost_capped"), details.capture());
        assertEquals("token_cap", details.getValue().get("capReason"));
        verify(api, never()).requestReviewChanges(anyLong(), anyString(), anyString());
    }

    @Test
    void fg162D7CappedPassInBlockingModeEscalatesInsteadOfRetryingTheProvider()
        throws IOException {
        stubSecondReview();
        Map<String, Object> decision = decision("blocking", true);
        decision.put("maxTokens", 100);
        when(api.secondReviewDecision(eq(42L), eq(ATTEMPT_ID), anyList(), eq(false)))
            .thenReturn(decision);
        when(api.completeReviewAttempt(eq(42L), eq(SECOND_ATTEMPT_ID), anyMap()))
            .thenThrow(new IOException("completion down"));
        ReviewTicketProcessor.Outcome overCap = new ReviewTicketProcessor.Outcome(
            ReviewTicketProcessor.Status.COMPLETED,
            null,
            SHA,
            completed("comment").result(),
            completed("comment").verification(),
            1234,
            80L,
            30L);

        ReviewWorker.CycleOutcome outcome = workerWithSecond(
            completedRunner("approve"), job -> overCap).processTicket(ticket());

        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertEquals("second_review_cost_capped", outcome.reason());
        assertEquals(0, phases.approveCalls);
        assertEquals(ATTEMPT_ID, publishedAttempt.get());
        verify(api).failReviewAttempt(eq(42L), eq(SECOND_ATTEMPT_ID),
            argThat(reason -> String.valueOf(reason).startsWith("cost_capped:token_cap")));
        verify(api).escalateFix(eq(42L), eq("second_review_cost_capped"), anyMap());
        verify(api, never()).completeReviewAttempt(eq(42L), eq(SECOND_ATTEMPT_ID), anyMap());
    }

    @Test
    void fg162D9EscalationDetailsStayWithinTheRouteByteLimit() throws IOException {
        stubSecondReview();
        Map<String, Object> result = aggregate(true, false);
        @SuppressWarnings("unchecked")
        Map<String, Object> decisionMap = (Map<String, Object>) result.get("decision");
        decisionMap.put("escalate", true);
        decisionMap.put("escalationReasons", List.of("security_sensitive"));
        List<Map<String, Object>> findings = new ArrayList<>();
        for (int i = 0; i < 20; i += 1) {
            String longFile = "backend/src/" + "é".repeat(500) + "-" + i;
            String longMessage = "message-" + "😀".repeat(450);
            List<Map<String, Object>> evidence = new ArrayList<>();
            for (int j = 0; j < 4; j += 1) {
                evidence.add(Map.of(
                    "pass", j % 2 == 0 ? "primary" : "second",
                    "attemptId", j % 2 == 0 ? ATTEMPT_ID : SECOND_ATTEMPT_ID,
                    "severity", "critical",
                    "blocking", true,
                    "file", longFile,
                    "line", i + 1,
                    "message", longMessage));
            }
            findings.add(Map.of(
                "key", "finding-" + i,
                "severity", "critical",
                "blocking", true,
                "securitySensitive", true,
                "file", longFile,
                "line", i + 1,
                "message", longMessage,
                "passes", List.of("primary", "second"),
                "evidence", evidence));
        }
        result.put("findings", findings);
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(result);

        workerWithSecond(completedRunner("approve"), job -> completed("comment"))
            .processTicket(ticket());

        ArgumentCaptor<Map<String, Object>> details = ArgumentCaptor.forClass(Map.class);
        verify(api).escalateFix(eq(42L), eq("second_review_security_sensitive"), details.capture());
        String encoded = new com.fasterxml.jackson.databind.ObjectMapper()
            .writeValueAsString(details.getValue());
        int encodedBytes = encoded.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        assertTrue(encodedBytes <= 32768,
            "escalation details exceeded 32KB in UTF-8 bytes: " + encodedBytes);
        assertTrue(encoded.length() <= 32768,
            "escalation details exceeded 32KB characters: " + encoded.length());
        List<?> sent = (List<?>) details.getValue().get("findings");
        assertFalse(sent.isEmpty());
        for (Object item : sent) {
            Map<?, ?> row = (Map<?, ?>) item;
            assertTrue(String.valueOf(row.get("file")).length() <= 300);
        }
    }

    @Test
    void fg162D7ReviewCompletionCarriesReportedTokens() throws IOException {
        stubReview();
        ReviewTicketProcessor.Outcome withTokens = new ReviewTicketProcessor.Outcome(
            ReviewTicketProcessor.Status.COMPLETED,
            null,
            SHA,
            completed("comment").result(),
            completed("comment").verification(),
            1234,
            1500L,
            250L);

        worker(job -> withTokens, publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());

        ArgumentCaptor<Map<String, Object>> completion = ArgumentCaptor.forClass(Map.class);
        verify(api).completeReviewAttempt(eq(42L), eq(ATTEMPT_ID), completion.capture());
        assertEquals(1500L, completion.getValue().get("tokensIn"));
        assertEquals(250L, completion.getValue().get("tokensOut"));
    }

    private static class FakePhases implements ReviewPhaseReconciler.PhaseClient {
        String phase = "review";
        int reconcileCalls;
        int approveCalls;
        String approvedAttempt;

        @Override
        public String currentPhase(long ticketId) {
            return phase;
        }

        @Override
        public void reconcileToReview(long ticketId) {
            reconcileCalls++;
            phase = "review";
        }

        @Override
        public void transitionToHumanApproval(long ticketId, String attemptId) {
            approveCalls++;
            approvedAttempt = attemptId;
            phase = "human_approval";
        }
    }
    @Test
    void propagatesSpecConvergenceAndAcceptanceCriteriaIntoReviewPromptRequest()
        throws IOException {
        stubReview();
        when(api.listAcceptanceCriteria(42L)).thenReturn(List.of("FR1: filtering works"));
        ReviewWorker.CycleOutcome outcome = workerWithSpecConvergence(true)
            .processTicket(ticket());
        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertTrue(capturedJob.get().prompt().specConvergence());
        assertEquals(List.of("FR1: filtering works"),
            capturedJob.get().prompt().acceptanceCriteria());
        String prompt = new ReviewPromptBuilder(() -> "testnonce")
            .build(capturedJob.get().prompt());
        assertTrue(prompt.contains("FR1: filtering works"));
        assertTrue(prompt.contains("## Spec convergence check"));
    }

    @Test
    void acceptanceCriteriaFetchFailureDoesNotBlockReview() throws IOException {
        stubReview();
        when(api.listAcceptanceCriteria(42L)).thenThrow(new IOException("criteria down"));
        ReviewWorker.CycleOutcome outcome = workerWithSpecConvergence(true)
            .processTicket(ticket());
        assertEquals(ReviewWorker.Status.COMPLETED, outcome.status());
        assertTrue(capturedJob.get().prompt().acceptanceCriteria().isEmpty());
    }

    @Test
    void leavesSpecConvergenceOffByDefaultInReviewPromptRequest() throws IOException {
        stubReview();
        ReviewWorker.CycleOutcome defaults = worker(
            completedRunner("approve"), publisher(), SecretRedactor.patternsOnly())
            .processTicket(ticket());
        assertEquals(ReviewWorker.Status.COMPLETED, defaults.status());
        assertFalse(capturedJob.get().prompt().specConvergence());
        String defaultPrompt = new ReviewPromptBuilder(() -> "testnonce")
            .build(capturedJob.get().prompt());
        assertFalse(defaultPrompt.contains("## Spec convergence check"));
    }

}
