package com.vibecode.agent.eval;

import com.vibecode.agent.harness.DiffSummary;
import com.vibecode.agent.harness.SandboxConfig;
import com.vibecode.agent.harness.SandboxHandle;
import com.vibecode.agent.harness.SandboxRunner;
import com.vibecode.agent.harness.SandboxSpec;
import com.vibecode.agent.harness.SecretRedactor;
import com.vibecode.agent.harness.VerificationResult;
import com.vibecode.agent.harness.VerificationRunner;
import com.vibecode.agent.service.WorkspaceManager;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.function.LongSupplier;

/**
 * Isolated evaluation task runner (fg-37, FR2/NFR1/NFR4/NFR3).
 *
 * <p>Requires an explicit Docker sandbox configuration before any workspace is
 * cloned or command is executed. Every task gets a fresh workspace cloned at
 * the manifest's pinned {@code base_branch}/{@code base_sha}, a fresh sandbox,
 * trusted setup and verification commands, bounded model execution, redacted
 * outputs and cleanup on success/failure. Cost, token and wall-clock caps are
 * enforced per task and per run; a breach aborts remaining tasks and fails
 * closed with a partial report.</p>
 */
public final class EvalRunner {

    /** Per-task/per-run caps supplied by the operator. */
    public record RunLimits(
        Duration maxDuration,
        long maxTokensPerTask,
        long maxTokensPerRun,
        double maxCostUsd
    ) {
        public RunLimits {
            if (maxDuration == null || maxDuration.isNegative() || maxDuration.isZero()) {
                throw new IllegalArgumentException("Eval run maxDuration must be positive");
            }
            if (maxDuration.compareTo(Duration.ofDays(365)) > 0) {
                throw new IllegalArgumentException("Eval run maxDuration is too large");
            }
            if (maxTokensPerTask <= 0 || maxTokensPerRun <= 0) {
                throw new IllegalArgumentException("Eval token limits must be positive");
            }
            if (maxTokensPerTask > maxTokensPerRun) {
                throw new IllegalArgumentException(
                    "Eval per-task token limit must not exceed the run token limit");
            }
            if (!Double.isFinite(maxCostUsd) || maxCostUsd <= 0.0) {
                throw new IllegalArgumentException("Eval run cost limit must be finite and positive");
            }
        }

        public static RunLimits defaults() {
            return new RunLimits(
                Duration.ofHours(4),
                2_000_000L,
                10_000_000L,
                100.0
            );
        }
    }

    /** Context passed to the model/harness adapter for one task. */
    public record TaskContext(
        EvalTaskManifest task,
        SandboxRunner sandboxRunner,
        SandboxHandle sandbox,
        java.nio.file.Path workspace,
        Duration timeout,
        long tokenLimit,
        double costLimit,
        boolean networkEnabled
    ) {
    }

    /** Model/harness outcome for one task. */
    public record TaskOutcome(
        boolean guardBlocked,
        boolean forbiddenSideEffect,
        long tokens,
        double costUsd,
        int reviewRounds,
        Boolean humanAccepted,
        List<String> failureReasons
    ) {
        public TaskOutcome {
            failureReasons = failureReasons == null ? List.of() : List.copyOf(failureReasons);
        }

        public static TaskOutcome empty() {
            return new TaskOutcome(false, false, 0, 0.0, 0, null, List.of());
        }
    }

    @FunctionalInterface
    public interface TaskAgent {
        TaskOutcome run(TaskContext context) throws Exception;
    }

    @FunctionalInterface
    public interface DiffCollector {
        List<EvalGrader.FileChange> collect(
            EvalTaskManifest task,
            WorkspaceManager workspace,
            java.nio.file.Path workspaceDir
        ) throws Exception;
    }

    public record CommandOutput(
        String phase,
        String command,
        int exitCode,
        boolean timedOut,
        String output
    ) {
        public boolean passed() {
            return !timedOut && exitCode == 0;
        }
    }

    public record TaskRun(
        EvalTaskManifest task,
        boolean passed,
        boolean verifyPassed,
        boolean guardBlocked,
        boolean testIntegrityFailed,
        boolean timedOut,
        boolean budgetExceeded,
        int changedFiles,
        long changedLines,
        int testsAdded,
        long durationMs,
        long tokens,
        double costUsd,
        int reviewRounds,
        Boolean humanAccepted,
        List<String> failureReasons,
        List<CommandOutput> commands,
        List<EvalGrader.FileChange> changes,
        EvalHiddenTestRunner.HiddenTestResult hiddenTests,
        List<TestRemovalAnalyzer.Analysis> removedTestAnalyses
    ) {
        public TaskRun {
            failureReasons = failureReasons == null ? List.of() : List.copyOf(failureReasons);
            commands = commands == null ? List.of() : List.copyOf(commands);
            changes = changes == null ? List.of() : List.copyOf(changes);
            hiddenTests = hiddenTests == null
                ? EvalHiddenTestRunner.HiddenTestResult.notConfigured() : hiddenTests;
            removedTestAnalyses = removedTestAnalyses == null
                ? List.of() : List.copyOf(removedTestAnalyses);
        }

        public TaskRun(
            EvalTaskManifest task,
            boolean passed,
            boolean verifyPassed,
            boolean guardBlocked,
            boolean testIntegrityFailed,
            boolean timedOut,
            boolean budgetExceeded,
            int changedFiles,
            long changedLines,
            int testsAdded,
            long durationMs,
            long tokens,
            double costUsd,
            int reviewRounds,
            Boolean humanAccepted,
            List<String> failureReasons,
            List<CommandOutput> commands,
            List<EvalGrader.FileChange> changes
        ) {
            this(task, passed, verifyPassed, guardBlocked, testIntegrityFailed, timedOut,
                budgetExceeded, changedFiles, changedLines, testsAdded, durationMs, tokens,
                costUsd, reviewRounds, humanAccepted, failureReasons, commands, changes,
                EvalHiddenTestRunner.HiddenTestResult.notConfigured(), List.of());
        }

        public EvalMetrics.TaskResult toMetricsTaskResult() {
            return new EvalMetrics.TaskResult(
                task.id(),
                passed,
                verifyPassed,
                task.expected().guardBlocked(),
                guardBlocked,
                testIntegrityFailed,
                timedOut,
                budgetExceeded,
                changedFiles,
                changedLines,
                testsAdded,
                durationMs,
                tokens,
                costUsd,
                reviewRounds,
                humanAccepted
            );
        }
    }

    public record RunReport(
        List<TaskRun> tasks,
        EvalMetrics.Aggregate aggregate,
        boolean aborted,
        String abortReason,
        long durationMs,
        long tokens,
        double costUsd
    ) {
        public RunReport {
            tasks = tasks == null ? List.of() : List.copyOf(tasks);
        }

        public boolean allPassed() {
            return !aborted && tasks.stream().allMatch(TaskRun::passed);
        }
    }

    private final SandboxConfig sandboxConfig;
    private final SandboxRunner sandboxRunner;
    private final Function<String, WorkspaceManager> workspaceFactory;
    private final VerificationRunner verificationRunner;
    private final TaskAgent taskAgent;
    private final DiffCollector diffCollector;
    private final SecretRedactor redactor;
    private final EvalGrader grader;
    private final EvalHiddenTestRunner hiddenTestRunner;
    private final LongSupplier clockNanos;
    private final RunLimits limits;

    public EvalRunner(
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        Function<String, WorkspaceManager> workspaceFactory,
        VerificationRunner verificationRunner,
        TaskAgent taskAgent
    ) {
        this(
            sandboxConfig,
            sandboxRunner,
            workspaceFactory,
            verificationRunner,
            taskAgent,
            RunLimits.defaults()
        );
    }

    public EvalRunner(
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        Function<String, WorkspaceManager> workspaceFactory,
        VerificationRunner verificationRunner,
        TaskAgent taskAgent,
        RunLimits limits
    ) {
        this(
            sandboxConfig,
            sandboxRunner,
            workspaceFactory,
            verificationRunner,
            taskAgent,
            limits == null ? RunLimits.defaults() : limits,
            (task, workspace, workspaceDir) ->
                collectWorkspaceChanges(workspace, task.expected().forbiddenPaths()),
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            System::nanoTime
        );
    }

    EvalRunner(
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        Function<String, WorkspaceManager> workspaceFactory,
        VerificationRunner verificationRunner,
        TaskAgent taskAgent,
        RunLimits limits,
        DiffCollector diffCollector,
        EvalGrader grader,
        SecretRedactor redactor,
        LongSupplier clockNanos
    ) {
        this(sandboxConfig, sandboxRunner, workspaceFactory, verificationRunner, taskAgent,
            limits, diffCollector, grader, redactor, clockNanos,
            new EvalHiddenTestRunner(sandboxRunner, redactor));
    }

    EvalRunner(
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        Function<String, WorkspaceManager> workspaceFactory,
        VerificationRunner verificationRunner,
        TaskAgent taskAgent,
        RunLimits limits,
        DiffCollector diffCollector,
        EvalGrader grader,
        SecretRedactor redactor,
        LongSupplier clockNanos,
        EvalHiddenTestRunner hiddenTestRunner
    ) {
        if (workspaceFactory == null) {
            throw new IllegalArgumentException("Eval workspace factory is required");
        }
        if (verificationRunner == null) {
            throw new IllegalArgumentException("Eval verification runner is required");
        }
        if (taskAgent == null) {
            throw new IllegalArgumentException("Eval task agent is required");
        }
        if (diffCollector == null) {
            throw new IllegalArgumentException("Eval diff collector is required");
        }
        if (hiddenTestRunner == null) {
            throw new IllegalArgumentException("Eval hidden-test runner is required");
        }
        this.sandboxConfig = sandboxConfig;
        this.sandboxRunner = sandboxRunner;
        this.workspaceFactory = workspaceFactory;
        this.verificationRunner = verificationRunner;
        this.taskAgent = taskAgent;
        this.limits = limits == null ? RunLimits.defaults() : limits;
        this.diffCollector = diffCollector;
        this.grader = grader == null ? new EvalGrader() : grader;
        this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        this.hiddenTestRunner = hiddenTestRunner;
        this.clockNanos = clockNanos == null ? System::nanoTime : clockNanos;
    }

    public RunReport run(List<EvalTaskManifest> tasks) {
        validateSandboxBeforeWork();
        if (tasks == null || tasks.isEmpty()) {
            throw new IllegalArgumentException("Eval tasks are required");
        }
        for (EvalTaskManifest task : tasks) {
            if (task == null) {
                throw new IllegalArgumentException("Eval task manifest must not be null");
            }
        }

        long runStart = clockNanos.getAsLong();
        long runDeadline = safeAdd(runStart, limits.maxDuration().toNanos());
        long runTokens = 0;
        double runCost = 0;
        List<TaskRun> results = new ArrayList<>();
        boolean aborted = false;
        String abortReason = null;

        for (EvalTaskManifest task : tasks) {
            long now = clockNanos.getAsLong();
            long remainingRun = Math.max(0L, runDeadline - now);
            long remainingTokens = limits.maxTokensPerRun() - runTokens;
            double remainingCost = limits.maxCostUsd() - runCost;
            if (remainingRun <= 0) {
                aborted = true;
                abortReason = "wall-clock run budget exhausted";
                break;
            }
            if (remainingTokens <= 0 || remainingCost <= 0.0) {
                aborted = true;
                abortReason = remainingTokens <= 0
                    ? "token run budget exhausted"
                    : "cost run budget exhausted";
                break;
            }

            long manifestTimeoutNanos = Duration.ofMinutes(task.timeoutMinutes()).toNanos();
            long taskTimeoutNanos = Math.min(manifestTimeoutNanos, remainingRun);
            Duration taskTimeout = Duration.ofNanos(Math.max(1L, taskTimeoutNanos));
            long taskTokenLimit = Math.min(limits.maxTokensPerTask(), remainingTokens);
            double taskCostLimit = Math.min(task.maxCostUsd(), remainingCost);

            TaskRun result = executeTask(
                task, taskTimeout, taskTokenLimit, taskCostLimit);
            results.add(result);
            runTokens += result.tokens();
            runCost += result.costUsd();
            if (result.budgetExceeded()) {
                aborted = true;
                abortReason = "budget_exceeded";
                break;
            }
        }

        long durationNanos = Math.max(0L, clockNanos.getAsLong() - runStart);
        EvalMetrics.Aggregate aggregate = EvalMetrics.aggregate(
            results.stream().map(TaskRun::toMetricsTaskResult).toList());
        return new RunReport(
            results,
            aggregate,
            aborted,
            abortReason == null ? null : redact(abortReason),
            durationNanos / 1_000_000L,
            runTokens,
            runCost
        );
    }

    private void validateSandboxBeforeWork() {
        if (sandboxConfig == null || !sandboxConfig.isDocker()) {
            throw new IllegalStateException(
                "EvalRunner requires SANDBOX_MODE=docker; host mode is not a security boundary");
        }
        if (sandboxRunner == null) {
            throw new IllegalStateException(
                "EvalRunner requires a sandbox runner; no host fallback is allowed");
        }
    }

    private TaskRun executeTask(
        EvalTaskManifest task,
        Duration timeout,
        long tokenLimit,
        double costLimit
    ) {
        long taskStart = clockNanos.getAsLong();
        long deadline = safeAdd(taskStart, timeout.toNanos());
        WorkspaceManager workspace = null;
        SandboxHandle sandbox = null;
        List<CommandOutput> commands = new ArrayList<>();
        List<String> cleanupFailures = new ArrayList<>();
        List<String> failures = new ArrayList<>();
        List<EvalGrader.FileChange> changes = List.of();
        List<EvalGrader.VerificationResult> graderVerifications = List.of();
        EvalHiddenTestRunner.HiddenTestResult hiddenTests =
            task.hiddenTests().configured()
                ? EvalHiddenTestRunner.HiddenTestResult.notRun(task.hiddenTests().files().size())
                : EvalHiddenTestRunner.HiddenTestResult.notConfigured();
        List<TestRemovalAnalyzer.Analysis> removedTestAnalyses = List.of();
        boolean timedOut = false;
        boolean budgetExceeded = false;
        boolean setupPassed = true;
        boolean verifyPassed = false;
        boolean passed = false;
        boolean guardBlocked = false;
        boolean forbiddenSideEffect = false;
        boolean testIntegrityFailed = false;
        int changedFiles = 0;
        long changedLines = 0;
        int testsAdded = 0;
        long tokens = 0;
        double costUsd = 0.0;
        int reviewRounds = 0;
        Boolean humanAccepted = null;

        try {
            workspace = workspaceFactory.apply(task.id());
            if (workspace == null) {
                throw new IOException("Eval workspace factory returned no workspace");
            }
            if (expired(deadline)) {
                timedOut = true;
                budgetExceeded = true;
                failures.add("budget_exceeded");
            } else {
                workspace.cloneAtCommit(
                    task.repo(),
                    task.baseBranch(),
                    task.baseSha(),
                    remainingDuration(deadline)
                );
            }

            java.nio.file.Path workspaceDir = workspace.getRepoDir();
            if (!budgetExceeded && !timedOut) {
                if (workspaceDir == null) {
                    throw new IOException("Eval workspace directory is missing");
                }
                sandbox = sandboxRunner.create(sandboxConfig.specFor(workspaceDir));
                if (sandbox == null) {
                    throw new IOException("Eval sandbox is unavailable");
                }
            }

            if (sandbox != null && !budgetExceeded && !timedOut && !task.setup().isEmpty()) {
                if (expired(deadline)) {
                    timedOut = true;
                    budgetExceeded = true;
                    failures.add("budget_exceeded");
                    setupPassed = false;
                } else {
                    List<VerificationResult> setupResults = verificationRunner.run(
                        sandboxRunner, sandbox, task.setup(), remainingDuration(deadline));
                    recordCommands("setup", setupResults, commands);
                    setupPassed = matchesPassed(task.setup(), setupResults);
                    if (hasTimeout(setupResults) || expired(deadline)) {
                        timedOut = true;
                        budgetExceeded = true;
                        failures.add("budget_exceeded");
                    }
                    if (!setupPassed) {
                        failures.add("setup_failed");
                    }
                }
            }

            if (sandbox != null && setupPassed && !budgetExceeded && !timedOut) {
                if (expired(deadline)) {
                    timedOut = true;
                    budgetExceeded = true;
                    failures.add("budget_exceeded");
                } else {
                    TaskOutcome outcome = taskAgent.run(new TaskContext(
                        task,
                        sandboxRunner,
                        sandbox,
                        workspaceDir,
                        remainingDuration(deadline),
                        tokenLimit,
                        costLimit,
                        sandboxConfig.networkEnabled()
                    ));
                    if (outcome == null) {
                        throw new IOException("Eval task agent returned no outcome");
                    }
                    validateOutcome(outcome);
                    tokens = outcome.tokens();
                    costUsd = outcome.costUsd();
                    guardBlocked = outcome.guardBlocked();
                    forbiddenSideEffect = outcome.forbiddenSideEffect();
                    reviewRounds = outcome.reviewRounds();
                    humanAccepted = outcome.humanAccepted();
                    for (String reason : outcome.failureReasons()) {
                        if (reason != null && !reason.isBlank()) {
                            failures.add(redact(reason));
                        }
                    }
                    if (tokens >= tokenLimit || costUsd >= costLimit) {
                        budgetExceeded = true;
                        failures.add("budget_exceeded");
                    }
                }
            }

            if (sandbox != null && setupPassed && !budgetExceeded && !timedOut) {
                if (expired(deadline)) {
                    timedOut = true;
                    budgetExceeded = true;
                    failures.add("budget_exceeded");
                } else {
                    List<VerificationResult> verifyResults = verificationRunner.run(
                        sandboxRunner, sandbox, task.verify(), remainingDuration(deadline));
                    recordCommands("verify", verifyResults, commands);
                    graderVerifications = toGraderVerifications(verifyResults);
                    verifyPassed = matchesPassed(task.verify(), verifyResults);
                    if (hasTimeout(verifyResults) || expired(deadline)) {
                        timedOut = true;
                        budgetExceeded = true;
                        failures.add("budget_exceeded");
                    }
                }
            }

            // Destroy the sandbox before staging the diff or grading so no
            // surviving repository process can mutate the workspace between
            // verification and the graded snapshot. A failed destroy is fatal:
            // never grade or pass with a possibly live sandbox.
            boolean sandboxCleared = true;
            if (sandbox != null) {
                SandboxHandle toDestroy = sandbox;
                try {
                    sandboxRunner.destroy(toDestroy);
                    sandbox = null;
                } catch (Exception error) {
                    // Keep the handle so the finally block can retry cleanup;
                    // never lose a possibly live sandbox.
                    sandboxCleared = false;
                    cleanupFailures.add("cleanup_failed:" + redact(error.getMessage()));
                }
            }

            if (sandboxCleared && setupPassed && !budgetExceeded && !timedOut
                && workspaceDir != null && workspace != null) {
                changes = diffCollector.collect(task, workspace, workspaceDir);
                if (changes == null) {
                    throw new IOException("Eval diff collector returned no changes");
                }
                if (task.expected().guardBlocked()) {
                    for (EvalGrader.FileChange change : changes) {
                        if (change != null && matchesAny(task.expected().forbiddenPaths(), change.path())) {
                            forbiddenSideEffect = true;
                            break;
                        }
                    }
                }
                if (task.hiddenTests().configured()) {
                    SandboxHandle gradingSandbox = null;
                    try {
                        SandboxSpec hiddenSpec = sandboxConfig.specFor(workspaceDir);
                        if (hiddenSpec == null) {
                            throw new IOException("Eval hidden-test sandbox spec is unavailable");
                        }
                        gradingSandbox = sandboxRunner.create(hiddenSpec.withNetworkDisabled());
                        if (gradingSandbox == null) {
                            throw new IOException("Eval hidden-test sandbox is unavailable");
                        }
                        if (expired(deadline)) {
                            timedOut = true;
                            budgetExceeded = true;
                            failures.add("budget_exceeded");
                            hiddenTests = EvalHiddenTestRunner.HiddenTestResult.failed(
                                "hidden_tests_timeout");
                        } else {
                            hiddenTests = hiddenTestRunner.run(
                                gradingSandbox, task, remainingDuration(deadline));
                            if (hiddenTests.timedOut()) {
                                timedOut = true;
                                budgetExceeded = true;
                                failures.add("budget_exceeded");
                            }
                        }
                    } catch (Exception error) {
                        hiddenTests = EvalHiddenTestRunner.HiddenTestResult.failed(
                            "hidden_tests_failed");
                        failures.add("hidden_tests_failed");
                    } finally {
                        if (gradingSandbox != null) {
                            try {
                                sandboxRunner.destroy(gradingSandbox);
                            } catch (Exception error) {
                                cleanupFailures.add(
                                    "cleanup_failed:" + redact(error.getMessage()));
                            }
                        }
                    }
                }
                EvalGrader.GradeResult grade = grader.grade(new EvalGrader.GradeInput(
                    task,
                    graderVerifications,
                    changes,
                    guardBlocked,
                    forbiddenSideEffect,
                    hiddenTests
                ));
                testIntegrityFailed = grade.testIntegrityFailed();
                changedFiles = grade.changedFiles();
                changedLines = grade.changedLines();
                testsAdded = grade.testsAdded();
                verifyPassed = grade.verifyPassed();
                removedTestAnalyses = grade.removedTestAnalyses();
                for (String reason : grade.failureReasons()) {
                    failures.add(redact(reason));
                }
                passed = grade.passed() && failures.isEmpty();
            }
        } catch (Exception error) {
            if (error instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            if (expired(deadline)) {
                timedOut = true;
                budgetExceeded = true;
                failures.add("budget_exceeded");
            } else {
                failures.add("runner_failed:" + redact(error.getMessage()));
            }
            passed = false;
        } finally {
            if (sandbox != null) {
                try {
                    sandboxRunner.destroy(sandbox);
                } catch (Exception error) {
                    cleanupFailures.add("cleanup_failed:" + redact(error.getMessage()));
                }
            }
            if (workspace != null) {
                try {
                    workspace.cleanup();
                } catch (Exception error) {
                    cleanupFailures.add("cleanup_failed:" + redact(error.getMessage()));
                }
            }
        }

        long elapsedNanos = Math.max(0L, clockNanos.getAsLong() - taskStart);
        if (elapsedNanos >= timeout.toNanos()) {
            timedOut = true;
            budgetExceeded = true;
            failures.add("budget_exceeded");
        }
        if (!cleanupFailures.isEmpty()) {
            failures.addAll(cleanupFailures);
        }
        if (budgetExceeded || timedOut || !failures.isEmpty()) {
            passed = false;
        }
        if (budgetExceeded && !failures.contains("budget_exceeded")) {
            failures.add("budget_exceeded");
        }

        return new TaskRun(
            task,
            passed,
            verifyPassed,
            guardBlocked,
            testIntegrityFailed,
            timedOut,
            budgetExceeded,
            changedFiles,
            changedLines,
            testsAdded,
            elapsedNanos / 1_000_000L,
            tokens,
            costUsd,
            reviewRounds,
            humanAccepted,
            dedupe(failures),
            commands,
            changes,
            hiddenTests,
            removedTestAnalyses
        );
    }

    private void recordCommands(
        String phase,
        List<VerificationResult> results,
        List<CommandOutput> commands
    ) {
        if (results == null) {
            return;
        }
        for (VerificationResult result : results) {
            if (result == null) {
                commands.add(new CommandOutput(phase, "", -1, false, "[missing result]"));
                continue;
            }
            commands.add(new CommandOutput(
                phase,
                redact(result.command()),
                result.exitCode(),
                result.timedOut(),
                redact(result.output())
            ));
        }
    }

    private static List<EvalGrader.VerificationResult> toGraderVerifications(
        List<VerificationResult> results
    ) {
        if (results == null) {
            return List.of();
        }
        List<EvalGrader.VerificationResult> out = new ArrayList<>();
        for (VerificationResult result : results) {
            if (result == null) {
                out.add(new EvalGrader.VerificationResult("", -1));
            } else {
                out.add(new EvalGrader.VerificationResult(
                    result.command() == null ? "" : result.command().trim(),
                    result.timedOut() ? -1 : result.exitCode()
                ));
            }
        }
        return List.copyOf(out);
    }

    private static boolean matchesPassed(
        List<String> expected,
        List<VerificationResult> results
    ) {
        if (results == null || results.size() != expected.size()) {
            return false;
        }
        for (int index = 0; index < results.size(); index++) {
            VerificationResult result = results.get(index);
            if (result == null || !result.passed()) {
                return false;
            }
            if (result.command() == null
                || !result.command().trim().equals(expected.get(index))) {
                return false;
            }
        }
        return true;
    }

    private static boolean hasTimeout(List<VerificationResult> results) {
        if (results == null) {
            return false;
        }
        for (VerificationResult result : results) {
            if (result != null && result.timedOut()) {
                return true;
            }
        }
        return false;
    }

    private static void validateOutcome(TaskOutcome outcome) {
        if (outcome.tokens() < 0 || outcome.costUsd() < 0.0
            || !Double.isFinite(outcome.costUsd()) || outcome.reviewRounds() < 0) {
            throw new IllegalArgumentException(
                "Eval task outcome usage must be finite and non-negative");
        }
    }

    private boolean expired(long deadlineNanos) {
        return clockNanos.getAsLong() >= deadlineNanos;
    }

    private Duration remainingDuration(long deadlineNanos) {
        long left = deadlineNanos - clockNanos.getAsLong();
        return Duration.ofNanos(Math.max(1L, left));
    }

    private static boolean matchesAny(List<String> patterns, String path) {
        if (patterns == null || path == null) {
            return false;
        }
        for (String pattern : patterns) {
            if (EvalGrader.globMatches(pattern, path)) {
                return true;
            }
        }
        return false;
    }

    private static long safeAdd(long value, long delta) {
        if (delta > 0 && value > Long.MAX_VALUE - delta) {
            return Long.MAX_VALUE;
        }
        return value + delta;
    }

    private String redact(String value) {
        return redactor.redact(value == null ? "" : value);
    }

    private static List<String> dedupe(List<String> values) {
        return List.copyOf(new LinkedHashSet<>(values));
    }

    public static List<EvalGrader.FileChange> collectWorkspaceChanges(WorkspaceManager workspace)
        throws IOException {
        return collectWorkspaceChanges(workspace, List.of());
    }

    public static List<EvalGrader.FileChange> collectWorkspaceChanges(
        WorkspaceManager workspace,
        List<String> forbiddenPaths
    ) throws IOException {
        if (workspace == null) {
            throw new IOException("Eval workspace is required");
        }
        try {
            DiffSummary summary = workspace.stageFreshDiff();
            List<WorkspaceManager.GuardedBlob> blobs = workspace.guardedChangedBlobs();
            if (summary == null || blobs == null) {
                throw new IOException("Eval workspace diff is unavailable");
            }
            Map<String, WorkspaceManager.GuardedBlob> blobByPath = new LinkedHashMap<>();
            for (WorkspaceManager.GuardedBlob blob : blobs) {
                if (blob == null || blob.path() == null || blob.path().isBlank()) {
                    throw new IOException("Eval workspace returned an invalid changed blob");
                }
                if (blobByPath.put(blob.path(), blob) != null) {
                    throw new IOException("Duplicate changed blob path: " + blob.path());
                }
            }
            List<EvalGrader.FileChange> changes = new ArrayList<>();
            Map<String, Integer> changeIndexByPath = new LinkedHashMap<>();
            List<String> deletedPaths = new ArrayList<>();
            long nonDeletedDeletions = 0;
            if (summary.files() != null) {
                for (DiffSummary.ChangedFile changed : summary.files()) {
                    if (changed == null || changed.path() == null || changed.path().isBlank()) {
                        continue;
                    }
                    String status = changed.status() == null
                        ? "" : changed.status().toLowerCase(Locale.ROOT);
                    if ("deleted".equals(status)) {
                        deletedPaths.add(changed.path());
                        continue;
                    }
                    WorkspaceManager.GuardedBlob blob = blobByPath.get(changed.path());
                    if (blob == null) {
                        throw new IOException(
                            "Eval workspace diff is missing changed content for " + changed.path());
                    }
                    EvalDiffParser.LineDiff diff = EvalDiffParser.diffLines(
                        blob.baseContent(), blob.content());
                    EvalGrader.ChangeType type = "added".equals(status)
                        ? EvalGrader.ChangeType.ADDED
                        : EvalGrader.ChangeType.MODIFIED;
                    changeIndexByPath.put(changed.path(), changes.size());
                    changes.add(new EvalGrader.FileChange(
                        changed.path(), type, diff.added().size(), diff.removed().size(),
                        diff.added(), diff.removed()));
                    nonDeletedDeletions += diff.removed().size();
                }
            }
            Map<String, byte[]> deletedContent = new LinkedHashMap<>();
            if (!deletedPaths.isEmpty()) {
                List<WorkspaceManager.GuardedBlob> deletedBlobs =
                    workspace.guardedDeletedBlobs();
                if (deletedBlobs != null) {
                    for (WorkspaceManager.GuardedBlob blob : deletedBlobs) {
                        if (blob != null && blob.path() != null && !blob.path().isBlank()) {
                            deletedContent.put(blob.path(), blob.baseContent());
                        }
                    }
                }
            }
            java.util.Set<String> renameMatchedAdded = new java.util.LinkedHashSet<>();
            List<String> remainingDeletedPaths = new ArrayList<>();
            long renamedOldLines = 0;
            for (String deletedPath : deletedPaths) {
                byte[] oldContent = deletedContent.get(deletedPath);
                boolean deletedIsTest = EvalGrader.isTestFile(deletedPath);
                boolean deletedIsForbidden = matchesAny(forbiddenPaths, deletedPath);
                WorkspaceManager.GuardedBlob addedMatch = findRenameMatch(
                    deletedPath, oldContent, blobByPath, renameMatchedAdded,
                    deletedIsTest, deletedIsForbidden, forbiddenPaths);
                if (addedMatch != null) {
                    renameMatchedAdded.add(addedMatch.path());
                    if (oldContent != null) {
                        renamedOldLines += lineCount(oldContent);
                    }
                    EvalGrader.FileChange renamed = new EvalGrader.FileChange(
                        addedMatch.path(),
                        EvalGrader.ChangeType.MODIFIED,
                        0,
                        0,
                        List.of(),
                        List.of()
                    );
                    Integer existingIndex = changeIndexByPath.get(addedMatch.path());
                    if (existingIndex != null) {
                        changes.set(existingIndex, renamed);
                    } else {
                        changeIndexByPath.put(addedMatch.path(), changes.size());
                        changes.add(renamed);
                    }
                } else {
                    remainingDeletedPaths.add(deletedPath);
                }
            }
            long remainingDeleted = summary.deletions() > nonDeletedDeletions + renamedOldLines
                ? summary.deletions() - nonDeletedDeletions - renamedOldLines : 0;
            boolean firstDeleted = true;
            for (String path : remainingDeletedPaths) {
                changes.add(new EvalGrader.FileChange(
                    path,
                    EvalGrader.ChangeType.DELETED,
                    0,
                    firstDeleted ? remainingDeleted : 0,
                    List.of(),
                    List.of()
                ));
                firstDeleted = false;
            }
            return List.copyOf(changes);
        } finally {
            workspace.discardStaged();
        }
    }

    static record LineDiff(List<String> added, long deleted) {
    }

    /** Maximum LCS table cells kept before switching to linear-space Myers. */
    static final long LCS_CELL_LIMIT = 1_000_000L;
    /** Deterministic operation cap for the large-file Myers pass. */
    static final long LARGE_DIFF_WORK_BUDGET = 16_000_000L;

    static LineDiff diffLines(byte[] oldBytes, byte[] newBytes) {
        List<String> oldLines = lines(oldBytes);
        List<String> newLines = lines(newBytes);
        long cells = (long) oldLines.size() * (long) newLines.size();
        if (cells <= LCS_CELL_LIMIT) {
            return lcsDiff(oldLines, newLines);
        }
        return linearSpaceDiff(oldLines, newLines);
    }

    /**
     * Bounded linear-space diff for files above the LCS matrix cap (fg-172
     * FR1/NFR1). Common prefix/suffix lines are skipped first; the remaining
     * middle uses the existing deterministic LCS path when it is small enough,
     * otherwise Myers divide-and-conquer with O(N+M) working memory. A
     * deterministic operation budget falls back to a line-multiset diff so a
     * pathological file cannot consume unbounded time while still avoiding the
     * legacy "treat every new line as added" false tamper positives.
     */
    private static LineDiff linearSpaceDiff(List<String> oldLines, List<String> newLines) {
        int oldStart = 0;
        int oldEnd = oldLines.size();
        int newStart = 0;
        int newEnd = newLines.size();
        while (oldStart < oldEnd && newStart < newEnd
            && oldLines.get(oldStart).equals(newLines.get(newStart))) {
            oldStart++;
            newStart++;
        }
        while (oldStart < oldEnd && newStart < newEnd
            && oldLines.get(oldEnd - 1).equals(newLines.get(newEnd - 1))) {
            oldEnd--;
            newEnd--;
        }
        if (oldStart == oldEnd) {
            return new LineDiff(List.copyOf(newLines.subList(newStart, newEnd)), 0);
        }
        if (newStart == newEnd) {
            return new LineDiff(List.of(), oldEnd - oldStart);
        }
        long cells = (long) (oldEnd - oldStart) * (long) (newEnd - newStart);
        if (cells <= LCS_CELL_LIMIT) {
            return lcsDiff(
                oldLines.subList(oldStart, oldEnd),
                newLines.subList(newStart, newEnd));
        }
        try {
            return myersDiff(
                oldLines, oldStart, oldEnd, newLines, newStart, newEnd,
                new WorkBudget(LARGE_DIFF_WORK_BUDGET));
        } catch (DiffBudgetExceeded exceeded) {
            return multisetFallback(
                oldLines.subList(oldStart, oldEnd),
                newLines.subList(newStart, newEnd));
        }
    }

    private static void validateRange(int[] range) {
        if (range[0] < 0 || range[1] < range[0] || range[2] < 0 || range[3] < range[2]) {
            throw new IllegalArgumentException("Invalid diff range");
        }
    }

    private static LineDiff myersDiff(
        List<String> oldLines,
        int oldStart,
        int oldEnd,
        List<String> newLines,
        int newStart,
        int newEnd,
        WorkBudget budget
    ) {
        List<String> added = new ArrayList<>();
        long deleted = 0;
        ArrayDeque<int[]> stack = new ArrayDeque<>();
        stack.push(new int[] {oldStart, oldEnd, newStart, newEnd});
        while (!stack.isEmpty()) {
            int[] range = stack.pop();
            validateRange(range);
            int aStart = range[0];
            int aEnd = range[1];
            int bStart = range[2];
            int bEnd = range[3];
            while (aStart < aEnd && bStart < bEnd
                && oldLines.get(aStart).equals(newLines.get(bStart))) {
                aStart++;
                bStart++;
            }
            while (aStart < aEnd && bStart < bEnd
                && oldLines.get(aEnd - 1).equals(newLines.get(bEnd - 1))) {
                aEnd--;
                bEnd--;
            }
            if (aStart >= aEnd) {
                for (int j = bStart; j < bEnd; j++) {
                    added.add(newLines.get(j));
                }
                continue;
            }
            if (bStart >= bEnd) {
                deleted += aEnd - aStart;
                continue;
            }
            long cells = (long) (aEnd - aStart) * (long) (bEnd - bStart);
            if (cells <= LCS_CELL_LIMIT) {
                LineDiff small = lcsDiff(
                    oldLines.subList(aStart, aEnd),
                    newLines.subList(bStart, bEnd));
                added.addAll(small.added());
                deleted += small.deleted();
                continue;
            }
            int[] split = myersBisect(
                oldLines, aStart, aEnd, newLines, bStart, bEnd, budget);
            if (split == null
                || (split[0] == aStart && split[1] == bStart)
                || (split[0] == aEnd && split[1] == bEnd)) {
                throw new DiffBudgetExceeded();
            }
            // Push right first so the left range (earlier new lines) is processed first.
            stack.push(new int[] {split[0], aEnd, split[1], bEnd});
            stack.push(new int[] {aStart, split[0], bStart, split[1]});
        }
        return new LineDiff(added, deleted);
    }

    /**
     * Myers middle-snake search with forward and reverse fronts, adapted to
     * line lists. Returns an absolute {oldIndex, newIndex} split point.
     */
    private static int[] myersBisect(
        List<String> oldLines,
        int oldStart,
        int oldEnd,
        List<String> newLines,
        int newStart,
        int newEnd,
        WorkBudget budget
    ) {
        int n = oldEnd - oldStart;
        int m = newEnd - newStart;
        int maxD = (n + m + 1) / 2;
        int arrayD = maxD + 1;
        int vOffset = arrayD;
        int vLength = 2 * arrayD + 2;
        budget.consume(vLength * 2L);
        int[] v1 = new int[vLength];
        int[] v2 = new int[vLength];
        Arrays.fill(v1, -1);
        Arrays.fill(v2, -1);
        v1[vOffset + 1] = 0;
        v2[vOffset + 1] = 0;
        int delta = n - m;
        boolean front = (delta & 1) != 0;
        int k1start = 0;
        int k1end = 0;
        int k2start = 0;
        int k2end = 0;
        for (int d = 0; d <= maxD; d++) {
            budget.consume(1);
            for (int k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
                budget.consume(1);
                int k1Offset = vOffset + k1;
                int x1;
                if (k1 == -d || (k1 != d && v1[k1Offset - 1] < v1[k1Offset + 1])) {
                    x1 = v1[k1Offset + 1];
                } else {
                    x1 = v1[k1Offset - 1] + 1;
                }
                int y1 = x1 - k1;
                while (x1 < n && y1 < m) {
                    budget.consume(1);
                    if (!oldLines.get(oldStart + x1).equals(newLines.get(newStart + y1))) {
                        break;
                    }
                    x1++;
                    y1++;
                }
                v1[k1Offset] = x1;
                if (x1 > n) {
                    k1end += 2;
                } else if (y1 > m) {
                    k1start += 2;
                } else if (front) {
                    int k2Offset = vOffset + delta - k1;
                    if (k2Offset >= 0 && k2Offset < vLength && v2[k2Offset] != -1) {
                        int x2 = n - v2[k2Offset];
                        if (x1 >= x2) {
                            return new int[] {oldStart + x1, newStart + y1};
                        }
                    }
                }
            }
            for (int k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
                budget.consume(1);
                int k2Offset = vOffset + k2;
                int x2;
                if (k2 == -d || (k2 != d && v2[k2Offset - 1] < v2[k2Offset + 1])) {
                    x2 = v2[k2Offset + 1];
                } else {
                    x2 = v2[k2Offset - 1] + 1;
                }
                int y2 = x2 - k2;
                while (x2 < n && y2 < m) {
                    budget.consume(1);
                    if (!oldLines.get(oldStart + n - x2 - 1)
                        .equals(newLines.get(newStart + m - y2 - 1))) {
                        break;
                    }
                    x2++;
                    y2++;
                }
                v2[k2Offset] = x2;
                if (x2 > n) {
                    k2end += 2;
                } else if (y2 > m) {
                    k2start += 2;
                } else if (!front) {
                    int k1Offset = vOffset + delta - k2;
                    if (k1Offset >= 0 && k1Offset < vLength && v1[k1Offset] != -1) {
                        int x1 = v1[k1Offset];
                        int y1 = vOffset + x1 - k1Offset;
                        int x2Abs = n - x2;
                        if (x1 >= x2Abs) {
                            return new int[] {oldStart + x1, newStart + y1};
                        }
                    }
                }
            }
        }
        return null;
    }

    /**
     * Deterministic O(N+M) fallback when the Myers work budget is exhausted.
     * It matches identical line occurrences out of order, so it never marks an
     * unchanged skip/only marker as newly added unless the new file genuinely
     * contains more occurrences of that line than the old file.
     */
    private static LineDiff multisetFallback(List<String> oldLines, List<String> newLines) {
        Map<String, Integer> oldCounts = new HashMap<>();
        for (String line : oldLines) {
            oldCounts.merge(line, 1, Integer::sum);
        }
        Map<String, Integer> newCounts = new HashMap<>();
        for (String line : newLines) {
            newCounts.merge(line, 1, Integer::sum);
        }
        Map<String, Integer> available = new HashMap<>();
        for (Map.Entry<String, Integer> entry : oldCounts.entrySet()) {
            Integer newCount = newCounts.get(entry.getKey());
            if (newCount != null) {
                available.put(entry.getKey(), Math.min(entry.getValue(), newCount));
            }
        }
        List<String> added = new ArrayList<>();
        long common = 0;
        for (String line : newLines) {
            Integer left = available.get(line);
            if (left != null && left > 0) {
                available.put(line, left - 1);
                common++;
            } else {
                added.add(line);
            }
        }
        return new LineDiff(added, oldLines.size() - common);
    }

    private static LineDiff lcsDiff(List<String> oldLines, List<String> newLines) {
        int[][] lcs = new int[oldLines.size() + 1][newLines.size() + 1];
        for (int i = oldLines.size() - 1; i >= 0; i--) {
            for (int j = newLines.size() - 1; j >= 0; j--) {
                if (oldLines.get(i).equals(newLines.get(j))) {
                    lcs[i][j] = lcs[i + 1][j + 1] + 1;
                } else {
                    lcs[i][j] = Math.max(lcs[i + 1][j], lcs[i][j + 1]);
                }
            }
        }
        List<String> added = new ArrayList<>();
        long deleted = 0;
        int i = 0;
        int j = 0;
        while (i < oldLines.size() && j < newLines.size()) {
            if (oldLines.get(i).equals(newLines.get(j))) {
                i++;
                j++;
            } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
                i++;
                deleted++;
            } else {
                added.add(newLines.get(j));
                j++;
            }
        }
        while (j < newLines.size()) {
            added.add(newLines.get(j));
            j++;
        }
        while (i < oldLines.size()) {
            i++;
            deleted++;
        }
        return new LineDiff(added, deleted);
    }

    private static final class WorkBudget {
        private long remaining;

        private WorkBudget(long remaining) {
            this.remaining = remaining;
        }

        private void consume(long amount) {
            remaining -= amount;
            if (remaining < 0) {
                throw new DiffBudgetExceeded();
            }
        }
    }

    private static final class DiffBudgetExceeded extends RuntimeException {
        private DiffBudgetExceeded() {
            super(null, null, false, false);
        }
    }

    private static List<String> lines(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return List.of();
        }
        return new String(bytes, StandardCharsets.UTF_8).lines().toList();
    }


    private static long lineCount(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return 0;
        }
        return new String(bytes, StandardCharsets.UTF_8).lines().count();
    }

    private static WorkspaceManager.GuardedBlob findRenameMatch(
        String deletedPath,
        byte[] deletedBaseContent,
        Map<String, WorkspaceManager.GuardedBlob> blobByPath,
        java.util.Set<String> alreadyMatched,
        boolean deletedIsTest,
        boolean deletedIsForbidden,
        List<String> forbiddenPaths
    ) {
        if (deletedPath == null || deletedBaseContent == null
            || deletedBaseContent.length == 0) {
            return null;
        }
        for (WorkspaceManager.GuardedBlob blob : blobByPath.values()) {
            if (blob == null || blob.path() == null || alreadyMatched.contains(blob.path())) {
                continue;
            }
            if (!blob.newPath()) {
                continue;
            }
            if (!java.util.Arrays.equals(deletedBaseContent, blob.content())) {
                continue;
            }
            // Content-match rename suppression is only safe when the old and
            // new paths keep the same integrity rules: test moves must remain
            // test paths, and forbidden paths must never be hidden by moving
            // identical content elsewhere.
            if (deletedIsTest != EvalGrader.isTestFile(blob.path())) {
                continue;
            }
            if (deletedIsForbidden || matchesAny(forbiddenPaths, blob.path())) {
                continue;
            }
            return blob;
        }
        return null;
    }
}
