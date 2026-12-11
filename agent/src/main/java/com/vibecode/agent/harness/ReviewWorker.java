package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.GitHubTokenSource;
import com.vibecode.agent.service.GitService;
import com.vibecode.agent.service.WorkspaceManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Runs the fg-31 reviewer from the agent cycle (fg-138 / fg-31 D5).
 *
 * <p>One poll lists the phase-scoped review queue, checks mergeability, pins
 * the disposable workspace to the reviewed SHA, runs supervisor verification
 * and the read-only model session through {@link ReviewTicketProcessor},
 * publishes a COMMENT review, records the attempt and then either moves an
 * approval to {@code human_approval}, hands a {@code request_changes} review to
 * fg-32, or leaves the ticket in {@code review}. It never commits, pushes,
 * merges or transitions to {@code done}.</p>
 */
public final class ReviewWorker {

    private static final Logger log = LoggerFactory.getLogger(ReviewWorker.class);
    private static final Duration CLONE_TIMEOUT = Duration.ofMinutes(5);
    private static final Duration VERIFICATION_TIMEOUT = Duration.ofMinutes(10);
    private static final Pattern REVIEW_NUMBER = Pattern.compile(
        "/(?:pull|pulls|merge_requests)/(\\d+)");

    private final ApiService apiService;
    private final GitService gitService;
    private final Function<Long, List<String>> planningDocs;
    private final ReviewRunner runner;
    private final WorkspaceProvider workspaces;
    private final ReviewPublisher publisher;
    private final ReviewPhaseReconciler reconciler;
    private final SecretRedactor redactor;
    private final String providerName;
    private final String model;

    /**
     * Production wiring. The processor and collaborator seams are fixed here so
     * the cycle cannot be reconfigured from repository content.
     */
    public ReviewWorker(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings provider,
        com.vibecode.agent.service.GitHubService gitHubService,
        GitHubTokenSource tokenSource,
        String githubToken,
        HarnessConfig harnessConfig,
        GitService gitService
    ) {
        this(
            apiService,
            gitService,
            new PlanningDocFetcher(apiService, config)::fetch,
            reviewProcessor(config, apiService, provider, harnessConfig, githubToken),
            workspaceProvider(config, gitService, tokenSource, githubToken),
            reviewPublisher(new DefaultGitHubServiceFactory(gitHubService)),
            phaseReconciler(apiService),
            new SecretRedactor(knownSecrets(config, provider, githubToken)),
            provider == null ? null : provider.type(),
            provider == null ? null : provider.model()
        );
    }

    /**
     * Test seam: every collaborator is injected, so the cycle can be exercised
     * without a model, a network or a real git clone.
     */
    ReviewWorker(
        ApiService apiService,
        GitService gitService,
        Function<Long, List<String>> planningDocs,
        ReviewRunner runner,
        WorkspaceProvider workspaces,
        ReviewPublisher publisher,
        ReviewPhaseReconciler reconciler,
        SecretRedactor redactor,
        String providerName,
        String model
    ) {
        if (apiService == null) {
            throw new IllegalArgumentException("ApiService is required");
        }
        if (runner == null || workspaces == null || publisher == null || reconciler == null) {
            throw new IllegalArgumentException("review worker collaborators are required");
        }
        this.apiService = apiService;
        this.gitService = gitService;
        this.planningDocs = planningDocs == null ? ticketId -> List.of() : planningDocs;
        this.runner = runner;
        this.workspaces = workspaces;
        this.publisher = publisher;
        this.reconciler = reconciler;
        this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        this.providerName = providerName;
        this.model = model;
    }

    /**
     * One review cycle. A failure on one ticket never stops the next.
     */
    public void pollOnce() {
        List<Ticket> tickets;
        try {
            tickets = apiService.listPhaseReviewTickets();
        } catch (IOException | RuntimeException error) {
            log.warn("Could not list review tickets: {}", safe(error));
            return;
        }
        log.info("Found {} ticket(s) in the review phase", tickets.size());
        for (Ticket ticket : tickets) {
            try {
                CycleOutcome outcome = processTicket(ticket);
                if (outcome.status() == Status.SKIPPED) {
                    log.info("Skipped review for ticket {}: {}", ticket.getId(), outcome.reason());
                }
            } catch (IOException | RuntimeException error) {
                log.warn("Review failed for ticket {}: {}", ticket.getId(), safe(error));
            }
        }
    }

    CycleOutcome processTicket(Ticket ticket) throws IOException {
        if (ticket == null || ticket.getId() == null) {
            return new CycleOutcome(Status.SKIPPED, "ticket is missing");
        }
        if (!"review".equals(ticket.getStatus())) {
            return new CycleOutcome(Status.SKIPPED, "ticket status is not review");
        }
        if (isBlank(ticket.getPrUrl())) {
            return new CycleOutcome(Status.SKIPPED, "ticket has no pr_url");
        }

        long ticketId = ticket.getId();
        Map<String, Object> mergeability = apiService.getReviewMergeability(ticketId);
        String state = text(mergeability.get("state"));
        if (ReviewTicketProcessor.MergeabilityGate.blocksReview(state)) {
            return new CycleOutcome(
                Status.SKIPPED, "branch is not reviewable: " + state);
        }
        String headSha = text(mergeability.get("headSha"));
        String headRef = text(mergeability.get("headRef"));
        String baseRef = text(mergeability.get("baseBranch"));
        if (isBlank(headSha) || isBlank(headRef)) {
            return new CycleOutcome(
                Status.SKIPPED, "review head SHA or branch is unavailable");
        }

        try {
            reconciler.ensureReviewPhase(ticketId);
        } catch (IOException | RuntimeException error) {
            return new CycleOutcome(
                Status.FAILED, "phase reconciliation failed: " + safe(error));
        }

        Map<String, Object> started = apiService.startReviewAttempt(
            ticketId, headSha, providerName, model);
        if (Boolean.TRUE.equals(started.get("completed"))) {
            retryCompletedSideEffects(ticketId, started);
            return new CycleOutcome(Status.SKIPPED, "review already completed for this SHA");
        }
        String attemptId = attemptId(started);
        if (isBlank(attemptId)) {
            return new CycleOutcome(Status.FAILED, "review attempt id is missing");
        }

        Map<String, Object> diff = apiService.getPRDiff(ticketId);
        int pullNumber = pullNumber(diff, ticket.getPrUrl());
        if (pullNumber <= 0) {
            return failAttempt(ticketId, attemptId, "pull request number is unavailable");
        }
        ReviewPromptBuilder.PullRequest pullRequest = pullRequest(
            ticket, diff, pullNumber, baseRef, headRef, headSha);
        ReviewPromptBuilder.Request request = new ReviewPromptBuilder.Request(
            ticket,
            "review",
            List.of(),
            planningDocs.apply(ticketId),
            List.of(),
            pullRequest,
            0,
            List.of()
        );

        try (WorkspaceSession session = workspaces.open(ticketId, headRef, headSha)) {
            ReviewTicketProcessor.Outcome outcome = runner.run(
                new ReviewTicketProcessor.Job(ticket, request, session.path(), headSha));
            if (outcome == null || outcome.status() != ReviewTicketProcessor.Status.COMPLETED) {
                return failAttempt(
                    ticketId,
                    attemptId,
                    outcome == null ? "review returned no outcome"
                        : outcome.reason() == null ? "review failed" : outcome.reason());
            }
            return complete(
                ticketId, attemptId, headSha, pullNumber, outcome);
        }
    }

    private CycleOutcome complete(
        long ticketId,
        String attemptId,
        String headSha,
        int pullNumber,
        ReviewTicketProcessor.Outcome outcome
    ) throws IOException {
        ReviewResultParser.Result result = outcome.result();
        long reviewId;
        try {
            GitHubReviewService.PublishResult published = publisher.publish(
                pullNumber, headSha, attemptId, result);
            reviewId = published.reviewId();
        } catch (GitHubReviewService.HeadMovedException error) {
            // The head check runs before the POST, so this attempt is safe to
            // fail and the next cycle reviews the new SHA.
            return failAttempt(ticketId, attemptId, "publish failed: " + safe(error));
        } catch (IOException | RuntimeException error) {
            // The POST may have succeeded before the response failed. Keep the
            // attempt open so the retry adopts the marker review instead of
            // posting a second one.
            log.warn("Publish outcome for ticket {} is uncertain; keeping attempt open: {}",
                ticketId, safe(error));
            return new CycleOutcome(Status.FAILED, "publish failed: " + safe(error));
        }

        Map<String, Object> completion = new LinkedHashMap<>();
        completion.put("verdict", result.verdict());
        completion.put("verification", verification(outcome.verification()));
        completion.put("findings", findings(result));
        completion.put("githubReviewId", reviewId);
        completion.put("durationMs", outcome.durationMs());

        try {
            apiService.completeReviewAttempt(ticketId, attemptId, completion);
        } catch (IOException | RuntimeException error) {
            // The publish already happened. Reusing the same attempt id lets the
            // next cycle adopt the marker review instead of posting a second one.
            throw new IOException("review completion failed: " + safe(error), error);
        }

        if (outcome.approved()) {
            try {
                boolean moved = reconciler.approve(ticketId, attemptId);
                if (!moved) {
                    log.warn("Ticket {} phase moved before approval; staying in review",
                        ticketId);
                }
            } catch (IOException | RuntimeException error) {
                log.warn("Could not move ticket {} to human_approval: {}",
                    ticketId, safe(error));
            }
        } else if ("request_changes".equals(result.verdict())) {
            try {
                apiService.requestReviewChanges(ticketId, attemptId, result.summary());
            } catch (IOException | RuntimeException error) {
                // The review is published and the attempt completed; the fix
                // handoff is retried by fg-32's idempotent request-changes route.
                log.warn("Could not request changes for ticket {}: {}",
                    ticketId, safe(error));
            }
        }
        return new CycleOutcome(Status.COMPLETED, result.verdict());
    }

    /**
     * A completed attempt is idempotent, but its post-review side effects are
     * not: a transient failure moving to human_approval or creating the fg-32
     * fix request must be retried even though the review itself is done. Both
     * operations are idempotent on the backend.
     */
    private void retryCompletedSideEffects(long ticketId, Map<String, Object> started) {
        Object value = started == null ? null : started.get("attempt");
        if (!(value instanceof Map<?, ?> attempt)) {
            return;
        }
        String attemptId = text(attempt.get("id"));
        String verdict = text(attempt.get("verdict"));
        if (isBlank(attemptId)) {
            return;
        }
        try {
            if ("approve".equals(verdict)) {
                reconciler.approve(ticketId, attemptId);
            } else if ("request_changes".equals(verdict)) {
                apiService.requestReviewChanges(ticketId, attemptId, null);
            }
        } catch (IOException | RuntimeException error) {
            log.warn("Could not retry the {} side effect for ticket {}: {}",
                verdict, ticketId, safe(error));
        }
    }

    private CycleOutcome failAttempt(long ticketId, String attemptId, String reason) {
        String redacted = redactor.redact(reason);
        try {
            apiService.failReviewAttempt(ticketId, attemptId, redacted);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not record the failed review attempt for ticket {}: {}",
                ticketId, safe(error));
        }
        return new CycleOutcome(Status.FAILED, redacted);
    }

    private ReviewPromptBuilder.PullRequest pullRequest(
        Ticket ticket,
        Map<String, Object> diff,
        int pullNumber,
        String baseRef,
        String headRef,
        String headSha
    ) {
        List<ReviewPromptBuilder.ChangedFile> files = new ArrayList<>();
        StringBuilder patchText = new StringBuilder();
        Object rawFiles = diff == null ? null : diff.get("files");
        if (rawFiles instanceof List<?> list) {
            for (Object item : list) {
                if (!(item instanceof Map<?, ?> file)) {
                    continue;
                }
                String path = text(file.get("filename"));
                if (isBlank(path)) {
                    path = text(file.get("path"));
                }
                if (isBlank(path)) {
                    continue;
                }
                String status = text(file.get("status"));
                files.add(new ReviewPromptBuilder.ChangedFile(
                    path, isBlank(status) ? "modified" : status));
                String patch = text(file.get("patch"));
                if (!isBlank(patch)) {
                    patchText.append("### ").append(path);
                    if (!isBlank(status)) {
                        patchText.append(" (").append(status).append(')');
                    }
                    patchText.append("\n\n").append(patch).append("\n\n");
                }
            }
        }
        return new ReviewPromptBuilder.PullRequest(
            String.valueOf(pullNumber),
            ticket.getPrUrl(),
            baseRef,
            headRef,
            headSha,
            files,
            patchText.toString()
        );
    }

    private static int pullNumber(Map<String, Object> diff, String prUrl) {
        Object value = diff == null ? null : diff.get("prNumber");
        if (value instanceof Number number) {
            return number.intValue();
        }
        if (value != null) {
            try {
                return Integer.parseInt(String.valueOf(value));
            } catch (NumberFormatException ignored) {
                // Fall back to the URL below.
            }
        }
        Matcher matcher = REVIEW_NUMBER.matcher(prUrl == null ? "" : prUrl);
        return matcher.find() ? Integer.parseInt(matcher.group(1)) : -1;
    }

    private static Map<String, Object> verification(
        ReviewTicketProcessor.VerificationOutcome outcome
    ) {
        Map<String, Object> verification = new LinkedHashMap<>();
        verification.put("installs", results(outcome.installs()));
        verification.put("commands", results(outcome.commands()));
        return verification;
    }

    private static List<Map<String, Object>> results(List<VerificationResult> results) {
        List<Map<String, Object>> mapped = new ArrayList<>();
        if (results == null) {
            return mapped;
        }
        for (VerificationResult result : results) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("command", result.command());
            row.put("exitCode", result.exitCode());
            row.put("output", result.output());
            row.put("timedOut", result.timedOut());
            row.put("attempts", result.attempts());
            row.put("flaky", result.flaky());
            mapped.add(row);
        }
        return mapped;
    }

    private static List<Map<String, Object>> findings(ReviewResultParser.Result result) {
        List<Map<String, Object>> mapped = new ArrayList<>();
        Set<String> keys = new HashSet<>();
        for (ReviewResultParser.Finding finding : result.findings()) {
            String base = (isBlank(finding.file()) ? "general" : finding.file())
                + (finding.line() == null ? "" : ":" + finding.line())
                + ":" + finding.severity();
            String key = base;
            int suffix = 2;
            while (!keys.add(key)) {
                key = base + "#" + suffix++;
            }
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("findingKey", key);
            row.put("severity", finding.severity());
            row.put("file", finding.file());
            row.put("line", finding.line());
            row.put("message", finding.message());
            row.put("suggestion", finding.suggestion());
            mapped.add(row);
        }
        return mapped;
    }

    private static ReviewRunner reviewProcessor(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings provider,
        HarnessConfig harnessConfig,
        String githubToken
    ) {
        // One HOME per worker: a fresh directory per review accumulated until
        // JVM exit, which is unbounded for a long-lived reviewer.
        Path[] home = new Path[1];
        ReviewTicketProcessor processor = new ReviewTicketProcessor(
            new ReviewPromptBuilder(),
            new ReviewResultParser(),
            ReviewTicketProcessor.AttemptGate.none(),
            ticketId -> text(apiService.getReviewMergeability(ticketId).get("state")),
            ReviewTicketProcessor.hostVerification(harnessConfig, VERIFICATION_TIMEOUT),
            () -> {
                if (home[0] == null) {
                    home[0] = harnessHome();
                }
                return ReviewHarnessClient.open(harnessConfig, provider, home[0]);
            },
            new SecretRedactor(knownSecrets(config, provider, githubToken))
        );
        return processor::process;
    }

    private static Path harnessHome() throws IOException {
        Path home = Files.createTempDirectory("opencode-review-");
        home.toFile().deleteOnExit();
        return home;
    }

    private static WorkspaceProvider workspaceProvider(
        AgentConfig config,
        GitService gitService,
        GitHubTokenSource tokenSource,
        String githubToken
    ) {
        String repoName = gitService == null ? config.getRepoName() : gitService.repoName();
        String repoUrl = gitService == null ? config.getRepoUrl() : gitService.repoUrl();
        return (ticketId, headRef, headSha) -> {
            WorkspaceManager manager = new WorkspaceManager(
                config.getRepoCloneDir(), repoName, config.isDryRun(), githubToken,
                tokenSource, null, HarnessTicketProcessor.tokenOrigin(config));
            manager.setLocalRepoRoot(config.getLocalRepoRoot());
            manager.setSshCredentials(
                config.getGitSshKeyPem(),
                config.getGitSshKeyFile(),
                config.getGitSshKnownHosts());
            String key = "review-" + ticketId;
            manager.setWorkspaceKey(key);
            try {
                manager.cloneExistingBranch(repoUrl, headRef, headSha, CLONE_TIMEOUT);
            } catch (IOException error) {
                manager.cleanup(key);
                throw error;
            }
            return session(manager.getRepoDir(), () -> manager.cleanup(key));
        };
    }

    private static ReviewPublisher reviewPublisher(GitHubServiceFactory factory) {
        return (pullNumber, sha, attemptId, result) -> {
            GitHubReviewService service = factory.create();
            return service.publish(pullNumber, sha, attemptId, result);
        };
    }

    private static ReviewPhaseReconciler phaseReconciler(ApiService apiService) {
        return new ReviewPhaseReconciler(new ReviewPhaseReconciler.PhaseClient() {
            @Override
            public String currentPhase(long ticketId) throws IOException {
                return apiService.getReviewPhase(ticketId);
            }

            @Override
            public void reconcileToReview(long ticketId) throws IOException {
                apiService.reconcileReviewPhase(ticketId);
            }

            @Override
            public void transitionToHumanApproval(long ticketId, String attemptId) throws IOException {
                apiService.approveReview(ticketId, attemptId);
            }
        });
    }

    private static List<String> knownSecrets(
        AgentConfig config,
        ProviderSettings provider,
        String githubToken
    ) {
        List<String> secrets = new ArrayList<>();
        if (provider != null) {
            secrets.add(provider.apiKey());
        }
        secrets.add(githubToken);
        if (config != null) {
            secrets.add(config.getEnrollmentToken());
            secrets.add(config.getAiApiKey());
        }
        return secrets;
    }

    private static String attemptId(Map<String, Object> started) {
        Object value = started == null ? null : started.get("attempt");
        if (value instanceof Map<?, ?> attempt) {
            return text(attempt.get("id"));
        }
        return null;
    }

    private static String text(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private String safe(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        return redactor.redact(message == null || message.isBlank()
            ? error.getClass().getSimpleName()
            : message);
    }

    public enum Status {
        SKIPPED,
        FAILED,
        COMPLETED
    }

    public record CycleOutcome(Status status, String reason) {
        public CycleOutcome {
            reason = reason == null ? "" : reason;
        }

        @Override
        public String toString() {
            return status + (reason.isBlank() ? "" : ": " + reason);
        }
    }

    @FunctionalInterface
    interface ReviewRunner {
        ReviewTicketProcessor.Outcome run(ReviewTicketProcessor.Job job) throws IOException;
    }

    @FunctionalInterface
    interface WorkspaceProvider {
        WorkspaceSession open(long ticketId, String headRef, String headSha) throws IOException;
    }

    /** A disposable workspace; closing it removes the tree and never publishes. */
    public interface WorkspaceSession extends AutoCloseable {
        Path path();

        @Override
        void close() throws IOException;
    }

    @FunctionalInterface
    interface ReviewPublisher {
        GitHubReviewService.PublishResult publish(
            int pullNumber,
            String reviewedSha,
            String attemptId,
            ReviewResultParser.Result result
        ) throws IOException;
    }

    /** Defers GitHub service construction until a review is published. */
    @FunctionalInterface
    public interface GitHubServiceFactory {
        GitHubReviewService create() throws IOException;
    }

    static final class DefaultGitHubServiceFactory implements GitHubServiceFactory {
        private final com.vibecode.agent.service.GitHubService gitHubService;

        DefaultGitHubServiceFactory(com.vibecode.agent.service.GitHubService gitHubService) {
            this.gitHubService = gitHubService;
        }

        @Override
        public GitHubReviewService create() throws IOException {
            if (gitHubService == null) {
                throw new IOException("GitHub is not configured for review publishing");
            }
            return GitHubReviewService.forAuthenticatedUser(gitHubService);
        }
    }

    private static WorkspaceSession session(Path path, AutoCloseable close) {
        return new WorkspaceSession() {
            @Override
            public Path path() {
                return path;
            }

            @Override
            public void close() throws IOException {
                try {
                    close.close();
                } catch (IOException error) {
                    throw error;
                } catch (Exception error) {
                    throw new IOException(error);
                }
            }
        };
    }

    static WorkspaceSession session(Path path) {
        return session(path, () -> { });
    }
}
