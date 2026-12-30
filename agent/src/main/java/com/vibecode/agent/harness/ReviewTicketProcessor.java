package com.vibecode.agent.harness;

import com.vibecode.agent.model.Ticket;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;

/**
 * Supervises one review run (fg-31c, FR1/FR3/FR9).
 *
 * <p>The processor only starts when the ticket is in {@code review}, has a
 * {@code pr_url}, a valid 40/64-character head SHA and no completed attempt for
 * that SHA. The supervisor runs verification before the model; model output is
 * parsed strictly, redacted and only then returned. An {@code approve} is
 * downgraded unless verification ran at least one command and every install and
 * verification command passed. Publishing, phase reconciliation and the
 * backend attempt writes are fg-31d.</p>
 */
public final class ReviewTicketProcessor {

    private static final Duration DEFAULT_VERIFICATION_TIMEOUT = Duration.ofMinutes(10);

    private final ReviewPromptBuilder promptBuilder;
    private final ResultParser resultParser;
    private final AttemptGate attemptGate;
    private final MergeabilityGate mergeabilityGate;
    private final Verification verification;
    private final HarnessFactory harnessFactory;
    private final SecretRedactor redactor;

    public ReviewTicketProcessor(
        ReviewPromptBuilder promptBuilder,
        ReviewResultParser resultParser,
        AttemptGate attemptGate,
        Verification verification,
        HarnessFactory harnessFactory
    ) {
        this(
            promptBuilder,
            resultParser,
            attemptGate,
            MergeabilityGate.none(),
            verification,
            harnessFactory,
            SecretRedactor.patternsOnly()
        );
    }

    /**
     * fg-137: the caller supplies the provider-normalized mergeability state so
     * a conflicted, draft or not-yet-computed branch is not reviewed.
     */
    public ReviewTicketProcessor(
        ReviewPromptBuilder promptBuilder,
        ReviewResultParser resultParser,
        AttemptGate attemptGate,
        MergeabilityGate mergeabilityGate,
        Verification verification,
        HarnessFactory harnessFactory
    ) {
        this(
            promptBuilder,
            resultParser,
            attemptGate,
            mergeabilityGate,
            verification,
            harnessFactory,
            SecretRedactor.patternsOnly()
        );
    }

    /**
     * @param redactor known-secret redactor supplied by the rollout wiring;
     *     fg-31d passes the configured provider/GitHub/agent secrets instead of
     *     relying on format patterns alone.
     */
    public ReviewTicketProcessor(
        ReviewPromptBuilder promptBuilder,
        ReviewResultParser resultParser,
        AttemptGate attemptGate,
        Verification verification,
        HarnessFactory harnessFactory,
        SecretRedactor redactor
    ) {
        this(
            promptBuilder,
            resultParser,
            attemptGate,
            MergeabilityGate.none(),
            verification,
            harnessFactory,
            redactor
        );
    }

    public ReviewTicketProcessor(
        ReviewPromptBuilder promptBuilder,
        ReviewResultParser resultParser,
        AttemptGate attemptGate,
        MergeabilityGate mergeabilityGate,
        Verification verification,
        HarnessFactory harnessFactory,
        SecretRedactor redactor
    ) {
        this(
            promptBuilder,
            resultParser == null ? null : resultParser::parse,
            attemptGate,
            mergeabilityGate,
            verification,
            harnessFactory,
            redactor
        );
    }

    ReviewTicketProcessor(
        ReviewPromptBuilder promptBuilder,
        ResultParser resultParser,
        AttemptGate attemptGate,
        Verification verification,
        HarnessFactory harnessFactory
    ) {
        this(
            promptBuilder,
            resultParser,
            attemptGate,
            MergeabilityGate.none(),
            verification,
            harnessFactory,
            SecretRedactor.patternsOnly()
        );
    }

    ReviewTicketProcessor(
        ReviewPromptBuilder promptBuilder,
        ResultParser resultParser,
        AttemptGate attemptGate,
        MergeabilityGate mergeabilityGate,
        Verification verification,
        HarnessFactory harnessFactory,
        SecretRedactor redactor
    ) {
        this.promptBuilder = promptBuilder == null ? new ReviewPromptBuilder() : promptBuilder;
        this.resultParser = resultParser == null ? new ReviewResultParser()::parse : resultParser;
        this.attemptGate = attemptGate == null ? AttemptGate.none() : attemptGate;
        this.mergeabilityGate =
            mergeabilityGate == null ? MergeabilityGate.none() : mergeabilityGate;
        this.verification = verification;
        this.harnessFactory = harnessFactory;
        this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        if (verification == null || harnessFactory == null) {
            throw new IllegalArgumentException("verification and harnessFactory are required");
        }
    }

    public Outcome process(Job job) {
        long startedAt = System.currentTimeMillis();
        if (job == null || job.ticket() == null) {
            return Outcome.failed("review job is required", startedAt);
        }
        Ticket ticket = job.ticket();
        if (!"review".equals(ticket.getStatus())) {
            return Outcome.skipped("ticket status is not review", startedAt);
        }
        if (isBlank(ticket.getPrUrl())) {
            return Outcome.skipped("ticket has no pr_url", startedAt);
        }

        String sha;
        try {
            sha = normalizeSha(job.headSha());
        } catch (IllegalArgumentException error) {
            return Outcome.failed(error.getMessage(), startedAt);
        }
        if (job.workspace() == null || !Files.isDirectory(job.workspace())) {
            return Outcome.failed("review workspace is missing", startedAt);
        }

        String prompt;
        try {
            prompt = promptBuilder.build(job.prompt());
        } catch (RuntimeException error) {
            return Outcome.failed("review prompt is invalid: " + safe(error), startedAt);
        }

        try {
            if (attemptGate.hasCompletedAttempt(ticket.getId(), sha)) {
                return Outcome.skipped("review already completed for this SHA", startedAt);
            }
        } catch (IOException | RuntimeException error) {
            return Outcome.failed("idempotency check failed: " + safe(error), startedAt);
        }

        try {
            String state = mergeabilityGate.state(ticket.getId());
            if (MergeabilityGate.blocksReview(state)) {
                return Outcome.skipped(
                    "branch is not reviewable: " + state.trim().toLowerCase(Locale.ROOT),
                    startedAt);
            }
        } catch (IOException | RuntimeException error) {
            return Outcome.failed("mergeability check failed: " + safe(error), startedAt);
        }

        VerificationOutcome verificationOutcome;
        try {
            VerificationOutcome outcome = verification.run(job.workspace());
            verificationOutcome = outcome == null
                ? new VerificationOutcome(List.of(), List.of())
                : outcome;
        } catch (IOException | RuntimeException error) {
            return Outcome.failed("verification failed to run: " + safe(error), startedAt);
        }

        // fg-162 D7: enforce the per-pass duration cap before any provider call.
        // Verification runs before the model, so a slow install/test step can
        // consume the budget and the pass must skip the model instead of
        // calling the provider past its cap.
        if (job.maxDuration() != null && !job.maxDuration().isNegative()
            && !job.maxDuration().isZero()) {
            long elapsed = System.currentTimeMillis() - startedAt;
            if (elapsed >= job.maxDuration().toMillis()) {
                return Outcome.failed(
                    "cost_capped:duration_cap before provider call", startedAt);
            }
        }

        String reviewText;
        ReviewHarnessClient.Usage usage;
        try (ReviewHarnessClient client = harnessFactory.open()) {
            reviewText = client.review(job.workspace(), sessionTitle(ticket, sha), prompt);
            usage = client.usage();
        } catch (IOException | RuntimeException error) {
            return Outcome.failed("review harness failed: " + safe(error), startedAt);
        }

        ReviewResultParser.Result parsed;
        try {
            parsed = redact(resultParser.parse(reviewText, changedFiles(job.prompt())));
        } catch (RuntimeException error) {
            return Outcome.failed("invalid review output: " + safe(error), startedAt);
        }

        ReviewResultParser.Result guarded = enforceApprovalGuard(parsed, verificationOutcome);
        return Outcome.completed(
            sha,
            guarded,
            verificationOutcome,
            System.currentTimeMillis() - startedAt,
            usage == null ? null : usage.tokensIn(),
            usage == null ? null : usage.tokensOut()
        );
    }

    /**
     * Production wiring for a trusted repository. Sandbox-owned verification is
     * wired by fg-31d/fg-34; this path reuses the supervisor's sanitized
     * {@link VerificationRunner}. Installs and verification commands share one
     * deadline, and install results are kept separate so a passing install
     * alone can never approve a review.
     */
    public static Verification hostVerification(HarnessConfig config, Duration timeout) {
        VerificationRunner runner = new VerificationRunner(config);
        Duration effective = timeout == null ? DEFAULT_VERIFICATION_TIMEOUT : timeout;
        return workspace -> runHostVerification(runner, workspace, effective);
    }

    /**
     * Package-visible seam for tests: run installs and verification commands
     * under one deadline and keep them separate.
     */
    static VerificationOutcome runHostVerification(
        VerificationRunner runner,
        Path workspace,
        Duration timeout
    ) throws IOException {
        Duration effective = timeout == null ? DEFAULT_VERIFICATION_TIMEOUT : timeout;
        long deadline = System.nanoTime() + effective.toNanos();
        List<VerificationResult> installs = runner.run(
            workspace,
            runner.resolveInstallCommands(workspace),
            remaining(deadline)
        );
        List<VerificationResult> commands = runner.run(
            workspace,
            runner.resolveCommands(workspace),
            remaining(deadline)
        );
        return new VerificationOutcome(installs, commands);
    }

    private static Duration remaining(long deadlineNanos) {
        long left = deadlineNanos - System.nanoTime();
        return left <= 0 ? Duration.ZERO : Duration.ofNanos(left);
    }

    private static ReviewResultParser.Result enforceApprovalGuard(
        ReviewResultParser.Result result,
        VerificationOutcome verification
    ) {
        // Any verdict with a critical finding must be actionable: fg-32 only
        // accepts a completed `request_changes` attempt. Normalizing a
        // comment/approve here prevents an aggregator-selected critical
        // finding from looping without a fix request.
        if (result.hasCriticalFinding() && !"request_changes".equals(result.verdict())) {
            return withVerdict(
                result,
                "request_changes",
                "Critical findings require changes (critical findings block approval).\n\n" + result.summary()
            );
        }
        if (!"approve".equals(result.verdict())) {
            return result;
        }
        if (verification == null || !verification.approved()) {
            return withVerdict(
                result,
                "comment",
                "Approval withheld: supervisor verification did not pass.\n\n" + result.summary()
            );
        }
        return result;
    }

    private ReviewResultParser.Result redact(ReviewResultParser.Result result) {
        List<ReviewResultParser.Finding> findings = new ArrayList<>();
        for (ReviewResultParser.Finding finding : result.findings()) {
            findings.add(new ReviewResultParser.Finding(
                finding.severity(),
                finding.file(),
                finding.line(),
                redactor.redact(finding.message()),
                finding.suggestion() == null ? null : redactor.redact(finding.suggestion())
            ));
        }
        return new ReviewResultParser.Result(
            result.verdict(),
            redactor.redact(result.summary()),
            findings,
            result.residualRisks().stream().map(redactor::redact).toList(),
            result.humanQuestions().stream().map(redactor::redact).toList()
        );
    }

    private static ReviewResultParser.Result withVerdict(
        ReviewResultParser.Result result,
        String verdict,
        String summary
    ) {
        return new ReviewResultParser.Result(
            verdict,
            summary,
            result.findings(),
            result.residualRisks(),
            result.humanQuestions()
        );
    }

    private static List<String> changedFiles(ReviewPromptBuilder.Request request) {
        if (request == null || request.pullRequest() == null) {
            return List.of();
        }
        return request.pullRequest().files().stream()
            .map(ReviewPromptBuilder.ChangedFile::path)
            .toList();
    }

    private static String sessionTitle(Ticket ticket, String sha) {
        return "review-" + ticket.getId() + "-" + sha.substring(0, 7);
    }

    static String normalizeSha(String value) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("review SHA is required");
        }
        String sha = value.trim().toLowerCase(Locale.ROOT);
        if (!sha.matches("^[0-9a-f]{40}([0-9a-f]{24})?$")) {
            throw new IllegalArgumentException(
                "review SHA must be 40 or 64 hexadecimal characters"
            );
        }
        return sha;
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private String safe(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        if (message == null || message.isBlank()) {
            message = error.getClass().getSimpleName();
        }
        return redactor.redact(message);
    }

    public enum Status {
        SKIPPED,
        FAILED,
        COMPLETED
    }

    public record Job(
        Ticket ticket,
        ReviewPromptBuilder.Request prompt,
        Path workspace,
        String headSha,
        Duration maxDuration
    ) {
        public Job(
            Ticket ticket,
            ReviewPromptBuilder.Request prompt,
            Path workspace,
            String headSha
        ) {
            this(ticket, prompt, workspace, headSha, null);
        }

        public Job {
            maxDuration = maxDuration == null || maxDuration.isNegative()
                || maxDuration.isZero() ? null : maxDuration;
        }
    }

    public record VerificationOutcome(
        List<VerificationResult> installs,
        List<VerificationResult> commands
    ) {
        public VerificationOutcome {
            installs = installs == null ? List.of() : List.copyOf(installs);
            commands = commands == null ? List.of() : List.copyOf(commands);
        }

        /**
         * A passing install is not verification evidence: at least one
         * verification command must have run and every install/command must
         * have passed.
         */
        public boolean approved() {
            return !commands.isEmpty() && allPassed(installs) && allPassed(commands);
        }

        public List<VerificationResult> all() {
            List<VerificationResult> all = new ArrayList<>(installs);
            all.addAll(commands);
            return List.copyOf(all);
        }

        private static boolean allPassed(List<VerificationResult> results) {
            for (VerificationResult result : results) {
                if (result == null || !result.passed()) {
                    return false;
                }
            }
            return true;
        }
    }

    public record Outcome(
        Status status,
        String reason,
        String reviewedSha,
        ReviewResultParser.Result result,
        VerificationOutcome verification,
        long durationMs,
        Long tokensIn,
        Long tokensOut
    ) {
        public Outcome(
            Status status,
            String reason,
            String reviewedSha,
            ReviewResultParser.Result result,
            VerificationOutcome verification,
            long durationMs
        ) {
            this(status, reason, reviewedSha, result, verification, durationMs, null, null);
        }

        public Outcome {
            verification = verification == null
                ? new VerificationOutcome(List.of(), List.of())
                : verification;
            tokensIn = tokensIn == null || tokensIn < 0 ? null : tokensIn;
            tokensOut = tokensOut == null || tokensOut < 0 ? null : tokensOut;
        }

        public long totalTokens() {
            return (tokensIn == null ? 0 : tokensIn) + (tokensOut == null ? 0 : tokensOut);
        }

        public boolean approved() {
            return status == Status.COMPLETED
                && result != null
                && "approve".equals(result.verdict());
        }

        static Outcome skipped(String reason, long startedAt) {
            return new Outcome(
                Status.SKIPPED, reason, null, null,
                new VerificationOutcome(List.of(), List.of()), elapsed(startedAt));
        }

        static Outcome failed(String reason, long startedAt) {
            return new Outcome(
                Status.FAILED, reason, null, null,
                new VerificationOutcome(List.of(), List.of()), elapsed(startedAt));
        }

        static Outcome completed(
            String reviewedSha,
            ReviewResultParser.Result result,
            VerificationOutcome verification,
            long durationMs
        ) {
            return completed(reviewedSha, result, verification, durationMs, null, null);
        }

        static Outcome completed(
            String reviewedSha,
            ReviewResultParser.Result result,
            VerificationOutcome verification,
            long durationMs,
            Long tokensIn,
            Long tokensOut
        ) {
            return new Outcome(
                Status.COMPLETED, null, reviewedSha, result, verification, durationMs,
                tokensIn, tokensOut);
        }

        private static long elapsed(long startedAt) {
            return Math.max(0, System.currentTimeMillis() - startedAt);
        }
    }

    /**
     * fg-137 / fg-36 D1: the provider-normalized mergeability state
     * ({@code clean}, {@code conflict}, {@code behind}, {@code blocked},
     * {@code unstable}, {@code draft}, {@code unknown}, {@code unsupported}).
     * A {@code null} or blank state means "no check configured".
     */
    @FunctionalInterface
    public interface MergeabilityGate {
        String state(Long ticketId) throws IOException;

        static MergeabilityGate none() {
            return ticketId -> null;
        }

        /**
         * A conflicted branch has a misleading diff, a draft is not ready and
         * {@code unknown} is GitHub still computing mergeability, so all three
         * wait for the next cycle. CI states ({@code blocked}/{@code unstable})
         * do not block a code review; the verification gate owns CI evidence.
         */
        static boolean blocksReview(String state) {
            if (state == null || state.isBlank()) {
                return false;
            }
            String normalized = state.trim().toLowerCase(Locale.ROOT);
            return "conflict".equals(normalized)
                || "draft".equals(normalized)
                || "unknown".equals(normalized);
        }
    }

    @FunctionalInterface
    public interface AttemptGate {
        boolean hasCompletedAttempt(Long ticketId, String reviewedSha) throws IOException;

        static AttemptGate none() {
            return (ticketId, reviewedSha) -> false;
        }
    }

    @FunctionalInterface
    public interface Verification {
        VerificationOutcome run(Path workspace) throws IOException;
    }

    @FunctionalInterface
    interface ResultParser {
        ReviewResultParser.Result parse(String raw, Collection<String> changedFiles);
    }

    @FunctionalInterface
    public interface HarnessFactory {
        ReviewHarnessClient open() throws IOException;
    }
}
