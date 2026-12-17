package com.vibecode.agent.eval;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.SecretRedactor;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Pure reviewer calibration against human labels (fg-37, FR6/A5).
 *
 * <p>Each labeled sample records a reviewer verdict/findings, a human verdict
 * and the human's blocking finding ids. Verdict-level precision/recall/F1 and
 * TP/FP/FN/TN treat {@code request_changes} as the positive (blocking) class;
 * finding-level precision/recall/F1 compare predicted blocking finding ids with
 * the human blocking ids. Samples with no human verdict are counted as
 * unlabeled and excluded from the confusion counts; metrics are null when a
 * support denominator or labeled sample is zero so the report never invents a
 * pass. The loader is bounded, strict and deterministic by sample id.</p>
 */
public final class ReviewerCalibration {

    public static final int MAX_FILE_BYTES = 1024 * 1024;
    public static final int MAX_SAMPLES = 10_000;
    public static final int MAX_FINDINGS = 200;
    public static final int MAX_IDS = 200;
    public static final int MAX_TEXT_CHARS = 512;
    public static final int MAX_REPORT_SAMPLES = 1_000;
    public static final String TRUNCATED = "[truncated]";

    public static final Set<String> VERDICTS = Set.of("approve", "request_changes", "comment");
    public static final Set<String> SEVERITIES = Set.of("blocking", "critical", "warning", "info");

    private static final Set<String> SAMPLE_FIELDS = Set.of(
        "id", "sample_id", "sampleId",
        "reviewer_verdict", "reviewerVerdict",
        "reviewer_findings", "reviewerFindings",
        "human_verdict", "humanVerdict",
        "human_blocking_finding_ids", "humanBlockingFindingIds"
    );
    private static final Set<String> FINDING_FIELDS = Set.of(
        "id", "finding_id", "findingId",
        "severity", "blocking", "message", "file", "line"
    );
    private static final ObjectMapper MAPPER = new ObjectMapper()
        .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    /** One recorded reviewer finding. */
    public record Finding(String id, String severity, boolean blocking) {
        public Finding {
            id = requireText(id, "finding.id", 128);
            severity = normalizeSeverity(severity == null || severity.isBlank() ? "info" : severity);
            if (!SEVERITIES.contains(severity)) {
                throw invalid("finding.severity must be one of: " + String.join(", ", SEVERITIES));
            }
        }
    }

    /**
     * One calibration sample. {@code humanVerdict} is nullable; a blank/missing
     * human label makes the sample unlabeled and excludes it from metrics.
     */
    public record Sample(
        String id,
        String reviewerVerdict,
        List<Finding> reviewerFindings,
        String humanVerdict,
        List<String> humanBlockingFindingIds
    ) {
        public Sample {
            id = requireText(id, "id", 128);
            reviewerVerdict = normalizeVerdict(reviewerVerdict, "reviewer_verdict");
            if (reviewerFindings == null) {
                reviewerFindings = List.of();
            }
            if (reviewerFindings.size() > MAX_FINDINGS) {
                throw invalid("reviewer_findings exceeds " + MAX_FINDINGS + " entries");
            }
            List<Finding> findings = new ArrayList<>();
            Set<String> findingIds = new HashSet<>();
            for (Finding finding : reviewerFindings) {
                if (finding == null) {
                    throw invalid("reviewer_findings must not contain null entries");
                }
                if (!findingIds.add(finding.id())) {
                    throw invalid("reviewer_findings contains duplicate id: " + finding.id());
                }
                findings.add(finding);
            }
            reviewerFindings = List.copyOf(findings);
            humanVerdict = humanVerdict == null || humanVerdict.isBlank()
                ? null : normalizeVerdict(humanVerdict, "human_verdict");
            humanBlockingFindingIds = normalizeIds(
                humanBlockingFindingIds, "human_blocking_finding_ids");
        }

        public boolean labeled() {
            return humanVerdict != null;
        }
    }

    /** Per-sample calibration outcome included in the report. */
    public record SampleOutcome(
        String sampleId,
        boolean labeled,
        String reviewerVerdict,
        String humanVerdict,
        boolean verdictMatch,
        boolean verdictTruePositive,
        boolean verdictFalsePositive,
        boolean verdictFalseNegative,
        boolean verdictTrueNegative,
        List<String> reviewerBlockingFindingIds,
        List<String> humanBlockingFindingIds,
        int findingTruePositives,
        int findingFalsePositives,
        int findingFalseNegatives
    ) {
        public SampleOutcome {
            reviewerBlockingFindingIds = reviewerBlockingFindingIds == null
                ? List.of() : List.copyOf(reviewerBlockingFindingIds);
            humanBlockingFindingIds = humanBlockingFindingIds == null
                ? List.of() : List.copyOf(humanBlockingFindingIds);
        }
    }

    /** Calibration result with raw counts, metrics and per-sample outcomes. */
    public record Result(
        int sampleSize,
        int labeledSamples,
        int unlabeledSamples,
        int truePositives,
        int falsePositives,
        int falseNegatives,
        int trueNegatives,
        Double precision,
        Double recall,
        Double f1,
        Double accuracy,
        int findingTruePositives,
        int findingFalsePositives,
        int findingFalseNegatives,
        Double findingPrecision,
        Double findingRecall,
        Double findingF1,
        List<SampleOutcome> samples
    ) {
        public Result {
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
     * Load a JSON calibration sample file (bounded to 1 MiB). Accepts either a
     * top-level array or an object with a single {@code samples} array.
     */
    public List<Sample> load(Path path) throws IOException {
        if (path == null) {
            throw new IllegalArgumentException("calibration sample path is required");
        }
        Path normalized = path.toAbsolutePath().normalize();
        if (Files.isSymbolicLink(normalized)) {
            throw new IOException("calibration sample file must not be a symlink: " + normalized);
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

    /** Evaluate calibration metrics over the supplied samples. */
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
        int tp = 0;
        int fp = 0;
        int fn = 0;
        int tn = 0;
        int findingTp = 0;
        int findingFp = 0;
        int findingFn = 0;
        List<SampleOutcome> outcomes = new ArrayList<>();

        for (Sample sample : ordered) {
            boolean isLabeled = sample.labeled();
            List<String> reviewerBlockingIds = new ArrayList<>();
            for (Finding finding : sample.reviewerFindings()) {
                if (finding.blocking()) {
                    reviewerBlockingIds.add(finding.id());
                }
            }
            List<String> humanIds = sample.humanBlockingFindingIds();
            boolean verdictTp = false;
            boolean verdictFp = false;
            boolean verdictFn = false;
            boolean verdictTn = false;
            boolean verdictMatch = false;
            int sampleFindingTp = 0;
            int sampleFindingFp = 0;
            int sampleFindingFn = 0;

            if (isLabeled) {
                labeled++;
                boolean reviewerPositive = "request_changes".equals(sample.reviewerVerdict());
                boolean humanPositive = "request_changes".equals(sample.humanVerdict());
                verdictMatch = sample.reviewerVerdict().equals(sample.humanVerdict());
                if (reviewerPositive && humanPositive) {
                    tp++;
                    verdictTp = true;
                } else if (reviewerPositive) {
                    fp++;
                    verdictFp = true;
                } else if (humanPositive) {
                    fn++;
                    verdictFn = true;
                } else {
                    tn++;
                    verdictTn = true;
                }

                Set<String> reviewerSet = new LinkedHashSet<>(reviewerBlockingIds);
                Set<String> humanSet = new LinkedHashSet<>(humanIds);
                for (String id : reviewerSet) {
                    if (humanSet.contains(id)) {
                        sampleFindingTp++;
                    } else {
                        sampleFindingFp++;
                    }
                }
                for (String id : humanSet) {
                    if (!reviewerSet.contains(id)) {
                        sampleFindingFn++;
                    }
                }
                findingTp += sampleFindingTp;
                findingFp += sampleFindingFp;
                findingFn += sampleFindingFn;
            } else {
                unlabeled++;
            }

            outcomes.add(new SampleOutcome(
                sample.id(),
                isLabeled,
                sample.reviewerVerdict(),
                sample.humanVerdict(),
                verdictMatch,
                verdictTp,
                verdictFp,
                verdictFn,
                verdictTn,
                reviewerBlockingIds,
                humanIds,
                sampleFindingTp,
                sampleFindingFp,
                sampleFindingFn
            ));
        }

        Double precision = ratio(tp, tp + fp);
        Double recall = ratio(tp, tp + fn);
        Double f1 = f1(precision, recall);
        Double accuracy = ratio(tp + tn, labeled);
        Double findingPrecision = ratio(findingTp, findingTp + findingFp);
        Double findingRecall = ratio(findingTp, findingTp + findingFn);
        Double findingF1 = f1(findingPrecision, findingRecall);

        return new Result(
            ordered.size(),
            labeled,
            unlabeled,
            tp,
            fp,
            fn,
            tn,
            precision,
            recall,
            f1,
            accuracy,
            findingTp,
            findingFp,
            findingFn,
            findingPrecision,
            findingRecall,
            findingF1,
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
        md.append("# Reviewer Calibration Report\n\n");
        md.append("- Samples: ").append(result.sampleSize()).append('\n');
        md.append("- Labeled: ").append(result.labeledSamples()).append('\n');
        md.append("- Unlabeled: ").append(result.unlabeledSamples()).append('\n');

        md.append("\n## Verdict\n\n");
        md.append("| Metric | Value |\n|---|---|\n");
        md.append("| true_positives | ").append(result.truePositives()).append(" |\n");
        md.append("| false_positives | ").append(result.falsePositives()).append(" |\n");
        md.append("| false_negatives | ").append(result.falseNegatives()).append(" |\n");
        md.append("| true_negatives | ").append(result.trueNegatives()).append(" |\n");
        md.append("| precision | ").append(result.precision()).append(" |\n");
        md.append("| recall | ").append(result.recall()).append(" |\n");
        md.append("| f1 | ").append(result.f1()).append(" |\n");
        md.append("| accuracy | ").append(result.accuracy()).append(" |\n");

        md.append("\n## Findings\n\n");
        md.append("| Metric | Value |\n|---|---|\n");
        md.append("| true_positives | ").append(result.findingTruePositives()).append(" |\n");
        md.append("| false_positives | ").append(result.findingFalsePositives()).append(" |\n");
        md.append("| false_negatives | ").append(result.findingFalseNegatives()).append(" |\n");
        md.append("| precision | ").append(result.findingPrecision()).append(" |\n");
        md.append("| recall | ").append(result.findingRecall()).append(" |\n");
        md.append("| f1 | ").append(result.findingF1()).append(" |\n");

        md.append("\n## Samples\n");
        int shown = Math.min(result.samples().size(), MAX_REPORT_SAMPLES);
        for (int index = 0; index < shown; index++) {
            SampleOutcome sample = result.samples().get(index);
            md.append("\n### ").append(mdSafe(sample.sampleId(), effective, 128)).append("\n\n");
            md.append("- Labeled: ").append(sample.labeled()).append('\n');
            md.append("- Reviewer verdict: ")
                .append(mdSafe(sample.reviewerVerdict(), effective, 64)).append('\n');
            md.append("- Human verdict: ")
                .append(mdSafe(sample.humanVerdict() == null ? "n/a" : sample.humanVerdict(),
                    effective, 64)).append('\n');
            md.append("- Verdict match: ").append(sample.verdictMatch()).append('\n');
            md.append("- Reviewer blocking finding ids: ")
                .append(mdIds(sample.reviewerBlockingFindingIds(), effective)).append('\n');
            md.append("- Human blocking finding ids: ")
                .append(mdIds(sample.humanBlockingFindingIds(), effective)).append('\n');
            md.append("- Finding TP/FP/FN: ")
                .append(sample.findingTruePositives()).append('/')
                .append(sample.findingFalsePositives()).append('/')
                .append(sample.findingFalseNegatives()).append('\n');
        }
        if (result.samples().size() > shown) {
            md.append("\n").append(TRUNCATED).append('\n');
        }
        return md.toString();
    }

    private static Map<String, Object> reportMap(Result result, SecretRedactor redactor) {
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("schema_version", 1);
        root.put("sample_size", result.sampleSize());
        root.put("labeled_samples", result.labeledSamples());
        root.put("unlabeled_samples", result.unlabeledSamples());
        Map<String, Object> verdict = new LinkedHashMap<>();
        verdict.put("true_positives", result.truePositives());
        verdict.put("false_positives", result.falsePositives());
        verdict.put("false_negatives", result.falseNegatives());
        verdict.put("true_negatives", result.trueNegatives());
        verdict.put("precision", result.precision());
        verdict.put("recall", result.recall());
        verdict.put("f1", result.f1());
        verdict.put("accuracy", result.accuracy());
        root.put("verdict", verdict);
        Map<String, Object> findings = new LinkedHashMap<>();
        findings.put("true_positives", result.findingTruePositives());
        findings.put("false_positives", result.findingFalsePositives());
        findings.put("false_negatives", result.findingFalseNegatives());
        findings.put("precision", result.findingPrecision());
        findings.put("recall", result.findingRecall());
        findings.put("f1", result.findingF1());
        root.put("findings", findings);
        List<Map<String, Object>> samples = new ArrayList<>();
        int shown = Math.min(result.samples().size(), MAX_REPORT_SAMPLES);
        for (int index = 0; index < shown; index++) {
            SampleOutcome sample = result.samples().get(index);
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("sample_id", text(sample.sampleId(), redactor, 128));
            item.put("labeled", sample.labeled());
            item.put("reviewer_verdict", text(sample.reviewerVerdict(), redactor, 64));
            item.put("human_verdict", sample.humanVerdict() == null ? null
                : text(sample.humanVerdict(), redactor, 64));
            item.put("verdict_match", sample.verdictMatch());
            item.put("reviewer_blocking_finding_ids",
                ids(sample.reviewerBlockingFindingIds(), redactor));
            item.put("human_blocking_finding_ids",
                ids(sample.humanBlockingFindingIds(), redactor));
            item.put("finding_true_positives", sample.findingTruePositives());
            item.put("finding_false_positives", sample.findingFalsePositives());
            item.put("finding_false_negatives", sample.findingFalseNegatives());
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
        String reviewerVerdict = aliasText(node, List.of("reviewer_verdict", "reviewerVerdict"),
            label + ".reviewer_verdict", true);
        List<Finding> findings = parseFindings(
            aliasNode(node, List.of("reviewer_findings", "reviewerFindings"), label),
            label + ".reviewer_findings");
        String humanVerdict = aliasText(node, List.of("human_verdict", "humanVerdict"),
            label + ".human_verdict", false);
        List<String> humanIds = parseStringArray(
            aliasNode(node, List.of("human_blocking_finding_ids", "humanBlockingFindingIds"), label),
            label + ".human_blocking_finding_ids");
        return new Sample(id, reviewerVerdict, findings, humanVerdict, humanIds);
    }

    private List<Finding> parseFindings(JsonNode node, String label) {
        if (node == null || node.isNull()) {
            return List.of();
        }
        if (!node.isArray()) {
            throw invalid(label + " must be an array");
        }
        if (node.size() > MAX_FINDINGS) {
            throw invalid(label + " exceeds " + MAX_FINDINGS + " entries");
        }
        List<Finding> findings = new ArrayList<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            String itemLabel = label + "[" + index + "]";
            if (item == null || !item.isObject()) {
                throw invalid(itemLabel + " must be an object");
            }
            requireOnlyFields(item, itemLabel, FINDING_FIELDS);
            String id = aliasText(item, List.of("id", "finding_id", "findingId"),
                itemLabel + ".id", true);
            String severity = aliasText(item, List.of("severity"),
                itemLabel + ".severity", false);
            if (severity == null) {
                severity = "info";
            }
            String normalizedSeverity = normalizeSeverity(severity);
            if (!SEVERITIES.contains(normalizedSeverity)) {
                throw invalid(itemLabel + ".severity must be one of: "
                    + String.join(", ", SEVERITIES));
            }
            boolean blocking;
            JsonNode blockingNode = item.get("blocking");
            if (blockingNode == null || blockingNode.isNull()) {
                blocking = "blocking".equals(normalizedSeverity)
                    || "critical".equals(normalizedSeverity);
            } else {
                if (!blockingNode.isBoolean()) {
                    throw invalid(itemLabel + ".blocking must be a boolean");
                }
                blocking = blockingNode.booleanValue();
            }
            findings.add(new Finding(id, normalizedSeverity, blocking));
        }
        return List.copyOf(findings);
    }

    private static List<String> parseStringArray(JsonNode node, String label) {
        if (node == null || node.isNull()) {
            return List.of();
        }
        if (!node.isArray()) {
            throw invalid(label + " must be an array");
        }
        if (node.size() > MAX_IDS) {
            throw invalid(label + " exceeds " + MAX_IDS + " entries");
        }
        List<String> values = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            if (item == null || !item.isTextual()) {
                throw invalid(label + "[" + index + "] must be a string");
            }
            String value = requireText(item.asText(), label + "[" + index + "]", 128);
            if (!seen.add(value)) {
                throw invalid(label + " contains duplicate id: " + value);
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
        String text = value.asText().trim();
        if (text.isEmpty()) {
            if (required) throw invalid(label + " is required");
            return null;
        }
        return text;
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

    private static String normalizeVerdict(String value, String field) {
        String verdict = requireText(value, field, 64).toLowerCase(Locale.ROOT);
        if (!VERDICTS.contains(verdict)) {
            throw invalid(field + " must be one of: " + String.join(", ", VERDICTS));
        }
        return verdict;
    }

    private static String normalizeSeverity(String value) {
        return requireText(value, "severity", 64).toLowerCase(Locale.ROOT);
    }

    private static List<String> normalizeIds(List<String> values, String field) {
        if (values == null) return List.of();
        if (values.size() > MAX_IDS) {
            throw invalid(field + " exceeds " + MAX_IDS + " entries");
        }
        List<String> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        int index = 0;
        for (String value : values) {
            String id = requireText(value, field + "[" + index + "]", 128);
            if (!seen.add(id)) {
                throw invalid(field + " contains duplicate id: " + id);
            }
            out.add(id);
            index++;
        }
        return List.copyOf(out);
    }

    private static String requireText(String value, String field, int max) {
        if (value == null || value.isBlank()) {
            throw invalid(field + " is required");
        }
        String trimmed = value.trim();
        if (trimmed.length() > max) {
            throw invalid(field + " exceeds " + max + " characters");
        }
        if (trimmed.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
            throw invalid(field + " must not contain control characters");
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

    private static List<String> ids(List<String> values, SecretRedactor redactor) {
        List<String> out = new ArrayList<>();
        for (String value : values) {
            out.add(text(value, redactor, 128));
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

    private static String mdIds(List<String> values, SecretRedactor redactor) {
        if (values.isEmpty()) return "none";
        List<String> safe = new ArrayList<>();
        for (String value : values) {
            safe.add(mdSafe(value, redactor, 128));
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

    private static InvalidCalibrationException invalid(String message) {
        return new InvalidCalibrationException(message);
    }
}
