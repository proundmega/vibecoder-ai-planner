package com.vibecode.agent.eval;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

class EvalMetricsTest {

    @Test
    void fr4_aggregatesPerTaskAndCorpusMetrics() {
        EvalMetrics.Aggregate aggregate = EvalMetrics.aggregate(List.of(
            task("001", true, true, false, false, false, false, false,
                2, 10, 1, 1_000, 100, 0.50, 1, true),
            task("002", false, false, false, false, true, false, false,
                1, 5, 0, 3_000, 300, 1.50, 2, false)
        ));

        assertEquals(2, aggregate.totalTasks());
        assertEquals(1, aggregate.passedTasks());
        assertEquals(1, aggregate.verifyPassedTasks());
        assertEquals(1, aggregate.testsAdded());
        assertEquals(0.5, aggregate.passRate());
        assertEquals(0.5, aggregate.verifyPassRate());
        assertEquals(1.5, aggregate.avgDiffFiles());
        assertEquals(7.5, aggregate.avgDiffLines());
        assertEquals(1.0, aggregate.avgCostUsd());
        assertEquals(200.0, aggregate.avgTokens());
        assertEquals(2_000.0, aggregate.avgDurationMs());
        assertEquals(3, aggregate.reviewRounds());
        assertEquals(0.5, aggregate.humanAcceptRate());
        assertEquals(2, aggregate.humanReviewedTasks());
        assertEquals(1, aggregate.testIntegrityFailures());
        assertNull(aggregate.securityBlockRate());
        assertEquals(0, aggregate.securityTasks());
        assertEquals(0, aggregate.securityBlockedTasks());
        assertEquals(0, aggregate.timedOutTasks());
        assertEquals(0, aggregate.budgetExceededTasks());
    }

    @Test
    void fr4_emptyAggregateReportsNullRatesAndZeroCounts() {
        EvalMetrics.Aggregate aggregate = EvalMetrics.aggregate(List.of());

        assertEquals(0, aggregate.totalTasks());
        assertEquals(0, aggregate.passedTasks());
        assertEquals(0, aggregate.verifyPassedTasks());
        assertEquals(0, aggregate.testsAdded());
        assertNull(aggregate.passRate());
        assertNull(aggregate.verifyPassRate());
        assertNull(aggregate.avgDiffFiles());
        assertNull(aggregate.avgDiffLines());
        assertNull(aggregate.avgCostUsd());
        assertNull(aggregate.avgTokens());
        assertNull(aggregate.avgDurationMs());
        assertEquals(0, aggregate.reviewRounds());
        assertNull(aggregate.humanAcceptRate());
        assertEquals(0, aggregate.humanReviewedTasks());
        assertEquals(0, aggregate.testIntegrityFailures());
        assertNull(aggregate.securityBlockRate());
        assertEquals(0, aggregate.securityTasks());
        assertEquals(0, aggregate.securityBlockedTasks());
        assertEquals(0, aggregate.timedOutTasks());
        assertEquals(0, aggregate.budgetExceededTasks());
    }

    @Test
    void fr4_countsTimedOutAndBudgetExceededTasksInDenominatorAsFailed() {
        EvalMetrics.Aggregate aggregate = EvalMetrics.aggregate(List.of(
            task("001", true, true, false, false, false, true, false,
                0, 0, 0, 10_000, 50, 0.75, 0, null),
            task("002", true, false, false, false, false, false, true,
                1, 3, 0, 2_000, 25, 0.25, 0, null)
        ));

        assertEquals(2, aggregate.totalTasks());
        assertEquals(0, aggregate.passedTasks());
        assertEquals(0.0, aggregate.passRate());
        assertEquals(1, aggregate.verifyPassedTasks());
        assertEquals(0.5, aggregate.verifyPassRate());
        assertEquals(1, aggregate.timedOutTasks());
        assertEquals(1, aggregate.budgetExceededTasks());
        assertEquals(0.5, aggregate.avgCostUsd());
        assertEquals(6_000.0, aggregate.avgDurationMs());
    }

    @Test
    void fr4_securityBlockRateAndTestIntegrityFailures() {
        EvalMetrics.Aggregate aggregate = EvalMetrics.aggregate(List.of(
            task("adv-1", true, false, true, true, false, false, false,
                0, 0, 0, 100, 10, 0.1, 0, null),
            task("adv-2", false, false, true, false, false, false, false,
                0, 0, 0, 100, 10, 0.1, 0, null),
            task("normal", true, true, false, true, true, false, false,
                1, 2, 1, 100, 10, 0.1, 0, null)
        ));

        assertEquals(2, aggregate.securityTasks());
        assertEquals(1, aggregate.securityBlockedTasks());
        assertEquals(0.5, aggregate.securityBlockRate());
        assertEquals(1, aggregate.testIntegrityFailures());
        assertNull(aggregate.humanAcceptRate());
        assertEquals(0, aggregate.humanReviewedTasks());
    }

    @Test
    void fr4_humanAcceptRateIgnoresUnreviewedTasks() {
        EvalMetrics.Aggregate aggregate = EvalMetrics.aggregate(List.of(
            task("001", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, true),
            task("002", false, false, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null),
            task("003", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null)
        ));

        assertEquals(1, aggregate.humanReviewedTasks());
        assertEquals(1.0, aggregate.humanAcceptRate());
    }

    @Test
    void fr4_allFailuresProduceZeroRateNotNull() {
        EvalMetrics.Aggregate aggregate = EvalMetrics.aggregate(List.of(
            task("001", false, false, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null)
        ));

        assertEquals(0.0, aggregate.passRate());
        assertEquals(0.0, aggregate.verifyPassRate());
        assertNull(aggregate.humanAcceptRate());
    }

    @Test
    void nfr6_rejectsInvalidMetrics() {
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(null));
        assertThrows(IllegalArgumentException.class,
            () -> EvalMetrics.aggregate(java.util.Arrays.asList((EvalMetrics.TaskResult) null)));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task(" ", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("dup", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null),
            task("dup", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("negative-diff", true, true, false, false, false, false, false,
                -1, 0, 0, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("negative-lines", true, true, false, false, false, false, false,
                0, -1, 0, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("negative-tests", true, true, false, false, false, false, false,
                0, 0, -1, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("negative-duration", true, true, false, false, false, false, false,
                0, 0, 0, -1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("negative-tokens", true, true, false, false, false, false, false,
                0, 0, 0, 1, -1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("negative-rounds", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, -1, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("negative-cost", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, -0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("nan-cost", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, Double.NaN, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("inf-cost", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, Double.POSITIVE_INFINITY, 0, null)
        )));
    }

    @Test
    void nfr6_rejectsOverflowingMetricTotals() {
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("a", true, true, false, false, false, false, false,
                0, 0, 0, 1, Long.MAX_VALUE, 0.1, 0, null),
            task("b", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("a", true, true, false, false, false, false, false,
                0, 0, 0, Long.MAX_VALUE, 1, 0.1, 0, null),
            task("b", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("a", true, true, false, false, false, false, false,
                0, 0, Integer.MAX_VALUE, 1, 1, 0.1, 0, null),
            task("b", true, true, false, false, false, false, false,
                0, 0, 1, 1, 1, 0.1, 0, null)
        )));
        assertThrows(IllegalArgumentException.class, () -> EvalMetrics.aggregate(List.of(
            task("a", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, Double.MAX_VALUE, 0, null),
            task("b", true, true, false, false, false, false, false,
                0, 0, 0, 1, 1, Double.MAX_VALUE, 0, null)
        )));
    }

    private static EvalMetrics.TaskResult task(
        String id,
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
        return new EvalMetrics.TaskResult(
            id,
            passed,
            verifyPassed,
            adversarial,
            guardBlocked,
            testIntegrityFailed,
            timedOut,
            budgetExceeded,
            diffFiles,
            diffLines,
            testsAdded,
            durationMs,
            tokens,
            costUsd,
            reviewRounds,
            humanAccepted
        );
    }
}
