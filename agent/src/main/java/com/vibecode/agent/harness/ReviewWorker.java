package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.CiClient;
import com.vibecode.agent.service.GitHubTokenSource;
import com.vibecode.agent.service.GitService;
import com.vibecode.agent.service.ProviderEffort;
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
    /** Route limit is 32768 bytes; keep a small serialization margin. */
    private static final int MAX_ESCALATION_DETAIL_BYTES = 30_000;
    private static final com.fasterxml.jackson.databind.ObjectMapper DETAIL_MAPPER =
        new com.fasterxml.jackson.databind.ObjectMapper();

    private final ApiService apiService;
    private final GitService gitService;
    private final Function<Long, List<String>> planningDocs;
    private final ReviewRunner runner;
    private final WorkspaceProvider workspaces;
    private final ReviewPublisher publisher;
    private final ReviewPhaseReconciler reconciler;
    private final SecretRedactor redactor;
    private final SecondRunnerFactory secondRunnerFactory;
    private final String providerName;
    private final String model;
    private final boolean specConvergence;
    private CiClient ciClient;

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
            secondRunnerFactory(config, apiService, provider, harnessConfig, githubToken),
            provider == null ? null : provider.type(),
            provider == null ? null : provider.model(),
            harnessConfig != null && harnessConfig.specConvergence()
        );
        this.ciClient = new CiClient(apiService, config);
    }

    /**
     * Test seam: every collaborator is injected, so the cycle can be exercised
     * without a model, a network or a real git clone. The second-pass factory
     * is optional; when absent the second pass is treated as unavailable.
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
        this(apiService, gitService, planningDocs, runner, workspaces, publisher,
            reconciler, redactor, null, providerName, model);
    }

    ReviewWorker(
        ApiService apiService,
        GitService gitService,
        Function<Long, List<String>> planningDocs,
        ReviewRunner runner,
        WorkspaceProvider workspaces,
        ReviewPublisher publisher,
        ReviewPhaseReconciler reconciler,
        SecretRedactor redactor,
        SecondRunnerFactory secondRunnerFactory,
        String providerName,
        String model
    ) {
        this(apiService, gitService, planningDocs, runner, workspaces, publisher,
            reconciler, redactor, secondRunnerFactory, providerName, model, false);
    }

    ReviewWorker(
        ApiService apiService,
        GitService gitService,
        Function<Long, List<String>> planningDocs,
        ReviewRunner runner,
        WorkspaceProvider workspaces,
        ReviewPublisher publisher,
        ReviewPhaseReconciler reconciler,
        SecretRedactor redactor,
        SecondRunnerFactory secondRunnerFactory,
        String providerName,
        String model,
        boolean specConvergence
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
        this.secondRunnerFactory = secondRunnerFactory;
        this.providerName = providerName;
        this.model = model;
        this.specConvergence = specConvergence;
        this.ciClient = null;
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
            return resumeCompleted(ticket, headSha, headRef, baseRef, started);
        }
        String attemptId = attemptId(started);
        if (isBlank(attemptId)) {
            return new CycleOutcome(Status.FAILED, "review attempt id is missing");
        }

        Map<String, Object> diff = apiService.getPRDiff(ticketId);
        int pullNumber = pullNumber(diff, ticket.getPrUrl());
        if (pullNumber <= 0) {
            return failAttempt(
                ticketId, attemptId, "pull request number is unavailable");
        }
        ReviewPromptBuilder.Request primaryRequest = reviewRequest(
            ticket, diff, pullNumber, baseRef, headRef, headSha, "primary");

        try (WorkspaceSession session = workspaces.open(ticketId, headRef, headSha)) {
            ReviewTicketProcessor.Outcome outcome = runner.run(
                new ReviewTicketProcessor.Job(ticket, primaryRequest, session.path(), headSha));
            if (outcome == null || outcome.status() != ReviewTicketProcessor.Status.COMPLETED) {
                return failAttempt(
                    ticketId,
                    attemptId,
                    outcome == null ? "review returned no outcome"
                        : outcome.reason() == null ? "review failed" : outcome.reason());
            }
            Completion completed = publishAndComplete(
                ticketId, attemptId, headSha, pullNumber, outcome);
            if (completed.failure() != null) {
                return completed.failure();
            }
            return afterPrimary(
                ticket, headSha, pullNumber, diff,
                session.path(), primaryRequest, completed.pass());
        }
    }

    /**
     * A previously completed primary attempt is resumed. If a second pass was
     * selected it is run (or its completed result is aggregated) before any
     * approval or fix handoff; otherwise the primary side effects are retried.
     */
    private CycleOutcome resumeCompleted(
        Ticket ticket,
        String headSha,
        String headRef,
        String baseRef,
        Map<String, Object> started
    ) throws IOException {
        Map<?, ?> attempt = map(started.get("attempt"));
        String primaryId = attempt == null ? null : text(attempt.get("id"));
        String verdict = attempt == null ? null : text(attempt.get("verdict"));
        if (isBlank(primaryId)) {
            return new CycleOutcome(Status.SKIPPED, "review already completed for this SHA");
        }
        PassOutcome primary = new PassOutcome(primaryId, verdict, null, null, null, null);

        Map<String, Object> diff = apiService.getPRDiff(ticket.getId());
        int pullNumber = pullNumber(diff, ticket.getPrUrl());
        if (pullNumber <= 0) {
            return new CycleOutcome(Status.SKIPPED, "pull request number is unavailable");
        }
        ReviewPromptBuilder.Request primaryRequest = reviewRequest(
            ticket, diff, pullNumber, baseRef, headRef, headSha, "primary");

        Map<String, Object> decision = decideSecond(ticket.getId(), primaryId, diff);
        if (decision == null) {
            return new CycleOutcome(
                Status.FAILED, "second review decision unavailable");
        }
        if (Boolean.TRUE.equals(decision.get("finalized"))) {
            return new CycleOutcome(Status.SKIPPED, "review already finalized");
        }
        if (!secondSelected(decision)) {
            if (costCapped(decision)) {
                CycleOutcome capped = escalateCapExhausted(
                    ticket.getId(), headSha, primary, null, decision, null, null,
                    text(decision.get("capReason")));
                return new CycleOutcome(
                    capped.status() == Status.COMPLETED ? Status.SKIPPED : capped.status(),
                    capped.reason());
            }
            CycleOutcome finalized = finalizeReview(
                ticket.getId(), headSha, primary, null, null, decision);
            return new CycleOutcome(Status.SKIPPED, finalized.reason());
        }
        Map<?, ?> second = map(decision.get("second"));
        if (second != null && "completed".equals(text(second.get("status")))) {
            String secondId = text(second.get("attemptId"));
            Map<String, Object> aggregate = aggregate(
                ticket.getId(), primaryId, secondId, text(decision.get("mode")));
            if (aggregate == null) {
                return secondAggregateFailed(ticket.getId(), headSha, primary, decision);
            }
            PassOutcome secondPass = new PassOutcome(
                secondId, text(second.get("verdict")), null, null, null, null);
            return finalizeReview(ticket.getId(), headSha, primary, secondPass, aggregate, decision);
        }

        try (WorkspaceSession session = workspaces.open(
            ticket.getId(), headRef, headSha)) {
            return runSecondAndFinalize(
                ticket, headSha, pullNumber, session.path(), primaryRequest,
                primary, decision);
        }
    }

    /** Runs after a fresh primary pass completed, before any side effect. */
    private CycleOutcome afterPrimary(
        Ticket ticket,
        String headSha,
        int pullNumber,
        Map<String, Object> diff,
        Path workspace,
        ReviewPromptBuilder.Request primaryRequest,
        PassOutcome primary
    ) throws IOException {
        Map<String, Object> decision = decideSecond(ticket.getId(), primary.attemptId(), diff);
        if (decision == null) {
            return new CycleOutcome(
                Status.FAILED, "second review decision unavailable");
        }
        if (Boolean.TRUE.equals(decision.get("finalized"))) {
            return new CycleOutcome(Status.SKIPPED, "review already finalized");
        }
        if (!secondSelected(decision)) {
            if (costCapped(decision)) {
                return escalateCapExhausted(
                    ticket.getId(), headSha, primary, null, decision, null, null,
                    text(decision.get("capReason")));
            }
            return finalizeReview(ticket.getId(), headSha, primary, null, null, decision);
        }
        return runSecondAndFinalize(
            ticket, headSha, pullNumber, workspace, primaryRequest, primary, decision);
    }

    private CycleOutcome runSecondAndFinalize(
        Ticket ticket,
        String headSha,
        int pullNumber,
        Path workspace,
        ReviewPromptBuilder.Request primaryRequest,
        PassOutcome primary,
        Map<String, Object> decision
    ) throws IOException {
        long ticketId = ticket.getId();
        String mode = text(decision.get("mode"));
        if (!Boolean.TRUE.equals(decision.get("independent"))) {
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("fallback", decision.get("fallback"));
            recordSecondEvent(ticketId, null, primary.attemptId(), headSha,
                "skipped", "not_independent", decision, detail);
            return finalizeReview(ticketId, headSha, primary, null, null, decision);
        }

        SecondPassRunner secondPlan = secondRunnerFactory == null
            ? SecondPassRunner.unavailable("provider_not_configured")
            : secondRunnerFactory.create(
                ticketId, primary.attemptId(),
                text(decision.get("provider")), text(decision.get("model")));
        ReviewRunner secondRunner = secondPlan == null ? null : secondPlan.runner();
        if (secondRunner == null) {
            String unavailable = secondPlan == null || isBlank(secondPlan.unavailableReason())
                ? "provider_unavailable"
                : secondPlan.unavailableReason();
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("unavailableReason", redactor.redact(unavailable));
            detail.put("fallback", decision.get("fallback"));
            detail.put("provider", decision.get("provider"));
            detail.put("model", decision.get("model"));
            recordSecondEvent(ticketId, null, primary.attemptId(), headSha,
                "skipped", "provider_unavailable", decision, detail);
            return finalizeReview(ticketId, headSha, primary, null, null, decision);
        }
        Duration capDuration = durationCap(decision);

        Map<String, Object> started = apiService.startSecondReviewAttempt(
            ticketId,
            headSha,
            primary.attemptId(),
            text(decision.get("provider")),
            text(decision.get("model")),
            text(decision.get("reason")),
            text(decision.get("promptVersion")));
        if (Boolean.TRUE.equals(started.get("completed"))) {
            Map<?, ?> attempt = map(started.get("attempt"));
            String secondId = attempt == null ? null : text(attempt.get("id"));
            Map<String, Object> aggregate = aggregate(
                ticketId, primary.attemptId(), secondId, mode);
            if (aggregate == null) {
                return secondAggregateFailed(ticketId, headSha, primary, decision);
            }
            PassOutcome second = new PassOutcome(
                secondId,
                attempt == null ? null : text(attempt.get("verdict")),
                null, null, null, null);
            return finalizeReview(ticketId, headSha, primary, second, aggregate, decision);
        }

        String secondId = attemptId(started);
        if (isBlank(secondId)) {
            recordSecondEvent(ticketId, null, primary.attemptId(), headSha,
                "failed", "second_attempt_missing", decision, null);
            return finalizeReview(ticketId, headSha, primary, null, null, decision);
        }
        recordSecondEvent(ticketId, secondId, primary.attemptId(), headSha,
            "started", text(decision.get("reason")), decision, null);

        try {
            ReviewPromptBuilder.Request secondRequest = withPass(
                primaryRequest, "second", previousFindings(decision));
            ReviewTicketProcessor.Outcome outcome = secondRunner.run(
                new ReviewTicketProcessor.Job(
                    ticket, secondRequest, workspace, headSha, capDuration));
            if (outcome == null || outcome.status() != ReviewTicketProcessor.Status.COMPLETED) {
                String reason = outcome == null ? "second review returned no outcome"
                    : outcome.reason() == null ? "second review failed" : outcome.reason();
                failSecond(ticketId, secondId, reason);
                if (isCostCappedFailure(reason)) {
                    Map<String, Object> detail = new LinkedHashMap<>();
                    detail.put("capReason", capReasonFromFailure(reason));
                    detail.put("durationMs", outcome == null ? null : outcome.durationMs());
                    detail.put("maxDurationMinutes", decision.get("maxDurationMinutes"));
                    detail.put("maxTokens", decision.get("maxTokens"));
                    recordSecondEvent(ticketId, secondId, primary.attemptId(), headSha,
                        "skipped", "cost_capped", decision, detail);
                    return escalateCapExhausted(
                        ticketId, headSha, primary, null, decision, null, detail,
                        capReasonFromFailure(reason));
                }
                recordSecondEvent(ticketId, secondId, primary.attemptId(), headSha,
                    "failed", redactor.redact(reason), decision, null);
                return secondFailure(ticketId, headSha, primary, decision, reason);
            }
            // fg-162 D7: enforce the caps locally on the completed outcome
            // before any publish/completion side effect. A capped pass must not
            // fall back to the primary verdict or retry the provider even when
            // publishing or completion would fail.
            String localCap = localCapExceeded(outcome, decision);
            if (localCap != null) {
                failSecond(ticketId, secondId,
                    "cost_capped:" + localCap + " after completion");
                Map<String, Object> capDetail = new LinkedHashMap<>();
                capDetail.put("capReason", localCap);
                capDetail.put("durationMs", outcome.durationMs());
                capDetail.put("tokens", outcome.tokensIn() != null || outcome.tokensOut() != null
                    ? outcome.totalTokens() : null);
                capDetail.put("maxTokens", decision.get("maxTokens"));
                capDetail.put("maxDurationMinutes", decision.get("maxDurationMinutes"));
                recordSecondEvent(ticketId, secondId, primary.attemptId(), headSha,
                    "skipped", "cost_capped", decision, capDetail);
                PassOutcome cappedSecond = new PassOutcome(
                    secondId,
                    outcome.result() == null ? null : outcome.result().verdict(),
                    outcome.result() == null ? null : outcome.result().summary(),
                    outcome.result(),
                    outcome.verification(),
                    outcome.durationMs());
                return escalateCapExhausted(
                    ticketId, headSha, primary, cappedSecond, decision, null,
                    capDetail, localCap);
            }
            Completion completed = publishAndComplete(
                ticketId, secondId, headSha, pullNumber, outcome);
            if (completed.failure() != null) {
                return secondFailure(
                    ticketId, headSha, primary, decision, completed.failure().reason());
            }
            PassOutcome second = completed.pass();
            recordSecondEvent(ticketId, secondId, primary.attemptId(), headSha,
                "completed", second.verdict(), decision, null);
            Map<String, Object> aggregate = aggregate(
                ticketId, primary.attemptId(), secondId, mode);
            if (aggregate == null) {
                return secondAggregateFailed(ticketId, headSha, primary, decision);
            }
            return finalizeReview(ticketId, headSha, primary, second, aggregate, decision);
        } catch (CompletionFailure error) {
            String reason = "second review completion failed: " + safe(error);
            // The publish already happened; keep the attempt open so the retry
            // adopts the marker review and completes the same row.
            recordSecondEvent(ticketId, secondId, primary.attemptId(), headSha,
                "failed", redactor.redact(reason), decision, null);
            return secondFailure(ticketId, headSha, primary, decision, reason);
        } catch (IOException | RuntimeException error) {
            String reason = "second review failed: " + safe(error);
            failSecond(ticketId, secondId, reason);
            recordSecondEvent(ticketId, secondId, primary.attemptId(), headSha,
                "failed", redactor.redact(reason), decision, null);
            return secondFailure(ticketId, headSha, primary, decision, reason);
        }
    }

    /**
     * Publishes and completes one attempt. A publish failure is returned as a
     * cycle failure so the caller can retry (the marker adoption keeps a lost
     * publish idempotent). A completion failure throws because the publish
     * already happened and the attempt must stay reusable.
     */
    private Completion publishAndComplete(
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
            return new Completion(null, failAttempt(
                ticketId, attemptId, "publish failed: " + safe(error)));
        } catch (IOException | RuntimeException error) {
            log.warn("Publish outcome for ticket {} is uncertain; keeping attempt open: {}",
                ticketId, safe(error));
            return new Completion(null, new CycleOutcome(
                Status.FAILED, "publish failed: " + safe(error)));
        }

        Map<String, Object> completion = new LinkedHashMap<>();
        completion.put("verdict", result.verdict());
        completion.put("verification", verification(outcome.verification()));
        completion.put("findings", findings(result));
        completion.put("githubReviewId", reviewId);
        completion.put("durationMs", outcome.durationMs());
        if (outcome.tokensIn() != null) completion.put("tokensIn", outcome.tokensIn());
        if (outcome.tokensOut() != null) completion.put("tokensOut", outcome.tokensOut());

        try {
            apiService.completeReviewAttempt(ticketId, attemptId, completion);
        } catch (IOException | RuntimeException error) {
            throw new CompletionFailure(
                "review completion failed: " + safe(error), error);
        }
        return new Completion(new PassOutcome(
            attemptId,
            result.verdict(),
            result.summary(),
            result,
            outcome.verification(),
            outcome.durationMs()), null);
    }

    /**
     * One terminal side effect for the ticket: escalate a disagreement, hand
     * off the blocking pass to fg-32, or apply the primary verdict. A second
     * pass never approves on its own.
     */
    private CycleOutcome finalizeReview(
        long ticketId,
        String headSha,
        PassOutcome primary,
        PassOutcome second,
        Map<String, Object> aggregate,
        Map<String, Object> decision
    ) {
        Map<?, ?> decisionMap = aggregate == null ? null : map(aggregate.get("decision"));
        boolean escalate = decisionMap != null
            && Boolean.TRUE.equals(decisionMap.get("escalate"));
        boolean block = decisionMap != null
            && Boolean.TRUE.equals(decisionMap.get("block"));

        if (escalate) {
            java.util.List<String> reasons = escalationReasons(decisionMap);
            String escalateReason = escalationReason(reasons);
            String reasonKey = escalationReasonKey(reasons);
            Map<String, Object> detail = escalationDetails(
                headSha, primary, second, aggregate, decision, reasons,
                text(decisionMap.get("capReason")), null);
            try {
                apiService.escalateFix(ticketId, escalateReason, detail);
                recordSecondEvent(ticketId,
                    second == null ? null : second.attemptId(),
                    primary.attemptId(), headSha, "escalated",
                    reasonKey, decision, detail);
            } catch (IOException | RuntimeException error) {
                log.warn("Could not escalate the second-pass review for ticket {}: {}",
                    ticketId, safe(error));
                // Do not finalize: the next cycle retries the escalation.
                return new CycleOutcome(Status.FAILED, "second review escalation failed");
            }
            recordFinalized(ticketId, headSha, primary, second, decision, escalateReason);
            return new CycleOutcome(Status.COMPLETED, escalateReason);
        }

        if (block) {
            boolean secondBlocking = Boolean.TRUE.equals(decisionMap.get("secondBlocking"));
            PassOutcome handoff = secondBlocking && second != null ? second : primary;
            if (!"request_changes".equals(handoff.verdict())) {
                // fg-32 only accepts a completed request_changes attempt; an
                // aggregator-selected critical finding on a comment/approve
                // attempt must go to a human instead of looping forever.
                try {
                    apiService.escalateFix(ticketId, "second_review_blocking_without_fix_request");
                    recordSecondEvent(ticketId,
                        second == null ? null : second.attemptId(),
                        primary.attemptId(), headSha, "escalated",
                        "blocking_without_fix_request", decision, null);
                } catch (IOException | RuntimeException error) {
                    log.warn("Could not escalate the blocking review for ticket {}: {}",
                        ticketId, safe(error));
                    // Do not finalize: the next cycle retries the escalation.
                    return new CycleOutcome(Status.FAILED, "second review escalation failed");
                }
                recordFinalized(ticketId, headSha, primary, second, decision,
                    "blocked_without_fix_request");
                return new CycleOutcome(Status.COMPLETED, "blocked_without_fix_request");
            }
            String feedback = feedback(primary, second, aggregate);
            try {
                apiService.requestReviewChanges(ticketId, handoff.attemptId(), feedback);
                recordFinalized(ticketId, headSha, primary, second, decision, "blocked");
            } catch (IOException | RuntimeException error) {
                // Do not finalize: the next cycle retries the idempotent handoff.
                log.warn("Could not request changes for ticket {}: {}", ticketId, safe(error));
            }
            return new CycleOutcome(Status.COMPLETED, "blocked");
        }

        boolean terminal = true;
        if ("approve".equals(primary.verdict())) {
            try {
                terminal = reconciler.approve(ticketId, primary.attemptId());
                if (!terminal) {
                    log.warn("Ticket {} phase moved before approval; staying in review",
                        ticketId);
                }
            } catch (IOException | RuntimeException error) {
                terminal = false;
                log.warn("Could not move ticket {} to human_approval: {}",
                    ticketId, safe(error));
            }
        } else if ("request_changes".equals(primary.verdict())) {
            try {
                apiService.requestReviewChanges(
                    ticketId, primary.attemptId(), primary.summary());
            } catch (IOException | RuntimeException error) {
                // The review is published and the attempt completed; the fix
                // handoff is retried by fg-32's idempotent request-changes route.
                terminal = false;
                log.warn("Could not request changes for ticket {}: {}",
                    ticketId, safe(error));
            }
        }
        if (terminal) {
            recordFinalized(ticketId, headSha, primary, second, decision, primary.verdict());
        }
        return new CycleOutcome(Status.COMPLETED, primary.verdict());
    }

    private void recordFinalized(
        long ticketId,
        String headSha,
        PassOutcome primary,
        PassOutcome second,
        Map<String, Object> decision,
        String reason
    ) {
        if (headSha == null) return;
        recordSecondEvent(ticketId,
            second == null ? null : second.attemptId(),
            primary.attemptId(), headSha, "finalized", reason, decision, null);
    }

    private static boolean costCapped(Map<String, Object> decision) {
        return decision != null
            && ("cost_capped".equalsIgnoreCase(text(decision.get("reason")))
                || Boolean.TRUE.equals(decision.get("costCapped")));
    }

    private static boolean isCostCappedFailure(String reason) {
        return reason != null && reason.toLowerCase(Locale.ROOT).startsWith("cost_capped");
    }

    private static String capReasonFromFailure(String reason) {
        if (reason == null) return "cap_exhausted";
        int colon = reason.indexOf(':');
        if (colon < 0) return "cap_exhausted";
        String rest = reason.substring(colon + 1).trim();
        int space = rest.indexOf(' ');
        return space < 0 ? rest : rest.substring(0, space);
    }

    private static Duration durationCap(Map<String, Object> decision) {
        Object raw = decision == null ? null : decision.get("maxDurationMinutes");
        if (raw instanceof Number number && number.longValue() > 0) {
            return Duration.ofMinutes(number.longValue());
        }
        if (raw != null) {
            try {
                long minutes = Long.parseLong(String.valueOf(raw).trim());
                return minutes > 0 ? Duration.ofMinutes(minutes) : null;
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return null;
    }

    private static String localCapExceeded(
        ReviewTicketProcessor.Outcome outcome,
        Map<String, Object> decision
    ) {
        if (outcome == null || decision == null) return null;
        long maxTokens = positiveLong(decision.get("maxTokens"));
        boolean reported = outcome.tokensIn() != null || outcome.tokensOut() != null;
        if (reported && maxTokens > 0 && outcome.totalTokens() > maxTokens) {
            return "token_cap";
        }
        Duration cap = durationCap(decision);
        if (cap != null && outcome.durationMs() > cap.toMillis()) {
            return "duration_cap";
        }
        return null;
    }

    private static long positiveLong(Object value) {
        if (value instanceof Number number && number.longValue() > 0) {
            return number.longValue();
        }
        if (value == null) return 0;
        try {
            long parsed = Long.parseLong(String.valueOf(value).trim());
            return parsed > 0 ? parsed : 0;
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private static java.util.List<String> escalationReasons(Map<?, ?> decisionMap) {
        java.util.List<String> reasons = new ArrayList<>();
        Object raw = decisionMap == null ? null : decisionMap.get("escalationReasons");
        if (raw instanceof java.util.Collection<?> collection) {
            for (Object item : collection) {
                String value = text(item);
                if (!isBlank(value) && !reasons.contains(value)) {
                    reasons.add(value);
                }
            }
        }
        if (reasons.isEmpty() && decisionMap != null
            && Boolean.TRUE.equals(decisionMap.get("escalate"))) {
            reasons.add("disagreement");
        }
        return reasons;
    }

    private static String escalationReason(java.util.List<String> reasons) {
        if (reasons.contains("security_sensitive")) return "second_review_security_sensitive";
        if (reasons.contains("cost_capped")) return "second_review_cost_capped";
        return "second_review_disagreement";
    }

    private static String escalationReasonKey(java.util.List<String> reasons) {
        if (reasons.contains("security_sensitive")) return "security_sensitive";
        if (reasons.contains("cost_capped")) return "cost_capped";
        return "disagreement";
    }

    /**
     * fg-162 D9: build a bounded, redacted escalation payload carrying both
     * passes' evidence sets and the explicit reason. The backend records it in
     * phase history and moves the ticket to a human; no pass can auto-advance.
     */
    private Map<String, Object> escalationDetails(
        String headSha,
        PassOutcome primary,
        PassOutcome second,
        Map<String, Object> aggregate,
        Map<String, Object> decision,
        java.util.List<String> reasons,
        String capReason,
        Map<String, Object> extraDetail
    ) {
        Map<String, Object> details = new LinkedHashMap<>();
        details.put("reviewPass", "second");
        details.put("reasons", reasons);
        if (!isBlank(headSha)) details.put("reviewedSha", headSha);
        details.put("primaryAttemptId", primary == null ? null : primary.attemptId());
        details.put("secondAttemptId", second == null ? null : second.attemptId());
        details.put("primaryVerdict", primary == null ? null : primary.verdict());
        details.put("secondVerdict", second == null ? null : second.verdict());
        if (decision != null) {
            details.put("mode", decision.get("mode"));
            details.put("trigger", decision.get("trigger"));
            details.put("provider", decision.get("provider"));
            details.put("model", decision.get("model"));
            details.put("promptVersion", decision.get("promptVersion"));
            details.put("maxTokens", decision.get("maxTokens"));
            details.put("maxDurationMinutes", decision.get("maxDurationMinutes"));
        }
        if (!isBlank(capReason)) details.put("capReason", capReason);
        if (extraDetail != null) {
            for (Map.Entry<String, Object> entry : extraDetail.entrySet()) {
                if (!details.containsKey(entry.getKey())) {
                    details.put(entry.getKey(), entry.getValue());
                }
            }
        }
        Object rawFindings = aggregate == null ? null : aggregate.get("findings");
        if (rawFindings instanceof java.util.Collection<?> collection) {
            java.util.List<Map<String, Object>> findings = new ArrayList<>();
            for (Object item : collection) {
                if (findings.size() >= 20) break;
                Map<?, ?> finding = map(item);
                if (finding == null) continue;
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("key", text(finding.get("key")));
                row.put("severity", text(finding.get("severity")));
                row.put("blocking", Boolean.TRUE.equals(finding.get("blocking")));
                row.put("securitySensitive", Boolean.TRUE.equals(finding.get("securitySensitive")));
                row.put("file", bounded(text(finding.get("file")), 240));
                row.put("line", finding.get("line"));
                row.put("message", bounded(redactor.redact(text(finding.get("message"))), 300));
                Object passes = finding.get("passes");
                if (passes instanceof java.util.Collection<?> passList) {
                    row.put("passes", new ArrayList<>(passList));
                }
                Object evidenceRaw = finding.get("evidence");
                if (evidenceRaw instanceof java.util.Collection<?> evidenceList) {
                    java.util.List<Map<String, Object>> evidence = new ArrayList<>();
                    for (Object evidenceItem : evidenceList) {
                        if (evidence.size() >= 4) break;
                        Map<?, ?> entry = map(evidenceItem);
                        if (entry == null) continue;
                        Map<String, Object> safe = new LinkedHashMap<>();
                        safe.put("pass", text(entry.get("pass")));
                        safe.put("attemptId", text(entry.get("attemptId")));
                        safe.put("severity", text(entry.get("severity")));
                        safe.put("blocking", Boolean.TRUE.equals(entry.get("blocking")));
                        safe.put("file", bounded(text(entry.get("file")), 240));
                        safe.put("line", entry.get("line"));
                        safe.put("message", bounded(
                            redactor.redact(text(entry.get("message"))), 300));
                        evidence.add(safe);
                    }
                    row.put("evidence", evidence);
                }
                findings.add(row);
            }
            details.put("findings", findings);
        } else if ((primary != null && primary.result() != null)
            || (second != null && second.result() != null)) {
            java.util.List<Map<String, Object>> findings = new ArrayList<>();
            appendResultFindings(findings, primary, "primary");
            appendResultFindings(findings, second, "second");
            details.put("findings", findings);
        }
        if (second == null) {
            Map<String, Object> secondState = new LinkedHashMap<>();
            secondState.put("status", "skipped");
            secondState.put("reason", reasons.contains("cost_capped")
                ? "cost_capped" : "unavailable");
            details.put("second", secondState);
        }
        boundEscalationDetails(details);
        return details;
    }

    /**
     * Keep the escalation payload under the route's 32 KB limit. Findings are
     * dropped from the tail until the serialized object fits; fields within a
     * finding are already bounded.
     */
    private static void boundEscalationDetails(Map<String, Object> details) {
        while (encodedBytes(details) > MAX_ESCALATION_DETAIL_BYTES) {
            Object raw = details.get("findings");
            if (!(raw instanceof java.util.List<?> findings) || findings.isEmpty()) {
                break;
            }
            java.util.List<Object> trimmed = new ArrayList<>(findings);
            trimmed.remove(trimmed.size() - 1);
            details.put("findings", trimmed);
        }
        if (encodedBytes(details) > MAX_ESCALATION_DETAIL_BYTES) {
            details.remove("findings");
        }
    }

    private static int encodedBytes(Map<String, Object> details) {
        try {
            return DETAIL_MAPPER.writeValueAsString(details)
                .getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        } catch (IOException error) {
            return Integer.MAX_VALUE;
        }
    }

    private CycleOutcome escalateCapExhausted(
        long ticketId,
        String headSha,
        PassOutcome primary,
        PassOutcome second,
        Map<String, Object> decision,
        Map<String, Object> aggregate,
        Map<String, Object> extraDetail,
        String capReason
    ) {
        java.util.List<String> reasons = new ArrayList<>();
        reasons.add("cost_capped");
        String effectiveCap = isBlank(capReason) ? "cap_exhausted" : capReason;
        Map<String, Object> detail = escalationDetails(
            headSha, primary, second, aggregate, decision, reasons, effectiveCap, extraDetail);
        try {
            apiService.escalateFix(ticketId, "second_review_cost_capped", detail);
            recordSecondEvent(ticketId,
                second == null ? null : second.attemptId(),
                primary == null ? null : primary.attemptId(), headSha,
                "escalated", "cost_capped", decision, detail);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not escalate the capped second pass for ticket {}: {}",
                ticketId, safe(error));
            return new CycleOutcome(Status.FAILED, "second review escalation failed");
        }
        recordFinalized(ticketId, headSha, primary, second, decision,
            "second_review_cost_capped");
        return new CycleOutcome(Status.COMPLETED, "second_review_cost_capped");
    }

    private void appendResultFindings(
        java.util.List<Map<String, Object>> findings,
        PassOutcome pass,
        String passName
    ) {
        if (pass == null || pass.result() == null) return;
        for (ReviewResultParser.Finding finding : pass.result().findings()) {
            if (findings.size() >= 20) break;
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("severity", finding.severity());
            row.put("file", bounded(finding.file(), 240));
            row.put("line", finding.line());
            row.put("message", bounded(redactor.redact(finding.message()), 300));
            row.put("pass", passName);
            row.put("attemptId", pass.attemptId());
            findings.add(row);
        }
    }

    private static String bounded(String value, int max) {
        if (value == null) return null;
        return value.length() <= max ? value : value.substring(0, max) + " [truncated]";
    }

    private static String feedback(
        PassOutcome primary,
        PassOutcome second,
        Map<String, Object> aggregate
    ) {
        StringBuilder feedback = new StringBuilder();
        if (!isBlank(primary.summary())) {
            feedback.append("Primary review: ").append(primary.summary().trim());
        }
        if (second != null && !isBlank(second.summary())) {
            if (feedback.length() > 0) feedback.append("\n\n");
            feedback.append("Second-pass review: ").append(second.summary().trim());
        }
        Object rawFindings = aggregate == null ? null : aggregate.get("findings");
        if (rawFindings instanceof java.util.Collection<?> collection) {
            for (Object item : collection) {
                Map<?, ?> finding = map(item);
                if (finding == null || !Boolean.TRUE.equals(finding.get("blocking"))) {
                    continue;
                }
                if (feedback.length() > 0) feedback.append('\n');
                feedback.append("- [").append(text(finding.get("severity"))).append("] ");
                String file = text(finding.get("file"));
                if (!isBlank(file)) feedback.append(file);
                Object line = finding.get("line");
                if (line != null) feedback.append(':').append(line);
                feedback.append(' ').append(text(finding.get("message")));
            }
        }
        if (feedback.length() == 0) {
            return "Second review found a blocking issue.";
        }
        return feedback.length() > 8_000
            ? feedback.substring(0, 8_000)
            : feedback.toString();
    }

    private Map<String, Object> decideSecond(
        long ticketId,
        String primaryAttemptId,
        Map<String, Object> diff
    ) {
        try {
            return apiService.secondReviewDecision(
                ticketId, primaryAttemptId, changedFiles(diff), false);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not decide the second review pass for ticket {}: {}",
                ticketId, safe(error));
            return null;
        }
    }

    private Map<String, Object> aggregate(
        long ticketId,
        String primaryAttemptId,
        String secondAttemptId,
        String mode
    ) {
        if (isBlank(secondAttemptId)) return null;
        try {
            return apiService.aggregateReviewPasses(
                ticketId, primaryAttemptId, secondAttemptId, mode);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not aggregate the review passes for ticket {}: {}",
                ticketId, safe(error));
            return null;
        }
    }

    private static boolean secondSelected(Map<String, Object> decision) {
        return decision != null && Boolean.TRUE.equals(decision.get("run"));
    }

    private CycleOutcome secondFailure(
        long ticketId,
        String headSha,
        PassOutcome primary,
        Map<String, Object> decision,
        String reason
    ) {
        if ("blocking".equalsIgnoreCase(text(decision.get("mode")))) {
            return new CycleOutcome(Status.FAILED, reason);
        }
        return finalizeReview(ticketId, headSha, primary, null, null, decision);
    }

    private CycleOutcome secondAggregateFailed(
        long ticketId,
        String headSha,
        PassOutcome primary,
        Map<String, Object> decision
    ) {
        return secondFailure(
            ticketId, headSha, primary, decision, "second review aggregate failed");
    }

    private void recordSecondEvent(
        long ticketId,
        String attemptId,
        String parentAttemptId,
        String headSha,
        String event,
        String reason,
        Map<String, Object> decision,
        Map<String, Object> detail
    ) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("attemptId", attemptId);
        body.put("parentAttemptId", parentAttemptId);
        body.put("reviewedSha", headSha);
        body.put("reviewPass", "second");
        body.put("event", event);
        if (!isBlank(reason)) body.put("reason", reason);
        if (decision != null) {
            body.put("mode", decision.get("mode"));
            body.put("trigger", decision.get("trigger"));
            body.put("provider", decision.get("provider"));
            body.put("model", decision.get("model"));
            body.put("independent", decision.get("independent"));
            body.put("promptVersion", decision.get("promptVersion"));
        }
        if (detail != null) body.put("detail", detail);
        try {
            apiService.recordReviewPassEvent(ticketId, body);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not record the {} second-pass event for ticket {}: {}",
                event, ticketId, safe(error));
        }
    }

    private void failSecond(long ticketId, String attemptId, String reason) {
        String redacted = redactor.redact(reason);
        try {
            apiService.failReviewAttempt(ticketId, attemptId, redacted);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not record the failed second review for ticket {}: {}",
                ticketId, safe(error));
        }
    }

    private static ReviewPromptBuilder.Request withPass(
        ReviewPromptBuilder.Request request,
        String pass,
        List<ReviewPromptBuilder.PreviousFinding> previousFindings
    ) {
        return new ReviewPromptBuilder.Request(
            request.ticket(),
            request.phase(),
            request.acceptanceCriteria(),
            request.planningDocs(),
            request.repositoryInstructions(),
            request.pullRequest(),
            request.round(),
            previousFindings,
            pass,
            request.ciContext(),
            request.traceability(),
            request.specConvergence());
    }

    /**
     * fg-47 D8: the backend returns the last completed second-pass findings for
     * an earlier SHA; feed them to the re-review so it can check they were
     * addressed instead of repeating context-free findings.
     */
    private static List<ReviewPromptBuilder.PreviousFinding> previousFindings(
        Map<String, Object> decision
    ) {
        Object raw = decision == null ? null : decision.get("previousFindings");
        if (!(raw instanceof List<?> list)) {
            return List.of();
        }
        List<ReviewPromptBuilder.PreviousFinding> mapped = new java.util.ArrayList<>();
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> finding)) {
                continue;
            }
            Object line = finding.get("line");
            Integer lineNumber = line instanceof Number number ? number.intValue() : null;
            mapped.add(new ReviewPromptBuilder.PreviousFinding(
                text(finding.get("severity")),
                text(finding.get("file")),
                lineNumber,
                text(finding.get("message"))));
        }
        return mapped;
    }

    private ReviewPromptBuilder.Request reviewRequest(
        Ticket ticket,
        Map<String, Object> diff,
        int pullNumber,
        String baseRef,
        String headRef,
        String headSha,
        String pass
    ) {
        ReviewPromptBuilder.PullRequest pullRequest = pullRequest(
            ticket, diff, pullNumber, baseRef, headRef, headSha);
        String ciContext = null;
        if (ciClient != null) {
            try {
                ciContext = ciClient.buildContext(ticket.getId(), headSha);
            } catch (RuntimeException ignored) {
                ciContext = null;
            }
        }
        Map<String, Object> traceability = null;
        try {
            traceability = apiService.getTraceability(ticket.getId());
        } catch (IOException | RuntimeException error) {
            log.warn("Could not fetch traceability for ticket {}: {}",
                ticket.getId(), safe(error));
        }
        return new ReviewPromptBuilder.Request(
            ticket,
            "review",
            acceptanceCriteria(ticket.getId()),
            planningDocs.apply(ticket.getId()),
            List.of(),
            pullRequest,
            0,
            List.of(),
            pass,
            ciContext,
            traceability,
            specConvergence);
    }

    private List<String> acceptanceCriteria(long ticketId) {
        try {
            List<String> criteria = apiService.listAcceptanceCriteria(ticketId);
            return criteria == null ? List.of() : criteria;
        } catch (IOException | RuntimeException error) {
            log.warn("Could not fetch acceptance criteria for ticket {}: {}",
                ticketId, safe(error));
            return List.of();
        }
    }

    private static List<String> changedFiles(Map<String, Object> diff) {
        List<String> files = new ArrayList<>();
        Object rawFiles = diff == null ? null : diff.get("files");
        if (rawFiles instanceof List<?> list) {
            for (Object item : list) {
                if (!(item instanceof Map<?, ?> file)) continue;
                String path = text(file.get("filename"));
                if (isBlank(path)) path = text(file.get("path"));
                if (!isBlank(path)) files.add(path);
            }
        }
        return files;
    }

    private static Map<?, ?> map(Object value) {
        return value instanceof Map<?, ?> map ? map : null;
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

    private static ReviewPromptBuilder.PullRequest pullRequest(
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

    /**
     * Build the second-pass runner from the configured provider/model.
     * Same-provider model-only passes reuse the primary credential (existing
     * fg-47 behavior). A configured different provider resolves its credential
     * from the backend-owned provider registry (fg-162 D6); an unavailable
     * provider/model/credential returns a recorded reason instead of silently
     * reusing the primary credential.
     */
    private static SecondRunnerFactory secondRunnerFactory(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings primary,
        HarnessConfig harnessConfig,
        String githubToken
    ) {
        java.util.concurrent.ConcurrentHashMap<String, ReviewRunner> cache =
            new java.util.concurrent.ConcurrentHashMap<>();
        return (ticketId, parentAttemptId, provider, model) -> {
            ProviderSettings second;
            if (sameProvider(primary, provider)) {
                second = secondProvider(primary, provider, model);
                if (second == null) {
                    return SecondPassRunner.unavailable(
                        sameProviderUnavailableReason(primary, provider, model));
                }
            } else {
                if (primary == null) {
                    return SecondPassRunner.unavailable("provider_not_configured");
                }
                Map<String, Object> providerConfig;
                try {
                    providerConfig = apiService.getSecondReviewProviderConfig(
                        ticketId, parentAttemptId);
                } catch (ApiService.ProviderConfigUnavailableException error) {
                    return SecondPassRunner.unavailable(error.getCode());
                } catch (IOException | RuntimeException error) {
                    return SecondPassRunner.unavailable("provider_config_unavailable");
                }
                second = secondProviderFromConfig(primary, provider, model, providerConfig);
                if (second == null) {
                    return SecondPassRunner.unavailable("provider_config_invalid");
                }
                if (second.normalizedType().equals(primary.normalizedType())
                    && second.model().equalsIgnoreCase(primary.model())) {
                    return SecondPassRunner.unavailable("same_family");
                }
                RedactionRegistry.register(second.apiKey());
            }
            String key = second.normalizedType() + "|" + second.model()
                + "|" + String.valueOf(second.baseUrl())
                + "|" + Integer.toHexString(String.valueOf(second.apiKey()).hashCode());
            ReviewRunner runner = cache.computeIfAbsent(
                key,
                ignored -> reviewProcessor(
                    config, apiService, second, harnessConfig, githubToken));
            return SecondPassRunner.available(runner);
        };
    }

    private static boolean sameProvider(ProviderSettings primary, String provider) {
        if (primary == null) return false;
        if (provider == null || provider.isBlank()) return true;
        return normalizeProvider(provider).equals(primary.normalizedType());
    }

    private static String normalizeProvider(String value) {
        return value == null ? "" : value.trim().toLowerCase(Locale.ROOT).replace('_', '-');
    }

    private static String sameProviderUnavailableReason(
        ProviderSettings primary,
        String provider,
        String model
    ) {
        if (primary == null) return "provider_not_configured";
        if (model == null || model.isBlank()) return "model_not_configured";
        if (model.equalsIgnoreCase(primary.model())) return "same_model";
        if (provider != null && !provider.isBlank()
            && !normalizeProvider(provider).equals(primary.normalizedType())) {
            return "provider_unsupported";
        }
        return "provider_unavailable";
    }

    /**
     * Map the backend-owned second-pass provider config to ProviderSettings.
     * The key is never logged; ProviderSettings redacts it in toString.
     */
    static ProviderSettings secondProviderFromConfig(
        ProviderSettings primary,
        String requestedProvider,
        String requestedModel,
        Map<String, Object> config
    ) {
        if (config == null || config.isEmpty()) return null;
        String apiKey = firstText(config, "api_key", "apiKey");
        if (apiKey == null || apiKey.isBlank()) return null;
        String model = firstText(config, "model");
        if (model == null || model.isBlank()) model = requestedModel;
        if (model == null || model.isBlank()) return null;
        String type = firstText(config, "provider_type", "providerType", "provider");
        if (type == null || type.isBlank()) type = requestedProvider;
        if (type == null || type.isBlank()) return null;
        String normalized = normalizeProvider(type);
        String baseUrl = firstText(config, "base_url", "baseUrl");
        boolean openCode = "opencode".equals(normalized) || "opencode-go".equals(normalized);
        if (baseUrl != null && !baseUrl.isBlank() && !openCode) {
            normalized = "generic";
        }
        Object maxRaw = config.get("max_tokens") != null
            ? config.get("max_tokens") : config.get("maxTokens");
        int maxTokens = maxRaw instanceof Number number
            ? number.intValue()
            : (primary == null ? 4096 : primary.maxTokens());
        String effortRaw = firstText(config, "effort");
        String effort = null;
        try {
            if (effortRaw != null && !effortRaw.isBlank()) {
                effort = ProviderEffort.canonical(effortRaw);
            } else if (primary != null) {
                effort = primary.effort();
            }
        } catch (RuntimeException ignored) {
            effort = primary == null ? null : primary.effort();
        }
        boolean effortExplicit = effortRaw != null && !effortRaw.isBlank();
        return new ProviderSettings(
            normalized, apiKey, baseUrl, model, maxTokens, effort, effortExplicit);
    }

    private static String firstText(Map<String, Object> map, String... keys) {
        if (map == null) return null;
        for (String key : keys) {
            Object value = map.get(key);
            if (value != null && !String.valueOf(value).isBlank()) {
                return String.valueOf(value).trim();
            }
        }
        return null;
    }

    static ProviderSettings secondProvider(
        ProviderSettings primary,
        String provider,
        String model
    ) {
        if (primary == null || model == null || model.isBlank()) {
            return null;
        }
        if (model.equalsIgnoreCase(primary.model())) {
            return null;
        }
        if (provider != null && !provider.isBlank()
            && !normalizeProvider(provider).equals(primary.normalizedType())) {
            return null;
        }
        return new ProviderSettings(
            primary.type(),
            primary.apiKey(),
            primary.baseUrl(),
            model,
            primary.maxTokens(),
            primary.effort(),
            primary.effortExplicit());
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

    /**
     * Builds a read-only second-pass runner for the configured provider/model.
     * A missing runner carries a recorded unavailable reason so the caller can
     * skip with an explicit fallback instead of pretending independence.
     */
    @FunctionalInterface
    interface SecondRunnerFactory {
        SecondPassRunner create(
            long ticketId,
            String parentAttemptId,
            String provider,
            String model
        ) throws IOException;
    }

    record SecondPassRunner(ReviewRunner runner, String unavailableReason) {
        static SecondPassRunner available(ReviewRunner runner) {
            return new SecondPassRunner(runner, null);
        }

        static SecondPassRunner unavailable(String reason) {
            return new SecondPassRunner(null, reason);
        }
    }

    private record PassOutcome(
        String attemptId,
        String verdict,
        String summary,
        ReviewResultParser.Result result,
        ReviewTicketProcessor.VerificationOutcome verification,
        Long durationMs
    ) {
    }

    private record Completion(PassOutcome pass, CycleOutcome failure) {
    }

    /** A publish succeeded but the attempt completion did not; keep it open. */
    private static final class CompletionFailure extends IOException {
        CompletionFailure(String message, Throwable cause) {
            super(message, cause);
        }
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
