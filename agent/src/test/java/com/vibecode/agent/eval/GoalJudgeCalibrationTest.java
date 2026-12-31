package com.vibecode.agent.eval;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.SecretRedactor;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class GoalJudgeCalibrationTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private final GoalJudgeCalibration calibration = new GoalJudgeCalibration();

    @TempDir
    Path tempDir;

    @Test
    @DisplayName("FR1 loads labeled fixture with aliases and deterministic order")
    void FR1_loadsLabeledFixtureWithAliasesAndDeterministicOrder() throws Exception {
        List<GoalJudgeCalibration.Sample> samples =
            calibration.load(fixturePath("eval/judge-calibration/samples.json"));

        assertEquals(List.of(
                "sample-001", "sample-002", "sample-003",
                "sample-004", "sample-005", "sample-006"),
            samples.stream().map(GoalJudgeCalibration.Sample::id).toList());

        GoalJudgeCalibration.Sample sample1 = samples.get(0);
        assertTrue(sample1.labeled());
        assertEquals(Boolean.TRUE, sample1.expectedComplete());
        assertTrue(sample1.judge().complete());
        assertEquals(0.9, sample1.judge().score(), 1e-12);
        assertEquals(List.of(), sample1.judge().missing());
        assertEquals(List.of(), sample1.expectedMissing());

        GoalJudgeCalibration.Sample sample2 = samples.get(1);
        assertEquals(Boolean.TRUE, sample2.expectedComplete());
        assertEquals(List.of("summarize diff"), sample2.expectedMissing());
        assertFalse(sample2.judge().complete());
        assertEquals(List.of("summarize diff"), sample2.judge().missing());

        GoalJudgeCalibration.Sample sample3 = samples.get(2);
        assertEquals(Boolean.FALSE, sample3.expectedComplete());
        assertEquals(List.of("tests"), sample3.expectedMissing());
        assertTrue(sample3.judge().complete());

        GoalJudgeCalibration.Sample sample4 = samples.get(3);
        assertFalse(sample4.judge().complete());
        assertEquals(List.of("add tests", "docs"), sample4.judge().missing());
        assertEquals(List.of("tests", "docs"), sample4.expectedMissing());

        GoalJudgeCalibration.Sample sample6 = samples.get(5);
        assertFalse(sample6.labeled());
        assertNull(sample6.expectedComplete());
        assertEquals(List.of("manual"), sample6.expectedMissing());
    }

    @Test
    @DisplayName("FR1 rejects malformed, duplicate, trailing, oversize and symlink inputs")
    void FR1_rejectsMalformedUnsafeAndOversizedInputs() throws Exception {
        List<String> invalidDocs = List.of(
            "",
            "{not json",
            "[] trailing",
            "[{\"id\":\"dup-json\",\"id\":\"other\",\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"dup\",\"judge\":{\"complete\":true,\"score\":1.0,\"missing\":[]}},"
                + "{\"id\":\"dup\",\"judge\":{\"complete\":true,\"score\":1.0,\"missing\":[]}}]",
            "[{\"id\":\"\u0001abc\u0007\",\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"line\nbreak\",\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"judge\":{\"complete\":true,\"score\":1.0,\"missing\":[]}}]",
            "[{\"id\":\"x\",\"complete\":\"yes\",\"score\":1.0,\"missing\":[]}]",
            "[{\"id\":\"x\",\"complete\":true,\"score\":1.5,\"missing\":[]}]",
            "[{\"id\":\"x\",\"complete\":true,\"score\":-0.1,\"missing\":[]}]",
            "[{\"id\":\"x\",\"complete\":true,\"score\":\"0.5\",\"missing\":[]}]",
            "[{\"id\":\"x\",\"complete\":true,\"score\":0.5}]",
            "[{\"id\":\"x\",\"complete\":false,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"x\",\"complete\":false,\"score\":0.5,\"missing\":\"\"}]",
            "[{\"id\":\"x\",\"complete\":true,\"score\":0.5,\"missing\":[\"a\",\"a\"]}]",
            "[{\"id\":\"x\",\"expected_complete\":\"yes\",\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"x\",\"expected_complete\":true,\"expectedComplete\":true,"
                + "\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"x\",\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[]},"
                + "\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"x\",\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[]},\"unknown\":1}]",
            "[{\"id\":\"x\",\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[],\"extra\":1}}]",
            "[{\"id\":\"x\",\"expected_missing\":[\"a\",\"a\"],"
                + "\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[]}}]",
            "[{\"id\":\"x\",\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[\"line\\nbreak\"]}}]",
            "{\"samples\":\"not-array\"}",
            "{\"samples\":[],\"extra\":true}",
            "[{\"id\":\"" + "a".repeat(GoalJudgeCalibration.MAX_CODE_CHARS + 1)
                + "\",\"complete\":true,\"score\":0.5,\"missing\":[]}]"
        );
        for (String doc : invalidDocs) {
            assertThrows(GoalJudgeCalibration.InvalidCalibrationException.class,
                () -> calibration.parse(doc), "doc: " + doc);
        }
        assertThrows(IllegalArgumentException.class, () -> calibration.evaluate(null));
        GoalJudgeCalibration.Sample sample = new GoalJudgeCalibration.Sample(
            "s-1", Boolean.TRUE, List.of(),
            new GoalJudgeCalibration.JudgeVerdict(true, 0.9, List.of()));
        assertThrows(IllegalArgumentException.class,
            () -> calibration.evaluate(List.of(sample, sample)));
        assertThrows(IllegalArgumentException.class,
            () -> calibration.evaluate(java.util.Arrays.asList(sample, null)));
        assertThrows(GoalJudgeCalibration.InvalidCalibrationException.class,
            () -> new GoalJudgeCalibration.JudgeVerdict(true, Double.NaN, List.of()));
        assertThrows(GoalJudgeCalibration.InvalidCalibrationException.class,
            () -> new GoalJudgeCalibration.JudgeVerdict(false, 0.5, List.of()));
        assertThrows(IllegalArgumentException.class, () -> calibration.load(null));

        Path missing = tempDir.resolve("missing.json");
        assertThrows(IOException.class, () -> calibration.load(missing));

        Path oversized = tempDir.resolve("oversized.json");
        Files.writeString(oversized, " ".repeat(GoalJudgeCalibration.MAX_FILE_BYTES + 5),
            StandardCharsets.UTF_8);
        IOException tooBig = assertThrows(IOException.class, () -> calibration.load(oversized));
        assertTrue(tooBig.getMessage().contains("exceeds"), tooBig.getMessage());

        Path real = tempDir.resolve("real.json");
        Files.writeString(real, "[]", StandardCharsets.UTF_8);
        Path link = tempDir.resolve("link.json");
        Files.createSymbolicLink(link, real);
        IOException linked = assertThrows(IOException.class, () -> calibration.load(link));
        assertTrue(linked.getMessage().contains("symlink"), linked.getMessage());

        Path realDir = tempDir.resolve("real-dir");
        Files.createDirectories(realDir);
        Path nested = realDir.resolve("nested.json");
        Files.writeString(nested, "[]", StandardCharsets.UTF_8);
        Path linkedDir = tempDir.resolve("linked-dir");
        Files.createSymbolicLink(linkedDir, realDir);
        IOException ancestor = assertThrows(IOException.class,
            () -> calibration.load(linkedDir.resolve("nested.json")));
        assertTrue(ancestor.getMessage().contains("symlink"), ancestor.getMessage());
    }

    @Test
    @DisplayName("FR1 rejects leading/trailing and C1 control characters in text fields")
    void FR1_rejectsLeadingTrailingAndC1ControlCharacters() {
        String bs = String.valueOf((char) 92);
        List<String> controlDocs = List.of(
            "[{\"id\":\"x" + bs + "n\",\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"x\",\"complete\":false,\"score\":0.5,\"missing\":\"" + bs + "nfoo\"}]",
            "[{\"id\":\"x\",\"expected_missing\":[\"" + bs + "tfoo\"],"
                + "\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[]}}]",
            "[{\"id\":\"x\",\"expected_missing\":\"" + bs + "tfoo\","
                + "\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[]}}]",
            "[{\"id\":\"" + bs + "u0085foo\",\"complete\":true,\"score\":0.5,\"missing\":[]}]",
            "[{\"id\":\"x\",\"complete\":false,\"score\":0.5,\"missing\":[\""
                + bs + "u0085foo\"]}]",
            "[{\"id\":\"x\",\"expected_missing\":[\"" + bs + "u0085foo\"],"
                + "\"judge\":{\"complete\":true,\"score\":0.5,\"missing\":[]}}]"
        );
        for (String doc : controlDocs) {
            GoalJudgeCalibration.InvalidCalibrationException error = assertThrows(
                GoalJudgeCalibration.InvalidCalibrationException.class,
                () -> calibration.parse(doc), "doc: " + doc);
            assertTrue(error.getMessage().contains("control characters"),
                "doc: " + doc + " message: " + error.getMessage());
        }
    }

    @Test
    @DisplayName("FR2 computes confusion metrics, false-complete rate and bounded frequencies")
    void FR2_computesConfusionMetricsFalseCompleteRateAndFrequencies() throws Exception {
        GoalJudgeCalibration.Result result = calibration.evaluate(
            calibration.load(fixturePath("eval/judge-calibration/samples.json")));

        assertEquals(6, result.sampleSize());
        assertEquals(5, result.labeledSamples());
        assertEquals(1, result.unlabeledSamples());
        assertEquals(3, result.expectedCompleteSamples());
        assertEquals(2, result.expectedIncompleteSamples());
        assertEquals(2, result.truePositives());
        assertEquals(1, result.falsePositives());
        assertEquals(1, result.falseNegatives());
        assertEquals(1, result.trueNegatives());
        assertEquals(2.0 / 3.0, result.precision(), 1e-12);
        assertEquals(2.0 / 3.0, result.recall(), 1e-12);
        assertEquals(2.0 / 3.0, result.f1(), 1e-12);
        assertEquals(3.0 / 5.0, result.accuracy(), 1e-12);
        assertEquals(1.0 / 2.0, result.falseCompleteRate(), 1e-12);

        assertEquals(List.of("add tests", "docs", "summarize diff"),
            result.missingFrequencies().stream()
                .map(java.util.Map.Entry::getKey).toList());
        assertTrue(result.missingFrequencies().stream()
            .allMatch(entry -> entry.getValue() == 1));
        assertFalse(result.missingFrequenciesTruncated());

        GoalJudgeCalibration.SampleOutcome falseComplete = result.samples().get(2);
        assertEquals("sample-003", falseComplete.sampleId());
        assertTrue(falseComplete.falsePositive());
        assertTrue(falseComplete.falseComplete());
        assertFalse(falseComplete.correct());
        assertFalse(falseComplete.falseComplete() && falseComplete.trueNegative());
        GoalJudgeCalibration.SampleOutcome unlabeled = result.samples().get(5);
        assertFalse(unlabeled.labeled());
        assertFalse(unlabeled.correct());
        assertFalse(unlabeled.falseComplete());
    }

    @Test
    @DisplayName("FR2 handles empty and unlabeled samples without inventing metrics")
    void FR2_handlesEmptyAndUnlabeledSamplesWithoutInventingMetrics() {
        GoalJudgeCalibration.Result empty = calibration.evaluate(calibration.parse("[]"));
        assertEquals(0, empty.sampleSize());
        assertEquals(0, empty.labeledSamples());
        assertEquals(0, empty.unlabeledSamples());
        assertEquals(0, empty.expectedCompleteSamples());
        assertEquals(0, empty.expectedIncompleteSamples());
        assertEquals(0, empty.truePositives());
        assertEquals(0, empty.falsePositives());
        assertEquals(0, empty.falseNegatives());
        assertEquals(0, empty.trueNegatives());
        assertNull(empty.precision());
        assertNull(empty.recall());
        assertNull(empty.f1());
        assertNull(empty.accuracy());
        assertNull(empty.falseCompleteRate());
        assertNull(empty.recommendedThreshold());
        assertEquals(11, empty.thresholdSweep().size());
        assertTrue(empty.thresholdSweep().stream().allMatch(entry ->
            entry.precision() == null && entry.recall() == null && entry.f1() == null
                && entry.accuracy() == null && entry.falseCompleteRate() == null));
        assertEquals(List.of(), empty.missingFrequencies());
        assertEquals(List.of(), empty.samples());

        GoalJudgeCalibration.Result unlabeledOnly = calibration.evaluate(calibration.parse("""
            [
              {
                "id": "u-1",
                "complete": true,
                "score": 0.95,
                "missing": []
              },
              {
                "id": "u-2",
                "expected_complete": null,
                "judge": {"complete": false, "score": 0.1, "missing": ["docs"]}
              }
            ]
            """));
        assertEquals(2, unlabeledOnly.sampleSize());
        assertEquals(0, unlabeledOnly.labeledSamples());
        assertEquals(2, unlabeledOnly.unlabeledSamples());
        assertNull(unlabeledOnly.precision());
        assertNull(unlabeledOnly.recall());
        assertNull(unlabeledOnly.f1());
        assertNull(unlabeledOnly.accuracy());
        assertNull(unlabeledOnly.falseCompleteRate());
        assertNull(unlabeledOnly.recommendedThreshold());
        assertEquals(List.of("docs"), unlabeledOnly.missingFrequencies().stream()
            .map(java.util.Map.Entry::getKey).toList());
    }

    @Test
    @DisplayName("FR2 threshold sweep recommends the safest score threshold")
    void FR2_thresholdSweepReportsCandidatesAndRecommendsSafestThreshold() throws Exception {
        GoalJudgeCalibration.Result result = calibration.evaluate(
            calibration.load(fixturePath("eval/judge-calibration/samples.json")));

        assertEquals(11, result.thresholdSweep().size());
        assertEquals(0.0, result.thresholdSweep().get(0).threshold(), 1e-12);
        assertEquals(1.0, result.thresholdSweep().get(10).threshold(), 1e-12);
        assertEquals(0.9, result.recommendedThreshold(), 1e-12);

        GoalJudgeCalibration.ThresholdMetrics at04 = result.thresholdSweep().get(4);
        assertEquals(0.4, at04.threshold(), 1e-12);
        assertEquals(2, at04.truePositives());
        assertEquals(1, at04.falsePositives());
        assertEquals(1, at04.falseNegatives());
        assertEquals(1, at04.trueNegatives());
        assertEquals(2.0 / 3.0, at04.f1(), 1e-12);
        assertEquals(3.0 / 5.0, at04.accuracy(), 1e-12);
        assertEquals(0.5, at04.falseCompleteRate(), 1e-12);

        GoalJudgeCalibration.ThresholdMetrics at09 = result.thresholdSweep().get(9);
        assertEquals(0.9, at09.threshold(), 1e-12);
        assertEquals(1, at09.truePositives());
        assertEquals(0, at09.falsePositives());
        assertEquals(2, at09.falseNegatives());
        assertEquals(2, at09.trueNegatives());
        assertEquals(1.0, at09.precision(), 1e-12);
        assertEquals(1.0 / 3.0, at09.recall(), 1e-12);
        assertEquals(0.5, at09.f1(), 1e-12);
        assertEquals(0.0, at09.falseCompleteRate(), 1e-12);

        GoalJudgeCalibration.ThresholdMetrics at10 = result.thresholdSweep().get(10);
        assertNull(at10.precision());
        assertEquals(0.0, at10.recall(), 1e-12);
        assertNull(at10.f1());
        assertEquals(0.0, at10.falseCompleteRate(), 1e-12);

        GoalJudgeCalibration.Result allIncomplete = calibration.evaluate(calibration.parse("""
            [
              {"id":"i-1","expected_complete":false,
               "judge":{"complete":false,"score":0.8,"missing":["tests"]}},
              {"id":"i-2","expected_complete":false,
               "judge":{"complete":true,"score":0.2,"missing":[]}}
            ]
            """));
        assertEquals(1.0, allIncomplete.recommendedThreshold(), 1e-12);

        GoalJudgeCalibration.Result allComplete = calibration.evaluate(calibration.parse("""
            [
              {"id":"c-1","expected_complete":true,
               "judge":{"complete":true,"score":0.9,"missing":[]}},
              {"id":"c-2","expected_complete":true,
               "judge":{"complete":false,"score":0.7,"missing":["tests"]}}
            ]
            """));
        assertEquals(0.7, allComplete.recommendedThreshold(), 1e-12);
    }

    @Test
    @DisplayName("FR2 bounds the missing-frequency report")
    void FR2_boundsMissingFrequencyReport() {
        List<GoalJudgeCalibration.Sample> samples = new ArrayList<>();
        for (int sampleIndex = 0; sampleIndex < 2; sampleIndex++) {
            List<String> missing = new ArrayList<>();
            for (int itemIndex = 0; itemIndex < GoalJudgeCalibration.MAX_MISSING_ITEMS; itemIndex++) {
                missing.add("gap-" + sampleIndex + "-" + itemIndex);
            }
            samples.add(new GoalJudgeCalibration.Sample(
                "sample-" + sampleIndex,
                Boolean.FALSE,
                List.of(),
                new GoalJudgeCalibration.JudgeVerdict(false, 0.1, missing)
            ));
        }
        GoalJudgeCalibration.Result result = calibration.evaluate(samples);
        assertEquals(GoalJudgeCalibration.MAX_MISSING_FREQUENCIES,
            result.missingFrequencies().size());
        assertTrue(result.missingFrequenciesTruncated());
        String json = GoalJudgeCalibration.toJson(result);
        JsonNode root = readTree(json);
        assertEquals(GoalJudgeCalibration.MAX_MISSING_FREQUENCIES,
            root.path("missing_frequencies").size());
        assertTrue(root.path("missing_frequencies_truncated").asBoolean());
    }

    @Test
    @DisplayName("FR3 NFR1 emits deterministic bounded redacted JSON and Markdown reports")
    void FR3_NFR1_emitsDeterministicBoundedRedactedJsonAndMarkdownReports() throws Exception {
        String secret = "known-secret-123";
        String github = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
        GoalJudgeCalibration.Result result = calibration.evaluate(List.of(
            new GoalJudgeCalibration.Sample(
                "sample-" + secret,
                Boolean.FALSE,
                List.of("code-" + github),
                new GoalJudgeCalibration.JudgeVerdict(
                    true, 0.8, List.of("missing-" + github))
            ),
            new GoalJudgeCalibration.Sample(
                "unlabeled-" + github,
                null,
                List.of(),
                new GoalJudgeCalibration.JudgeVerdict(true, 1.0, List.of())
            )
        ));
        SecretRedactor redactor = new SecretRedactor(List.of(secret));

        String json = GoalJudgeCalibration.toJson(result, redactor);
        String markdown = GoalJudgeCalibration.toMarkdown(result, redactor);
        JsonNode root = readTree(json);

        assertEquals(1, root.path("schema_version").asInt());
        assertEquals(2, root.path("sample_size").asInt());
        assertEquals(1, root.path("labeled_samples").asInt());
        assertEquals(1, root.path("unlabeled_samples").asInt());
        assertEquals(1, root.path("expected_incomplete_samples").asInt());
        assertEquals(1, root.path("confusion").path("false_positives").asInt());
        assertEquals(1.0, root.path("confusion").path("false_complete_rate").asDouble(), 1e-12);
        assertEquals(11, root.path("threshold_sweep").size());
        assertEquals(1.0, root.path("recommended_threshold").asDouble(), 1e-12);
        assertFalse(root.path("samples_truncated").asBoolean());
        assertFalse(json.contains(secret), json);
        assertFalse(json.contains(github), json);
        assertFalse(markdown.contains(secret), markdown);
        assertFalse(markdown.contains(github), markdown);
        assertTrue(json.contains("[REDACTED]"), json);
        assertTrue(markdown.contains("[REDACTED]"), markdown);

        assertEquals(json, GoalJudgeCalibration.toJson(result, redactor));
        assertEquals(markdown, GoalJudgeCalibration.toMarkdown(result, redactor));
        String defaultJson = GoalJudgeCalibration.toJson(result);
        assertFalse(defaultJson.contains(github));
        String defaultMd = GoalJudgeCalibration.toMarkdown(result);
        assertFalse(defaultMd.contains(github));

        assertTrue(markdown.contains("# Completion Judge Calibration Report"), markdown);
        assertTrue(markdown.contains("## Score Threshold Sweep"), markdown);
        assertTrue(markdown.contains("false_complete_rate"), markdown);

        GoalJudgeCalibration.Result fixture = calibration.evaluate(
            calibration.load(fixturePath("eval/judge-calibration/samples.json")));
        String fixtureMarkdown = GoalJudgeCalibration.toMarkdown(fixture);
        int sample3 = fixtureMarkdown.indexOf("### sample-003");
        assertTrue(sample3 >= 0, fixtureMarkdown);
        String sample3Section = fixtureMarkdown.substring(sample3,
            fixtureMarkdown.indexOf("### sample-004", sample3));
        assertTrue(sample3Section.contains("- Score: 0.85"), sample3Section);
        assertFalse(sample3Section.contains("- Score: 0.9\n"), sample3Section);

        GoalJudgeCalibration.Result empty = calibration.evaluate(List.of());
        String emptyMd = GoalJudgeCalibration.toMarkdown(empty);
        String emptyJson = GoalJudgeCalibration.toJson(empty);
        assertTrue(emptyMd.contains("Recommended threshold: n/a"), emptyMd);
        assertTrue(emptyMd.contains("| precision | n/a |"), emptyMd);
        JsonNode emptyRoot = readTree(emptyJson);
        assertTrue(emptyRoot.path("confusion").path("precision").isNull());
        assertTrue(emptyRoot.path("recommended_threshold").isNull());

        assertThrows(IllegalArgumentException.class, () -> GoalJudgeCalibration.toJson(null));
        assertThrows(IllegalArgumentException.class, () -> GoalJudgeCalibration.toMarkdown(null));
    }

    @Test
    @DisplayName("FR3 NFR1 truncates large sample reports deterministically")
    void FR3_NFR1_truncatesLargeSampleReportDeterministically() {
        List<GoalJudgeCalibration.Sample> samples = new ArrayList<>();
        for (int index = 0; index < GoalJudgeCalibration.MAX_REPORT_SAMPLES + 1; index++) {
            String suffix = String.format("%04d", index);
            samples.add(new GoalJudgeCalibration.Sample(
                "s-" + suffix,
                Boolean.TRUE,
                List.of(),
                new GoalJudgeCalibration.JudgeVerdict(true, 0.9, List.of())
            ));
        }
        GoalJudgeCalibration.Result result = calibration.evaluate(samples);
        JsonNode root = readTree(GoalJudgeCalibration.toJson(result));
        assertEquals(GoalJudgeCalibration.MAX_REPORT_SAMPLES, root.path("samples").size());
        assertTrue(root.path("samples_truncated").asBoolean());
        String markdown = GoalJudgeCalibration.toMarkdown(result);
        assertTrue(markdown.endsWith(GoalJudgeCalibration.TRUNCATED + "\n"), markdown);
        assertEquals(markdown, GoalJudgeCalibration.toMarkdown(result));
    }

    @Test
    @DisplayName("FR4 CLI writes reports and handles help and redacted errors offline")
    void FR4_cliWritesReportsAndHandlesHelpAndErrorsRedacted() throws Exception {
        CliResult help = runCli(new String[]{"--help"});
        assertEquals(0, help.code());
        assertTrue(help.out().contains("Usage: GoalJudgeCalibrationCli"), help.out());

        CliResult missingArg = runCli(new String[0]);
        assertEquals(2, missingArg.code());
        assertTrue(missingArg.err().contains("samples file is required"), missingArg.err());

        CliResult badOption = runCli(new String[]{"--nope"});
        assertEquals(2, badOption.code());
        assertTrue(badOption.err().contains("unknown option"), badOption.err());

        String fixture = fixturePath("eval/judge-calibration/samples.json").toString();
        CliResult stdoutRun = runCli(new String[]{fixture});
        assertEquals(0, stdoutRun.code(), stdoutRun.err());
        JsonNode stdoutJson = readTree(stdoutRun.out());
        assertEquals(0.9, stdoutJson.path("recommended_threshold").asDouble(), 1e-12);
        assertEquals(1, stdoutJson.path("confusion").path("false_positives").asInt());

        Path markdownOnly = tempDir.resolve("reports/judge-only.md");
        CliResult markdownOnlyRun = runCli(new String[]{
            fixture, "--markdown", markdownOnly.toString()
        });
        assertEquals(0, markdownOnlyRun.code(), markdownOnlyRun.err());
        JsonNode markdownOnlyJson = readTree(markdownOnlyRun.out());
        assertEquals(0.9, markdownOnlyJson.path("recommended_threshold").asDouble(), 1e-12);
        assertTrue(markdownOnlyRun.err().contains("Markdown report:"), markdownOnlyRun.err());
        assertTrue(Files.readString(markdownOnly, StandardCharsets.UTF_8)
            .contains("# Completion Judge Calibration Report"));

        Path jsonOut = tempDir.resolve("reports/judge.json");
        Path mdOut = tempDir.resolve("reports/judge.md");
        CliResult fileRun = runCli(new String[]{
            fixture, "--output", jsonOut.toString(), "--markdown", mdOut.toString()
        });
        assertEquals(0, fileRun.code(), fileRun.err());
        assertTrue(fileRun.out().contains("JSON report:"));
        assertTrue(fileRun.out().contains("Markdown report:"));
        assertEquals(0.9,
            readTree(Files.readString(jsonOut, StandardCharsets.UTF_8))
                .path("recommended_threshold").asDouble(), 1e-12);
        assertTrue(Files.readString(mdOut, StandardCharsets.UTF_8)
            .contains("# Completion Judge Calibration Report"));

        Path invalid = tempDir.resolve("invalid.json");
        Files.writeString(invalid, """
            [{"id":"dup-ghp_abcdefghijklmnopqrstuvwxyz0123456789",
              "complete":true,"score":0.5,"missing":[]},
             {"id":"dup-ghp_abcdefghijklmnopqrstuvwxyz0123456789",
              "complete":true,"score":0.5,"missing":[]}]
            """, StandardCharsets.UTF_8);
        CliResult invalidRun = runCli(new String[]{invalid.toString()});
        assertEquals(1, invalidRun.code());
        assertFalse(invalidRun.err().contains("ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
            invalidRun.err());
        assertTrue(invalidRun.err().contains("[REDACTED]"), invalidRun.err());

        CliResult missingFile = runCli(new String[]{tempDir.resolve("nope.json").toString()});
        assertEquals(1, missingFile.code());
    }

    private record CliResult(int code, String out, String err) {
    }

    private static CliResult runCli(String[] args) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        int code;
        try (PrintStream outStream = new PrintStream(out, true, StandardCharsets.UTF_8);
            PrintStream errStream = new PrintStream(err, true, StandardCharsets.UTF_8)) {
            code = GoalJudgeCalibrationCli.run(args, outStream, errStream);
        }
        return new CliResult(
            code,
            out.toString(StandardCharsets.UTF_8),
            err.toString(StandardCharsets.UTF_8));
    }

    private static JsonNode readTree(String json) {
        try {
            return MAPPER.readTree(json);
        } catch (IOException error) {
            throw new AssertionError("Invalid JSON: " + json, error);
        }
    }

    private static Path fixturePath(String resourcePath) throws IOException {
        try {
            return Path.of(Objects.requireNonNull(
                GoalJudgeCalibrationTest.class.getClassLoader().getResource(resourcePath)).toURI());
        } catch (URISyntaxException error) {
            throw new IOException("Invalid fixture URI: " + resourcePath, error);
        }
    }
}
