package com.vibecode.agent.eval;

import com.vibecode.agent.harness.HarnessDigest;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.function.Function;
import java.util.regex.Pattern;

/**
 * Pure A/B comparison of two evaluation runs on the same corpus (fg-37, FR5).
 *
 * <p>A run carries a SHA-256 config hash over the model, provider, prompt
 * version, permissions, verification commands and threshold/cap settings. The
 * corpus identity is checked separately (task ids, pinned SHAs, repos and base
 * branches) so comparing different corpus versions fails closed. Per-task and
 * aggregate pass-rate/cost/time deltas are reported with a paired 95% normal
 * confidence interval; below {@code minTasks} (default 5, env
 * {@code EVAL_AB_MIN_TASKS}) the result is inconclusive and no winner is
 * declared.</p>
 */
public final class EvalComparison {

    public static final int DEFAULT_MIN_TASKS = 5;
    public static final String MIN_TASKS_ENV = "EVAL_AB_MIN_TASKS";
    public static final double CONFIDENCE_LEVEL = 0.95;
    public static final double CONFIDENCE_Z = 1.96;
    private static final double EPSILON = 1e-9;
    private static final Pattern SHA_PATTERN = Pattern.compile("^[0-9a-fA-F]{40}$");
    private static final Pattern TASK_ID_PATTERN = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$");

    private EvalComparison() {
    }

    /** Serde-friendly evaluation configuration hashed for A/B identity. */
    public record Config(
        String model,
        String provider,
        String promptVersion,
        List<String> permissions,
        List<String> verifyCommands,
        Map<String, String> limits
    ) {
        public Config {
            model = requireText(model, "model", 200);
            provider = requireText(provider, "provider", 200);
            promptVersion = requireText(promptVersion, "promptVersion", 200);
            permissions = copyStrings(permissions, "permissions");
            verifyCommands = copyStrings(verifyCommands, "verifyCommands");
            limits = copyLimits(limits);
        }

        /** SHA-256 hex digest over all configuration inputs. */
        public String hash() {
            return configHash(this);
        }
    }

    /** One pinned task identity in the evaluation corpus. */
    public record CorpusTask(String taskId, String repo, String baseSha, String baseBranch) {
        public CorpusTask {
            taskId = requireText(taskId, "taskId", 128);
            if (!TASK_ID_PATTERN.matcher(taskId).matches() || taskId.contains("..")) {
                throw new IllegalArgumentException("taskId is invalid: " + taskId);
            }
            repo = requireText(repo, "repo", 2048);
            if (baseSha == null || !SHA_PATTERN.matcher(baseSha.trim()).matches()) {
                throw new IllegalArgumentException(
                    "baseSha must be a full 40-character hexadecimal commit SHA");
            }
            baseSha = baseSha.trim().toLowerCase(Locale.ROOT);
            baseBranch = requireText(baseBranch, "baseBranch", 255);
        }
    }

    /** Per-task outcome used for paired comparison. */
    public record TaskResult(String taskId, boolean passed, double costUsd, long durationMs) {
        public TaskResult {
            taskId = requireText(taskId, "taskId", 128);
            if (!TASK_ID_PATTERN.matcher(taskId).matches() || taskId.contains("..")) {
                throw new IllegalArgumentException("taskId is invalid: " + taskId);
            }
            if (!Double.isFinite(costUsd) || costUsd < 0.0) {
                throw new IllegalArgumentException("costUsd must be finite and non-negative");
            }
            if (durationMs < 0) {
                throw new IllegalArgumentException("durationMs must be non-negative");
            }
        }
    }

    /**
     * A run ready for comparison. The declared {@code configHash} must equal
     * {@link Config#hash()}; a mismatch fails closed instead of silently
     * comparing two differently configured runs under one hash.
     */
    public record Run(
        String label,
        String configHash,
        Config config,
        List<CorpusTask> corpus,
        List<TaskResult> tasks
    ) {
        public Run {
            label = requireText(label, "label", 128);
            if (config == null) {
                throw new IllegalArgumentException("config is required");
            }
            String expectedHash = config.hash();
            if (configHash == null || !configHash.equalsIgnoreCase(expectedHash)) {
                throw new IllegalArgumentException(
                    "Run configHash does not match its config; refusing mismatched config");
            }
            configHash = expectedHash;
            if (corpus == null || corpus.isEmpty()) {
                throw new IllegalArgumentException("corpus tasks are required");
            }
            List<CorpusTask> sortedCorpus = new ArrayList<>(corpus);
            for (CorpusTask task : sortedCorpus) {
                if (task == null) {
                    throw new IllegalArgumentException("corpus task must not be null");
                }
            }
            sortedCorpus.sort(Comparator.comparing(CorpusTask::taskId));
            if (hasDuplicateTaskIds(sortedCorpus.stream().map(CorpusTask::taskId).toList())) {
                throw new IllegalArgumentException("corpus contains duplicate task ids");
            }
            corpus = List.copyOf(sortedCorpus);
            if (tasks == null || tasks.isEmpty()) {
                throw new IllegalArgumentException("task results are required");
            }
            List<TaskResult> sortedTasks = new ArrayList<>(tasks);
            for (TaskResult task : sortedTasks) {
                if (task == null) {
                    throw new IllegalArgumentException("task result must not be null");
                }
            }
            sortedTasks.sort(Comparator.comparing(TaskResult::taskId));
            if (hasDuplicateTaskIds(sortedTasks.stream().map(TaskResult::taskId).toList())) {
                throw new IllegalArgumentException("task results contain duplicate task ids");
            }
            List<String> corpusIds = corpus.stream().map(CorpusTask::taskId).toList();
            List<String> resultIds = sortedTasks.stream().map(TaskResult::taskId).toList();
            if (!corpusIds.equals(resultIds)) {
                throw new IllegalArgumentException(
                    "Task results do not match the advertised corpus task ids");
            }
            tasks = List.copyOf(sortedTasks);
        }

        /** Convenience factory that derives the declared hash from the config. */
        public static Run of(
            String label,
            Config config,
            List<CorpusTask> corpus,
            List<TaskResult> tasks
        ) {
            if (config == null) {
                throw new IllegalArgumentException("config is required");
            }
            return new Run(label, config.hash(), config, corpus, tasks);
        }
    }

    public enum Outcome {
        BASELINE,
        CANDIDATE,
        TIE,
        INCONCLUSIVE
    }

    public record TaskDelta(
        String taskId,
        boolean baselinePassed,
        boolean candidatePassed,
        int passDelta,
        double baselineCostUsd,
        double candidateCostUsd,
        double costDeltaUsd,
        long baselineDurationMs,
        long candidateDurationMs,
        long durationDeltaMs
    ) {
    }

    public record Confidence(
        double confidenceLevel,
        int sampleSize,
        int minTasks,
        boolean sufficientSample,
        Double passRateLower,
        Double passRateUpper,
        Double passRateHalfWidth,
        Double costDeltaLower,
        Double costDeltaUpper,
        Double costDeltaHalfWidth
    ) {
    }

    public record Result(
        String baselineLabel,
        String candidateLabel,
        String baselineConfigHash,
        String candidateConfigHash,
        String corpusHash,
        int tasksCompared,
        int minTasks,
        boolean sufficientSample,
        Outcome outcome,
        String winner,
        double baselinePassRate,
        double candidatePassRate,
        double passRateDelta,
        double baselineAvgCostUsd,
        double candidateAvgCostUsd,
        double avgCostDeltaUsd,
        double baselineAvgDurationMs,
        double candidateAvgDurationMs,
        double avgDurationDeltaMs,
        Confidence confidence,
        List<TaskDelta> taskDeltas
    ) {
        public Result {
            taskDeltas = taskDeltas == null ? List.of() : List.copyOf(taskDeltas);
        }
    }

    /** Compute the canonical SHA-256 hash for a configuration. */
    public static String configHash(Config config) {
        if (config == null) {
            throw new IllegalArgumentException("config is required");
        }
        StringBuilder canonical = new StringBuilder();
        appendField(canonical, "model", config.model());
        appendField(canonical, "provider", config.provider());
        appendField(canonical, "promptVersion", config.promptVersion());
        appendField(canonical, "permissions.count", Integer.toString(config.permissions().size()));
        for (String permission : config.permissions()) {
            appendField(canonical, "permission", permission);
        }
        appendField(canonical, "verifyCommands.count", Integer.toString(config.verifyCommands().size()));
        for (String command : config.verifyCommands()) {
            appendField(canonical, "verifyCommand", command);
        }
        appendField(canonical, "limits.count", Integer.toString(config.limits().size()));
        for (Map.Entry<String, String> entry : new TreeMap<>(config.limits()).entrySet()) {
            appendField(canonical, "limit.key", entry.getKey());
            appendField(canonical, "limit.value", entry.getValue());
        }
        return HarnessDigest.sha256(canonical.toString());
    }

    /** Stable SHA-256 identity for an ordered corpus (task id, repo, SHA, branch). */
    public static String corpusHash(List<CorpusTask> corpus) {
        if (corpus == null || corpus.isEmpty()) {
            throw new IllegalArgumentException("corpus tasks are required");
        }
        List<CorpusTask> sorted = new ArrayList<>(corpus);
        if (sorted.stream().anyMatch(Objects::isNull)) {
            throw new IllegalArgumentException("corpus task must not be null");
        }
        sorted.sort(Comparator.comparing(CorpusTask::taskId));
        if (hasDuplicateTaskIds(sorted.stream().map(CorpusTask::taskId).toList())) {
            throw new IllegalArgumentException("corpus contains duplicate task ids");
        }
        StringBuilder canonical = new StringBuilder();
        appendField(canonical, "corpus.count", Integer.toString(sorted.size()));
        for (CorpusTask task : sorted) {
            appendField(canonical, "task.id", task.taskId());
            appendField(canonical, "task.repo", task.repo());
            appendField(canonical, "task.baseSha", task.baseSha());
            appendField(canonical, "task.baseBranch", task.baseBranch());
        }
        return HarnessDigest.sha256(canonical.toString());
    }

    /** Parse {@code EVAL_AB_MIN_TASKS}, defaulting to 5 and failing closed. */
    public static int minTasksFromEnv(Function<String, String> env) {
        String raw = env == null ? null : env.apply(MIN_TASKS_ENV);
        if (raw == null || raw.isBlank()) {
            return DEFAULT_MIN_TASKS;
        }
        try {
            int parsed = Integer.parseInt(raw.trim());
            if (parsed < 1) {
                throw new IllegalArgumentException(MIN_TASKS_ENV + " must be a positive integer");
            }
            return parsed;
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException(MIN_TASKS_ENV + " must be a positive integer", error);
        }
    }

    public static Result compare(Run baseline, Run candidate) {
        return compare(baseline, candidate, DEFAULT_MIN_TASKS);
    }

    public static Result compare(Run baseline, Run candidate, int minTasks) {
        if (baseline == null || candidate == null) {
            throw new IllegalArgumentException("Baseline and candidate runs are required");
        }
        if (minTasks < 1) {
            throw new IllegalArgumentException("minTasks must be a positive integer");
        }
        if (!baseline.corpus().equals(candidate.corpus())) {
            throw new IllegalArgumentException(
                "A/B comparison requires the same corpus task ids, pinned SHAs and base branches");
        }
        int n = baseline.tasks().size();
        Map<String, TaskResult> baselineById = new LinkedHashMap<>();
        for (TaskResult task : baseline.tasks()) {
            baselineById.put(task.taskId(), task);
        }
        Map<String, TaskResult> candidateById = new LinkedHashMap<>();
        for (TaskResult task : candidate.tasks()) {
            candidateById.put(task.taskId(), task);
        }

        List<TaskDelta> deltas = new ArrayList<>();
        double[] passDiffs = new double[n];
        double[] costDiffs = new double[n];
        int baselinePassed = 0;
        int candidatePassed = 0;
        double baselineCostSum = 0;
        double candidateCostSum = 0;
        long baselineDurationSum = 0;
        long candidateDurationSum = 0;

        int index = 0;
        for (CorpusTask corpusTask : baseline.corpus()) {
            TaskResult base = baselineById.get(corpusTask.taskId());
            TaskResult cand = candidateById.get(corpusTask.taskId());
            double costDelta = cand.costUsd() - base.costUsd();
            long durationDelta = cand.durationMs() - base.durationMs();
            int passDelta = (cand.passed() ? 1 : 0) - (base.passed() ? 1 : 0);
            deltas.add(new TaskDelta(
                corpusTask.taskId(),
                base.passed(),
                cand.passed(),
                passDelta,
                base.costUsd(),
                cand.costUsd(),
                costDelta,
                base.durationMs(),
                cand.durationMs(),
                durationDelta
            ));
            passDiffs[index] = passDelta;
            costDiffs[index] = costDelta;
            index++;
            if (base.passed()) baselinePassed++;
            if (cand.passed()) candidatePassed++;
            baselineCostSum += base.costUsd();
            candidateCostSum += cand.costUsd();
            if (!Double.isFinite(baselineCostSum) || !Double.isFinite(candidateCostSum)) {
                throw new IllegalArgumentException("Evaluation cost total overflows");
            }
            baselineDurationSum = safeAdd(baselineDurationSum, base.durationMs());
            candidateDurationSum = safeAdd(candidateDurationSum, cand.durationMs());
        }

        double baselinePassRate = (double) baselinePassed / n;
        double candidatePassRate = (double) candidatePassed / n;
        double passRateDelta = candidatePassRate - baselinePassRate;
        double baselineAvgCost = baselineCostSum / n;
        double candidateAvgCost = candidateCostSum / n;
        double avgCostDelta = candidateAvgCost - baselineAvgCost;
        double baselineAvgDuration = (double) baselineDurationSum / n;
        double candidateAvgDuration = (double) candidateDurationSum / n;
        double avgDurationDelta = candidateAvgDuration - baselineAvgDuration;

        boolean sufficient = n >= minTasks;
        Confidence confidence;
        if (sufficient) {
            double passVariance = sampleVariance(passDiffs, passRateDelta);
            double passHalf = CONFIDENCE_Z * Math.sqrt(passVariance / n);
            double costVariance = sampleVariance(costDiffs, avgCostDelta);
            double costHalf = CONFIDENCE_Z * Math.sqrt(costVariance / n);
            if (!Double.isFinite(passHalf) || !Double.isFinite(costHalf)) {
                throw new IllegalArgumentException("Evaluation confidence interval overflows");
            }
            confidence = new Confidence(
                CONFIDENCE_LEVEL,
                n,
                minTasks,
                true,
                passRateDelta - passHalf,
                passRateDelta + passHalf,
                passHalf,
                avgCostDelta - costHalf,
                avgCostDelta + costHalf,
                costHalf
            );
        } else {
            confidence = new Confidence(
                CONFIDENCE_LEVEL,
                n,
                minTasks,
                false,
                null,
                null,
                null,
                null,
                null,
                null
            );
        }

        Outcome outcome;
        String winner;
        if (!sufficient) {
            outcome = Outcome.INCONCLUSIVE;
            winner = null;
        } else if (passRateDelta > EPSILON) {
            outcome = Outcome.CANDIDATE;
            winner = "candidate";
        } else if (passRateDelta < -EPSILON) {
            outcome = Outcome.BASELINE;
            winner = "baseline";
        } else if (avgCostDelta < -EPSILON) {
            outcome = Outcome.CANDIDATE;
            winner = "candidate";
        } else if (avgCostDelta > EPSILON) {
            outcome = Outcome.BASELINE;
            winner = "baseline";
        } else if (avgDurationDelta < -EPSILON) {
            outcome = Outcome.CANDIDATE;
            winner = "candidate";
        } else if (avgDurationDelta > EPSILON) {
            outcome = Outcome.BASELINE;
            winner = "baseline";
        } else {
            outcome = Outcome.TIE;
            winner = null;
        }

        return new Result(
            baseline.label(),
            candidate.label(),
            baseline.configHash(),
            candidate.configHash(),
            corpusHash(baseline.corpus()),
            n,
            minTasks,
            sufficient,
            outcome,
            winner,
            baselinePassRate,
            candidatePassRate,
            passRateDelta,
            baselineAvgCost,
            candidateAvgCost,
            avgCostDelta,
            baselineAvgDuration,
            candidateAvgDuration,
            avgDurationDelta,
            confidence,
            deltas
        );
    }

    private static double sampleVariance(double[] values, double mean) {
        if (values.length <= 1) {
            return 0.0;
        }
        double sumSquares = 0.0;
        for (double value : values) {
            double diff = value - mean;
            sumSquares += diff * diff;
            if (!Double.isFinite(sumSquares)) {
                throw new IllegalArgumentException("Evaluation variance overflows");
            }
        }
        return sumSquares / (values.length - 1);
    }

    private static long safeAdd(long current, long delta) {
        try {
            return Math.addExact(current, delta);
        } catch (ArithmeticException error) {
            throw new IllegalArgumentException("Evaluation duration total overflows", error);
        }
    }

    private static boolean hasDuplicateTaskIds(List<String> ids) {
        return ids.size() != new java.util.HashSet<>(ids).size();
    }

    private static String requireText(String value, String field, int max) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " is required");
        }
        String trimmed = value.trim();
        if (trimmed.length() > max) {
            throw new IllegalArgumentException(field + " exceeds " + max + " characters");
        }
        if (trimmed.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
            throw new IllegalArgumentException(field + " must not contain control characters");
        }
        return trimmed;
    }

    private static List<String> copyStrings(List<String> values, String field) {
        if (values == null) {
            return List.of();
        }
        List<String> out = new ArrayList<>();
        int index = 0;
        for (String value : values) {
            out.add(requireText(value, field + "[" + index + "]", 1024));
            index++;
        }
        return List.copyOf(out);
    }

    private static Map<String, String> copyLimits(Map<String, String> limits) {
        if (limits == null) {
            return Map.of();
        }
        Map<String, String> out = new LinkedHashMap<>();
        for (Map.Entry<String, String> entry : limits.entrySet()) {
            if (entry == null) {
                throw new IllegalArgumentException("limits entry must not be null");
            }
            String key = requireText(entry.getKey(), "limits.key", 200);
            String value = requireText(entry.getValue(), "limits[" + key + "]", 500);
            out.put(key, value);
        }
        return Map.copyOf(out);
    }

    private static void appendField(StringBuilder out, String name, String value) {
        out.append(name).append('=').append(value.length()).append(':').append(value).append(';');
    }
}
