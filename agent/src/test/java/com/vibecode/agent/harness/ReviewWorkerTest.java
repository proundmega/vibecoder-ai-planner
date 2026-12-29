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
        return new ReviewWorker(
            api,
            GitService.branchOnly("github", "https://github.com/owner/repo.git", "repo"),
            ticketId -> List.of("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"),
            primary,
            (ticketId, headRef, headSha) -> ReviewWorker.session(workspace),
            publisher(),
            reconciler,
            SecretRedactor.patternsOnly(),
            (provider, model) -> second,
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
        verify(api).escalateFix(42L, "second_review_disagreement");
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
    void aFailedEscalationIsNotFinalized() throws IOException {
        stubSecondReview();
        when(api.aggregateReviewPasses(42L, ATTEMPT_ID, SECOND_ATTEMPT_ID, "blocking"))
            .thenReturn(aggregate(true, true));
        doThrow(new IOException("escalation down"))
            .when(api).escalateFix(42L, "second_review_disagreement");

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
        verify(api, never()).escalateFix(anyLong(), anyString());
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
