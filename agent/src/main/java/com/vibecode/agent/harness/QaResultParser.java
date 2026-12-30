package com.vibecode.agent.harness;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Strict parser for the behavioral QA report (fg-159 FR3/FR4).
 *
 * <p>The model output is bounded JSON with a verdict, summary, covered
 * behavior, evidence, edge cases, limitations and optional base reproduction
 * evidence. Unknown fields, trailing content, duplicate keys and oversized
 * values are rejected so malformed output fails closed to an ERROR report.</p>
 */
public final class QaResultParser {

    static final Set<String> VERDICTS = Set.of("pass", "fail", "partial", "error");
    static final Set<String> REPORT_KEYS = Set.of(
        "verdict", "summary", "covered_behavior", "evidence", "edge_cases",
        "limitations", "base_reproduction");
    static final Set<String> BASE_KEYS = Set.of(
        "attempted", "reproduced", "base_ref", "reason");
    static final int MAX_SUMMARY_CHARS = 4_000;
    static final int MAX_LIST_ITEMS = 20;
    static final int MAX_LIST_ITEM_CHARS = 1_000;
    static final int MAX_EVIDENCE_ITEMS = 20;
    static final int MAX_EVIDENCE_KEYS = 20;
    static final int MAX_EVIDENCE_VALUE_CHARS = 1_000;
    static final int MAX_REPORT_CHARS = 24_000;

    private final ObjectMapper objectMapper = new ObjectMapper()
        .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    public Report parse(String raw) {
        JsonNode root = readObject(raw);
        Set<String> seen = new LinkedHashSet<>();
        var fields = root.fieldNames();
        while (fields.hasNext()) {
            seen.add(fields.next());
        }
        for (String key : seen) {
            if (!REPORT_KEYS.contains(key)) {
                throw invalid("unknown QA report field: " + key);
            }
        }
        String verdict = requiredText(root, "verdict", "verdict", 32).toLowerCase(Locale.ROOT);
        if (!VERDICTS.contains(verdict)) {
            throw invalid("verdict must be one of: pass, fail, partial, error");
        }
        String summary = requiredText(root, "summary", "summary", MAX_SUMMARY_CHARS);
        List<String> covered = stringList(root.get("covered_behavior"), "covered_behavior");
        List<Map<String, Object>> evidence = evidence(root.get("evidence"));
        List<String> edgeCases = stringList(root.get("edge_cases"), "edge_cases");
        List<String> limitations = stringList(root.get("limitations"), "limitations");
        Map<String, Object> base = baseReproduction(root.get("base_reproduction"));
        Report report = new Report(
            verdict, summary, covered, evidence, edgeCases, limitations, base);
        try {
            if (objectMapper.writeValueAsString(report.toMap()).length() > MAX_REPORT_CHARS) {
                throw invalid("QA report exceeds " + MAX_REPORT_CHARS + " characters");
            }
        } catch (JsonProcessingException error) {
            throw invalid("QA report could not be serialized");
        }
        return report;
    }

    private JsonNode readObject(String raw) {
        String json = extractJson(raw);
        try (JsonParser parser = objectMapper.getFactory().createParser(json)) {
            JsonNode root = objectMapper.readTree(parser);
            if (parser.nextToken() != null) {
                throw invalid("QA report contains trailing content");
            }
            if (root == null || !root.isObject()) {
                throw invalid("QA report must be a JSON object");
            }
            return root;
        } catch (JsonProcessingException error) {
            throw new InvalidQaResultException("QA report is not valid JSON", error);
        } catch (IOException error) {
            throw new InvalidQaResultException("QA report could not be read", error);
        }
    }

    private static String extractJson(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            throw invalid("QA report output is empty");
        }
        String text = raw.trim();
        if (text.startsWith("```")) {
            int firstNewline = text.indexOf('\n');
            if (firstNewline < 0) throw invalid("fenced QA output has no body");
            String body = text.substring(firstNewline + 1).trim();
            if (!body.endsWith("```")) {
                throw invalid("fenced QA output is missing its closing fence");
            }
            body = body.substring(0, body.length() - 3).trim();
            if (!body.startsWith("{")) throw invalid("QA report must be a JSON object");
            return body;
        }
        if (!text.startsWith("{")) throw invalid("QA report must be a JSON object");
        return text;
    }

    private static String requiredText(JsonNode root, String field, String label, int max) {
        JsonNode value = root.get(field);
        if (value == null || value.isNull() || !value.isTextual()) {
            throw invalid(label + " must be a string");
        }
        String text = value.asText().trim();
        if (text.isEmpty()) throw invalid(label + " must not be blank");
        if (text.length() > max) throw invalid(label + " exceeds " + max + " characters");
        return text;
    }

    private static List<String> stringList(JsonNode node, String field) {
        if (node == null || node.isNull()) return List.of();
        if (!node.isArray()) throw invalid(field + " must be an array");
        if (node.size() > MAX_LIST_ITEMS) {
            throw invalid(field + " exceeds " + MAX_LIST_ITEMS + " items");
        }
        List<String> values = new ArrayList<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            if (item == null || !item.isTextual()) {
                throw invalid(field + "[" + index + "] must be a string");
            }
            String text = item.asText().trim();
            if (text.length() > MAX_LIST_ITEM_CHARS) {
                throw invalid(field + "[" + index + "] exceeds "
                    + MAX_LIST_ITEM_CHARS + " characters");
            }
            if (!text.isEmpty()) values.add(text);
        }
        return values;
    }

    private static List<Map<String, Object>> evidence(JsonNode node) {
        if (node == null || node.isNull()) return List.of();
        if (!node.isArray()) throw invalid("evidence must be an array");
        if (node.size() > MAX_EVIDENCE_ITEMS) {
            throw invalid("evidence exceeds " + MAX_EVIDENCE_ITEMS + " items");
        }
        List<Map<String, Object>> items = new ArrayList<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            if (item == null || !item.isObject()) {
                throw invalid("evidence[" + index + "] must be an object");
            }
            if (item.size() > MAX_EVIDENCE_KEYS) {
                throw invalid("evidence[" + index + "] has too many fields");
            }
            Map<String, Object> mapped = new LinkedHashMap<>();
            var fields = item.fields();
            while (fields.hasNext()) {
                var entry = fields.next();
                String key = entry.getKey();
                if (key.isBlank() || key.length() > 64) {
                    throw invalid("evidence[" + index + "] has an invalid field name");
                }
                JsonNode value = entry.getValue();
                if (value == null || value.isNull()) {
                    mapped.put(key, null);
                } else if (value.isTextual()) {
                    if (value.asText().length() > MAX_EVIDENCE_VALUE_CHARS) {
                        throw invalid("evidence[" + index + "]." + key + " exceeds "
                            + MAX_EVIDENCE_VALUE_CHARS + " characters");
                    }
                    mapped.put(key, value.asText());
                } else if (value.isNumber() || value.isBoolean()) {
                    mapped.put(key, value.isNumber() ? value.numberValue() : value.asBoolean());
                } else {
                    throw invalid("evidence[" + index + "]." + key
                        + " must be a string, number or boolean");
                }
            }
            items.add(mapped);
        }
        return items;
    }

    private static Map<String, Object> baseReproduction(JsonNode node) {
        if (node == null || node.isNull()) return Map.of();
        if (!node.isObject()) throw invalid("base_reproduction must be an object");
        Map<String, Object> mapped = new LinkedHashMap<>();
        var fields = node.fields();
        while (fields.hasNext()) {
            var entry = fields.next();
            if (!BASE_KEYS.contains(entry.getKey())) {
                throw invalid("unknown base_reproduction field: " + entry.getKey());
            }
            JsonNode value = entry.getValue();
            if (value == null || value.isNull()) {
                mapped.put(entry.getKey(), null);
            } else if ("attempted".equals(entry.getKey()) || "reproduced".equals(entry.getKey())) {
                if (!value.isBoolean()) {
                    throw invalid("base_reproduction." + entry.getKey() + " must be a boolean");
                }
                mapped.put(entry.getKey(), value.asBoolean());
            } else {
                if (!value.isTextual()) {
                    throw invalid("base_reproduction." + entry.getKey() + " must be a string");
                }
                String text = value.asText().trim();
                if (text.length() > MAX_LIST_ITEM_CHARS) {
                    throw invalid("base_reproduction." + entry.getKey()
                        + " exceeds " + MAX_LIST_ITEM_CHARS + " characters");
                }
                mapped.put(entry.getKey(), text);
            }
        }
        return mapped;
    }

    private static InvalidQaResultException invalid(String message) {
        return new InvalidQaResultException(message);
    }

    public static final class InvalidQaResultException extends RuntimeException {
        public InvalidQaResultException(String message) {
            super(message);
        }

        public InvalidQaResultException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    public record Report(
        String verdict,
        String summary,
        List<String> coveredBehavior,
        List<Map<String, Object>> evidence,
        List<String> edgeCases,
        List<String> limitations,
        Map<String, Object> baseReproduction
    ) {
        public Report {
            coveredBehavior = coveredBehavior == null ? List.of() : List.copyOf(coveredBehavior);
            evidence = evidence == null ? List.of() : List.copyOf(evidence);
            edgeCases = edgeCases == null ? List.of() : List.copyOf(edgeCases);
            limitations = limitations == null ? List.of() : List.copyOf(limitations);
            baseReproduction = baseReproduction == null
                ? Map.of()
                : Collections.unmodifiableMap(new LinkedHashMap<>(baseReproduction));
        }

        public Report withVerdict(String newVerdict, String newSummary,
                                  List<String> extraLimitations) {
            List<String> combined = new ArrayList<>(limitations);
            if (extraLimitations != null) combined.addAll(extraLimitations);
            return new Report(
                newVerdict,
                newSummary,
                coveredBehavior,
                evidence,
                edgeCases,
                combined,
                baseReproduction
            );
        }

        public Map<String, Object> toMap() {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("verdict", verdict);
            map.put("summary", summary);
            map.put("covered_behavior", coveredBehavior);
            map.put("evidence", evidence);
            map.put("edge_cases", edgeCases);
            map.put("limitations", limitations);
            map.put("base_reproduction", baseReproduction);
            return map;
        }
    }
}
