package com.vibecode.agent.harness;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class QaResultParserTest {

    private final QaResultParser parser = new QaResultParser();

    @Test
    void parsesStructuredAndFencedReports() {
        QaResultParser.Report report = parser.parse("""
            {
              "verdict":"PASS",
              "summary":"Health and filtering work.",
              "covered_behavior":["GET /health returns 200"],
              "evidence":[{"kind":"http","description":"GET /health -> 200","status_code":200}],
              "edge_cases":["empty list"],
              "limitations":["browser UI not opened"],
              "base_reproduction":{"attempted":true,"reproduced":true,"base_ref":"main","reason":"failed before fix"}
            }
            """);
        assertEquals("pass", report.verdict());
        assertEquals("Health and filtering work.", report.summary());
        assertEquals(List.of("GET /health returns 200"), report.coveredBehavior());
        assertEquals(200, ((Number) report.evidence().get(0).get("status_code")).intValue());
        assertEquals(true, report.baseReproduction().get("reproduced"));
        assertTrue(report.toMap().containsKey("covered_behavior"));

        QaResultParser.Report fenced = parser.parse("""
            ```json
            {"verdict":"partial","summary":"base unavailable","limitations":["base ref missing"]}
            ```
            """);
        assertEquals("partial", fenced.verdict());
        assertEquals(List.of("base ref missing"), fenced.limitations());
    }

    @Test
    void rejectsMalformedTrailingDuplicateAndUnknownFields() {
        assertInvalid("empty", () -> parser.parse("  "));
        assertInvalid("must be a JSON object", () -> parser.parse("[]"));
        assertInvalid("not valid JSON", () -> parser.parse("{\"verdict\":\"pass\""));
        assertInvalid("not valid JSON", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"ok\"} extra"));
        assertInvalid("not valid JSON", () -> parser.parse(
            "{\"verdict\":\"pass\",\"verdict\":\"fail\",\"summary\":\"ok\"}"));
        assertInvalid("unknown QA report field", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"ok\",\"extra\":true}"));
    }

    @Test
    void rejectsInvalidVerdictMissingSummaryAndUnsafeBounds() {
        assertInvalid("verdict must be", () -> parser.parse(
            "{\"verdict\":\"great\",\"summary\":\"ok\"}"));
        assertInvalid("summary must be a string", () -> parser.parse(
            "{\"verdict\":\"pass\"}"));
        assertInvalid("summary must not be blank", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"  \"}"));
        assertInvalid("summary exceeds", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"" + "x".repeat(4_001) + "\"}"));
        assertInvalid("covered_behavior exceeds", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"ok\",\"covered_behavior\":["
                + String.join(",", java.util.Collections.nCopies(51, "\"x\"")) + "]}"));
        assertInvalid("evidence[0].kind must be", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"ok\",\"evidence\":[{\"kind\":{\"nested\":true}}]}"));
        assertInvalid("unknown base_reproduction field", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"ok\",\"base_reproduction\":{\"extra\":1}}"));
        assertInvalid("base_reproduction.attempted must be a boolean", () -> parser.parse(
            "{\"verdict\":\"pass\",\"summary\":\"ok\",\"base_reproduction\":{\"attempted\":\"yes\"}}"));
    }

    private static void assertInvalid(String expected, Runnable action) {
        QaResultParser.InvalidQaResultException error = assertThrows(
            QaResultParser.InvalidQaResultException.class, action::run);
        assertTrue(error.getMessage().contains(expected), error.getMessage());
    }
}
