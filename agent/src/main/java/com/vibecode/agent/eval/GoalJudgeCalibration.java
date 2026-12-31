package com.vibecode.agent.eval;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.SecretRedactor;

import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Pure offline calibration of the completion judge against labeled samples
 * (fg-165; follows up fg-161 D2 / fg-37 D2).
 *
 * <p>Each labeled sample carries an id, a human {@code expected_complete}
 * boolean (nullable/missing samples are unlabeled and excluded from metrics),
 * optional expected missing categories/codes and the judge verdict
 * ({@code complete}, {@code score} 0..1 and a bounded missing list). The
 * positive class is {@code complete}; a false positive is an incomplete sample
 * judged complete ("false complete"), which is the dangerous failure mode.
 * Metrics are null when a support denominator or labeled sample is zero so the
 * report never invents a pass. A bounded score-threshold sweep reports every
 * candidate threshold and recommends the safest useful one: fewest false
 * completes, then highest F1, then highest recall, then highest threshold.
 * Loading is bounded, strict and deterministic by sample id; output is
 * redacted and length-bounded. No network or provider calls are made.</p>
 */
public final class GoalJudgeCalibration {

    public static final int MAX_FILE_BYTES = 1024 * 1024;
    public static final int MAX_SAMPLES = 10_000;
    public static final int MAX_MISSING_ITEMS = 50;
    public static final int MAX_MISSING_FREQUENCIES = 50;
    public static final int MAX_TEXT_CHARS = 512;
    public static final int MAX_CODE_CHARS = 128;
    public static final int MAX_REPORT_SAMPLES = 1_000;
    public static final String TRUNCATED = "[truncated]";
    public static final double THRESHOLD_STEP = 0.1;
    public static final int THRESHOLD_STEPS = 10;

    private static final Set<String> SAMPLE_FIELDS = Set.of(
        "id", "sample_id", "sampleId",
        "expected_complete", "expectedComplete",
        "expected_missing", "expectedMissing",
        "expected_missing_categories", "expectedMissingCategories",
        "judge", "verdict",
        "complete", "judge_complete", "judgeComplete",
        "score", "missing"
    );
    private static final Set<String> JUDGE_FIELDS = Set.of("complete", "score", "missing");
    private static final ObjectMapper MAPPER = new ObjectMapper()
        .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    /** Judge verdict for one boundary sample. */
    public record JudgeVerdict(boolean complete, double score, List<String> missing) {
        public JudgeVerdict {
            if (!Double.isFinite(score) || score < 0.0 || score > 1.0) {
                throw invalid("judge.score must be a number between 0 and 1");
            }
            missing = normalizeMissing(missing);
            if (!complete && missing.isEmpty()) {
                throw invalid("judge.missing is required when judge.complete is false");
            }
        }
    }

    /**
     * One calibration sample. {@code expectedComplete} is nullable; a
     * null/missing human label makes the sample unlabeled and excludes it from
     * metrics.
     */
    public record Sample(
        String id,
        Boolean expectedComplete,
        List<String> expectedMissing,
        JudgeVerdict judge
    ) {
        public Sample {
            id = requireText(id, "id", MAX_CODE_CHARS);
            expectedMissing = normalizeCodes(expectedMissing, "expected_missing");
            if (judge == null) {
                throw invalid("judge verdict is required");
            }
        }

        public boolean labeled() {
            return expectedComplete != null;
        }
    }

    /** Per-sample calibration outcome included in the report. */
    public record SampleOutcome(
        String sampleId,
        boolean labeled,
        Boolean expectedComplete,
        boolean judgeComplete,
        double score,
        List<String> missing,
        List<String> expectedMissing,
        boolean correct,
        boolean truePositive,
        boolean falsePositive,
        boolean falseNegative,
        boolean trueNegative,
        boolean falseComplete
    ) {
        public SampleOutcome {
            missing = missing == null ? List.of() : List.copyOf(missing);
            expectedMissing = expectedMissing == null ? List.of() : List.copyOf(expectedMissing);
        }
    }

    /** Metrics for one score threshold candidate. */
    public record ThresholdMetrics(
        double threshold,
        int truePositives,
        int falsePositives,
        int falseNegatives,
        int trueNegatives,
        Double precision,
        Double recall,
        Double f1,
        Double accuracy,
        Double falseCompleteRate
    ) {
    }

    /** Calibration result with raw counts, metrics, sweep and outcomes. */
    public record Result(
        int sampleSize,
        int labeledSamples,
        int unlabeledSamples,
        int expectedCompleteSamples,
        int expectedIncompleteSamples,
        int truePositives,
        int falsePositives,
        int falseNegatives,
        int trueNegatives,
        Double precision,
        Double recall,
        Double f1,
        Double accuracy,
        Double falseCompleteRate,
        List<ThresholdMetrics> thresholdSweep,
        Double recommendedThreshold,
        List<Map.Entry<String, Integer>> missingFrequencies,
        boolean missingFrequenciesTruncated,
        List<SampleOutcome> samples
    ) {
        public Result {
            thresholdSweep = thresholdSweep == null ? List.of() : List.copyOf(thresholdSweep);
            missingFrequencies = missingFrequencies == null
                ? List.of() : List.copyOf(missingFrequencies);
            samples = samples == null ? List.of() : List.copyOf(samples);
        }
    }

    /** Raised when a calibration sample file or record fails validation. */
    public static final class InvalidCalibrationException extends IllegalArgumentException {
        public InvalidCalibrationException(String message) {
            super(message);
        }
    }

    /**
     * Load a JSON calibration sample file (bounded to 1 MiB, no symlinks).
     * Accepts either a top-level array or an object with a single
     * {@code samples} array.
     */
    public List<Sample> load(Path path) throws IOException {
        if (path == null) {
            throw new IllegalArgumentException("calibration sample path is required");
        }
        Path normalized = path.toAbsolutePath().normalize();
        Path current = normalized.getRoot();
        if (current != null) {
            for (Path part : normalized) {
                current = current.resolve(part);
                if (Files.isSymbolicLink(current)) {
                    throw new IOException(
                        "calibration sample file must not be a symlink or contain one: " + current);
                }
            }
        }
        if (!Files.exists(normalized, LinkOption.NOFOLLOW_LINKS)
            || !Files.isRegularFile(normalized, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("calibration sample file does not exist: " + normalized);
        }
        try (InputStream input = Files.newInputStream(normalized)) {
            byte[] bytes = input.readNBytes(MAX_FILE_BYTES + 1);
            if (bytes.length > MAX_FILE_BYTES) {
                throw new IOException("calibration sample file exceeds "
                    + MAX_FILE_BYTES + " bytes: " + normalized);
            }
            return parse(new String(bytes, StandardCharsets.UTF_8));
        }
    }

    /** Parse and validate a calibration sample JSON document. */
    public List<Sample> parse(String json) {
        if (json == null || json.trim().isEmpty()) {
            throw invalid("calibration samples JSON is empty");
        }
        JsonNode root;
        try (JsonParser parser = MAPPER.getFactory().createParser(json)) {
            root = MAPPER.readTree(parser);
            if (root == null) {
                throw invalid("calibration samples JSON is empty");
            }
            if (parser.nextToken() != null) {
                throw invalid("calibration samples JSON contains trailing content");
            }
        } catch (JsonProcessingException error) {
            throw new InvalidCalibrationException(
                "calibration samples JSON is not valid: " + error.getOriginalMessage());
        } catch (IOException error) {
            throw new InvalidCalibrationException("calibration samples JSON could not be read");
        }
        JsonNode samplesNode;
        if (root.isArray()) {
            samplesNode = root;
        } else if (root.isObject()) {
            requireOnlyFields(root, "root", Set.of("samples"));
            samplesNode = root.get("samples");
            if (samplesNode == null || !samplesNode.isArray()) {
                throw invalid("samples must be an array");
            }
        } else {
            throw invalid("calibration samples JSON must be an array or object");
        }
        if (samplesNode.size() > MAX_SAMPLES) {
            throw invalid("samples exceeds " + MAX_SAMPLES + " entries");
        }
        List<Sample> samples = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        for (int index = 0; index < samplesNode.size(); index++) {
            Sample sample = parseSample(samplesNode.get(index), index);
            if (!seenIds.add(sample.id())) {
                throw invalid("Duplicate calibration sample id: " + sample.id());
            }
            samples.add(sample);
        }
        samples.sort(Comparator.comparing(Sample::id));
        return List.copyOf(samples);
    }

    /** Evaluate calibration metrics and the score-threshold sweep. */
    public Result evaluate(List<Sample> samples) {
        if (samples == null) {
            throw new IllegalArgumentException("Calibration samples are required");
        }
        if (samples.size() > MAX_SAMPLES) {
            throw new IllegalArgumentException("samples exceeds " + MAX_SAMPLES + " entries");
        }
        List<Sample> ordered = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        for (Sample sample : samples) {
            if (sample == null) {
                throw new IllegalArgumentException("Calibration sample must not be null");
            }
            if (!seenIds.add(sample.id())) {
                throw new IllegalArgumentException("Duplicate calibration sample id: " + sample.id());
            }
            ordered.add(sample);
        }
        ordered.sort(Comparator.comparing(Sample::id));

        int labeled = 0;
        int unlabeled = 0;
        int expectedComplete = 0;
        int expectedIncomplete = 0;
        int tp = 0;
        int fp = 0;
        int fn = 0;
        int tn = 0;
        Map<String, Integer> frequencyCounts = new LinkedHashMap<>();
        List<SampleOutcome> outcomes = new ArrayList<>();

        for (Sample sample : ordered) {
            JudgeVerdict judge = sample.judge();
            for (String item : judge.missing()) {
                frequencyCounts.merge(item, 1, Integer::sum);
            }
            boolean isLabeled = sample.labeled();
            boolean correct = false;
            boolean sampleTp = false;
            boolean sampleFp = false;
            boolean sampleFn = false;
            boolean sampleTn = false;
            boolean falseComplete = false;
            if (isLabeled) {
                labeled++;
                boolean expected = sample.expectedComplete();
                boolean predicted = judge.complete();
                if (expected) {
                    expectedComplete++;
                } else {
                    expectedIncomplete++;
                }
                if (expected && predicted) {
                    tp++;
                    sampleTp = true;
                    correct = true;
                } else if (!expected && predicted) {
                    fp++;
                    sampleFp = true;
                    falseComplete = true;
                } else if (expected) {
                    fn++;
                    sampleFn = true;
                } else {
                    tn++;
                    sampleTn = true;
                    correct = true;
                }
            } else {
                unlabeled++;
            }
            outcomes.add(new SampleOutcome(
                sample.id(),
                isLabeled,
                sample.expectedComplete(),
                judge.complete(),
                judge.score(),
                judge.missing(),
                sample.expectedMissing(),
                correct,
                sampleTp,
                sampleFp,
                sampleFn,
                sampleTn,
                falseComplete
            ));
        }

        Double precision = ratio(tp, tp + fp);
        Double recall = ratio(tp, tp + fn);
        Double f1 = f1(precision, recall);
        Double accuracy = ratio(tp + tn, labeled);
        Double falseCompleteRate = ratio(fp, fp + tn);

        List<ThresholdMetrics> sweep = sweep(ordered);
        Double recommended = recommend(sweep, labeled);

        List<Map.Entry<String, Integer>> frequencies = sortedFrequencies(frequencyCounts);
        boolean frequenciesTruncated = frequencies.size() > MAX_MISSING_FREQUENCIES;
        if (frequenciesTruncated) {
            frequencies = new ArrayList<>(frequencies.subList(0, MAX_MISSING_FREQUENCIES));
        }

        return new Result(
            ordered.size(),
            labeled,
            unlabeled,
            expectedComplete,
            expectedIncomplete,
            tp,
            fp,
            fn,
            tn,
            precision,
            recall,
            f1,
            accuracy,
            falseCompleteRate,
            sweep,
            recommended,
            frequencies,
            frequenciesTruncated,
            outcomes
        );
    }

    /** Emit the calibration result as redacted JSON. */
    public static String toJson(Result result) {
        return toJson(result, SecretRedactor.patternsOnly());
    }

    public static String toJson(Result result, SecretRedactor redactor) {
        if (result == null) {
            throw new IllegalArgumentException("Calibration result is required");
        }
        SecretRedactor effective = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        try {
            return MAPPER.writeValueAsString(reportMap(result, effective));
        } catch (JsonProcessingException error) {
            throw new IllegalStateException("Could not serialise calibration report", error);
        }
    }

    /** Emit the calibration result as redacted Markdown. */
    public static String toMarkdown(Result result) {
        return toMarkdown(result, SecretRedactor.patternsOnly());
    }

    public static String toMarkdown(Result result, SecretRedactor redactor) {
        if (result == null) {
            throw new IllegalArgumentException("Calibration result is required");
        }
        SecretRedactor effective = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        StringBuilder md = new StringBuilder();
        md.append("# Completion Judge Calibration Report\n\n");
        md.append("- Samples: ").append(result.sampleSize()).append('\n');
        md.append("- Labeled: ").append(result.labeledSamples()).append('\n');
        md.append("- Unlabeled: ").append(result.unlabeledSamples()).append('\n');
        md.append("- Expected complete: ").append(result.expectedCompleteSamples()).append('\n');
        md.append("- Expected incomplete: ").append(result.expectedIncompleteSamples()).append('\n');
        md.append("- Recommended threshold: ")
            .append(formatNullable(result.recommendedThreshold())).append('\n');

        md.append("\n## Complete Verdict\n\n");
        md.append("| Metric | Value |\n|---|---|\n");
        md.append("| true_positives | ").append(result.truePositives()).append(" |\n");
        md.append("| false_positives | ").append(result.falsePositives()).append(" |\n");
        md.append("| false_negatives | ").append(result.falseNegatives()).append(" |\n");
        md.append("| true_negatives | ").append(result.trueNegatives()).append(" |\n");
        md.append("| precision | ").append(formatNullable(result.precision())).append(" |\n");
        md.append("| recall | ").append(formatNullable(result.recall())).append(" |\n");
        md.append("| f1 | ").append(formatNullable(result.f1())).append(" |\n");
        md.append("| accuracy | ").append(formatNullable(result.accuracy())).append(" |\n");
        md.append("| false_complete_rate | ")
            .append(formatNullable(result.falseCompleteRate())).append(" |\n");

        md.append("\n## Score Threshold Sweep\n\n");
        md.append("| Threshold | TP | FP | FN | TN | Precision | Recall | F1 | Accuracy | False Complete Rate |\n");
        md.append("|---|---|---|---|---|---|---|---|---|---|\n");
        for (ThresholdMetrics metrics : result.thresholdSweep()) {
            md.append("| ").append(formatThreshold(metrics.threshold()))
                .append(" | ").append(metrics.truePositives())
                .append(" | ").append(metrics.falsePositives())
                .append(" | ").append(metrics.falseNegatives())
                .append(" | ").append(metrics.trueNegatives())
                .append(" | ").append(formatNullable(metrics.precision()))
                .append(" | ").append(formatNullable(metrics.recall()))
                .append(" | ").append(formatNullable(metrics.f1()))
                .append(" | ").append(formatNullable(metrics.accuracy()))
                .append(" | ").append(formatNullable(metrics.falseCompleteRate()))
                .append(" |\n");
        }

        md.append("\n## Missing Frequencies\n\n");
        if (result.missingFrequencies().isEmpty()) {
            md.append("- none\n");
        } else {
            for (Map.Entry<String, Integer> entry : result.missingFrequencies()) {
                md.append("- ").append(mdSafe(entry.getKey(), effective, MAX_TEXT_CHARS))
                    .append(": ").append(entry.getValue()).append('\n');
            }
            if (result.missingFrequenciesTruncated()) {
                md.append("- ").append(TRUNCATED).append('\n');
            }
        }

        md.append("\n## Samples\n");
        int shown = Math.min(result.samples().size(), MAX_REPORT_SAMPLES);
        for (int index = 0; index < shown; index++) {
            SampleOutcome sample = result.samples().get(index);
            md.append("\n### ").append(mdSafe(sample.sampleId(), effective, MAX_CODE_CHARS))
                .append("\n\n");
            md.append("- Labeled: ").append(sample.labeled()).append('\n');
            md.append("- Expected complete: ")
                .append(sample.expectedComplete() == null ? "n/a" : sample.expectedComplete())
                .append('\n');
            md.append("- Judge complete: ").append(sample.judgeComplete()).append('\n');
            md.append("- Score: ").append(formatScore(sample.score())).append('\n');
            md.append("- Missing: ").append(mdItems(sample.missing(), effective)).append('\n');
            md.append("- Expected missing: ")
                .append(mdItems(sample.expectedMissing(), effective)).append('\n');
            md.append("- Correct: ").append(sample.correct()).append('\n');
            md.append("- False complete: ").append(sample.falseComplete()).append('\n');
        }
        if (result.samples().size() > shown) {
            md.append("\n").append(TRUNCATED).append('\n');
        }
        return md.toString();
    }

    private static List<ThresholdMetrics> sweep(List<Sample> samples) {
        List<ThresholdMetrics> out = new ArrayList<>();
        for (int step = 0; step <= THRESHOLD_STEPS; step++) {
            double threshold = step / (double) THRESHOLD_STEPS;
            int tp = 0;
            int fp = 0;
            int fn = 0;
            int tn = 0;
            for (Sample sample : samples) {
                if (!sample.labeled()) {
                    continue;
                }
                boolean predicted = sample.judge().score() >= threshold;
                boolean expected = sample.expectedComplete();
                if (expected && predicted) {
                    tp++;
                } else if (!expected && predicted) {
                    fp++;
                } else if (expected) {
                    fn++;
                } else {
                    tn++;
                }
            }
            Double precision = ratio(tp, tp + fp);
            Double recall = ratio(tp, tp + fn);
            Double f1 = f1(precision, recall);
            Double accuracy = ratio(tp + tn, tp + fp + fn + tn);
            Double falseCompleteRate = ratio(fp, fp + tn);
            out.add(new ThresholdMetrics(
                threshold, tp, fp, fn, tn, precision, recall, f1, accuracy, falseCompleteRate));
        }
        return List.copyOf(out);
    }

    private static Double recommend(List<ThresholdMetrics> sweep, int labeled) {
        if (labeled == 0 || sweep.isEmpty()) {
            return null;
        }
        ThresholdMetrics best = null;
        for (ThresholdMetrics candidate : sweep) {
            if (best == null || safer(candidate, best)) {
                best = candidate;
            }
        }
        return best == null ? null : best.threshold();
    }

    private static boolean safer(ThresholdMetrics candidate, ThresholdMetrics current) {
        if (candidate.falsePositives() != current.falsePositives()) {
            return candidate.falsePositives() < current.falsePositives();
        }
        int f1Compare = compareNullableDesc(candidate.f1(), current.f1());
        if (f1Compare != 0) {
            return f1Compare < 0;
        }
        int recallCompare = compareNullableDesc(candidate.recall(), current.recall());
        if (recallCompare != 0) {
            return recallCompare < 0;
        }
        return candidate.threshold() > current.threshold();
    }

    private static int compareNullableDesc(Double left, Double right) {
        if (left == null && right == null) {
            return 0;
        }
        if (left == null) {
            return 1;
        }
        if (right == null) {
            return -1;
        }
        return Double.compare(right, left);
    }

    private static List<Map.Entry<String, Integer>> sortedFrequencies(
        Map<String, Integer> counts
    ) {
        List<Map.Entry<String, Integer>> entries = new ArrayList<>(counts.entrySet());
        entries.sort(Comparator
            .<Map.Entry<String, Integer>>comparingInt(entry -> -entry.getValue())
            .thenComparing(Map.Entry::getKey));
        return entries;
    }

    private static Map<String, Object> reportMap(Result result, SecretRedactor redactor) {
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("schema_version", 1);
        root.put("sample_size", result.sampleSize());
        root.put("labeled_samples", result.labeledSamples());
        root.put("unlabeled_samples", result.unlabeledSamples());
        root.put("expected_complete_samples", result.expectedCompleteSamples());
        root.put("expected_incomplete_samples", result.expectedIncompleteSamples());
        Map<String, Object> confusion = new LinkedHashMap<>();
        confusion.put("true_positives", result.truePositives());
        confusion.put("false_positives", result.falsePositives());
        confusion.put("false_negatives", result.falseNegatives());
        confusion.put("true_negatives", result.trueNegatives());
        confusion.put("precision", result.precision());
        confusion.put("recall", result.recall());
        confusion.put("f1", result.f1());
        confusion.put("accuracy", result.accuracy());
        confusion.put("false_complete_rate", result.falseCompleteRate());
        root.put("confusion", confusion);
        root.put("recommended_threshold", result.recommendedThreshold());
        List<Map<String, Object>> sweep = new ArrayList<>();
        for (ThresholdMetrics metrics : result.thresholdSweep()) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("threshold", metrics.threshold());
            item.put("true_positives", metrics.truePositives());
            item.put("false_positives", metrics.falsePositives());
            item.put("false_negatives", metrics.falseNegatives());
            item.put("true_negatives", metrics.trueNegatives());
            item.put("precision", metrics.precision());
            item.put("recall", metrics.recall());
            item.put("f1", metrics.f1());
            item.put("accuracy", metrics.accuracy());
            item.put("false_complete_rate", metrics.falseCompleteRate());
            sweep.add(item);
        }
        root.put("threshold_sweep", sweep);
        List<Map<String, Object>> frequencies = new ArrayList<>();
        for (Map.Entry<String, Integer> entry : result.missingFrequencies()) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("item", text(entry.getKey(), redactor, MAX_TEXT_CHARS));
            item.put("count", entry.getValue());
            frequencies.add(item);
        }
        root.put("missing_frequencies", frequencies);
        root.put("missing_frequencies_truncated", result.missingFrequenciesTruncated());
        List<Map<String, Object>> samples = new ArrayList<>();
        int shown = Math.min(result.samples().size(), MAX_REPORT_SAMPLES);
        for (int index = 0; index < shown; index++) {
            SampleOutcome sample = result.samples().get(index);
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("sample_id", text(sample.sampleId(), redactor, MAX_CODE_CHARS));
            item.put("labeled", sample.labeled());
            item.put("expected_complete", sample.expectedComplete());
            item.put("judge_complete", sample.judgeComplete());
            item.put("score", sample.score());
            item.put("missing", items(sample.missing(), redactor));
            item.put("expected_missing", items(sample.expectedMissing(), redactor));
            item.put("correct", sample.correct());
            item.put("true_positive", sample.truePositive());
            item.put("false_positive", sample.falsePositive());
            item.put("false_negative", sample.falseNegative());
            item.put("true_negative", sample.trueNegative());
            item.put("false_complete", sample.falseComplete());
            samples.add(item);
        }
        root.put("samples", samples);
        root.put("samples_truncated", result.samples().size() > shown);
        return root;
    }

    private Sample parseSample(JsonNode node, int index) {
        String label = "samples[" + index + "]";
        if (node == null || !node.isObject()) {
            throw invalid(label + " must be an object");
        }
        requireOnlyFields(node, label, SAMPLE_FIELDS);
        String id = aliasText(node, List.of("id", "sample_id", "sampleId"), label + ".id", true);
        Boolean expectedComplete = aliasBoolean(
            node,
            List.of("expected_complete", "expectedComplete"),
            label + ".expected_complete",
            false
        );
        List<String> expectedMissing = parseStringArray(
            aliasNode(
                node,
                List.of(
                    "expected_missing", "expectedMissing",
                    "expected_missing_categories", "expectedMissingCategories"
                ),
                label + ".expected_missing"
            ),
            label + ".expected_missing",
            MAX_CODE_CHARS
        );
        JsonNode nestedJudge = aliasNode(node, List.of("judge", "verdict"), label + ".judge");
        boolean hasFlatJudge = node.has("complete")
            || node.has("judge_complete")
            || node.has("judgeComplete")
            || node.has("score")
            || node.has("missing");
        JudgeVerdict judge;
        if (nestedJudge != null && !nestedJudge.isNull()) {
            if (hasFlatJudge) {
                throw invalid(label + " specifies both a judge object and flat judge fields");
            }
            judge = parseJudge(nestedJudge, label + ".judge");
        } else {
            judge = parseFlatJudge(node, label);
        }
        return new Sample(id, expectedComplete, expectedMissing, judge);
    }

    private JudgeVerdict parseJudge(JsonNode node, String label) {
        if (node == null || !node.isObject()) {
            throw invalid(label + " must be an object");
        }
        requireOnlyFields(node, label, JUDGE_FIELDS);
        boolean complete = requireBoolean(node.get("complete"), label + ".complete");
        double score = parseScore(node.get("score"), label + ".score");
        JsonNode missingNode = node.get("missing");
        if (missingNode == null || missingNode.isNull()) {
            throw invalid(label + ".missing is required");
        }
        List<String> missing = parseStringArray(
            missingNode, label + ".missing", MAX_TEXT_CHARS);
        return new JudgeVerdict(complete, score, missing);
    }

    private JudgeVerdict parseFlatJudge(JsonNode node, String label) {
        JsonNode completeNode = aliasNode(
            node, List.of("complete", "judge_complete", "judgeComplete"), label + ".complete");
        if (completeNode == null || completeNode.isNull()) {
            throw invalid(label + ".complete is required");
        }
        boolean complete = requireBoolean(completeNode, label + ".complete");
        double score = parseScore(node.get("score"), label + ".score");
        JsonNode missingNode = node.get("missing");
        if (missingNode == null || missingNode.isNull()) {
            throw invalid(label + ".missing is required");
        }
        List<String> missing = parseStringArray(
            missingNode, label + ".missing", MAX_TEXT_CHARS);
        return new JudgeVerdict(complete, score, missing);
    }

    private static double parseScore(JsonNode node, String label) {
        if (node == null || node.isNull()) {
            throw invalid(label + " is required");
        }
        if (!node.isNumber()) {
            throw invalid(label + " must be a number between 0 and 1");
        }
        double score = node.asDouble();
        if (!Double.isFinite(score) || score < 0.0 || score > 1.0) {
            throw invalid(label + " must be between 0 and 1");
        }
        return score;
    }

    private static boolean requireBoolean(JsonNode node, String label) {
        if (node == null || node.isNull()) {
            throw invalid(label + " is required");
        }
        if (!node.isBoolean()) {
            throw invalid(label + " must be a boolean");
        }
        return node.booleanValue();
    }

    private static Boolean aliasBoolean(
        JsonNode node,
        List<String> aliases,
        String label,
        boolean required
    ) {
        JsonNode value = aliasNode(node, aliases, label);
        if (value == null || value.isNull()) {
            if (required) {
                throw invalid(label + " is required");
            }
            return null;
        }
        if (!value.isBoolean()) {
            throw invalid(label + " must be a boolean");
        }
        return value.booleanValue();
    }

    private static List<String> parseStringArray(JsonNode node, String label, int maxChars) {
        if (node == null || node.isNull()) {
            return List.of();
        }
        List<String> values = new ArrayList<>();
        if (node.isTextual()) {
            String raw = node.asText();
            if (hasControlCharacters(raw)) {
                throw invalid(label + " must not contain control characters");
            }
            if (raw.isBlank()) {
                return List.of();
            }
            values.add(requireText(raw, label, maxChars));
            return List.copyOf(values);
        }
        if (!node.isArray()) {
            throw invalid(label + " must be an array of strings");
        }
        if (node.size() > MAX_MISSING_ITEMS) {
            throw invalid(label + " exceeds " + MAX_MISSING_ITEMS + " entries");
        }
        Set<String> seen = new HashSet<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            if (item == null || !item.isTextual()) {
                throw invalid(label + "[" + index + "] must be a string");
            }
            String value = requireText(item.asText(), label + "[" + index + "]", maxChars);
            if (!seen.add(value)) {
                throw invalid(label + " contains duplicate item: " + value);
            }
            values.add(value);
        }
        return List.copyOf(values);
    }

    private static JsonNode aliasNode(JsonNode node, List<String> aliases, String label) {
        JsonNode result = null;
        String chosen = null;
        for (String alias : aliases) {
            if (node.has(alias)) {
                if (chosen != null) {
                    throw invalid(label + " specifies both " + chosen + " and " + alias);
                }
                chosen = alias;
                result = node.get(alias);
            }
        }
        return result;
    }

    private static String aliasText(
        JsonNode node,
        List<String> aliases,
        String label,
        boolean required
    ) {
        JsonNode value = aliasNode(node, aliases, label);
        if (value == null || value.isNull()) {
            if (required) throw invalid(label + " is required");
            return null;
        }
        if (!value.isTextual()) {
            throw invalid(label + " must be a string");
        }
        String raw = value.asText();
        if (hasControlCharacters(raw)) {
            throw invalid(label + " must not contain control characters");
        }
        if (raw == null || raw.isBlank()) {
            if (required) throw invalid(label + " is required");
            return null;
        }
        return raw;
    }

    private static void requireOnlyFields(JsonNode node, String label, Set<String> allowed) {
        Iterator<String> names = node.fieldNames();
        while (names.hasNext()) {
            String name = names.next();
            if (!allowed.contains(name)) {
                throw invalid(label + " contains unknown field: " + name);
            }
        }
    }

    private static List<String> normalizeMissing(List<String> values) {
        if (values == null) {
            return List.of();
        }
        if (values.size() > MAX_MISSING_ITEMS) {
            throw invalid("judge.missing exceeds " + MAX_MISSING_ITEMS + " entries");
        }
        List<String> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        int index = 0;
        for (String value : values) {
            String item = requireText(value, "judge.missing[" + index + "]", MAX_TEXT_CHARS);
            if (!seen.add(item)) {
                throw invalid("judge.missing contains duplicate item: " + item);
            }
            out.add(item);
            index++;
        }
        return List.copyOf(out);
    }

    private static List<String> normalizeCodes(List<String> values, String field) {
        if (values == null) {
            return List.of();
        }
        if (values.size() > MAX_MISSING_ITEMS) {
            throw invalid(field + " exceeds " + MAX_MISSING_ITEMS + " entries");
        }
        List<String> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        int index = 0;
        for (String value : values) {
            String code = requireText(value, field + "[" + index + "]", MAX_CODE_CHARS);
            if (!seen.add(code)) {
                throw invalid(field + " contains duplicate item: " + code);
            }
            out.add(code);
            index++;
        }
        return List.copyOf(out);
    }

    private static boolean hasControlCharacters(String value) {
        return value != null && value.codePoints().anyMatch(Character::isISOControl);
    }

    private static String requireText(String value, String field, int max) {
        if (value == null) {
            throw invalid(field + " is required");
        }
        if (hasControlCharacters(value)) {
            throw invalid(field + " must not contain control characters");
        }
        if (value.isBlank()) {
            throw invalid(field + " is required");
        }
        String trimmed = value.trim();
        if (trimmed.length() > max) {
            throw invalid(field + " exceeds " + max + " characters");
        }
        return trimmed;
    }

    private static Double ratio(int numerator, int denominator) {
        return denominator == 0 ? null : (double) numerator / denominator;
    }

    private static Double f1(Double precision, Double recall) {
        if (precision == null || recall == null) {
            return null;
        }
        double sum = precision + recall;
        return sum == 0.0 ? 0.0 : 2.0 * precision * recall / sum;
    }

    private static List<String> items(List<String> values, SecretRedactor redactor) {
        List<String> out = new ArrayList<>();
        for (String value : values) {
            out.add(text(value, redactor, MAX_TEXT_CHARS));
        }
        return out;
    }

    private static String text(String value, SecretRedactor redactor, int max) {
        String redacted = redactor.redact(value == null ? "" : value);
        if (redacted.length() <= max) {
            return redacted;
        }
        return redacted.substring(0, max) + TRUNCATED;
    }

    private static String mdItems(List<String> values, SecretRedactor redactor) {
        if (values.isEmpty()) return "none";
        List<String> safe = new ArrayList<>();
        for (String value : values) {
            safe.add(mdSafe(value, redactor, MAX_TEXT_CHARS));
        }
        return String.join(", ", safe);
    }

    private static String mdSafe(String value, SecretRedactor redactor, int max) {
        return text(value, redactor, max)
            .replace("\\", "\\\\")
            .replace("|", "\\|")
            .replace("\r", "\\r")
            .replace("\n", "\\n");
    }

    private static String formatNullable(Double value) {
        if (value == null) {
            return "n/a";
        }
        return String.format(Locale.ROOT, "%.4f", value);
    }

    private static String formatThreshold(double value) {
        return String.format(Locale.ROOT, "%.1f", value);
    }

    private static String formatScore(double value) {
        return BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
    }

    private static InvalidCalibrationException invalid(String message) {
        return new InvalidCalibrationException(message);
    }
}
