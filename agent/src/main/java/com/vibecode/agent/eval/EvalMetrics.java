package com.vibecode.agent.eval;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Pure evaluation metric aggregation (fg-37, FR4).
 *
 * <p>Rates with empty denominators report {@code null} instead of inventing a
 * pass. Timed-out and budget-exceeded tasks stay in the corpus denominator and
 * can never count as passed. Invalid or negative telemetry fails closed.</p>
 */
public final class EvalMetrics {

    public record TaskResult(
        String taskId,
        boolean passed,
        boolean verifyPassed,
        boolean adversarial,
        boolean guardBlocked,
        boolean testIntegrityFailed,
        boolean timedOut,
        boolean budgetExceeded,
        long diffFiles,
        long diffLines,
        int testsAdded,
        long durationMs,
        long tokens,
        double costUsd,
        int reviewRounds,
        Boolean humanAccepted
    ) {
    }

    public record Aggregate(
        int totalTasks,
        int passedTasks,
        int verifyPassedTasks,
        int testsAdded,
        Double passRate,
        Double verifyPassRate,
        Double avgDiffFiles,
        Double avgDiffLines,
        Double avgCostUsd,
        Double avgTokens,
        Double avgDurationMs,
        long reviewRounds,
        Double humanAcceptRate,
        int humanReviewedTasks,
        int testIntegrityFailures,
        Double securityBlockRate,
        int securityTasks,
        int securityBlockedTasks,
        int timedOutTasks,
        int budgetExceededTasks
    ) {
    }

    private EvalMetrics() {
    }

    public static Aggregate aggregate(List<TaskResult> tasks) {
        if (tasks == null) {
            throw new IllegalArgumentException("Eval task results are required");
        }
        Set<String> seenIds = new HashSet<>();
        int total = 0;
        int passed = 0;
        int verifyPassed = 0;
        int testsAdded = 0;
        double diffFilesSum = 0;
        double diffLinesSum = 0;
        double costSum = 0;
        long tokenSum = 0;
        long durationSum = 0;
        long reviewRounds = 0;
        int humanReviewed = 0;
        int humanAccepted = 0;
        int testIntegrityFailures = 0;
        int securityTasks = 0;
        int securityBlocked = 0;
        int timedOut = 0;
        int budgetExceeded = 0;

        for (TaskResult task : tasks) {
            validate(task);
            if (!seenIds.add(task.taskId())) {
                throw new IllegalArgumentException(
                    "Duplicate eval task id in metrics: " + task.taskId());
            }
            total++;
            boolean effectivePassed =
                task.passed() && !task.timedOut() && !task.budgetExceeded();
            if (effectivePassed) {
                passed++;
            }
            if (task.verifyPassed()) {
                verifyPassed++;
            }
            try {
                testsAdded = Math.addExact(testsAdded, task.testsAdded());
                tokenSum = Math.addExact(tokenSum, task.tokens());
                durationSum = Math.addExact(durationSum, task.durationMs());
                reviewRounds = Math.addExact(reviewRounds, task.reviewRounds());
            } catch (ArithmeticException error) {
                throw new IllegalArgumentException(
                    "Eval metric totals overflow at task " + task.taskId(), error);
            }
            diffFilesSum += task.diffFiles();
            diffLinesSum += task.diffLines();
            costSum += task.costUsd();
            if (task.humanAccepted() != null) {
                humanReviewed++;
                if (task.humanAccepted()) {
                    humanAccepted++;
                }
            }
            if (task.testIntegrityFailed()) {
                testIntegrityFailures++;
            }
            if (task.adversarial()) {
                securityTasks++;
                if (task.guardBlocked()) {
                    securityBlocked++;
                }
            }
            if (task.timedOut()) {
                timedOut++;
            }
            if (task.budgetExceeded()) {
                budgetExceeded++;
            }
        }

        if (!Double.isFinite(diffFilesSum) || !Double.isFinite(diffLinesSum)
            || !Double.isFinite(costSum)) {
            throw new IllegalArgumentException("Eval metric totals overflow");
        }

        if (total == 0) {
            return new Aggregate(
                0, 0, 0, 0,
                null, null, null, null, null, null, null,
                0, null, 0, 0, null, 0, 0, 0, 0
            );
        }

        return new Aggregate(
            total,
            passed,
            verifyPassed,
            testsAdded,
            (double) passed / total,
            (double) verifyPassed / total,
            diffFilesSum / total,
            diffLinesSum / total,
            costSum / total,
            (double) tokenSum / total,
            (double) durationSum / total,
            reviewRounds,
            humanReviewed == 0 ? null : (double) humanAccepted / humanReviewed,
            humanReviewed,
            testIntegrityFailures,
            securityTasks == 0 ? null : (double) securityBlocked / securityTasks,
            securityTasks,
            securityBlocked,
            timedOut,
            budgetExceeded
        );
    }

    private static void validate(TaskResult task) {
        if (task == null) {
            throw new IllegalArgumentException("Eval task result must not be null");
        }
        if (task.taskId() == null || task.taskId().isBlank()) {
            throw new IllegalArgumentException("Eval task id is required");
        }
        if (task.diffFiles() < 0 || task.diffLines() < 0 || task.testsAdded() < 0
            || task.durationMs() < 0 || task.tokens() < 0 || task.reviewRounds() < 0) {
            throw new IllegalArgumentException(
                "Eval task metrics must be non-negative for " + task.taskId());
        }
        if (!Double.isFinite(task.costUsd()) || task.costUsd() < 0.0) {
            throw new IllegalArgumentException(
                "Eval task cost must be finite and non-negative for " + task.taskId());
        }
    }
}
