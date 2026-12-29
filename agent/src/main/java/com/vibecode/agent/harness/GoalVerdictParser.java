package com.vibecode.agent.harness;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;

/**
 * Strict parser for the completion judge's JSON verdict (fg-161 FR1).
 *
 * <p>The judge must return exactly one JSON object with
 * {@code complete}, {@code score} (0..1) and {@code missing}. Any malformed,
 * trailing, duplicate-key or out-of-range output is rejected; callers fail
 * closed instead of accepting completion.</p>
 */
public final class GoalVerdictParser {

    static final int MAX_MISSING_CHARS = 4_000;
    static final int MAX_SUMMARY_CHARS = 8_000;

    private final ObjectMapper objectMapper = new ObjectMapper()
        .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    public Verdict parse(String raw) {
        String json = extractJson(raw);
        JsonNode root;
        try (JsonParser parser = objectMapper.getFactory().createParser(json)) {
            root = objectMapper.readTree(parser);
            if (hasTrailingContent(parser)) {
                throw invalid("goal judge output contains trailing content");
            }
        } catch (JsonProcessingException error) {
            throw invalid("goal judge output is not valid JSON");
        } catch (IOException error) {
            throw invalid("goal judge output could not be read");
        }
        if (root == null || !root.isObject()) {
            throw invalid("goal judge output must be a JSON object");
        }
        JsonNode completeNode = root.get("complete");
        if (completeNode == null || !completeNode.isBoolean()) {
            throw invalid("complete must be a boolean");
        }
        boolean complete = completeNode.asBoolean();

        JsonNode scoreNode = root.get("score");
        if (scoreNode == null || !scoreNode.isNumber()) {
            throw invalid("score must be a number between 0 and 1");
        }
        double score = scoreNode.asDouble();
        if (Double.isNaN(score) || Double.isInfinite(score) || score < 0.0 || score > 1.0) {
            throw invalid("score must be between 0 and 1");
        }

        JsonNode missingNode = root.get("missing");
        if (missingNode == null || !missingNode.isTextual()) {
            throw invalid("missing must be a string");
        }
        String missing = missingNode.asText().trim();
        if (missing.length() > MAX_MISSING_CHARS) {
            throw invalid("missing exceeds " + MAX_MISSING_CHARS + " characters");
        }
        if (!complete && missing.isEmpty()) {
            throw invalid("missing is required when complete is false");
        }
        return new Verdict(complete, score, missing);
    }

    private String extractJson(String raw) {
        if (raw == null || raw.isBlank()) {
            throw invalid("goal judge output is empty");
        }
        String text = raw.trim();
        if (text.startsWith("```")) {
            int firstNewline = text.indexOf('\n');
            if (firstNewline < 0) {
                throw invalid("fenced goal judge output has no body");
            }
            String body = text.substring(firstNewline + 1).trim();
            if (!body.endsWith("```")) {
                throw invalid("fenced goal judge output is missing its closing fence");
            }
            body = body.substring(0, body.length() - 3).trim();
            if (!body.startsWith("{")) {
                throw invalid("goal judge output must be a JSON object");
            }
            return body;
        }
        if (!text.startsWith("{")) {
            throw invalid("goal judge output must be a JSON object");
        }
        return text;
    }

    private static boolean hasTrailingContent(JsonParser parser) {
        try {
            return parser.nextToken() != null;
        } catch (IOException error) {
            return true;
        }
    }

    private static InvalidGoalVerdictException invalid(String message) {
        return new InvalidGoalVerdictException(message);
    }

    public record Verdict(boolean complete, double score, String missing) {
        public Verdict {
            missing = missing == null ? "" : missing.trim();
        }
    }

    public static final class InvalidGoalVerdictException extends RuntimeException {
        public InvalidGoalVerdictException(String message) {
            super(message);
        }
    }
}
