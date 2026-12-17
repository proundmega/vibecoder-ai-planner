package com.vibecode.agent.eval;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

/**
 * Local evaluation regression gate (fg-37, FR8/NFR4/NFR6).
 *
 * <p>Compares a candidate run with a baseline and fails closed when the pass
 * rate drops beyond {@code EVAL_MAX_PASS_RATE_DROP} (default 0.05) or average
 * cost rises beyond {@code EVAL_MAX_COST_INCREASE} (default 0.20). Invalid,
 * negative, NaN or infinite thresholds are rejected before comparison, and
 * missing metrics or aborted/budget-exceeded reports never pass.</p>
 */
public final class EvalGate {

    public static final double DEFAULT_MAX_PASS_RATE_DROP = 0.05;
    public static final double DEFAULT_MAX_COST_INCREASE = 0.20;
    public static final String MAX_PASS_RATE_DROP_ENV = "EVAL_MAX_PASS_RATE_DROP";
    public static final String MAX_COST_INCREASE_ENV = "EVAL_MAX_COST_INCREASE";
    private static final double EPSILON = 1e-9;

    private EvalGate() {
    }

    /** Validated regression thresholds. */
    public record Thresholds(double maxPassRateDrop, double maxCostIncrease) {
        public Thresholds {
            if (!Double.isFinite(maxPassRateDrop) || maxPassRateDrop < 0.0
                || maxPassRateDrop > 1.0) {
                throw new IllegalArgumentException(
                    MAX_PASS_RATE_DROP_ENV + " must be a finite number between 0 and 1");
            }
            if (!Double.isFinite(maxCostIncrease) || maxCostIncrease < 0.0) {
                throw new IllegalArgumentException(
                    MAX_COST_INCREASE_ENV + " must be a finite non-negative number");
            }
        }

        public static Thresholds defaults() {
            return new Thresholds(DEFAULT_MAX_PASS_RATE_DROP, DEFAULT_MAX_COST_INCREASE);
        }

        public static Thresholds fromEnv(Function<String, String> env) {
            return new Thresholds(
                parseNonNegative(env, MAX_PASS_RATE_DROP_ENV, DEFAULT_MAX_PASS_RATE_DROP),
                parseNonNegative(env, MAX_COST_INCREASE_ENV, DEFAULT_MAX_COST_INCREASE)
            );
        }
    }

    /**
     * Gate inputs. Null rates/costs are retained so the gate can fail closed
     * with an explicit missing-metric reason instead of inventing a pass.
     */
    public record Metrics(
        Double passRate,
        Double avgCostUsd,
        boolean aborted,
        boolean budgetExceeded
    ) {
        public Metrics {
            if (passRate != null
                && (!Double.isFinite(passRate) || passRate < 0.0 || passRate > 1.0)) {
                throw new IllegalArgumentException("passRate must be finite and between 0 and 1");
            }
            if (avgCostUsd != null
                && (!Double.isFinite(avgCostUsd) || avgCostUsd < 0.0)) {
                throw new IllegalArgumentException("avgCostUsd must be finite and non-negative");
            }
        }

        public static Metrics fromReport(EvalRunner.RunReport report) {
            if (report == null) {
                throw new IllegalArgumentException("Eval report is required");
            }
            EvalMetrics.Aggregate aggregate = report.aggregate();
            Double passRate = aggregate == null ? null : aggregate.passRate();
            Double avgCost = aggregate == null ? null : aggregate.avgCostUsd();
            boolean budgetExceeded = (aggregate != null && aggregate.budgetExceededTasks() > 0)
                || "budget_exceeded".equals(report.abortReason())
                || report.tasks().stream().anyMatch(EvalRunner.TaskRun::budgetExceeded);
            return new Metrics(passRate, avgCost, report.aborted(), budgetExceeded);
        }
    }

    public record GateResult(
        boolean passed,
        int exitCode,
        List<String> failureReasons,
        Double baselinePassRate,
        Double candidatePassRate,
        Double passRateDrop,
        Double baselineAvgCostUsd,
        Double candidateAvgCostUsd,
        Double avgCostIncreaseRatio,
        Thresholds thresholds
    ) {
        public GateResult {
            failureReasons = failureReasons == null ? List.of() : List.copyOf(failureReasons);
        }
    }

    public static GateResult evaluate(Metrics baseline, Metrics candidate) {
        return evaluate(baseline, candidate, Thresholds.defaults());
    }

    public static GateResult evaluate(Metrics baseline, Metrics candidate, Thresholds thresholds) {
        if (thresholds == null) {
            throw new IllegalArgumentException("Gate thresholds are required");
        }
        List<String> reasons = new ArrayList<>();
        if (baseline == null) {
            reasons.add("missing_baseline");
        }
        if (candidate == null) {
            reasons.add("missing_candidate");
        }
        if (baseline != null) {
            if (baseline.aborted()) {
                reasons.add("baseline_aborted");
            }
            if (baseline.budgetExceeded()) {
                reasons.add("baseline_budget_exceeded");
            }
        }
        if (candidate != null) {
            if (candidate.aborted()) {
                reasons.add("candidate_aborted");
            }
            if (candidate.budgetExceeded()) {
                reasons.add("candidate_budget_exceeded");
            }
        }

        Double passRateDrop = null;
        Double avgCostIncreaseRatio = null;
        if (baseline != null && candidate != null) {
            if (baseline.passRate() == null) {
                reasons.add("missing_baseline_pass_rate");
            }
            if (candidate.passRate() == null) {
                reasons.add("missing_candidate_pass_rate");
            }
            if (baseline.passRate() != null && candidate.passRate() != null) {
                passRateDrop = baseline.passRate() - candidate.passRate();
                if (passRateDrop > thresholds.maxPassRateDrop() + EPSILON) {
                    reasons.add("pass_rate_drop_exceeded");
                }
            }
            if (baseline.avgCostUsd() == null) {
                reasons.add("missing_baseline_cost");
            }
            if (candidate.avgCostUsd() == null) {
                reasons.add("missing_candidate_cost");
            }
            if (baseline.avgCostUsd() != null && candidate.avgCostUsd() != null) {
                double baseCost = baseline.avgCostUsd();
                double candCost = candidate.avgCostUsd();
                if (baseCost == 0.0) {
                    avgCostIncreaseRatio = candCost > 0.0
                        ? Double.POSITIVE_INFINITY : 0.0;
                } else {
                    avgCostIncreaseRatio = (candCost - baseCost) / baseCost;
                }
                if (avgCostIncreaseRatio > thresholds.maxCostIncrease() + EPSILON) {
                    reasons.add("cost_increase_exceeded");
                }
            }
        }

        boolean passed = reasons.isEmpty();
        return new GateResult(
            passed,
            passed ? 0 : 1,
            reasons,
            baseline == null ? null : baseline.passRate(),
            candidate == null ? null : candidate.passRate(),
            passRateDrop,
            baseline == null ? null : baseline.avgCostUsd(),
            candidate == null ? null : candidate.avgCostUsd(),
            avgCostIncreaseRatio,
            thresholds
        );
    }

    private static double parseNonNegative(
        Function<String, String> env,
        String name,
        double fallback
    ) {
        String raw = env == null ? null : env.apply(name);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        double parsed;
        try {
            parsed = Double.parseDouble(raw.trim());
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException(
                name + " must be a finite non-negative number", error);
        }
        if (!Double.isFinite(parsed) || parsed < 0.0) {
            throw new IllegalArgumentException(
                name + " must be a finite non-negative number");
        }
        return parsed;
    }
}
