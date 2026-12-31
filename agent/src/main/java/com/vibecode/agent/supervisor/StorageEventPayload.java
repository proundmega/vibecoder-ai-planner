package com.vibecode.agent.supervisor;

import com.vibecode.agent.harness.HarnessPayloadRedactor;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * fg-180: storage event schema guard. Every supervisor storage event carries
 * cumulative counters, optional host free byte/inode values and redacted,
 * bounded strings; it never carries a credential or unbounded OS/Docker output.
 */
final class StorageEventPayload {

    private static final int MAX_STRING = 256;
    private static final int MAX_ITEMS = 64;

    private StorageEventPayload() {
    }

    static Map<String, Object> enrich(
        Map<String, Object> payload,
        Map<String, Long> counters,
        StorageUsage sample
    ) {
        Map<String, Object> enriched = new LinkedHashMap<>();
        if (payload != null) {
            enriched.putAll(payload);
        }
        if (!enriched.containsKey("counters")) {
            enriched.put("counters", counters == null ? new LinkedHashMap<String, Object>() : new LinkedHashMap<>(counters));
        }
        if (sample != null) {
            if (sample.diskAvailable() && sample.freeBytes() >= 0) {
                enriched.putIfAbsent("freeBytes", sample.freeBytes());
            }
            if (sample.inodeAvailable() && sample.freeInodes() >= 0) {
                enriched.putIfAbsent("freeInodes", sample.freeInodes());
            }
            if (sample.warning() != null && !sample.warning().isBlank()) {
                enriched.putIfAbsent("warning", sample.warning());
            }
        }
        Map<String, Object> redacted = HarnessPayloadRedactor.redact(enriched);
        return sanitize(redacted, 0);
    }

    private static Map<String, Object> sanitize(Map<?, ?> input, int depth) {
        Map<String, Object> safe = new LinkedHashMap<>();
        int count = 0;
        for (Map.Entry<?, ?> entry : input.entrySet()) {
            if (count++ >= MAX_ITEMS) break;
            String key = String.valueOf(entry.getKey());
            safe.put(key, sanitizeValue(entry.getValue(), depth + 1));
        }
        return safe;
    }

    private static Object sanitizeValue(Object value, int depth) {
        if (value == null) return null;
        if (depth > 8) return "[TRUNCATED: max depth]";
        if (value instanceof String text) {
            return text.length() <= MAX_STRING ? text : text.substring(0, MAX_STRING);
        }
        if (value instanceof Double number) {
            return Double.isFinite(number) ? number : null;
        }
        if (value instanceof Float number) {
            return Float.isFinite(number) ? number : null;
        }
        if (value instanceof Number || value instanceof Boolean) {
            return value;
        }
        if (value instanceof Map<?, ?> map) {
            return sanitize(map, depth);
        }
        if (value instanceof Iterable<?> iterable) {
            List<Object> list = new ArrayList<>();
            int count = 0;
            for (Object item : iterable) {
                if (count++ >= MAX_ITEMS) {
                    list.add("[TRUNCATED: max items]");
                    break;
                }
                list.add(sanitizeValue(item, depth + 1));
            }
            return list;
        }
        return "[UNSUPPORTED]";
    }
}
