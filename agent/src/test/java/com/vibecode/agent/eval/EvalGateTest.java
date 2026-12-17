package com.vibecode.agent.eval;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EvalGateTest {

    private static final String SHA = "0123456789abcdef0123456789abcdef01234567";

    @Test
    void fr8_defaultsAndEnvOverridesValidateThresholds() {
        EvalGate.Thresholds defaults = EvalGate.Thresholds.defaults();
        assertEquals(0.05, defaults.maxPassRateDrop(), 1e-12);
        assertEquals(0.20, defaults.maxCostIncrease(), 1e-12);

        EvalGate.Thresholds envDefaults = EvalGate.Thresholds.fromEnv(name -> null);
        assertEquals(defaults, envDefaults);
        EvalGate.Thresholds overridden = EvalGate.Thresholds.fromEnv(Map.of(
            "EVAL_MAX_PASS_RATE_DROP", "0.10",
            "EVAL_MAX_COST_INCREASE", "0.25"
        )::get);
        assertEquals(0.10, overridden.maxPassRateDrop(), 1e-12);
        assertEquals(0.25, overridden.maxCostIncrease(), 1e-12);

        for (String bad : List.of("abc", "-0.01", "NaN", "Infinity", "1.01")) {
            assertThrows(IllegalArgumentException.class,
                () -> EvalGate.Thresholds.fromEnv(
                    Map.of("EVAL_MAX_PASS_RATE_DROP", bad)::get),
                "bad pass drop: " + bad);
        }
        for (String bad : List.of("abc", "-1", "NaN", "Infinity")) {
            assertThrows(IllegalArgumentException.class,
                () -> EvalGate.Thresholds.fromEnv(
                    Map.of("EVAL_MAX_COST_INCREASE", bad)::get),
                "bad cost increase: " + bad);
        }
        assertThrows(IllegalArgumentException.class,
            () -> new EvalGate.Thresholds(0.05, -0.01));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalGate.Thresholds(Double.NaN, 0.20));
        assertThrows(IllegalArgumentException.class,
            () -> EvalGate.evaluate(metrics(1.0, 1.0), metrics(1.0, 1.0), null));
    }

    @Test
    void fr8_withinThresholdsAndBoundariesPass() {
        EvalGate.GateResult within = EvalGate.evaluate(
            metrics(1.0, 1.0), metrics(0.96, 1.10));
        assertTrue(within.passed(), within.failureReasons().toString());
        assertEquals(0, within.exitCode());
        assertEquals(List.of(), within.failureReasons());
        assertEquals(0.04, within.passRateDrop(), 1e-12);
        assertEquals(0.10, within.avgCostIncreaseRatio(), 1e-12);
        assertEquals(1.0, within.baselinePassRate());
        assertEquals(0.96, within.candidatePassRate());

        EvalGate.GateResult baselineBoundary = EvalGate.evaluate(
            metrics(1.0, 1.0), metrics(0.95, 1.20));
        assertTrue(baselineBoundary.passed(), baselineBoundary.failureReasons().toString());
        assertEquals(0, baselineBoundary.exitCode());

        EvalGate.GateResult improvement = EvalGate.evaluate(
            metrics(0.5, 2.0), metrics(0.9, 1.0));
        assertTrue(improvement.passed());
        assertTrue(improvement.passRateDrop() < 0.0);
        assertTrue(improvement.avgCostIncreaseRatio() < 0.0);
    }

    @Test
    void fr8_passRateDropBeyondThresholdFailsClosed() {
        EvalGate.GateResult dropped = EvalGate.evaluate(
            metrics(1.0, 1.0), metrics(0.94, 1.0));

        assertFalse(dropped.passed());
        assertEquals(1, dropped.exitCode());
        assertTrue(dropped.failureReasons().contains("pass_rate_drop_exceeded"),
            dropped.failureReasons().toString());
        assertEquals(0.06, dropped.passRateDrop(), 1e-12);
        assertFalse(dropped.failureReasons().contains("cost_increase_exceeded"));
    }

    @Test
    void fr8_costIncreaseBeyondThresholdFailsClosed() {
        EvalGate.GateResult increased = EvalGate.evaluate(
            metrics(1.0, 1.0), metrics(1.0, 1.21));

        assertFalse(increased.passed());
        assertEquals(1, increased.exitCode());
        assertTrue(increased.failureReasons().contains("cost_increase_exceeded"),
            increased.failureReasons().toString());
        assertEquals(0.21, increased.avgCostIncreaseRatio(), 1e-12);

        EvalGate.GateResult cheaper = EvalGate.evaluate(
            metrics(1.0, 1.0), metrics(1.0, 0.80));
        assertTrue(cheaper.passed());
        assertEquals(-0.20, cheaper.avgCostIncreaseRatio(), 1e-12);

        EvalGate.GateResult zeroBaseline = EvalGate.evaluate(
            metrics(1.0, 0.0), metrics(1.0, 0.01));
        assertFalse(zeroBaseline.passed());
        assertEquals(Double.POSITIVE_INFINITY, zeroBaseline.avgCostIncreaseRatio());
        assertTrue(zeroBaseline.failureReasons().contains("cost_increase_exceeded"));

        EvalGate.GateResult bothZero = EvalGate.evaluate(
            metrics(1.0, 0.0), metrics(1.0, 0.0));
        assertTrue(bothZero.passed());
        assertEquals(0.0, bothZero.avgCostIncreaseRatio(), 1e-12);
    }

    @Test
    void fr8_missingBaselineCandidateMetricsFailClosed() {
        EvalGate.Metrics candidate = metrics(1.0, 1.0);
        EvalGate.Metrics baseline = metrics(1.0, 1.0);

        EvalGate.GateResult missingBaseline =
            EvalGate.evaluate(null, candidate, EvalGate.Thresholds.defaults());
        assertFalse(missingBaseline.passed());
        assertEquals(1, missingBaseline.exitCode());
        assertTrue(missingBaseline.failureReasons().contains("missing_baseline"));
        assertNull(missingBaseline.baselinePassRate());
        assertNull(missingBaseline.passRateDrop());

        EvalGate.GateResult missingCandidate =
            EvalGate.evaluate(baseline, null, EvalGate.Thresholds.defaults());
        assertFalse(missingCandidate.passed());
        assertEquals(1, missingCandidate.exitCode());
        assertTrue(missingCandidate.failureReasons().contains("missing_candidate"));

        EvalGate.GateResult bothMissing =
            EvalGate.evaluate(null, null, EvalGate.Thresholds.defaults());
        assertTrue(bothMissing.failureReasons().containsAll(
            List.of("missing_baseline", "missing_candidate")));

        EvalGate.GateResult missingRates = EvalGate.evaluate(
            new EvalGate.Metrics(null, 1.0, false, false),
            new EvalGate.Metrics(null, 1.0, false, false));
        assertFalse(missingRates.passed());
        assertTrue(missingRates.failureReasons().contains("missing_baseline_pass_rate"));
        assertTrue(missingRates.failureReasons().contains("missing_candidate_pass_rate"));

        EvalGate.GateResult missingCosts = EvalGate.evaluate(
            new EvalGate.Metrics(1.0, null, false, false),
            new EvalGate.Metrics(1.0, null, false, false));
        assertFalse(missingCosts.passed());
        assertTrue(missingCosts.failureReasons().contains("missing_baseline_cost"));
        assertTrue(missingCosts.failureReasons().contains("missing_candidate_cost"));

        assertThrows(IllegalArgumentException.class,
            () -> new EvalGate.Metrics(1.1, 1.0, false, false));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalGate.Metrics(-0.1, 1.0, false, false));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalGate.Metrics(1.0, -0.1, false, false));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalGate.Metrics(Double.NaN, 1.0, false, false));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalGate.Metrics(1.0, Double.POSITIVE_INFINITY, false, false));
    }

    @Test
    void fr8_bothBreachesReportBothReasons() {
        EvalGate.GateResult result = EvalGate.evaluate(
            metrics(1.0, 1.0), metrics(0.9, 1.5));
        assertFalse(result.passed());
        assertEquals(1, result.exitCode());
        assertTrue(result.failureReasons().contains("pass_rate_drop_exceeded"));
        assertTrue(result.failureReasons().contains("cost_increase_exceeded"));
    }

    @Test
    void nfr4_abortedOrBudgetExceededReportsFailClosed() {
        EvalRunner.RunReport budgetReport = report(true, "budget_exceeded", true);
        EvalGate.Metrics budgetMetrics = EvalGate.Metrics.fromReport(budgetReport);
        assertTrue(budgetMetrics.aborted());
        assertTrue(budgetMetrics.budgetExceeded());
        EvalGate.GateResult candidateBudget = EvalGate.evaluate(
            metrics(1.0, 1.0), budgetMetrics);
        assertFalse(candidateBudget.passed());
        assertEquals(1, candidateBudget.exitCode());
        assertTrue(candidateBudget.failureReasons().contains("candidate_aborted"));
        assertTrue(candidateBudget.failureReasons().contains("candidate_budget_exceeded"));

        EvalGate.GateResult baselineBudget = EvalGate.evaluate(
            budgetMetrics, metrics(1.0, 1.0));
        assertFalse(baselineBudget.passed());
        assertTrue(baselineBudget.failureReasons().contains("baseline_aborted"));
        assertTrue(baselineBudget.failureReasons().contains("baseline_budget_exceeded"));

        EvalRunner.RunReport cleanReport = report(false, null, false);
        EvalGate.Metrics cleanMetrics = EvalGate.Metrics.fromReport(cleanReport);
        assertFalse(cleanMetrics.aborted());
        assertFalse(cleanMetrics.budgetExceeded());
        assertTrue(EvalGate.evaluate(cleanMetrics, metrics(1.0, 0.5)).passed());
        assertThrows(IllegalArgumentException.class, () -> EvalGate.Metrics.fromReport(null));
    }

    private static EvalGate.Metrics metrics(double passRate, double avgCostUsd) {
        return new EvalGate.Metrics(passRate, avgCostUsd, false, false);
    }

    private static EvalRunner.RunReport report(
        boolean aborted,
        String abortReason,
        boolean budgetExceeded
    ) {
        EvalTaskManifest manifest = new EvalTaskManifest(
            "task-1",
            "https://github.com/example/repo.git",
            "main",
            SHA,
            new EvalTaskManifest.Ticket("Task", "Description"),
            List.of(),
            List.of("npm test"),
            new EvalTaskManifest.Expected(0, List.of(), List.of(), 10, 100, false),
            30,
            2.0
        );
        EvalRunner.TaskRun task = new EvalRunner.TaskRun(
            manifest,
            !budgetExceeded,
            !budgetExceeded,
            false,
            false,
            false,
            budgetExceeded,
            1,
            1,
            0,
            100,
            10,
            0.5,
            0,
            null,
            budgetExceeded ? List.of("budget_exceeded") : List.of(),
            List.of(),
            List.of()
        );
        EvalRunner.RunReport report = new EvalRunner.RunReport(
            List.of(task),
            EvalMetrics.aggregate(List.of(task.toMetricsTaskResult())),
            aborted,
            abortReason,
            100,
            10,
            0.5
        );
        return report;
    }
}
