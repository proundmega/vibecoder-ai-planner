package com.vibecode.agent.harness;

import com.vibecode.agent.model.Ticket;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Supervises one fix run (fg-32c2c3b3, FR5/FR6/FR7).
 *
 * <p>The processor starts from an already-claimed fix request and never claims
 * one itself. It checks out the existing PR branch pinned at
 * {@code reviewedSha}, starts one fixer harness run, prompts the model with the
 * structured findings, runs verification, then publishes with fast-forward
 * semantics only. A lost lease or an expired budget stops the run before
 * publishing; once publishing has begun the deadline is ignored.</p>
 *
 * <p>All side effects go through the injected seams so the lifecycle can be
 * tested without a workspace, a model or a backend.</p>
 */
public final class FixTicketProcessor {

    private static final Logger log = LoggerFactory.getLogger(FixTicketProcessor.class);

    private final Workspace workspace;
    private final Harness harness;
    private final Verification verification;
    private final Publisher publisher;
    private final Journal journal;
    private final Clock clock;
    private final Duration budget;
    private final PromptBuilder prompts;
    private final boolean sandboxedBash;
    private final boolean egressAllowlist;

    public FixTicketProcessor(
        Workspace workspace,
        Harness harness,
        Verification verification,
        Publisher publisher,
        Journal journal,
        Clock clock,
        Duration budget
    ) {
        this(workspace, new PromptBuilder(), harness, verification, publisher, journal, clock,
            budget, true, false);
    }

    FixTicketProcessor(
        Workspace workspace,
        PromptBuilder prompts,
        Harness harness,
        Verification verification,
        Publisher publisher,
        Journal journal,
        Clock clock,
        Duration budget
    ) {
        this(workspace, prompts, harness, verification, publisher, journal, clock, budget,
            true, false);
    }

    FixTicketProcessor(
        Workspace workspace,
        PromptBuilder prompts,
        Harness harness,
        Verification verification,
        Publisher publisher,
        Journal journal,
        Clock clock,
        Duration budget,
        boolean sandboxedBash,
        boolean egressAllowlist
    ) {
        if (workspace == null || harness == null || verification == null
            || publisher == null || journal == null || clock == null) {
            throw new IllegalArgumentException("fix processor dependencies are required");
        }
        if (budget == null || budget.isZero() || budget.isNegative()) {
            throw new IllegalArgumentException("fix budget must be positive");
        }
        this.workspace = workspace;
        this.prompts = prompts == null ? new PromptBuilder() : prompts;
        this.harness = harness;
        this.verification = verification;
        this.publisher = publisher;
        this.journal = journal;
        this.clock = clock;
        this.budget = budget;
        this.sandboxedBash = sandboxedBash;
        this.egressAllowlist = egressAllowlist;
    }

    public Outcome process(Ticket ticket, FixClaim claim) {
        long startedAt = clock.millis();
        if (ticket == null || claim == null) {
            return Outcome.failed("fix job and claim are required", elapsed(startedAt));
        }
        if (isBlank(claim.requestId()) || claim.ticketId() != ticket.getId()) {
            return Outcome.failed("fix claim does not belong to this ticket", elapsed(startedAt));
        }
        if (isBlank(claim.branch()) || isBlank(claim.reviewedSha())) {
            return Outcome.failed("fix claim has no branch or reviewed SHA", elapsed(startedAt));
        }
        if (!claim.reviewedSha().matches("^[0-9a-f]{40}([0-9a-f]{24})?$")) {
            return Outcome.failed("fix claim has an invalid reviewed SHA", elapsed(startedAt));
        }

        String runId = null;
        boolean published = false;
        String headSha = null;
        // Keep the claim alive while this process is working (clone, model
        // session, verification, publish). A crash stops the beat, so a
        // shorter FIX_LEASE_SECONDS still only shortens crash recovery.
        LeaseHeartbeat heartbeat = startHeartbeat(journal, journal.heartbeatInterval());
        try {
            // A claim can expire between claimFix and the first step.
            if (!journal.renew()) {
                return Outcome.skipped("fix_lease_lost before start", elapsed(startedAt));
            }
            String startedRunId = journal.startRun(claim);
            if (isBlank(startedRunId)) {
                throw new IOException("fix run start returned no run id");
            }
            runId = startedRunId;
            Instant deadline = clock.instant().plus(budget);

            workspace.checkout(claim.branch(), claim.reviewedSha());
            List<String> conflictFiles = workspace.prepareConflicts();

            String prompt = prompts.buildFix(new PromptBuilder.FixContext(
                ticket,
                claim.acceptanceCriteria(),
                claim.planningDocs(),
                claim.round(),
                claim.reviewedSha(),
                claim.findings(),
                claim.feedback(),
                claim.previousVerification(),
                claim.previousDiffSummary(),
                claim.verificationCommands(),
                conflictFiles,
                claim.requirementIds(),
                claim.ciContext()
            ), sandboxedBash, egressAllowlist);

            if (expired(deadline)) {
                return failRun(runId, "fix_timeout before prompting", elapsed(startedAt));
            }
            // A conflicted tree is not installable (a conflicted lockfile makes
            // npm ci fail before the model can regenerate it), so the pre-prompt
            // install is skipped; verify() reinstalls after the resolution.
            harness.fix(workspace.root(), sessionTitle(ticket, claim), prompt,
                !conflictFiles.isEmpty());
            workspace.assertConflictsResolved();

            if (!journal.renew()) {
                return failRun(runId, "fix_lease_lost before verification", elapsed(startedAt));
            }
            if (expired(deadline)) {
                return failRun(runId, "fix_timeout before verification", elapsed(startedAt));
            }
            if (!verification.verify(workspace.root(), remaining(deadline))) {
                return failRun(runId, "verification failed", elapsed(startedAt));
            }

            if (!journal.renew()) {
                return failRun(runId, "fix_lease_lost before publishing", elapsed(startedAt));
            }
            // Once publishing starts the deadline is ignored: interrupting a
            // push would leave the remote ambiguous.
            headSha = publisher.publish(commitMessage(ticket, claim), claim);
            if (isBlank(headSha)) {
                // The publisher contract is "a throw means not published", so
                // a blank SHA is not a publication either.
                throw new IOException("publish returned no head SHA");
            }
            published = true;
            String finishError = finishSucceeded(runId, headSha);
            return Outcome.done(headSha, elapsed(startedAt), finishError);
        } catch (IOException | RuntimeException error) {
            if (published) {
                // The commit is on the remote: never downgrade it to a failed
                // run. Retry the success bookkeeping and report DONE.
                String finishError = finishSucceeded(runId, headSha);
                return Outcome.done(headSha, elapsed(startedAt),
                    "published but " + safe(error)
                        + (finishError == null ? "" : "; " + finishError));
            }
            return failRun(runId, "fix run failed: " + safe(error), elapsed(startedAt));
        } finally {
            heartbeat.close();
        }
    }

    /**
     * Start the claim heartbeat. It runs until {@link LeaseHeartbeat#close()}
     * so clone, the model session, verification and publishing all renew the
     * lease; a crashed process stops it and the claim becomes reclaimable after
     * the configured lease.
     */
    static LeaseHeartbeat startHeartbeat(Journal journal, Duration interval) {
        Duration safe = interval == null || interval.isZero() || interval.isNegative()
            ? Duration.ofSeconds(60)
            : interval;
        long delay = Math.max(1L, safe.toMillis());
        ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "fix-lease-heartbeat");
            thread.setDaemon(true);
            return thread;
        });
        scheduler.scheduleWithFixedDelay(() -> {
            try {
                if (!journal.renew()) {
                    log.warn("Fix lease heartbeat was rejected; the run will stop "
                        + "before publishing");
                }
            } catch (IOException | RuntimeException error) {
                log.warn("Fix lease heartbeat failed: {}", error.getMessage());
            }
        }, delay, delay, TimeUnit.MILLISECONDS);
        return () -> {
            scheduler.shutdownNow();
            try {
                if (!scheduler.awaitTermination(2, TimeUnit.SECONDS)) {
                    log.warn("Fix lease heartbeat did not stop within two seconds");
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        };
    }

    /**
     * Mark the run succeeded, retrying once because fg-33 finish is
     * idempotent. Returns null on success or a reason for the caller.
     */
    private String finishSucceeded(String runId, String headSha) {
        if (runId == null) {
            return "finishRun skipped: no run id";
        }
        for (int attempt = 1; attempt <= 2; attempt++) {
            try {
                journal.finishRun(runId, true, null, headSha);
                return null;
            } catch (IOException | RuntimeException error) {
                if (attempt == 2) {
                    return "finishRun(succeeded) failed: " + safe(error);
                }
            }
        }
        return null;
    }

    private Outcome failRun(String runId, String reason, long durationMs) {
        if (runId != null) {
            try {
                journal.finishRun(runId, false, reason, null);
            } catch (IOException | RuntimeException finishError) {
                reason = reason + "; finishRun failed: " + safe(finishError);
            }
        }
        return Outcome.failed(reason, durationMs);
    }

    private boolean expired(Instant deadline) {
        return !clock.instant().isBefore(deadline);
    }

    private Duration remaining(Instant deadline) {
        Duration left = Duration.between(clock.instant(), deadline);
        return left.isNegative() ? Duration.ZERO : left;
    }

    private String sessionTitle(Ticket ticket, FixClaim claim) {
        String sha = claim.reviewedSha();
        return "fix-" + ticket.getId() + "-" + sha.substring(0, Math.min(7, sha.length()));
    }

    private String commitMessage(Ticket ticket, FixClaim claim) {
        String title = ticket.getTitle() == null ? "ticket" : ticket.getTitle().trim();
        return "fix(#" + ticket.getId() + "): address review feedback for " + title;
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private String safe(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        return message == null || message.isBlank() ? error.getClass().getSimpleName() : message;
    }

    private long elapsed(long startedAt) {
        return Math.max(0, clock.millis() - startedAt);
    }

    /** The claimed fix request, as returned by the backend queue. */
    public record FixClaim(
        String requestId,
        long ticketId,
        String branch,
        String reviewedSha,
        int round,
        List<PromptBuilder.FixFinding> findings,
        String feedback,
        List<String> verificationCommands,
        List<String> previousVerification,
        String previousDiffSummary,
        List<String> acceptanceCriteria,
        List<String> planningDocs,
        List<String> requirementIds,
        String ciContext
    ) {
        public FixClaim(
            String requestId,
            long ticketId,
            String branch,
            String reviewedSha,
            int round,
            List<PromptBuilder.FixFinding> findings,
            String feedback,
            List<String> verificationCommands,
            List<String> previousVerification,
            String previousDiffSummary,
            List<String> acceptanceCriteria,
            List<String> planningDocs,
            List<String> requirementIds
        ) {
            this(requestId, ticketId, branch, reviewedSha, round, findings, feedback,
                verificationCommands, previousVerification, previousDiffSummary,
                acceptanceCriteria, planningDocs, requirementIds, null);
        }

        public FixClaim(
            String requestId,
            long ticketId,
            String branch,
            String reviewedSha,
            int round,
            List<PromptBuilder.FixFinding> findings,
            String feedback,
            List<String> verificationCommands,
            List<String> previousVerification,
            String previousDiffSummary,
            List<String> acceptanceCriteria,
            List<String> planningDocs
        ) {
            this(requestId, ticketId, branch, reviewedSha, round, findings, feedback,
                verificationCommands, previousVerification, previousDiffSummary,
                acceptanceCriteria, planningDocs, List.of(), null);
        }

        public FixClaim {
            findings = findings == null ? List.of() : List.copyOf(findings);
            acceptanceCriteria = acceptanceCriteria == null
                ? List.of() : List.copyOf(acceptanceCriteria);
            planningDocs = planningDocs == null ? List.of() : List.copyOf(planningDocs);
            verificationCommands = verificationCommands == null
                ? List.of() : List.copyOf(verificationCommands);
            previousVerification = previousVerification == null
                ? List.of() : List.copyOf(previousVerification);
            requirementIds = requirementIds == null
                ? List.of() : List.copyOf(requirementIds);
            ciContext = ciContext == null || ciContext.isBlank() ? null : ciContext;
        }
    }

    public enum Status {
        DONE,
        SKIPPED,
        FAILED
    }

    /**
     * Result of one fix attempt.
     *
     * <p>Consumers must key off {@link #status()}: for {@link Status#DONE}
     * {@link #reason()} carries a <em>warning</em> (the published commit is
     * fine, but bookkeeping needs a retry), while for
     * {@link Status#FAILED}/{@link Status#SKIPPED} it carries the failure or
     * skip cause. A non-null reason on {@code DONE} means the next slice must
     * retry the completion call ({@code completeFix}) even though the run is
     * already successful.</p>
     */
    public record Outcome(Status status, String reason, String headSha, long durationMs) {
        static Outcome done(String headSha, long durationMs, String warning) {
            return new Outcome(Status.DONE, warning, headSha, durationMs);
        }

        static Outcome skipped(String reason, long durationMs) {
            return new Outcome(Status.SKIPPED, reason, null, durationMs);
        }

        static Outcome failed(String reason, long durationMs) {
            return new Outcome(Status.FAILED, reason, null, durationMs);
        }
    }

    public interface Workspace {
        Path root();

        void checkout(String branch, String reviewedSha) throws IOException;

        /**
         * fg-36b2b: merge the base branch and return the conflicting paths
         * (empty when the merge is clean). A non-empty result leaves the
         * conflict markers in the workspace for the fixer to resolve.
         */
        default List<String> prepareConflicts() throws IOException {
            return List.of();
        }

        /**
         * fg-36b2b: refuse to verify or publish while a conflicted file still
         * contains conflict markers. A resolved-but-unstaged worktree is fine:
         * the supervisor stages the worktree itself.
         */
        default void assertConflictsResolved() throws IOException {
        }
    }

    @FunctionalInterface
    public interface Harness {
        void fix(Path workspace, String sessionTitle, String prompt) throws IOException;

        /**
         * fg-36b2b: run the model on a workspace that may have an unresolved
         * base merge. {@code skipInstall} suppresses the pre-prompt dependency
         * install, which cannot succeed on a conflicted tree. The default keeps
         * existing harnesses (and tests) source-compatible.
         */
        default void fix(
            Path workspace,
            String sessionTitle,
            String prompt,
            boolean skipInstall
        ) throws IOException {
            fix(workspace, sessionTitle, prompt);
        }
    }

    @FunctionalInterface
    public interface Verification {
        /** @return true when every verification command passed */
        boolean verify(Path workspace, Duration timeout) throws IOException;
    }

    @FunctionalInterface
    public interface Publisher {
        /**
         * Stage, commit and fast-forward publish; returns the published SHA,
         * which must be non-blank.
         *
         * <p>Contract: <strong>a throw means "not published"</strong>. An
         * implementation that cannot tell whether the push landed must check
         * the remote and return the SHA when it did, so the processor never
         * reports a live commit as a failed run. A blank return is treated as
         * not published.</p>
         */
        String publish(String commitMessage, FixClaim claim) throws IOException;
    }

    /** Run lifecycle and lease heartbeat, backed by the backend. */
    public interface Journal {
        boolean renew() throws IOException;

        /**
         * How often the processor renews the claim while a phase runs. The fix
         * worker uses max(15s, lease/3) so a shorter lease still cannot expire
         * between the phase-boundary renewals.
         */
        default Duration heartbeatInterval() {
            return Duration.ofSeconds(60);
        }

        String startRun(FixClaim claim) throws IOException;

        /**
         * @param headSha the published commit on success, so the run row can
         *     carry publish evidence for recovery; null otherwise
         */
        void finishRun(String runId, boolean succeeded, String error, String headSha)
            throws IOException;
    }

    /** Stops the background claim heartbeat started for one attempt. */
    @FunctionalInterface
    interface LeaseHeartbeat extends AutoCloseable {
        @Override
        void close();
    }
}
