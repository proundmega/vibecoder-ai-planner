package com.vibecode.agent.eval;

import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EvalComparisonTest {

    @Test
    void fr5_configHashIsDeterministicAndSensitiveToEveryInput() {
        EvalComparison.Config base = config("model-a", "provider-a", "v1",
            List.of("read", "write"), List.of("npm test", "npm run lint"),
            new LinkedHashMap<>(Map.of(
                "maxCostUsd", "2.0",
                "maxDurationMinutes", "30"
            )));
        String hash = base.hash();
        assertTrue(hash.matches("^[0-9a-f]{64}$"), hash);
        assertEquals(hash, EvalComparison.configHash(base));

        Map<String, String> reordered = new LinkedHashMap<>();
        reordered.put("maxDurationMinutes", "30");
        reordered.put("maxCostUsd", "2.0");
        EvalComparison.Config same = config("model-a", "provider-a", "v1",
            List.of("read", "write"), List.of("npm test", "npm run lint"), reordered);
        assertEquals(hash, same.hash());

        List<EvalComparison.Config> changed = List.of(
            config("model-b", "provider-a", "v1",
                List.of("read", "write"), List.of("npm test", "npm run lint"),
                Map.of("maxCostUsd", "2.0", "maxDurationMinutes", "30")),
            config("model-a", "provider-b", "v1",
                List.of("read", "write"), List.of("npm test", "npm run lint"),
                Map.of("maxCostUsd", "2.0", "maxDurationMinutes", "30")),
            config("model-a", "provider-a", "v2",
                List.of("read", "write"), List.of("npm test", "npm run lint"),
                Map.of("maxCostUsd", "2.0", "maxDurationMinutes", "30")),
            config("model-a", "provider-a", "v1",
                List.of("read"), List.of("npm test", "npm run lint"),
                Map.of("maxCostUsd", "2.0", "maxDurationMinutes", "30")),
            config("model-a", "provider-a", "v1",
                List.of("read", "write"), List.of("npm test"),
                Map.of("maxCostUsd", "2.0", "maxDurationMinutes", "30")),
            config("model-a", "provider-a", "v1",
                List.of("read", "write"), List.of("npm test", "npm run lint"),
                Map.of("maxCostUsd", "3.0", "maxDurationMinutes", "30"))
        );
        for (EvalComparison.Config other : changed) {
            assertNotEquals(hash, other.hash());
        }
        assertThrows(IllegalArgumentException.class, () -> EvalComparison.configHash(null));
        assertThrows(IllegalArgumentException.class, () -> config(
            " ", "provider-a", "v1", List.of(), List.of(), Map.of()));
    }

    @Test
    void fr5_identicalRunsAboveMinimumProduceZeroDeltasAndTie() {
        EvalComparison.Config cfg = config("model-a", "provider-a", "v1",
            List.of("read"), List.of("npm test"), Map.of("maxCostUsd", "2.0"));
        java.util.List<EvalComparison.CorpusTask> corpus = corpus(5);
        List<EvalComparison.TaskResult> tasks = results(5, 5, 0.1, 100);
        EvalComparison.Run baseline = EvalComparison.Run.of("baseline", cfg, corpus, tasks);
        EvalComparison.Run candidate = EvalComparison.Run.of("candidate", cfg, corpus, tasks);

        EvalComparison.Result result = EvalComparison.compare(baseline, candidate);

        assertTrue(result.sufficientSample());
        assertEquals(5, result.tasksCompared());
        assertEquals(5, result.minTasks());
        assertEquals(EvalComparison.Outcome.TIE, result.outcome());
        assertNull(result.winner());
        assertEquals(0.0, result.passRateDelta(), 1e-12);
        assertEquals(0.0, result.avgCostDeltaUsd(), 1e-12);
        assertEquals(0.0, result.avgDurationDeltaMs(), 1e-12);
        assertEquals(1.0, result.baselinePassRate());
        assertEquals(1.0, result.candidatePassRate());
        assertEquals(5, result.taskDeltas().size());
        for (EvalComparison.TaskDelta delta : result.taskDeltas()) {
            assertEquals(0, delta.passDelta());
            assertEquals(0.0, delta.costDeltaUsd(), 1e-12);
            assertEquals(0L, delta.durationDeltaMs());
        }
        assertTrue(result.confidence().sufficientSample());
        assertEquals(5, result.confidence().sampleSize());
        assertEquals(5, result.confidence().minTasks());
        assertEquals(0.0, result.confidence().passRateLower(), 1e-12);
        assertEquals(0.0, result.confidence().passRateUpper(), 1e-12);
        assertEquals(0.0, result.confidence().passRateHalfWidth(), 1e-12);
        assertEquals(64, result.corpusHash().length());
        assertEquals(result.corpusHash(), EvalComparison.corpusHash(corpus));
    }

    @Test
    void fr5_reportsPerTaskAndAggregateDeltasWithConfidence() {
        EvalComparison.Config baselineCfg = config("model-a", "provider-a", "v1",
            List.of("read"), List.of("npm test"), Map.of("maxCostUsd", "2.0"));
        EvalComparison.Config candidateCfg = config("model-b", "provider-a", "v1",
            List.of("read"), List.of("npm test"), Map.of("maxCostUsd", "2.0"));
        List<EvalComparison.CorpusTask> corpus = corpus(5);
        List<EvalComparison.TaskResult> baselineTasks = List.of(
            new EvalComparison.TaskResult("task-1", true, 0.2, 100),
            new EvalComparison.TaskResult("task-2", false, 0.1, 90),
            new EvalComparison.TaskResult("task-3", true, 0.2, 100),
            new EvalComparison.TaskResult("task-4", false, 0.1, 90),
            new EvalComparison.TaskResult("task-5", true, 0.2, 100)
        );
        List<EvalComparison.TaskResult> candidateTasks = List.of(
            new EvalComparison.TaskResult("task-1", false, 0.3, 150),
            new EvalComparison.TaskResult("task-2", true, 0.3, 150),
            new EvalComparison.TaskResult("task-3", true, 0.3, 150),
            new EvalComparison.TaskResult("task-4", true, 0.4, 150),
            new EvalComparison.TaskResult("task-5", true, 0.3, 150)
        );
        EvalComparison.Run baseline = EvalComparison.Run.of(
            "baseline", baselineCfg, corpus, baselineTasks);
        EvalComparison.Run candidate = EvalComparison.Run.of(
            "candidate", candidateCfg, corpus, candidateTasks);

        EvalComparison.Result result = EvalComparison.compare(baseline, candidate);

        assertTrue(result.sufficientSample());
        assertEquals(EvalComparison.Outcome.CANDIDATE, result.outcome());
        assertEquals("candidate", result.winner());
        assertEquals(baselineCfg.hash(), result.baselineConfigHash());
        assertEquals(candidateCfg.hash(), result.candidateConfigHash());
        assertEquals(0.6, result.baselinePassRate(), 1e-12);
        assertEquals(0.8, result.candidatePassRate(), 1e-12);
        assertEquals(0.2, result.passRateDelta(), 1e-12);
        assertEquals(0.16, result.baselineAvgCostUsd(), 1e-12);
        assertEquals(0.32, result.candidateAvgCostUsd(), 1e-12);
        assertEquals(0.16, result.avgCostDeltaUsd(), 1e-12);
        assertEquals(96.0, result.baselineAvgDurationMs(), 1e-12);
        assertEquals(150.0, result.candidateAvgDurationMs(), 1e-12);
        assertEquals(54.0, result.avgDurationDeltaMs(), 1e-12);

        assertEquals(5, result.taskDeltas().size());
        EvalComparison.TaskDelta t1 = result.taskDeltas().get(0);
        assertEquals("task-1", t1.taskId());
        assertTrue(t1.baselinePassed());
        assertFalse(t1.candidatePassed());
        assertEquals(-1, t1.passDelta());
        assertEquals(0.1, t1.costDeltaUsd(), 1e-12);
        assertEquals(50L, t1.durationDeltaMs());
        EvalComparison.TaskDelta t2 = result.taskDeltas().get(1);
        assertEquals(1, t2.passDelta());
        assertEquals(0.2, t2.costDeltaUsd(), 1e-12);
        EvalComparison.TaskDelta t3 = result.taskDeltas().get(2);
        assertEquals(0, t3.passDelta());
        assertEquals(0.1, t3.costDeltaUsd(), 1e-12);

        assertTrue(result.confidence().sufficientSample());
        assertEquals(0.95, result.confidence().confidenceLevel(), 1e-12);
        assertNotNull(result.confidence().passRateLower());
        assertNotNull(result.confidence().passRateUpper());
        assertTrue(result.confidence().passRateLower()
            <= result.passRateDelta() + 1e-12);
        assertTrue(result.confidence().passRateUpper()
            >= result.passRateDelta() - 1e-12);
        assertTrue(result.confidence().passRateHalfWidth() > 0.0);
        assertTrue(result.confidence().costDeltaLower() <= result.avgCostDeltaUsd());
        assertTrue(result.confidence().costDeltaUpper() >= result.avgCostDeltaUsd());
    }

    @Test
    void fr5_costRegressionDirectionBreaksEqualPassRateTie() {
        EvalComparison.Config cfg = config("model-a", "provider-a", "v1",
            List.of(), List.of("true"), Map.of());
        List<EvalComparison.CorpusTask> corpus = corpus(5);
        List<EvalComparison.TaskResult> baselineTasks = results(5, 5, 0.5, 100);
        List<EvalComparison.TaskResult> expensiveCandidate =
            results(5, 5, 0.65, 100);
        List<EvalComparison.TaskResult> cheaperCandidate =
            results(5, 5, 0.35, 100);
        EvalComparison.Run baseline = EvalComparison.Run.of(
            "baseline", cfg, corpus, baselineTasks);
        EvalComparison.Run expensive = EvalComparison.Run.of(
            "expensive", cfg, corpus, expensiveCandidate);
        EvalComparison.Run cheaper = EvalComparison.Run.of(
            "cheaper", cfg, corpus, cheaperCandidate);

        EvalComparison.Result costRegression =
            EvalComparison.compare(baseline, expensive);
        assertEquals(EvalComparison.Outcome.BASELINE, costRegression.outcome());
        assertEquals("baseline", costRegression.winner());
        assertEquals(0.15, costRegression.avgCostDeltaUsd(), 1e-12);

        EvalComparison.Result costImprovement =
            EvalComparison.compare(baseline, cheaper);
        assertEquals(EvalComparison.Outcome.CANDIDATE, costImprovement.outcome());
        assertEquals("candidate", costImprovement.winner());
        assertEquals(-0.15, costImprovement.avgCostDeltaUsd(), 1e-12);

        EvalComparison.Run faster = EvalComparison.Run.of(
            "faster", cfg, corpus, results(5, 5, 0.5, 50));
        EvalComparison.Result durationWins = EvalComparison.compare(baseline, faster);
        assertEquals(EvalComparison.Outcome.CANDIDATE, durationWins.outcome());
        assertEquals(-50.0, durationWins.avgDurationDeltaMs(), 1e-12);
    }

    @Test
    void fr5_belowMinimumSampleIsInconclusiveAndNeverSelectsWinner() {
        EvalComparison.Config cfg = config("model-a", "provider-a", "v1",
            List.of(), List.of("true"), Map.of());
        List<EvalComparison.CorpusTask> corpus = corpus(3);
        EvalComparison.Run baseline = EvalComparison.Run.of(
            "baseline", cfg, corpus, results(3, 0, 0.2, 100));
        EvalComparison.Run candidate = EvalComparison.Run.of(
            "candidate", cfg, corpus, results(3, 3, 0.2, 100));

        EvalComparison.Result inconclusive = EvalComparison.compare(baseline, candidate);
        assertFalse(inconclusive.sufficientSample());
        assertEquals(3, inconclusive.tasksCompared());
        assertEquals(5, inconclusive.minTasks());
        assertEquals(EvalComparison.Outcome.INCONCLUSIVE, inconclusive.outcome());
        assertNull(inconclusive.winner());
        assertFalse(inconclusive.confidence().sufficientSample());
        assertNull(inconclusive.confidence().passRateLower());
        assertNull(inconclusive.confidence().passRateUpper());
        assertNull(inconclusive.confidence().costDeltaLower());
        assertNull(inconclusive.confidence().costDeltaUpper());

        EvalComparison.Result sufficient = EvalComparison.compare(baseline, candidate, 3);
        assertTrue(sufficient.sufficientSample());
        assertEquals(3, sufficient.minTasks());
        assertEquals(EvalComparison.Outcome.CANDIDATE, sufficient.outcome());
        assertEquals("candidate", sufficient.winner());
        assertNotNull(sufficient.confidence().passRateLower());

        assertEquals(5, EvalComparison.minTasksFromEnv(name -> null));
        assertEquals(5, EvalComparison.minTasksFromEnv(name -> " "));
        assertEquals(10, EvalComparison.minTasksFromEnv(name -> "10"));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.minTasksFromEnv(name -> "0"));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.minTasksFromEnv(name -> "-1"));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.minTasksFromEnv(name -> "abc"));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.compare(baseline, candidate, 0));
    }

    @Test
    void fr5_rejectsMismatchedCorpusAndConfigAndInvalidInputs() {
        EvalComparison.Config cfg = config("model-a", "provider-a", "v1",
            List.of(), List.of("true"), Map.of());
        List<EvalComparison.CorpusTask> corpus = corpus(5);
        List<EvalComparison.TaskResult> tasks = results(5, 5, 0.2, 100);
        EvalComparison.Run baseline = EvalComparison.Run.of("baseline", cfg, corpus, tasks);

        List<EvalComparison.CorpusTask> differentSha = new ArrayList<>(corpus);
        EvalComparison.CorpusTask first = differentSha.get(0);
        differentSha.set(0, new EvalComparison.CorpusTask(
            first.taskId(), first.repo(), "d".repeat(40), first.baseBranch()));
        EvalComparison.Run corpusMismatch = EvalComparison.Run.of(
            "candidate", cfg, differentSha, tasks);
        IllegalArgumentException corpusError = assertThrows(
            IllegalArgumentException.class,
            () -> EvalComparison.compare(baseline, corpusMismatch));
        assertTrue(corpusError.getMessage().contains("same corpus"), corpusError.getMessage());

        IllegalArgumentException configError = assertThrows(
            IllegalArgumentException.class,
            () -> new EvalComparison.Run(
                "candidate", "deadbeef", cfg, corpus, tasks));
        assertTrue(configError.getMessage().contains("configHash does not match"),
            configError.getMessage());

        EvalComparison.Run reorderedBaseline = EvalComparison.Run.of(
            "baseline", cfg, reverse(corpus), reverse(tasks));
        EvalComparison.Result result = EvalComparison.compare(reorderedBaseline, baseline);
        assertEquals(EvalComparison.Outcome.TIE, result.outcome());
        assertNotEquals(EvalComparison.corpusHash(corpus),
            EvalComparison.corpusHash(differentSha));

        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.compare(null, baseline));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.compare(baseline, null));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.corpusHash(List.of()));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.corpusHash(List.of(
                new EvalComparison.CorpusTask("task-1", "https://example.invalid/r.git",
                    "z".repeat(40), "main"))));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalComparison.TaskResult("task-1", true, -1.0, 10));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalComparison.TaskResult("task-1", true, 1.0, -1));
        assertThrows(IllegalArgumentException.class,
            () -> new EvalComparison.TaskResult("bad id", true, 1.0, 1));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.Run.of("baseline", cfg, corpus, results(4, 4, 0.1, 10)));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.Run.of("baseline", cfg, corpus,
                List.of(tasks.get(0), tasks.get(0))));
        List<EvalComparison.CorpusTask> duplicateCorpus = new ArrayList<>(corpus);
        duplicateCorpus.add(corpus.get(0));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.Run.of("baseline", cfg, duplicateCorpus, tasks));
        assertThrows(IllegalArgumentException.class,
            () -> EvalComparison.Run.of(" ", cfg, corpus, tasks));
    }

    @Test
    void fr5_rejectsCostTotalAndVarianceOverflowFailClosed() {
        EvalComparison.Config cfg = config("model-a", "provider-a", "v1",
            List.of(), List.of("true"), Map.of());
        List<EvalComparison.CorpusTask> corpus = corpus(5);
        List<EvalComparison.TaskResult> hugeBaseline = new ArrayList<>();
        List<EvalComparison.TaskResult> normalCandidate = new ArrayList<>();
        for (int i = 1; i <= 5; i++) {
            hugeBaseline.add(new EvalComparison.TaskResult(
                "task-" + i, true, Double.MAX_VALUE, 10));
            normalCandidate.add(new EvalComparison.TaskResult(
                "task-" + i, true, 0.1, 10));
        }
        EvalComparison.Run baseline = EvalComparison.Run.of(
            "baseline", cfg, corpus, hugeBaseline);
        EvalComparison.Run candidate = EvalComparison.Run.of(
            "candidate", cfg, corpus, normalCandidate);
        IllegalArgumentException totalError = assertThrows(
            IllegalArgumentException.class,
            () -> EvalComparison.compare(baseline, candidate));
        assertTrue(totalError.getMessage().contains("cost total overflows"),
            totalError.getMessage());

        List<EvalComparison.CorpusTask> twoTasks = corpus(2);
        EvalComparison.Run splitBaseline = EvalComparison.Run.of(
            "baseline", cfg, twoTasks,
            List.of(
                new EvalComparison.TaskResult("task-1", true, 1e308, 10),
                new EvalComparison.TaskResult("task-2", true, 0.0, 10)
            ));
        EvalComparison.Run splitCandidate = EvalComparison.Run.of(
            "candidate", cfg, twoTasks,
            List.of(
                new EvalComparison.TaskResult("task-1", true, 0.0, 10),
                new EvalComparison.TaskResult("task-2", true, 1e308, 10)
            ));
        IllegalArgumentException varianceError = assertThrows(
            IllegalArgumentException.class,
            () -> EvalComparison.compare(splitBaseline, splitCandidate, 2));
        assertTrue(varianceError.getMessage().contains("variance overflows"),
            varianceError.getMessage());
    }

    private static List<EvalComparison.CorpusTask> corpus(int count) {
        List<EvalComparison.CorpusTask> tasks = new ArrayList<>();
        for (int i = 1; i <= count; i++) {
            tasks.add(new EvalComparison.CorpusTask(
                "task-" + i,
                "https://github.com/example/repo.git",
                String.format("%040x", i),
                "main"
            ));
        }
        return tasks;
    }

    private static List<EvalComparison.TaskResult> results(
        int count,
        int passed,
        double costUsd,
        long durationMs
    ) {
        List<EvalComparison.TaskResult> tasks = new ArrayList<>();
        for (int i = 1; i <= count; i++) {
            tasks.add(new EvalComparison.TaskResult(
                "task-" + i, i <= passed, costUsd, durationMs));
        }
        return tasks;
    }

    private static EvalComparison.Config config(
        String model,
        String provider,
        String promptVersion,
        List<String> permissions,
        List<String> verifyCommands,
        Map<String, String> limits
    ) {
        return new EvalComparison.Config(
            model, provider, promptVersion, permissions, verifyCommands, limits);
    }

    private static <T> List<T> reverse(List<T> values) {
        List<T> copy = new ArrayList<>(values);
        java.util.Collections.reverse(copy);
        return copy;
    }
}
