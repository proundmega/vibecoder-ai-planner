package com.vibecode.agent.eval;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.SecretRedactor;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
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

class ReviewerCalibrationTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private final ReviewerCalibration calibration = new ReviewerCalibration();

    @TempDir
    Path tempDir;

    @Test
    void fr6_loadsLabeledFixtureAndComputesVerdictAndFindingMetrics() throws Exception {
        List<ReviewerCalibration.Sample> samples =
            calibration.load(fixturePath("eval/calibration/samples.json"));

        assertEquals(List.of(
                "sample-001", "sample-002", "sample-003", "sample-004", "sample-005"),
            samples.stream().map(ReviewerCalibration.Sample::id).toList());
        assertEquals(List.of("f-1", "f-2"),
            samples.get(0).reviewerFindings().stream().map(ReviewerCalibration.Finding::id).toList());
        assertTrue(samples.get(1).reviewerFindings().get(0).blocking());
        assertFalse(samples.get(1).reviewerFindings().get(1).blocking());
        assertTrue(samples.get(4).reviewerFindings().get(0).blocking());

        ReviewerCalibration.Result result = calibration.evaluate(samples);

        assertEquals(5, result.sampleSize());
        assertEquals(5, result.labeledSamples());
        assertEquals(0, result.unlabeledSamples());
        assertEquals(2, result.truePositives());
        assertEquals(1, result.falsePositives());
        assertEquals(1, result.falseNegatives());
        assertEquals(1, result.trueNegatives());
        assertEquals(2.0 / 3.0, result.precision(), 1e-12);
        assertEquals(2.0 / 3.0, result.recall(), 1e-12);
        assertEquals(2.0 / 3.0, result.f1(), 1e-12);
        assertEquals(3.0 / 5.0, result.accuracy(), 1e-12);
        assertEquals(2, result.findingTruePositives());
        assertEquals(1, result.findingFalsePositives());
        assertEquals(1, result.findingFalseNegatives());
        assertEquals(2.0 / 3.0, result.findingPrecision(), 1e-12);
        assertEquals(2.0 / 3.0, result.findingRecall(), 1e-12);
        assertEquals(2.0 / 3.0, result.findingF1(), 1e-12);

        assertEquals(5, result.samples().size());
        ReviewerCalibration.SampleOutcome sample1 = result.samples().get(0);
        assertEquals("sample-001", sample1.sampleId());
        assertTrue(sample1.verdictTruePositive());
        assertTrue(sample1.verdictMatch());
        assertEquals(List.of("f-1"), sample1.reviewerBlockingFindingIds());
        assertEquals(List.of("f-1"), sample1.humanBlockingFindingIds());
        assertEquals(1, sample1.findingTruePositives());
        ReviewerCalibration.SampleOutcome sample2 = result.samples().get(1);
        assertTrue(sample2.verdictFalsePositive());
        assertFalse(sample2.verdictMatch());
        assertEquals(List.of("f-3"), sample2.reviewerBlockingFindingIds());
        assertEquals(1, sample2.findingFalsePositives());
        ReviewerCalibration.SampleOutcome sample3 = result.samples().get(2);
        assertTrue(sample3.verdictFalseNegative());
        assertEquals(List.of(), sample3.reviewerBlockingFindingIds());
        assertEquals(List.of("human-only-1"), sample3.humanBlockingFindingIds());
        assertEquals(1, sample3.findingFalseNegatives());
        ReviewerCalibration.SampleOutcome sample4 = result.samples().get(3);
        assertTrue(sample4.verdictTrueNegative());
        assertTrue(sample4.verdictMatch());
        assertEquals(List.of(), sample4.reviewerBlockingFindingIds());
    }

    @Test
    void fr6_handlesEmptyAndMissingLabelCasesWithoutInventingMetrics() {
        ReviewerCalibration.Result empty = calibration.evaluate(calibration.parse("[]"));
        assertEquals(0, empty.sampleSize());
        assertEquals(0, empty.labeledSamples());
        assertEquals(0, empty.unlabeledSamples());
        assertEquals(0, empty.truePositives());
        assertEquals(0, empty.falsePositives());
        assertEquals(0, empty.falseNegatives());
        assertEquals(0, empty.trueNegatives());
        assertNull(empty.precision());
        assertNull(empty.recall());
        assertNull(empty.f1());
        assertNull(empty.accuracy());
        assertNull(empty.findingPrecision());
        assertNull(empty.findingRecall());
        assertNull(empty.findingF1());
        assertEquals(List.of(), empty.samples());

        List<ReviewerCalibration.Sample> mixed = calibration.parse("""
            [
              {
                "id": "unlabeled-explicit-null",
                "reviewer_verdict": "request_changes",
                "reviewer_findings": [{"id": "f-1", "severity": "blocking"}],
                "human_verdict": null,
                "human_blocking_finding_ids": ["f-1"]
              },
              {
                "id": "unlabeled-missing-label",
                "reviewer_verdict": "approve",
                "human_blocking_finding_ids": []
              },
              {
                "id": "labeled-tn",
                "reviewer_verdict": "approve",
                "human_verdict": "approve",
                "human_blocking_finding_ids": []
              }
            ]
            """);
        ReviewerCalibration.Result result = calibration.evaluate(mixed);
        assertEquals(3, result.sampleSize());
        assertEquals(1, result.labeledSamples());
        assertEquals(2, result.unlabeledSamples());
        assertEquals(0, result.truePositives());
        assertEquals(0, result.falsePositives());
        assertEquals(0, result.falseNegatives());
        assertEquals(1, result.trueNegatives());
        assertNull(result.precision());
        assertNull(result.recall());
        assertNull(result.f1());
        assertEquals(1.0, result.accuracy(), 1e-12);
        assertEquals(0, result.findingTruePositives());
        assertEquals(0, result.findingFalsePositives());
        assertEquals(0, result.findingFalseNegatives());
        assertNull(result.findingPrecision());
        assertNull(result.findingRecall());
        assertNull(result.findingF1());
        assertTrue(result.samples().get(0).labeled());
        assertTrue(result.samples().get(0).verdictTrueNegative());
        assertFalse(result.samples().get(1).labeled());
        assertNull(result.samples().get(1).humanVerdict());
        assertFalse(result.samples().get(1).verdictTruePositive());
        assertFalse(result.samples().get(2).labeled());
    }

    @Test
    void fr6_commentAndApproveVerdictsAreNegativeClass() {
        ReviewerCalibration.Result result = calibration.evaluate(List.of(
            new ReviewerCalibration.Sample(
                "s-1", "comment", List.of(), "approve",
                List.of()),
            new ReviewerCalibration.Sample(
                "s-2", "request_changes", List.of(), "comment",
                List.of()),
            new ReviewerCalibration.Sample(
                "s-3", "comment", List.of(), "request_changes",
                List.of("unreported-finding"))
        ));
        assertEquals(0, result.truePositives());
        assertEquals(1, result.falsePositives());
        assertEquals(1, result.falseNegatives());
        assertEquals(1, result.trueNegatives());
        assertEquals(0.0, result.precision(), 1e-12);
        assertEquals(0.0, result.recall(), 1e-12);
        assertEquals(0.0, result.f1(), 1e-12);
        assertEquals(0, result.findingTruePositives());
        assertEquals(0, result.findingFalsePositives());
        assertEquals(1, result.findingFalseNegatives());
        assertEquals(0.0, result.findingRecall(), 1e-12);
        assertNull(result.findingPrecision());
        assertNull(result.findingF1());
    }

    @Test
    void fr6_validatesMalformedSamplesAndFileBounds() throws Exception {
        List<String> invalidDocs = List.of(
            "",
            "{not json",
            "[{\"id\":\"dup\",\"reviewer_verdict\":\"approve\"},"
                + "{\"id\":\"dup\",\"reviewer_verdict\":\"approve\"}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"bogus\"}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"approve\",\"human_verdict\":\"bogus\"}]",
            "[{\"id\":\"x\"}]",
            "[{\"reviewer_verdict\":\"approve\"}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"approve\",\"unknown\":true}]",
            "[{\"id\":\"x\",\"sample_id\":\"y\",\"reviewer_verdict\":\"approve\"}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"approve\",\"reviewer_findings\":"
                + "[{\"id\":\"f\",\"severity\":\"bogus\"}]}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"approve\",\"reviewer_findings\":"
                + "[{\"id\":\"f\",\"blocking\":\"yes\"}]}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"approve\",\"reviewer_findings\":"
                + "[{\"id\":\"f\"},{\"id\":\"f\"}]}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"approve\","
                + "\"human_blocking_finding_ids\":[\"a\",\"a\"]}]",
            "[{\"id\":\"x\",\"reviewer_verdict\":\"approve\"}] trailing",
            "{\"samples\":\"not-array\"}",
            "{\"samples\":[],\"extra\":true}"
        );
        for (String doc : invalidDocs) {
            assertThrows(ReviewerCalibration.InvalidCalibrationException.class,
                () -> calibration.parse(doc), "doc: " + doc);
        }
        assertThrows(IllegalArgumentException.class, () -> calibration.evaluate(null));
        ReviewerCalibration.Sample sample = new ReviewerCalibration.Sample(
            "s-1", "approve", List.of(), "approve", List.of());
        assertThrows(IllegalArgumentException.class,
            () -> calibration.evaluate(List.of(sample, sample)));
        assertThrows(IllegalArgumentException.class,
            () -> calibration.evaluate(java.util.Arrays.asList(sample, null)));
        assertThrows(IllegalArgumentException.class, () -> calibration.load(null));

        Path missing = tempDir.resolve("missing.json");
        assertThrows(IOException.class, () -> calibration.load(missing));

        Path oversized = tempDir.resolve("oversized.json");
        Files.writeString(oversized, " ".repeat(ReviewerCalibration.MAX_FILE_BYTES + 5),
            StandardCharsets.UTF_8);
        IOException tooBig = assertThrows(IOException.class, () -> calibration.load(oversized));
        assertTrue(tooBig.getMessage().contains("exceeds"), tooBig.getMessage());

        Path real = tempDir.resolve("real.json");
        Files.writeString(real, "[]", StandardCharsets.UTF_8);
        Path link = tempDir.resolve("link.json");
        Files.createSymbolicLink(link, real);
        IOException linked = assertThrows(IOException.class, () -> calibration.load(link));
        assertTrue(linked.getMessage().contains("symlink"), linked.getMessage());
    }

    @Test
    void fr6_acceptsCamelCaseAliasesAndFindingDefaults() {
        List<ReviewerCalibration.Sample> samples = calibration.parse("""
            [{
              "sampleId": "camel-1",
              "reviewerVerdict": "request_changes",
              "reviewerFindings": [
                {"findingId": "f-1", "severity": "blocking"},
                {"findingId": "f-2", "severity": "critical"},
                {"findingId": "f-3"},
                {"findingId": "f-4", "severity": "info"}
              ],
              "humanVerdict": "request_changes",
              "humanBlockingFindingIds": ["f-1", "f-2"]
            }]
            """);
        ReviewerCalibration.Result result = calibration.evaluate(samples);
        assertEquals(1, result.truePositives());
        assertEquals(2, result.findingTruePositives());
        assertEquals(0, result.findingFalsePositives());
        assertEquals(0, result.findingFalseNegatives());
        assertEquals(List.of("f-1", "f-2"),
            result.samples().get(0).reviewerBlockingFindingIds());
    }

    @Test
    void fr6_emitsBoundedRedactedJsonAndMarkdownReport() throws Exception {
        String secret = "known-secret-123";
        String github = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
        ReviewerCalibration.Result result = calibration.evaluate(List.of(
            new ReviewerCalibration.Sample(
                "sample-" + secret,
                "request_changes",
                List.of(new ReviewerCalibration.Finding(
                    "finding-" + github, "blocking", true)),
                "request_changes",
                List.of("finding-" + github)
            ),
            new ReviewerCalibration.Sample(
                "unlabeled-" + github,
                "approve",
                List.of(),
                null,
                List.of()
            )
        ));
        SecretRedactor redactor = new SecretRedactor(List.of(secret));

        String json = ReviewerCalibration.toJson(result, redactor);
        String markdown = ReviewerCalibration.toMarkdown(result, redactor);
        JsonNode root = MAPPER.readTree(json);

        assertEquals(1, root.path("schema_version").asInt());
        assertEquals(2, root.path("sample_size").asInt());
        assertEquals(1, root.path("labeled_samples").asInt());
        assertEquals(1, root.path("unlabeled_samples").asInt());
        assertEquals(1, root.path("verdict").path("true_positives").asInt());
        assertEquals(1.0, root.path("verdict").path("precision").asDouble(), 1e-12);
        assertEquals(1, root.path("findings").path("true_positives").asInt());
        assertFalse(root.path("samples_truncated").asBoolean());
        assertFalse(json.contains(secret), json);
        assertFalse(json.contains(github), json);
        assertFalse(markdown.contains(secret), markdown);
        assertFalse(markdown.contains(github), markdown);
        assertTrue(json.contains("[REDACTED]"), json);
        assertTrue(markdown.contains("# Reviewer Calibration Report"), markdown);
        assertTrue(markdown.contains("[REDACTED]"), markdown);

        assertThrows(IllegalArgumentException.class, () -> ReviewerCalibration.toJson(null));
        assertThrows(IllegalArgumentException.class, () -> ReviewerCalibration.toMarkdown(null));
        String defaultJson = ReviewerCalibration.toJson(result);
        assertFalse(defaultJson.contains(github));
        String defaultMd = ReviewerCalibration.toMarkdown(result);
        assertFalse(defaultMd.contains(github));
    }

    private static Path fixturePath(String resourcePath) throws IOException {
        try {
            return Path.of(Objects.requireNonNull(
                ReviewerCalibrationTest.class.getClassLoader().getResource(resourcePath)).toURI());
        } catch (URISyntaxException error) {
            throw new IOException("Invalid fixture URI: " + resourcePath, error);
        }
    }
}
