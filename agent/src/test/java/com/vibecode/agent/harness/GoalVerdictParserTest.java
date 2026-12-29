package com.vibecode.agent.harness;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class GoalVerdictParserTest {

    private final GoalVerdictParser parser = new GoalVerdictParser();

    @Test
    void parsesCompleteAndIncompleteVerdicts() {
        GoalVerdictParser.Verdict complete = parser.parse(
            "{\"complete\":true,\"score\":0.92,\"missing\":\"\"}");
        assertTrue(complete.complete());
        assertEquals(0.92, complete.score());
        assertEquals("", complete.missing());

        GoalVerdictParser.Verdict incomplete = parser.parse(
            "{\"complete\":false,\"score\":0,\"missing\":\"FR1 tests were not run\"}");
        assertFalse(incomplete.complete());
        assertEquals(0.0, incomplete.score());
        assertEquals("FR1 tests were not run", incomplete.missing());
    }

    @Test
    void acceptsOneFencedJsonObject() {
        GoalVerdictParser.Verdict verdict = parser.parse("""
            ```json
            {"complete": true, "score": 1, "missing": ""}
            ```
            """);
        assertTrue(verdict.complete());
        assertEquals(1.0, verdict.score());
    }

    @Test
    void rejectsEmptyMalformedTrailingAndDuplicateKeys() {
        assertInvalid("empty", () -> parser.parse("  "));
        assertInvalid("must be a JSON object", () -> parser.parse("[1]"));
        assertInvalid("not valid JSON", () -> parser.parse("{\"complete\":true,"));
        assertInvalid("trailing content", () -> parser.parse(
            "{\"complete\":true,\"score\":1,\"missing\":\"\"} extra"));
        assertInvalid("not valid JSON", () -> parser.parse(
            "{\"complete\":true,\"complete\":false,\"score\":1,\"missing\":\"\"}"));
    }

    @Test
    void rejectsSchemaViolationsAndUnsafeValues() {
        assertInvalid("complete must be a boolean", () -> parser.parse(
            "{\"complete\":\"yes\",\"score\":1,\"missing\":\"\"}"));
        assertInvalid("score must be a number", () -> parser.parse(
            "{\"complete\":true,\"score\":\"1\",\"missing\":\"\"}"));
        assertInvalid("score must be between 0 and 1", () -> parser.parse(
            "{\"complete\":true,\"score\":1.1,\"missing\":\"\"}"));
        assertInvalid("score must be between 0 and 1", () -> parser.parse(
            "{\"complete\":false,\"score\":-0.1,\"missing\":\"x\"}"));
        assertInvalid("missing must be a string", () -> parser.parse(
            "{\"complete\":true,\"score\":1,\"missing\":null}"));
        assertInvalid("missing is required when complete is false", () -> parser.parse(
            "{\"complete\":false,\"score\":0.5,\"missing\":\"  \"}"));
        assertInvalid("missing exceeds", () -> parser.parse(
            "{\"complete\":false,\"score\":0.5,\"missing\":\"" + "x".repeat(4_001) + "\"}"));
    }

    private static void assertInvalid(String expected, Runnable action) {
        GoalVerdictParser.InvalidGoalVerdictException error = assertThrows(
            GoalVerdictParser.InvalidGoalVerdictException.class, action::run);
        assertTrue(error.getMessage().contains(expected), error.getMessage());
    }
}
