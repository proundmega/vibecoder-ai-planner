package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.GitHubService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class QaReportPublisherTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private QaJob job() throws Exception {
        return MAPPER.readValue("""
            {"id":"33333333-3333-4333-8333-333333333333","projectId":1,"ticketId":42,
             "prUrl":"https://github.com/acme/app/pull/9","baseRef":"main",
             "headRef":"feature/x","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
             "status":"claimed"}
            """, QaJob.class);
    }

    private QaResultParser.Report report(String summary) {
        return new QaResultParser.Report(
            "fail", summary, List.of("smoke"), List.of(Map.of("kind", "http", "description", "GET /x -> 500")),
            List.of("empty input"), List.of("no browser"), Map.of());
    }

    @Test
    void publishesRedactedBoundedCommentReview() throws Exception {
        GitHubService gitHub = mock(GitHubService.class);
        when(gitHub.listPullRequestReviews(9)).thenReturn(List.of());
        when(gitHub.getPullRequestHeadSha(9)).thenReturn("a".repeat(40));
        when(gitHub.createPullRequestReview(anyInt(), anyString(), anyString())).thenReturn(77L);
        QaReportPublisher.GitHubPublisher publisher = new QaReportPublisher.GitHubPublisher(
            gitHub, new SecretRedactor(List.of("known-secret")));

        QaReportPublisher.PublishResult result = publisher.publish(
            job(),
            report("failed with known-secret and ghp_abcdefghijklmnopqrstuvwxyz123456"),
            Map.of("command_outcomes", List.of(Map.of("command", "npm run smoke"))));

        assertTrue(result.reviewId() == 77L);
        assertFalse(result.adopted());
        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(gitHub).createPullRequestReview(eq(9), eq("a".repeat(40)), body.capture());
        assertTrue(body.getValue().startsWith("<!-- vibecode-qa:33333333-3333-4333-8333-333333333333 -->"));
        assertTrue(body.getValue().contains("FAIL"));
        assertTrue(body.getValue().contains("Covered behavior"));
        assertTrue(body.getValue().contains("Limitations"));
        assertTrue(body.getValue().contains("Supervisor command outcomes"));
        assertFalse(body.getValue().contains("known-secret"));
        assertFalse(body.getValue().contains("ghp_"));
    }

    @Test
    void updatesAnExistingMatchingReviewInPlaceAndRejectsHeadMoved() throws Exception {
        GitHubService gitHub = mock(GitHubService.class);
        String marker = QaReportPublisher.GitHubPublisher.marker(
            "33333333-3333-4333-8333-333333333333");
        when(gitHub.listPullRequestReviews(9)).thenReturn(List.of(
            new GitHubService.PullRequestReview(
                55L, "a".repeat(40), marker + "\n\nold PASS report", "bot", "COMMENTED")));
        when(gitHub.updatePullRequestReview(eq(9), eq(55L), anyString())).thenReturn(55L);
        QaReportPublisher.GitHubPublisher publisher = new QaReportPublisher.GitHubPublisher(
            gitHub, SecretRedactor.patternsOnly());

        QaReportPublisher.PublishResult result = publisher.publish(
            job(), report("rerun now fails"), Map.of());

        assertTrue(result.adopted());
        assertTrue(result.reviewId() == 55L);
        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(gitHub).updatePullRequestReview(eq(9), eq(55L), body.capture());
        assertTrue(body.getValue().contains("FAIL"));
        assertTrue(body.getValue().contains("rerun now fails"));
        assertFalse(body.getValue().contains("old PASS report"));
        verify(gitHub, never()).createPullRequestReview(anyInt(), anyString(), anyString());

        GitHubService moved = mock(GitHubService.class);
        when(moved.listPullRequestReviews(9)).thenReturn(List.of());
        when(moved.getPullRequestHeadSha(9)).thenReturn("b".repeat(40));
        QaReportPublisher.GitHubPublisher stale = new QaReportPublisher.GitHubPublisher(
            moved, SecretRedactor.patternsOnly());
        assertThrows(IOException.class, () -> stale.publish(job(), report("failed"), Map.of()));
    }

    @Test
    void backendPublisherUsesTheProviderNeutralReportRoute() throws Exception {
        ApiService api = mock(ApiService.class);
        String marker = QaReportPublisher.GitHubPublisher.marker(
            "33333333-3333-4333-8333-333333333333");
        when(api.publishReviewReport(eq(42L), eq("a".repeat(40)), eq(marker), anyString()))
            .thenReturn(Map.of("reviewId", 88, "updated", true));
        QaReportPublisher.BackendPublisher publisher = new QaReportPublisher.BackendPublisher(
            api, new SecretRedactor(List.of("known-secret")));

        QaReportPublisher.PublishResult result = publisher.publish(
            job(), report("failed with known-secret"), Map.of());

        assertTrue(result.reviewId() == 88L);
        assertTrue(result.adopted());
        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(api).publishReviewReport(eq(42L), eq("a".repeat(40)), eq(marker), body.capture());
        assertTrue(body.getValue().startsWith(marker));
        assertFalse(body.getValue().contains("known-secret"));
    }

    @Test
    void capsThePublishedBody() throws Exception {
        String marker = "<!-- vibecode-qa:33333333-3333-4333-8333-333333333333 -->";
        QaResultParser.Report huge = new QaResultParser.Report(
            "fail", "x".repeat(4_000), List.of("y".repeat(1_000)),
            List.of(), List.of(), List.of("z".repeat(1_000)), Map.of());
        String body = QaReportPublisher.GitHubPublisher.body(
            marker, SecretRedactor.patternsOnly(), huge,
            Map.of("command_outcomes", List.of(Map.of("output", "q".repeat(60_000)))));
        assertTrue(body.length() <= QaReportPublisher.GitHubPublisher.MAX_BODY_CHARS + 100);
        assertTrue(body.contains("[QA report truncated]"));
    }
}
