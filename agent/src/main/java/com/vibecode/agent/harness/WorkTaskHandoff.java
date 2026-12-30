package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * fg-40 FR4: validated, bounded task handoff (schema v1).
 *
 * The backend re-validates and computes the authoritative checksum. This class
 * fails closed before the worker submits anything: schema fields, role/status,
 * bounded findings/diff/verification reports and secret-sentinel rejection are
 * enforced locally so malformed or leaky output never leaves the worker.
 */
public final class WorkTaskHandoff {

    public static final int SCHEMA_VERSION = 1;
    public static final int MAX_PAYLOAD_BYTES = 64 * 1024;
    public static final int MAX_FINDINGS = 50;
    public static final int MAX_FILES = 200;
    public static final int MAX_CHECKS = 30;
    public static final int MAX_LIST = 30;
    public static final int MAX_STRING = 1_000;
    public static final int MAX_MESSAGE = 2_000;

    private static final Set<String> ROLES = Set.of("architect", "builder", "fixer", "reviewer");
    private static final Set<String> STATUSES = Set.of("succeeded", "failed", "blocked");
    private static final Set<String> SEVERITIES = Set.of("info", "low", "medium", "high", "critical");
    private static final Set<String> CHECK_STATUSES = Set.of("passed", "failed", "skipped");
    private static final Pattern SHA = Pattern.compile("^[0-9a-fA-F]{7,64}$");
    private static final Pattern BRANCH = Pattern.compile("^[A-Za-z0-9._/-]{1,240}$");
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final SecretRedactor REDACTOR = SecretRedactor.patternsOnly();
    private static final Pattern SECRET_SENTINEL = Pattern.compile(
        "SECRET_SENTINEL|BEGIN [A-Z ]*PRIVATE KEY|\\bsk-[A-Za-z0-9_-]{20,}\\b"
            + "|\\bgh[pousr]_[A-Za-z0-9]{20,}\\b");

    private final String taskId;
    private final int attempt;
    private final String role;
    private final String status;
    private final Map<String, Object> planRef;
    private final String branch;
    private final String headSha;
    private final List<String> diffPaths;
    private final boolean verificationPassed;
    private final List<Map<String, Object>> checks;
    private final List<Map<String, Object>> findings;
    private final List<String> decisions;
    private final List<String> residualRisks;
    private final List<String> openQuestions;
    private final String artifactRef;

    private WorkTaskHandoff(Builder builder) {
        this.taskId = builder.taskId;
        this.attempt = builder.attempt;
        this.role = builder.role;
        this.status = builder.status;
        this.planRef = builder.planRef;
        this.branch = builder.branch;
        this.headSha = builder.headSha;
        this.diffPaths = List.copyOf(builder.diffPaths);
        this.verificationPassed = builder.verificationPassed;
        this.checks = List.copyOf(builder.checks);
        this.findings = List.copyOf(builder.findings);
        this.decisions = List.copyOf(builder.decisions);
        this.residualRisks = List.copyOf(builder.residualRisks);
        this.openQuestions = List.copyOf(builder.openQuestions);
        this.artifactRef = builder.artifactRef;
    }

    public static Builder builder() {
        return new Builder();
    }

    public static final class Builder {
        private String taskId;
        private int attempt = 1;
        private String role;
        private String status = "succeeded";
        private Map<String, Object> planRef = new LinkedHashMap<>();
        private String branch;
        private String headSha;
        private List<String> diffPaths = new ArrayList<>();
        private boolean verificationPassed = true;
        private List<Map<String, Object>> checks = new ArrayList<>();
        private List<Map<String, Object>> findings = new ArrayList<>();
        private List<String> decisions = new ArrayList<>();
        private List<String> residualRisks = new ArrayList<>();
        private List<String> openQuestions = new ArrayList<>();
        private String artifactRef;

        public Builder taskId(String value) { this.taskId = value; return this; }
        public Builder attempt(int value) { this.attempt = value; return this; }
        public Builder role(String value) { this.role = value; return this; }
        public Builder status(String value) { this.status = value; return this; }
        public Builder planRef(Map<String, Object> value) {
            this.planRef = value == null ? new LinkedHashMap<>() : new LinkedHashMap<>(value);
            return this;
        }
        public Builder branch(String value) { this.branch = value; return this; }
        public Builder headSha(String value) { this.headSha = value; return this; }
        public Builder diffPaths(List<String> value) {
            this.diffPaths = value == null ? new ArrayList<>() : new ArrayList<>(value);
            return this;
        }
        public Builder verification(boolean passed, List<Map<String, Object>> checks) {
            this.verificationPassed = passed;
            this.checks = checks == null ? new ArrayList<>() : new ArrayList<>(checks);
            return this;
        }
        public Builder findings(List<Map<String, Object>> value) {
            this.findings = value == null ? new ArrayList<>() : new ArrayList<>(value);
            return this;
        }
        public Builder decisions(List<String> value) {
            this.decisions = value == null ? new ArrayList<>() : new ArrayList<>(value);
            return this;
        }
        public Builder residualRisks(List<String> value) {
            this.residualRisks = value == null ? new ArrayList<>() : new ArrayList<>(value);
            return this;
        }
        public Builder openQuestions(List<String> value) {
            this.openQuestions = value == null ? new ArrayList<>() : new ArrayList<>(value);
            return this;
        }
        public Builder artifactRef(String value) { this.artifactRef = value; return this; }

        public WorkTaskHandoff build() {
            WorkTaskHandoff handoff = new WorkTaskHandoff(this);
            handoff.validate();
            return handoff;
        }
    }

    private static void boundedString(String value, String field, int max, boolean required) {
        if (value == null || value.isBlank()) {
            if (required) throw new IllegalArgumentException(field + " is required");
            return;
        }
        if (value.length() > max) {
            throw new IllegalArgumentException(field + " exceeds " + max + " characters");
        }
        assertNoSecrets(value, field);
    }

    private static void assertNoSecrets(String value, String field) {
        if (value == null) return;
        if (SECRET_SENTINEL.matcher(value).find()) {
            throw new IllegalArgumentException(field + " contains secret content");
        }
        if (!REDACTOR.redact(value).equals(value)) {
            throw new IllegalArgumentException(field + " contains credential/secret content");
        }
    }

    private static void validatePath(String path, String field) {
        if (path == null || path.isBlank() || path.length() > 512) {
            throw new IllegalArgumentException(field + " is invalid");
        }
        String normalized = path.replace('\\', '/');
        if (normalized.startsWith("/") || normalized.contains("..")
            || normalized.indexOf('\u0000') >= 0 || normalized.matches(".*[\\u0000-\\u001f].*")) {
            throw new IllegalArgumentException(field + " contains an unsafe path");
        }
        assertNoSecrets(normalized, field);
    }

    private static void validateStringList(List<String> values, String field) {
        if (values.size() > MAX_LIST) {
            throw new IllegalArgumentException(field + " exceeds " + MAX_LIST + " entries");
        }
        for (int i = 0; i < values.size(); i++) {
            boundedString(values.get(i), field + "[" + i + "]", MAX_MESSAGE, true);
        }
    }

    public void validate() {
        if (taskId == null || taskId.isBlank() || taskId.length() > 80) {
            throw new IllegalArgumentException("taskId is required");
        }
        assertNoSecrets(taskId, "taskId");
        if (attempt < 1 || attempt > 1_000) {
            throw new IllegalArgumentException("attempt must be a positive integer");
        }
        if (role == null || !ROLES.contains(role)) {
            throw new IllegalArgumentException("role must be one of: " + ROLES);
        }
        if (status == null || !STATUSES.contains(status)) {
            throw new IllegalArgumentException("status must be one of: " + STATUSES);
        }
        if (planRef == null || planRef.isEmpty()) {
            throw new IllegalArgumentException("planRef is required");
        }
        for (Map.Entry<String, Object> entry : planRef.entrySet()) {
            if (!Set.of("planId", "version", "checksum").contains(entry.getKey())) {
                throw new IllegalArgumentException("planRef contains an unsupported field");
            }
            String value = entry.getValue() == null ? "" : String.valueOf(entry.getValue());
            if (value.length() > 200) {
                throw new IllegalArgumentException("planRef value is too long");
            }
            assertNoSecrets(value, "planRef." + entry.getKey());
        }
        if (branch == null || !BRANCH.matcher(branch).matches() || branch.startsWith("/")
            || branch.contains("..")) {
            throw new IllegalArgumentException("branch must be a valid repository branch name");
        }
        assertNoSecrets(branch, "branch");
        if (headSha == null || !SHA.matcher(headSha).matches()) {
            throw new IllegalArgumentException("headSha must be a git SHA");
        }
        if (diffPaths.size() > MAX_FILES) {
            throw new IllegalArgumentException("diffPaths exceeds " + MAX_FILES + " entries");
        }
        for (int i = 0; i < diffPaths.size(); i++) {
            validatePath(diffPaths.get(i), "diffPaths[" + i + "]");
        }
        if (checks.size() > MAX_CHECKS) {
            throw new IllegalArgumentException("checks exceeds " + MAX_CHECKS + " entries");
        }
        for (int i = 0; i < checks.size(); i++) {
            Map<String, Object> check = checks.get(i);
            if (check == null) throw new IllegalArgumentException("checks[" + i + "] is invalid");
            Object name = check.get("name");
            Object checkStatus = check.get("status");
            if (name == null || String.valueOf(name).isBlank()) {
                throw new IllegalArgumentException("checks[" + i + "].name is required");
            }
            boundedString(String.valueOf(name), "checks[" + i + "].name", 200, true);
            if (checkStatus == null || !CHECK_STATUSES.contains(String.valueOf(checkStatus))) {
                throw new IllegalArgumentException("checks[" + i + "].status is invalid");
            }
        }
        if (findings.size() > MAX_FINDINGS) {
            throw new IllegalArgumentException("findings exceeds " + MAX_FINDINGS + " entries");
        }
        for (int i = 0; i < findings.size(); i++) {
            Map<String, Object> finding = findings.get(i);
            if (finding == null) throw new IllegalArgumentException("findings[" + i + "] is invalid");
            Object severity = finding.get("severity");
            if (severity == null || !SEVERITIES.contains(String.valueOf(severity))) {
                throw new IllegalArgumentException("findings[" + i + "].severity is invalid");
            }
            Object message = finding.get("message");
            if (message == null) throw new IllegalArgumentException("findings[" + i + "].message is required");
            boundedString(String.valueOf(message), "findings[" + i + "].message", MAX_MESSAGE, true);
            if (finding.get("path") != null) {
                validatePath(String.valueOf(finding.get("path")), "findings[" + i + "].path");
            }
            if (finding.get("line") != null) {
                Object rawLine = finding.get("line");
                if (!(rawLine instanceof Integer || rawLine instanceof Long)
                    || ((Number) rawLine).longValue() <= 0) {
                    throw new IllegalArgumentException("findings[" + i + "].line must be positive");
                }
            }
        }
        validateStringList(decisions, "decisions");
        validateStringList(residualRisks, "residualRisks");
        validateStringList(openQuestions, "openQuestions");
        boundedString(artifactRef, "artifactRef", 500, false);
        int bytes = toJson().getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        if (bytes > MAX_PAYLOAD_BYTES) {
            throw new IllegalArgumentException("handoff payload exceeds " + MAX_PAYLOAD_BYTES + " bytes");
        }
    }

    public Map<String, Object> toMap() {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schemaVersion", SCHEMA_VERSION);
        payload.put("taskId", taskId);
        payload.put("attempt", attempt);
        payload.put("role", role);
        payload.put("status", status);
        payload.put("planRef", planRef);
        payload.put("branch", branch);
        payload.put("headSha", headSha);
        List<Map<String, Object>> files = new ArrayList<>();
        for (String path : diffPaths) {
            Map<String, Object> file = new LinkedHashMap<>();
            file.put("path", path);
            file.put("additions", 0);
            file.put("deletions", 0);
            files.add(file);
        }
        Map<String, Object> diffSummary = new LinkedHashMap<>();
        diffSummary.put("files", files);
        diffSummary.put("filesChanged", files.size());
        diffSummary.put("additions", 0);
        diffSummary.put("deletions", 0);
        payload.put("diffSummary", diffSummary);
        Map<String, Object> verification = new LinkedHashMap<>();
        verification.put("passed", verificationPassed);
        verification.put("checks", checks);
        payload.put("verification", verification);
        payload.put("findings", findings);
        payload.put("decisions", decisions);
        payload.put("residualRisks", residualRisks);
        payload.put("openQuestions", openQuestions);
        if (artifactRef != null && !artifactRef.isBlank()) {
            payload.put("artifactRef", artifactRef);
        }
        return payload;
    }

    public String toJson() {
        try {
            return MAPPER.writeValueAsString(toMap());
        } catch (Exception e) {
            throw new IllegalStateException("Could not serialize handoff", e);
        }
    }

    public String taskId() { return taskId; }
    public int attempt() { return attempt; }
    public String role() { return role; }
    public String status() { return status; }
    public String branch() { return branch; }
    public String headSha() { return headSha; }
    public Map<String, Object> planRef() { return new LinkedHashMap<>(planRef); }
    public List<Map<String, Object>> findings() { return List.copyOf(findings); }
    public List<Map<String, Object>> checks() { return List.copyOf(checks); }
    public boolean verificationPassed() { return verificationPassed; }
}
