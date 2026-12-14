package com.vibecode.agent.harness;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AutonomyResultParserTest {

    private final AutonomyResultParser parser = new AutonomyResultParser();

    @Test
    void parsesAStructuredReview() {
        AutonomyResultParser.Review review = parser.parseReview("""
            {"verdict":"request_changes","summary":"Needs work","findings":[
              {"severity":"blocking","section":"Test plan","message":"No tests",
               "suggestion":"Add a route test"},
              {"message":"Missing rollback note"}
            ]}
            """);

        assertEquals("request_changes", review.verdict());
        assertEquals(2, review.findings().size());
        assertEquals("blocking", review.findings().get(0).severity());
        assertEquals("Test plan", review.findings().get(0).section());
        assertEquals("Add a route test", review.findings().get(0).suggestion());
        assertEquals("warning", review.findings().get(1).severity());
    }

    @Test
    void rejectsAnApproveWithBlockingFindings() {
        AutonomyResultParser.InvalidAutonomyOutputException error = assertThrows(
            AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseReview("""
                {"verdict":"approve","findings":[
                  {"severity":"blocking","message":"Still broken"}
                ]}
                """));

        assertTrue(error.getMessage().contains("blocking"));
    }

    @Test
    void rejectsAnUnknownVerdictAndTrailingContent() {
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseReview("{\"verdict\":\"merge\",\"findings\":[]}"));
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseReview("{\"verdict\":\"approve\",\"findings\":[]} {}"));
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseReview("not json"));
    }

    @Test
    void rejectsAMissingFindingsArray() {
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseReview("{\"verdict\":\"approve\"}"));
    }

    @Test
    void acceptsFencedJson() {
        AutonomyResultParser.Review review = parser.parseReview("""
            ```json
            {"verdict":"approve","findings":[]}
            ```
            """);

        assertEquals("approve", review.verdict());
        assertTrue(review.findings().isEmpty());
    }

    @Test
    void parsesAStructuredAssessment() {
        AutonomyResultParser.Assessment assessment = parser.parseAssessment("""
            {"effort":40,"risk":20,"confidence":0.8,
             "signals":{"files":3,"auth":false},
             "missingInfo":["Which commands run the tests"],
             "rationale":"Three affected files and no migration."}
            """);

        assertEquals(40, assessment.effort());
        assertEquals(20, assessment.risk());
        assertEquals(0.8, assessment.confidence());
        assertEquals(3, assessment.signals().get("files"));
        assertEquals(false, assessment.signals().get("auth"));
        assertEquals(1, assessment.missingInfo().size());
        assertTrue(assessment.rationale().contains("Three affected files"));
    }

    @Test
    void rejectsOutOfRangeScoresAndConfidence() {
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseAssessment(baseAssessment("\"effort\":101")));
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseAssessment(baseAssessment("\"effort\":-1")));
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseAssessment(baseAssessment("\"confidence\":1.5")));
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseAssessment(baseAssessment("\"confidence\":\"high\"")));
    }

    @Test
    void rejectsMissingSignalsOrRationale() {
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseAssessment("""
                {"effort":10,"risk":10,"confidence":0.9,"missingInfo":[],
                 "rationale":"Small change"}
                """));
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseAssessment("""
                {"effort":10,"risk":10,"confidence":0.9,"signals":{},"missingInfo":[],
                 "rationale":"   "}
                """));
    }

    @Test
    void boundsTheMissingInfoList() {
        String items = String.join(",", java.util.Collections.nCopies(
            AutonomyResultParser.MAX_MISSING_INFO + 1, "\"item\""));
        assertThrows(AutonomyResultParser.InvalidAutonomyOutputException.class,
            () -> parser.parseAssessment(
                baseAssessment("\"missingInfo\":[" + items + "]")));
    }

    private String baseAssessment(String fieldOverride) {
        String defaults =
            "\"effort\":10,\"risk\":10,\"confidence\":0.9,\"signals\":{},"
                + "\"missingInfo\":[],\"rationale\":\"Small change\"";
        String joined = fieldOverride.split(":", 2)[0].replace("\"", "");
        return "{" + defaults.replaceFirst(
            "\"" + joined + "\":[^,}]*", fieldOverride) + "}";
    }

    @Test
    void signalsAreCopiedWithoutNullsBreakingTheRecord() {
        AutonomyResultParser.Assessment assessment = parser.parseAssessment("""
            {"effort":10,"risk":10,"confidence":0.9,
             "signals":{"optional":null},"missingInfo":[],
             "rationale":"Small change"}
            """);

        assertTrue(assessment.signals().containsKey("optional"));
        assertNull(assessment.signals().get("optional"));
    }
}
