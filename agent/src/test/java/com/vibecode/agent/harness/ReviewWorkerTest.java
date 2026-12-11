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
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ReviewWorkerTest {

    private static final String SHA = "a".repeat(40);
    private static final String ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";

    @TempDir
    Path workspace;

    private final ApiService api = mock(ApiService.class);
    private final FakePhases phases = new FakePhases();
    private final ReviewPhaseReconciler reconciler = new ReviewPhaseReconciler(phases);
    private final AtomicReference<ReviewTicketProcessor.Job> capturedJob = new AtomicReference<>();
    private final AtomicReference<Integer> publishedPull = new AtomicReference<>();
    private final AtomicReference<String> publishedAttempt = new AtomicReference<>();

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
        verify(api, never()).getPRDiff(anyLong());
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
        }
    }
}
