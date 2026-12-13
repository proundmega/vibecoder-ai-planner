package com.vibecode.agent.harness;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Parses the fg-52 spec-review and estimator output.
 *
 * <p>Validation is strict and fails closed: fenced output, trailing content, a
 * missing required field, an unknown verdict/severity or an out-of-range
 * score rejects the whole pass. An {@code approve} verdict with a blocking
 * finding is invalid, matching the backend rule. The model cannot smuggle
 * extra policy or evidence: the caller owns the revision and the backend owns
 * the gates.</p>
 */
public final class AutonomyResultParser {

    static final Set<String> VERDICTS = Set.of("approve", "request_changes");
    static final Set<String> SEVERITIES = Set.of("blocking", "warning", "info");
    static final int MAX_TEXT_CHARS = 8_000;
    static final int MAX_MESSAGE_CHARS = 4_000;
    static final int MAX_SECTION_CHARS = 120;
    static final int MAX_SUGGESTION_CHARS = 4_000;
    static final int MAX_RATIONALE_CHARS = 8_000;
    static final int MAX_FINDINGS = 200;
    static final int MAX_MISSING_INFO = 100;
    static final int MAX_MISSING_INFO_ITEM = 2_000;
    static final int MAX_SIGNALS_CHARS = 20_000;

    private final ObjectMapper objectMapper = new ObjectMapper()
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
        .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    public Review parseReview(String raw) {
        JsonNode root = readObject(raw, "spec review");
        String verdict = requiredText(root, "verdict", "verdict", 64);
        if (!VERDICTS.contains(verdict)) {
            throw invalid("verdict must be one of: approve, request_changes");
        }
        JsonNode findingsNode = root.get("findings");
        if (findingsNode == null || findingsNode.isNull()) {
            throw invalid("findings is required");
        }
        List<Finding> findings = parseFindings(findingsNode);
        if ("approve".equals(verdict)
            && findings.stream().anyMatch(finding -> "blocking".equals(finding.severity()))) {
            throw invalid("an approve verdict cannot contain blocking findings");
        }
        return new Review(verdict, findings);
    }

    public Assessment parseAssessment(String raw) {
        JsonNode root = readObject(raw, "assessment");
        int effort = requiredScore(root, "effort");
        int risk = requiredScore(root, "risk");
        double confidence = requiredConfidence(root);
        Map<String, Object> signals = requiredSignals(root);
        List<String> missingInfo = requiredStringArray(
            root.get("missingInfo"), "missingInfo", MAX_MISSING_INFO, MAX_MISSING_INFO_ITEM);
        String rationale = requiredText(
            root, "rationale", "rationale", MAX_RATIONALE_CHARS);
        return new Assessment(effort, risk, confidence, signals, missingInfo, rationale);
    }

    private JsonNode readObject(String raw, String label) {
        String json = extractJson(raw, label);
        try (JsonParser parser = objectMapper.getFactory().createParser(json)) {
            JsonNode root = objectMapper.readTree(parser);
            if (hasTrailingContent(parser)) {
                throw invalid(label + " output contains trailing content");
            }
            if (root == null || !root.isObject()) {
                throw invalid(label + " output must be a JSON object");
            }
            return root;
        } catch (JsonProcessingException error) {
            throw new InvalidAutonomyOutputException(
                label + " output is not valid JSON", error);
        } catch (IOException error) {
            throw new InvalidAutonomyOutputException(
                label + " output could not be read", error);
        }
    }

    private static boolean hasTrailingContent(JsonParser parser) {
        try {
            return parser.nextToken() != null;
        } catch (IOException error) {
            return true;
        }
    }

    private static String extractJson(String raw, String label) {
        if (raw == null || raw.trim().isEmpty()) {
            throw invalid(label + " output is empty");
        }
        String text = raw.trim();
        if (text.startsWith("```")) {
            int firstNewline = text.indexOf('\n');
            if (firstNewline < 0) {
                throw invalid(label + " fenced output has no body");
            }
            String body = text.substring(firstNewline + 1).trim();
            if (!body.endsWith("```")) {
                throw invalid(label + " fenced output is missing its closing fence");
            }
            body = body.substring(0, body.length() - 3).trim();
            if (!body.startsWith("{")) {
                throw invalid(label + " output must be a JSON object");
            }
            return body;
        }
        if (!text.startsWith("{")) {
            throw invalid(label + " output must be a JSON object");
        }
        return text;
    }

    private List<Finding> parseFindings(JsonNode node) {
        if (!node.isArray()) {
            throw invalid("findings must be an array");
        }
        if (node.size() > MAX_FINDINGS) {
            throw invalid("findings exceeds " + MAX_FINDINGS + " entries");
        }
        List<Finding> findings = new ArrayList<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            String label = "findings[" + index + "]";
            if (item == null || !item.isObject()) {
                throw invalid(label + " must be an object");
            }
            String severity = optionalText(item.get("severity"), label + ".severity", 64);
            if (severity == null) {
                severity = "warning";
            }
            if (!SEVERITIES.contains(severity)) {
                throw invalid(label + ".severity must be one of: blocking, warning, info");
            }
            String message = requiredText(
                item, "message", label + ".message", MAX_MESSAGE_CHARS);
            String section = optionalText(
                item.get("section"), label + ".section", MAX_SECTION_CHARS);
            String suggestion = optionalText(
                item.get("suggestion"), label + ".suggestion", MAX_SUGGESTION_CHARS);
            findings.add(new Finding(severity, section, message, suggestion));
        }
        return findings;
    }

    private int requiredScore(JsonNode root, String field) {
        JsonNode node = root.get(field);
        if (node == null || !node.isIntegralNumber() || !node.canConvertToInt()) {
            throw invalid(field + " must be an integer between 0 and 100");
        }
        int value = node.asInt();
        if (value < 0 || value > 100) {
            throw invalid(field + " must be an integer between 0 and 100");
        }
        return value;
    }

    private static double requiredConfidence(JsonNode root) {
        JsonNode node = root.get("confidence");
        if (node == null || !node.isNumber()) {
            throw invalid("confidence must be between 0 and 1");
        }
        double value = node.asDouble();
        if (!Double.isFinite(value) || value < 0 || value > 1) {
            throw invalid("confidence must be between 0 and 1");
        }
        return Math.round(value * 100.0) / 100.0;
    }

    private Map<String, Object> requiredSignals(JsonNode root) {
        JsonNode node = root.get("signals");
        if (node == null || !node.isObject()) {
            throw invalid("signals must be an object");
        }
        Map<String, Object> signals = objectMapper.convertValue(
            node, new TypeReference<Map<String, Object>>() {});
        try {
            if (objectMapper.writeValueAsString(signals).length() > MAX_SIGNALS_CHARS) {
                throw invalid("signals exceeds " + MAX_SIGNALS_CHARS + " characters");
            }
        } catch (JsonProcessingException error) {
            throw invalid("signals could not be read");
        }
        return signals;
    }

    private static List<String> requiredStringArray(
        JsonNode node,
        String field,
        int maxItems,
        int maxItemChars
    ) {
        if (node == null || node.isNull()) {
            throw invalid(field + " is required");
        }
        if (!node.isArray()) {
            throw invalid(field + " must be an array");
        }
        if (node.size() > maxItems) {
            throw invalid(field + " exceeds " + maxItems + " entries");
        }
        List<String> values = new ArrayList<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            if (item == null || !item.isTextual()) {
                throw invalid(field + "[" + index + "] must be a string");
            }
            String value = item.asText().trim();
            if (value.isEmpty()) {
                throw invalid(field + "[" + index + "] must not be blank");
            }
            if (value.length() > maxItemChars) {
                throw invalid(field + "[" + index + "] exceeds " + maxItemChars + " characters");
            }
            values.add(value);
        }
        return values;
    }

    private static String requiredText(
        JsonNode node,
        String field,
        String label,
        int max
    ) {
        String value = optionalText(node.get(field), label, max);
        if (value == null) {
            throw invalid(label + " is required");
        }
        return value;
    }

    private static String optionalText(JsonNode node, String label, int max) {
        if (node == null || node.isNull()) {
            return null;
        }
        if (!node.isTextual()) {
            throw invalid(label + " must be a string");
        }
        String value = node.asText().trim();
        if (value.isEmpty()) {
            return null;
        }
        if (value.length() > max) {
            throw invalid(label + " exceeds " + max + " characters");
        }
        return value;
    }

    private static InvalidAutonomyOutputException invalid(String message) {
        return new InvalidAutonomyOutputException(message);
    }

    public record Finding(String severity, String section, String message, String suggestion) {
    }

    public record Review(String verdict, List<Finding> findings) {
        public Review {
            findings = findings == null ? List.of() : List.copyOf(findings);
        }
    }

    public record Assessment(
        int effort,
        int risk,
        double confidence,
        Map<String, Object> signals,
        List<String> missingInfo,
        String rationale
    ) {
        public Assessment {
            signals = signals == null
                ? Map.of()
                : Collections.unmodifiableMap(new LinkedHashMap<>(signals));
            missingInfo = missingInfo == null ? List.of() : List.copyOf(missingInfo);
        }
    }

    /** Invalid model output; the caller must not persist anything. */
    public static final class InvalidAutonomyOutputException extends RuntimeException {
        InvalidAutonomyOutputException(String message) {
            super(message);
        }

        InvalidAutonomyOutputException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
