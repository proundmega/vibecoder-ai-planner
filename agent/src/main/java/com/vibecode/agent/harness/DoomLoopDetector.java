package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.JsonNode;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Supervisor-side stuck-pattern policy (fg-55 FR5, fg-160).
 *
 * <p>OpenCode's own {@code doom_loop} action is denied because it is V1-only
 * and not a V2 action. The supervisor hashes each tool call as
 * {@code sha256(tool + "\n" + canonicalJson(args))}, counts consecutive equal
 * signatures, and also detects repeated action-error cycles, alternating
 * ping-pong calls, assistant monologue streaks and repeated context-window
 * errors. At a configured threshold it asks a human; a human "continue"
 * resets every pattern, and exceeding the continue cap aborts the run. Budget
 * and tool-call caps remain authoritative.</p>
 */
public final class DoomLoopDetector {

    public enum Decision {
        NONE,
        ESCALATE,
        ABORT
    }

    public static final String PATTERN_REPEATED = "repeated_tool_call";
    public static final String PATTERN_ERROR_REPEAT = "action_error_repeat";
    public static final String PATTERN_PINGPONG = "alternating_ping_pong";
    public static final String PATTERN_MONOLOGUE = "assistant_monologue";
    public static final String PATTERN_CONTEXT_ERROR = "context_window_error_repeat";

    private static final int MAX_TRACKED_CALLS = 10_000;
    private static final int MAX_ERROR_SIGNATURES = 256;

    private final int maxRepeats;
    private final int maxContinues;
    private final int errorRepeatMax;
    private final int pingPongCycles;
    private final int monologueMax;
    private final int contextErrorMax;

    private final Set<String> seenCallIds = new LinkedHashSet<>();
    private final Map<String, String> callSignatures = new LinkedHashMap<>();
    private final Set<String> seenErrorCallIds = new LinkedHashSet<>();
    private final Set<String> userMessageIds = new LinkedHashSet<>();
    private final Map<String, Integer> errorStreaks = new LinkedHashMap<>();
    private final Deque<String> recentSignatures = new ArrayDeque<>();

    private String lastSignature;
    private String lastTool;
    private String lastCallId;
    private int repeats;
    private int continues;
    private boolean escalated;

    private boolean errorLatched;
    private boolean pingPongLatched;
    private boolean monologueLatched;
    private boolean contextErrorLatched;

    private int monologueCount;
    private String lastMonologueMessageKey;
    private int contextErrorCount;

    private String lastPattern = "";
    private String lastReason = "";

    public DoomLoopDetector(int maxRepeats, int maxContinues) {
        this(maxRepeats, maxContinues, HarnessConfig.StuckPatternConfig.defaults());
    }

    public DoomLoopDetector(
        int maxRepeats,
        int maxContinues,
        HarnessConfig.StuckPatternConfig stuckPatterns
    ) {
        this(maxRepeats, maxContinues,
            stuckPatterns == null ? HarnessConfig.StuckPatternConfig.DEFAULT_ERROR_REPEAT_MAX
                : stuckPatterns.errorRepeatMax(),
            stuckPatterns == null ? HarnessConfig.StuckPatternConfig.DEFAULT_PINGPONG_CYCLES
                : stuckPatterns.pingPongCycles(),
            stuckPatterns == null ? HarnessConfig.StuckPatternConfig.DEFAULT_MONOLOGUE_MAX
                : stuckPatterns.monologueMax(),
            stuckPatterns == null ? HarnessConfig.StuckPatternConfig.DEFAULT_CONTEXT_ERROR_MAX
                : stuckPatterns.contextErrorMax());
        if (stuckPatterns != null) {
            stuckPatterns.validate();
        }
    }

    public DoomLoopDetector(
        int maxRepeats,
        int maxContinues,
        int errorRepeatMax,
        int pingPongCycles,
        int monologueMax,
        int contextErrorMax
    ) {
        this.maxRepeats = Math.max(1, maxRepeats);
        this.maxContinues = Math.max(1, maxContinues);
        this.errorRepeatMax = requireThreshold(errorRepeatMax, "errorRepeatMax");
        this.pingPongCycles = requireThreshold(pingPongCycles, "pingPongCycles");
        this.monologueMax = requireThreshold(monologueMax, "monologueMax");
        this.contextErrorMax = requireThreshold(contextErrorMax, "contextErrorMax");
    }

    private static int requireThreshold(int value, String name) {
        if (value < 0 || value > HarnessConfig.StuckPatternConfig.MAX_THRESHOLD) {
            throw new IllegalArgumentException(
                name + " must be between 0 and "
                    + HarnessConfig.StuckPatternConfig.MAX_THRESHOLD);
        }
        return value;
    }

    /**
     * Record one event. Tool calls contribute to tool patterns; assistant text
     * and error events contribute to monologue/context-window patterns. The
     * first decision to cross a threshold wins; while a pattern is latched for
     * the current escalation, subsequent events return NONE until the human or
     * new progress resets it.
     */
    public synchronized Decision observe(HarnessEvent event) {
        if (event == null) {
            return Decision.NONE;
        }
        rememberMessageRole(event);
        OpenCodeUsage.ToolCall call = OpenCodeUsage.toolCall(event.payload());
        if (call != null) {
            return observeTool(event, call);
        }
        if (contextErrorMax > 0 && isContextWindowError(event)) {
            contextErrorCount++;
            if (contextErrorCount >= contextErrorMax && !contextErrorLatched) {
                contextErrorLatched = true;
                lastPattern = PATTERN_CONTEXT_ERROR;
                lastReason = "repeated context-window errors";
                return Decision.ESCALATE;
            }
            return Decision.NONE;
        }
        if (isAssistantText(event)) {
            return observeAssistantMessage(event);
        }
        return Decision.NONE;
    }

    private Decision observeTool(HarnessEvent event, OpenCodeUsage.ToolCall call) {
        String callId = call.callId() == null || call.callId().isBlank()
            ? null : call.callId();
        String signature;
        if (callId != null && callSignatures.containsKey(callId)) {
            signature = callSignatures.get(callId);
        } else {
            signature = signature(event);
        }
        if (signature == null) {
            return Decision.NONE;
        }
        if (callId != null && !callSignatures.containsKey(callId)) {
            rememberCallSignature(callId, signature);
        }
        boolean newInvocation = callId == null || rememberCallId(callId);
        lastTool = call.tool();
        lastCallId = call.callId();

        if (!newInvocation) {
            // Lifecycle updates never double-count an invocation, but a
            // running -> error update is the only failure outcome we see.
            if (call.failed()) {
                return observeToolFailure(event, signature, call);
            }
            return Decision.NONE;
        }

        // Tool progress resets monologue and successful-progress context error
        // streaks; a failed invocation can itself be a context-window error.
        monologueCount = 0;
        lastMonologueMessageKey = null;
        monologueLatched = false;
        boolean successfulOutcome = isSuccessfulOutcome(event, call);
        if (successfulOutcome) {
            contextErrorCount = 0;
            contextErrorLatched = false;
            errorStreaks.remove(signature);
        }

        if (signature.equals(lastSignature)) {
            repeats++;
        } else {
            repeats = 1;
            escalated = false;
        }
        lastSignature = signature;

        Decision pingPong = observePingPong(signature);
        if (pingPong != Decision.NONE) {
            return pingPong;
        }

        if (call.failed()) {
            Decision failure = observeToolFailure(event, signature, call);
            if (failure != Decision.NONE) {
                return failure;
            }
        }
        if (repeats >= maxRepeats && !escalated) {
            escalated = true;
            lastPattern = PATTERN_REPEATED;
            lastReason = "repeated identical tool call";
            return Decision.ESCALATE;
        }
        return Decision.NONE;
    }

    private static boolean isSuccessfulOutcome(
        HarnessEvent event,
        OpenCodeUsage.ToolCall call
    ) {
        if (call == null || call.failed()) {
            return false;
        }
        JsonNode payload = event == null ? null : event.payload();
        if (payload == null) {
            return false;
        }
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        String status = firstText(part.path("state"), "status");
        if (status == null) {
            status = firstText(part, "status");
        }
        if (status == null) {
            status = firstText(payload.path("data"), "status");
        }
        if (status == null) {
            status = firstText(payload, "status");
        }
        if (status != null) {
            String normalized = status.toLowerCase(Locale.ROOT);
            return "completed".equals(normalized) || "success".equals(normalized)
                || "succeeded".equals(normalized) || "done".equals(normalized);
        }
        String type = event.type() == null ? "" : event.type().toLowerCase(Locale.ROOT);
        return type.endsWith(".success") || type.endsWith(".succeeded");
    }

    private Decision observeToolFailure(
        HarnessEvent event,
        String signature,
        OpenCodeUsage.ToolCall call
    ) {
        if (!rememberErrorCall(call.callId())) {
            return Decision.NONE;
        }
        if (contextErrorMax > 0 && isContextWindowError(event)) {
            contextErrorCount++;
            if (contextErrorCount >= contextErrorMax && !contextErrorLatched) {
                contextErrorLatched = true;
                lastPattern = PATTERN_CONTEXT_ERROR;
                lastReason = "repeated context-window errors";
                return Decision.ESCALATE;
            }
            return Decision.NONE;
        }
        if (errorRepeatMax <= 0) {
            return Decision.NONE;
        }
        int count = errorStreaks.getOrDefault(signature, 0) + 1;
        errorStreaks.put(signature, count);
        trimMap(errorStreaks, MAX_ERROR_SIGNATURES);
        if (count >= errorRepeatMax && !errorLatched) {
            errorLatched = true;
            lastPattern = PATTERN_ERROR_REPEAT;
            lastReason = "same action repeatedly errored";
            return Decision.ESCALATE;
        }
        return Decision.NONE;
    }

    private Decision observePingPong(String signature) {
        if (pingPongCycles <= 0) {
            return Decision.NONE;
        }
        int needed = pingPongCycles * 2;
        recentSignatures.addLast(signature);
        while (recentSignatures.size() > needed) {
            recentSignatures.removeFirst();
        }
        if (!alternatingTail()) {
            pingPongLatched = false;
            recentSignatures.clear();
            recentSignatures.addLast(signature);
            return Decision.NONE;
        }
        if (recentSignatures.size() >= needed && !pingPongLatched) {
            pingPongLatched = true;
            lastPattern = PATTERN_PINGPONG;
            lastReason = "two actions alternating";
            lastSignature = signature;
            return Decision.ESCALATE;
        }
        return Decision.NONE;
    }

    private boolean alternatingTail() {
        if (recentSignatures.size() < 3) {
            return true;
        }
        Iterator<String> iterator = recentSignatures.iterator();
        String a = iterator.next();
        String b = iterator.next();
        if (a.equals(b)) {
            return false;
        }
        int position = 2;
        while (iterator.hasNext()) {
            String next = iterator.next();
            String expected = position % 2 == 0 ? a : b;
            if (!next.equals(expected)) {
                return false;
            }
            position++;
        }
        return true;
    }

    private void rememberMessageRole(HarnessEvent event) {
        JsonNode payload = event == null ? null : event.payload();
        if (payload == null) {
            return;
        }
        JsonNode info = payload.path("properties").path("info");
        if (!info.isObject()) {
            info = payload.path("info");
        }
        if (!info.isObject()) {
            return;
        }
        String id = firstText(info, "id", "messageID", "messageId");
        String role = firstText(info, "role");
        if (id != null && "user".equalsIgnoreCase(role)) {
            userMessageIds.add(id);
            if (userMessageIds.size() > MAX_TRACKED_CALLS) {
                evictOne(userMessageIds);
            }
        }
    }

    private Decision observeAssistantMessage(HarnessEvent event) {
        if (monologueMax <= 0) {
            return Decision.NONE;
        }
        String key = assistantMessageKey(event);
        if (key != null && userMessageIds.contains(key)) {
            return Decision.NONE;
        }
        if (key != null && key.equals(lastMonologueMessageKey)) {
            return Decision.NONE;
        }
        lastMonologueMessageKey = key;
        monologueCount++;
        if (monologueCount >= monologueMax && !monologueLatched) {
            monologueLatched = true;
            lastPattern = PATTERN_MONOLOGUE;
            lastReason = "consecutive assistant messages without tool progress";
            return Decision.ESCALATE;
        }
        return Decision.NONE;
    }

    /** The human chose continue: reset every pattern window and enforce the cap. */
    public synchronized Decision continueAfterHuman() {
        continues++;
        if (continues >= maxContinues) {
            // Keep the last trigger diagnostics intact so the continue-cap
            // abort event identifies the real pattern/tool/count.
            return Decision.ABORT;
        }
        lastSignature = null;
        lastTool = null;
        lastCallId = null;
        repeats = 0;
        escalated = false;
        errorLatched = false;
        pingPongLatched = false;
        monologueLatched = false;
        contextErrorLatched = false;
        errorStreaks.clear();
        userMessageIds.clear();
        recentSignatures.clear();
        monologueCount = 0;
        lastMonologueMessageKey = null;
        contextErrorCount = 0;
        lastPattern = "";
        lastReason = "";
        return Decision.NONE;
    }

    /** The human chose abort. */
    public synchronized Decision abort() {
        return Decision.ABORT;
    }

    public synchronized int continues() {
        return continues;
    }

    public synchronized String signature(HarnessEvent event) {
        if (event == null || !event.isToolEvent()) {
            return null;
        }
        OpenCodeUsage.ToolCall tool = OpenCodeUsage.toolCall(event.payload());
        String name = tool == null ? null : tool.tool();
        if (name == null || name.isBlank()) {
            return null;
        }
        JsonNode args = event.payload() == null
            ? null
            : event.payload().path("properties").path("part").path("state").path("input");
        if (args == null || args.isMissingNode() || args.isNull()) {
            args = event.payload() == null
                ? null
                : event.payload().path("part").path("state").path("input");
        }
        return sha256(name + "\n" + canonical(args));
    }

    private boolean rememberCallId(String callId) {
        if (!seenCallIds.add(callId)) {
            return false;
        }
        if (seenCallIds.size() > MAX_TRACKED_CALLS) {
            evictOne(seenCallIds);
        }
        return true;
    }

    private boolean rememberErrorCall(String callId) {
        if (callId == null || callId.isBlank()) {
            return true;
        }
        if (!seenErrorCallIds.add(callId)) {
            return false;
        }
        if (seenErrorCallIds.size() > MAX_TRACKED_CALLS) {
            evictOne(seenErrorCallIds);
        }
        return true;
    }

    private void rememberCallSignature(String callId, String signature) {
        callSignatures.put(callId, signature);
        if (callSignatures.size() > MAX_TRACKED_CALLS) {
            evictOne(callSignatures);
        }
    }

    private static <T> void evictOne(Set<T> set) {
        Iterator<T> oldest = set.iterator();
        if (oldest.hasNext()) {
            oldest.next();
            oldest.remove();
        }
    }

    private static <K, V> void evictOne(Map<K, V> map) {
        Iterator<K> oldest = map.keySet().iterator();
        if (oldest.hasNext()) {
            oldest.next();
            oldest.remove();
        }
    }

    private static void trimMap(Map<String, Integer> map, int max) {
        while (map.size() > max) {
            evictOne(map);
        }
    }

    private static boolean isAssistantText(HarnessEvent event) {
        JsonNode payload = event.payload();
        if (payload == null) {
            return false;
        }
        String role = firstText(payload.path("properties").path("info"), "role");
        if (role == null) {
            role = firstText(payload.path("info"), "role");
        }
        if (role != null && !"assistant".equalsIgnoreCase(role)) {
            return false;
        }
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        if (part.isObject()) {
            String type = part.path("type").asText("");
            if (!type.isBlank() && !"text".equalsIgnoreCase(type)) {
                return false;
            }
            JsonNode text = part.path("text");
            if (text.isTextual() && !text.asText().isBlank()) {
                return true;
            }
        }
        String type = event.type();
        if ("session.text.ended".equals(type)
            || "session.text.ended".equals(payload.path("type").asText(""))) {
            return !payload.path("data").path("text").asText("").isBlank();
        }
        return false;
    }

    private static String assistantMessageKey(HarnessEvent event) {
        JsonNode payload = event.payload();
        if (payload == null) {
            return null;
        }
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        String key = firstText(part, "messageID", "messageId", "message_id");
        if (key == null) {
            key = firstText(part, "id");
        }
        if (key == null) {
            key = firstText(payload.path("properties").path("info"), "id");
        }
        if (key == null) {
            key = firstText(payload.path("info"), "id");
        }
        if (key == null) {
            key = firstText(payload.path("data"),
                "assistantMessageID", "messageID", "messageId");
        }
        return key;
    }

    private static boolean isContextWindowError(HarnessEvent event) {
        JsonNode payload = event.payload();
        if (payload == null) {
            return false;
        }
        String type = (event.type() == null ? "" : event.type()).toLowerCase(Locale.ROOT);
        String payloadType = payload.path("type").asText("").toLowerCase(Locale.ROOT);
        OpenCodeUsage.ToolCall call = OpenCodeUsage.toolCall(payload);
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        String errorStatus = firstText(part.path("state"), "status");
        if (errorStatus == null) {
            errorStatus = firstText(part, "status");
        }
        if (errorStatus == null) {
            errorStatus = firstText(payload.path("data"), "status");
        }
        boolean statusFailed = errorStatus != null
            && ("error".equalsIgnoreCase(errorStatus) || "failed".equalsIgnoreCase(errorStatus));
        boolean errorLike = event.isError() || type.contains("error") || type.contains("failed")
            || payloadType.contains("error") || payloadType.contains("failed")
            || statusFailed
            || (call != null && call.failed())
            || hasErrorField(payload)
            || hasInfoError(payload);
        // Ordinary assistant/user text can mention "context length" without
        // being an error; only inspect error-bearing events/fields.
        if (!errorLike) {
            return false;
        }

        List<String> candidates = new ArrayList<>();
        addStrings(candidates, payload.path("error"), 0);
        addStrings(candidates, payload.path("properties").path("error"), 0);
        addStrings(candidates, payload.path("properties").path("info").path("error"), 0);
        addStrings(candidates, payload.path("info").path("error"), 0);
        addStrings(candidates, payload.path("data").path("error"), 0);
        addStrings(candidates, payload.path("properties").path("part").path("state").path("error"), 0);
        addStrings(candidates, payload.path("part").path("state").path("error"), 0);
        addStrings(candidates, payload.path("message"), 0);
        addStrings(candidates, payload.path("properties").path("message"), 0);
        addStrings(candidates, payload.path("data").path("message"), 0);
        if (part.isObject()) {
            String partType = part.path("type").asText("");
            if (partType.isBlank() || "text".equalsIgnoreCase(partType)) {
                addStrings(candidates, part.path("text"), 0);
            }
        }
        if (candidates.isEmpty()) {
            addStrings(candidates, payload, 0);
        }
        for (String candidate : candidates) {
            if (looksLikeContextWindowError(candidate)) {
                return true;
            }
        }
        return false;
    }

    private static boolean hasErrorField(JsonNode payload) {
        if (payload == null) {
            return false;
        }
        return hasNonEmpty(payload.path("error"))
            || hasNonEmpty(payload.path("properties").path("error"))
            || hasNonEmpty(payload.path("properties").path("info").path("error"))
            || hasNonEmpty(payload.path("info").path("error"))
            || hasNonEmpty(payload.path("data").path("error"))
            || hasNonEmpty(payload.path("properties").path("part").path("state").path("error"))
            || hasNonEmpty(payload.path("part").path("state").path("error"));
    }

    private static boolean hasInfoError(JsonNode payload) {
        return payload != null
            && (hasNonEmpty(payload.path("properties").path("info").path("error"))
                || hasNonEmpty(payload.path("info").path("error")));
    }

    private static boolean hasNonEmpty(JsonNode candidate) {
        return candidate != null
            && !candidate.isMissingNode()
            && !candidate.isNull()
            && !(candidate.isTextual() && candidate.asText().isBlank())
            && !(candidate.isObject() && candidate.isEmpty())
            && !(candidate.isArray() && candidate.isEmpty());
    }

    private static void addStrings(List<String> out, JsonNode node, int depth) {
        if (node == null || node.isNull() || node.isMissingNode() || depth > 4) {
            return;
        }
        if (node.isTextual()) {
            String value = node.asText("");
            if (!value.isBlank()) {
                out.add(value.length() > 4096 ? value.substring(0, 4096) : value);
            }
            return;
        }
        if (node.isObject()) {
            Iterator<Map.Entry<String, JsonNode>> fields = node.fields();
            while (fields.hasNext()) {
                Map.Entry<String, JsonNode> field = fields.next();
                String name = field.getKey();
                if ("input".equals(name) || "args".equals(name) || "arguments".equals(name)) {
                    continue;
                }
                addStrings(out, field.getValue(), depth + 1);
            }
        } else if (node.isArray()) {
            for (JsonNode child : node) {
                addStrings(out, child, depth + 1);
            }
        }
    }

    private static boolean looksLikeContextWindowError(String text) {
        String lower = text.toLowerCase(Locale.ROOT);
        if (lower.contains("context window") || lower.contains("context length")
            || lower.contains("context limit") || lower.contains("maximum context")
            || lower.contains("max context") || lower.contains("context_length_exceeded")
            || lower.contains("too many tokens") || lower.contains("input is too long")
            || lower.contains("prompt is too long")
            || lower.contains("maximum number of tokens")) {
            return true;
        }
        if (lower.contains("input token count")
            && (lower.contains("exceed") || lower.contains("maximum")
                || lower.contains("limit"))) {
            return true;
        }
        if (lower.contains("tokens") && lower.contains("exceed")
            && (lower.contains("maximum") || lower.contains("limit"))) {
            return true;
        }
        return lower.contains("context")
            && (lower.contains("exceed") || lower.contains("overflow")
                || lower.contains("too long") || lower.contains("token limit")
                || lower.contains("maximum") || lower.contains("limit"));
    }

    private static String firstText(JsonNode node, String... names) {
        if (node == null) {
            return null;
        }
        for (String name : names) {
            String value = node.path(name).asText("");
            if (!value.isBlank()) {
                return value;
            }
        }
        return null;
    }

    static String canonical(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return "null";
        }
        if (node.isObject()) {
            List<String> names = new ArrayList<>();
            Iterator<String> iterator = node.fieldNames();
            iterator.forEachRemaining(names::add);
            Collections.sort(names);
            StringBuilder builder = new StringBuilder("{");
            for (int i = 0; i < names.size(); i++) {
                if (i > 0) {
                    builder.append(',');
                }
                String name = names.get(i);
                builder.append(quote(name)).append(':').append(canonical(node.get(name)));
            }
            return builder.append('}').toString();
        }
        if (node.isArray()) {
            List<String> values = new ArrayList<>();
            node.forEach(child -> values.add(canonical(child)));
            return "[" + String.join(",", values) + "]";
        }
        if (node.isTextual()) {
            return quote(node.asText());
        }
        return node.toString();
    }

    private static String quote(String value) {
        return '"' + value.replace("\\", "\\\\").replace("\"", "\\\"") + '"';
    }

    static String sha256(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] bytes = digest.digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(bytes.length * 2);
            for (byte b : bytes) {
                hex.append(String.format("%02x", b));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }

    /**
     * The triggering pattern and call identity, without tool arguments or
     * message bodies. Tool input and repository content can contain secrets,
     * so only the pattern, safe tool metadata and a short signature prefix are
     * exposed for logs and events.
     */
    public synchronized Map<String, Object> diagnostics() {
        Map<String, Object> result = new LinkedHashMap<>();
        String pattern = lastPattern.isBlank() ? PATTERN_REPEATED : lastPattern;
        boolean toolPattern = PATTERN_REPEATED.equals(pattern)
            || PATTERN_ERROR_REPEAT.equals(pattern) || PATTERN_PINGPONG.equals(pattern);
        int count = PATTERN_ERROR_REPEAT.equals(pattern) || PATTERN_PINGPONG.equals(pattern)
            || PATTERN_MONOLOGUE.equals(pattern) || PATTERN_CONTEXT_ERROR.equals(pattern)
            ? diagnosticCount() : repeats;
        result.put("pattern", pattern);
        result.put("reason", lastReason.isBlank() ? pattern : lastReason);
        result.put("tool", toolPattern && lastTool != null ? lastTool : "");
        result.put("callId", toolPattern && lastCallId != null ? lastCallId : "");
        result.put("repeats", count);
        String signature = toolPattern && lastSignature != null ? lastSignature : "";
        result.put("signature", signature.length() > 12 ? signature.substring(0, 12) : signature);
        return result;
    }

    private int diagnosticCount() {
        return switch (lastPattern) {
            case PATTERN_ERROR_REPEAT -> errorStreaks.values().stream()
                .mapToInt(Integer::intValue).max().orElse(errorRepeatMax);
            case PATTERN_PINGPONG -> pingPongCycles;
            case PATTERN_MONOLOGUE -> monologueCount;
            case PATTERN_CONTEXT_ERROR -> contextErrorCount;
            default -> repeats;
        };
    }

    /** Exposed for tests and diagnostics. */
    public Map<String, Object> state() {
        return Map.of(
            "repeats", repeats,
            "continues", continues,
            "escalated", escalated
        );
    }
}
