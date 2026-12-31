package com.vibecode.agent.config;

import com.vibecode.agent.harness.HarnessConfig;
import com.vibecode.agent.harness.SandboxConfig;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.Duration;

/**
 * Agent configuration loaded from environment variables.
 * 
 * Required env vars:
 *   BACKEND_URL         - Base URL of the backend API (e.g., http://localhost:3001)
 *   AGENT_CREDENTIALS_FILE - Persistent node credential file (0600)
 *   ENROLLMENT_TOKEN    - One-time node join token (first boot only)
 *
 * Runtime env vars (set by the supervisor from the server config):
 *   AGENT_RUNTIME_ID    - Runtime id owned by this node
 *   AGENT_RUNTIME_CREDENTIAL_FILE - 0600 file holding this runtime's one-time
 *                         backend-issued credential (path only, never the token)
 *   AGENT_ROLE          - worker, reviewer, planner or merger (closed enum)
 *   AGENT_LLM_MODEL     - `<credential-name>/<model>` resolved by the server
 *   AGENT_EFFORT        - optional override: minimal, low, medium, high or max
 *   AGENT_PROJECT_ID    - optional project hint; the backend enforces grants
 *
 * Optional env vars:
 *   REPO_OWNER/REPO_NAME - Optional build fallback; the project's configured
 *                         repository is authoritative for a worker runtime
 *   POLL_INTERVAL_MS    - Polling interval in ms (default: 30000)
 *   STALE_TIMEOUT_MS    - Stale ticket timeout in ms (default: 3600000 = 1 hour)
 *   AI_PROVIDER         - AI provider fallback when the node config is unavailable
 *   AI_MODEL            - AI model fallback (default: claude-sonnet-4-20250514)
 *   AI_API_KEY          - Dev-only provider fallback; production uses the registry
 *   AI_ENDPOINT_URL     - OpenAI-compatible endpoint URL (e.g., http://localhost:11434/v1)
 *   AI_MAX_TOKENS       - Max tokens for AI responses (default: 4096)
 *   GITHUB_AUTH_MODE    - GitHub credential mode: app (default) or pat
 *   ALLOW_PAT           - Must be true to use the PAT fallback in pat mode
 *   GITHUB_TOKEN        - Dev-only PAT fallback (never used in app mode)
 *   GIT_AUTH_MODE       - Provider-neutral alias for GITHUB_AUTH_MODE
 *   GIT_TOKEN           - Provider-neutral alias for GITHUB_TOKEN
 *   GIT_SSH_KEY_FILE    - Optional SSH key path for local/SSH providers
 *   GIT_SSH_KNOWN_HOSTS - Optional known-hosts path for local/SSH providers
 *   DRY_RUN             - If "true", don't create branches/PRs (default: false)
 *   MAX_TICKETS         - Max tickets to process per cycle (default: 1)
 *   REPO_CLONE_DIR      - Directory to clone repos into (default: /tmp/repos)
 */
public class AgentConfig {

    private String nodeId;
    private String runtimeId;
    private final String runtimeCredentialFile;
    private final boolean runtimeCredentialsEnabled;
    private final String backendUrl;
    private final String enrollmentToken;
    private final String enrollmentUrl;
    private final String credentialsFile;
    private String projectId;
    private String repoOwner;
    private String repoName;
    private String role;
    private String modelRef;
    private String effort;
    private final int runtimeConcurrency;
    private final String runtimeStopFile;
    private final Duration pollInterval;
    private final Duration staleTimeout;
    private final String aiProvider;
    private final String aiModel;
    private final String aiApiKey;
    private final String aiEndpointUrl;
    private final int aiMaxTokens;
    private final boolean dryRun;
    private final int maxTicketsPerCycle;
    private final boolean fixWorkerEnabled;
    private final boolean qaVerificationEnabled;
    private final int fixMaxDurationMinutes;
    private final int fixLeaseSeconds;
    private final String repoCloneDir;
    private final String githubToken;
    private final String githubAuthMode;
    private final String gitSshKeyFile;
    private final String gitSshKnownHosts;
    private final String localRepoRoot;
    private String repoUrl;
    private String repoBaseUrl;
    private String gitSshKeyPem;
    private String repoProvider = "github";
    private String repoAuthMode;
    private final boolean allowPat;
    private final boolean poolLeaseMode;
    private final String poolLeaseToken;
    private final String poolLeaseId;
    private final String poolLeaseTicketId;
    private final String workTaskId;
    private final String workTaskRole;
    private final String workTaskPlanId;
    private final String workTaskBranch;
    private final String workTaskBaseBranch;
    private final String workTaskBaseSha;
    private final java.util.List<String> workTaskWriteScope;
    private final String workTaskHandoffPath;
    private final String workTaskAttempt;
    private final HarnessConfig harnessConfig;
    private final SandboxConfig sandboxConfig;

    public AgentConfig() {
        this.backendUrl = requireEnv("BACKEND_URL");
        this.poolLeaseMode = "true".equalsIgnoreCase(
            getEnv("POOL_LEASE_MODE", getEnv("AGENT_POOL_LEASE_MODE", "false")));
        this.poolLeaseToken = getEnv("POOL_LEASE_TOKEN", null);
        this.poolLeaseId = getEnv("POOL_LEASE_ID", null);
        this.poolLeaseTicketId = getEnv("POOL_LEASE_TICKET_ID", null);
        this.workTaskId = trimmedOrNull(getEnv("WORK_TASK_ID", null));
        this.workTaskRole = trimmedOrNull(getEnv("WORK_TASK_ROLE", null));
        this.workTaskPlanId = trimmedOrNull(getEnv("WORK_TASK_PLAN_ID", null));
        this.workTaskBranch = trimmedOrNull(getEnv("WORK_TASK_BRANCH", null));
        this.workTaskBaseBranch = trimmedOrNull(getEnv("WORK_TASK_BASE_BRANCH", null));
        this.workTaskBaseSha = trimmedOrNull(getEnv("WORK_TASK_BASE_SHA", null));
        this.workTaskWriteScope = parseScopeEnv(getEnv("WORK_TASK_WRITE_SCOPE", null));
        this.workTaskHandoffPath = trimmedOrNull(getEnv("WORK_TASK_HANDOFF_PATH", null));
        this.workTaskAttempt = trimmedOrNull(getEnv("WORK_TASK_ATTEMPT", null));
        this.enrollmentToken = getEnv("ENROLLMENT_TOKEN", null);
        this.enrollmentUrl = getEnv("ENROLLMENT_URL", null);
        this.credentialsFile = getEnv("AGENT_CREDENTIALS_FILE", null);
        this.runtimeCredentialsEnabled = runtimeCredentialsEnabled(
            getEnv("AGENT_RUNTIME_CREDENTIALS_ENABLED", null));
        String runtimeCredentialPath = trimmedOrNull(
            getEnv("AGENT_RUNTIME_CREDENTIAL_FILE", null));
        // Rollback kill switch: ignore a stale runtime credential file path so
        // the child falls back to the node credential path.
        this.runtimeCredentialFile = this.runtimeCredentialsEnabled
            ? runtimeCredentialPath
            : null;
        if (this.poolLeaseMode) {
            if (this.poolLeaseToken == null || this.poolLeaseToken.isBlank()) {
                throw new IllegalStateException(
                    "POOL_LEASE_MODE requires a short-lived POOL_LEASE_TOKEN");
            }
            if (this.poolLeaseTicketId == null || this.poolLeaseTicketId.isBlank()) {
                throw new IllegalStateException(
                    "POOL_LEASE_MODE requires POOL_LEASE_TICKET_ID for the single assigned ticket");
            }
            if (this.workTaskId != null && (this.workTaskBranch == null || this.workTaskRole == null)) {
                throw new IllegalStateException(
                    "WORK_TASK_ID requires WORK_TASK_BRANCH and WORK_TASK_ROLE");
            }
        } else {
            if (this.workTaskId != null) {
                throw new IllegalStateException(
                    "WORK_TASK_ID requires POOL_LEASE_MODE (one fresh fg-155 lease per task)");
            }
            if (this.runtimeCredentialFile == null) {
                if (!hasEnrollmentSource()) {
                    throw new IllegalStateException(
                        "No node credentials: set ENROLLMENT_TOKEN on first boot and mount "
                            + "AGENT_CREDENTIALS_FILE on a persistent volume");
                }
                if (this.credentialsFile == null || this.credentialsFile.isBlank()) {
                    throw new IllegalStateException(
                        "AGENT_CREDENTIALS_FILE is required; mount a persistent volume so the "
                            + "node does not need a new join token after restart");
                }
            }
        }
        this.projectId = getEnv("PROJECT_ID", getEnv("AGENT_PROJECT_ID", null));
        if (this.poolLeaseMode && (this.projectId == null || this.projectId.isBlank())) {
            throw new IllegalStateException("POOL_LEASE_MODE requires AGENT_PROJECT_ID");
        }
        this.repoOwner = getEnv("REPO_OWNER", null);
        this.repoName = getEnv("REPO_NAME", null);
        this.role = parseRole(getEnv("AGENT_ROLE", "worker"));
        this.runtimeId = getEnv("AGENT_RUNTIME_ID", null);
        this.modelRef = getEnv("AGENT_LLM_MODEL", null);
        this.effort = parseEffort(getEnv("AGENT_EFFORT", null));
        this.runtimeConcurrency = Math.max(1, getIntEnv("AGENT_RUNTIME_CONCURRENCY", 1));
        this.runtimeStopFile = getEnv("AGENT_RUNTIME_STOP_FILE", null);
        this.nodeId = getEnv("AGENT_NODE_ID", null);
        this.pollInterval = Duration.ofMillis(getLongEnv("POLL_INTERVAL_MS", 30000));
        this.staleTimeout = Duration.ofMillis(getLongEnv("STALE_TIMEOUT_MS", 3600000));
        this.aiProvider = getEnv("AI_PROVIDER", "claude");
        this.aiModel = getEnv("AI_MODEL", "claude-sonnet-4-20250514");
        this.aiApiKey = getEnv("AI_API_KEY", null);
        this.aiEndpointUrl = getEnv("AI_ENDPOINT_URL", "");
        this.aiMaxTokens = getIntEnv("AI_MAX_TOKENS", 4096);
        // getEnv() treats blank values as unset, so an empty GIT_* alias
        // falls back to the legacy GitHub variable.
        this.githubToken = getEnv("GIT_TOKEN", getEnv("GITHUB_TOKEN", null));
        this.githubAuthMode = getEnv("GIT_AUTH_MODE",
            getEnv("GITHUB_AUTH_MODE", "app")).toLowerCase();
        this.gitSshKeyFile = getEnv("GIT_SSH_KEY_FILE", null);
        this.gitSshKnownHosts = getEnv("GIT_SSH_KNOWN_HOSTS", null);
        this.localRepoRoot = getEnv("GIT_LOCAL_ROOT", getEnv("LOCAL_GIT_ROOT", null));
        if (!"app".equals(this.githubAuthMode) && !"pat".equals(this.githubAuthMode)) {
            throw new IllegalStateException(
                "GITHUB_AUTH_MODE/GIT_AUTH_MODE must be 'app' or 'pat' (got '"
                    + this.githubAuthMode + "')");
        }
        this.allowPat = "true".equalsIgnoreCase(getEnv("ALLOW_PAT", "false"));
        this.dryRun = "true".equalsIgnoreCase(getEnv("DRY_RUN", "false"));
        this.maxTicketsPerCycle = getIntEnv("MAX_TICKETS", 1);
        // fg-32c2c3b: one worker runtime can also drain the fix queue. The flag
        // is worker-local so the runtime role and DB grants stay unchanged.
        this.fixWorkerEnabled = "true".equalsIgnoreCase(getEnv("FIX_WORKER_ENABLED", "false"));
        // fg-159: reviewer runtimes claim behavioral QA jobs only when enabled.
        this.qaVerificationEnabled =
            "true".equalsIgnoreCase(getEnv("QA_VERIFICATION_ENABLED", "false"));
        // One knob: the fix budget. The claim lease is derived so it can never
        // expire before the publish step of a fix that uses its whole budget.
        this.fixMaxDurationMinutes = boundedInt(
            getIntEnv("FIX_MAX_DURATION_MINUTES", 30), 1, 60);
        // fg-32-d8: an optional shorter lease speeds up crash recovery. It can
        // never exceed the derived budget + publish headroom, because the lease
        // must stay live through the publish step.
        this.fixLeaseSeconds = fixLeaseSeconds(
            this.fixMaxDurationMinutes, optionalIntEnv("FIX_LEASE_SECONDS"));
        this.repoCloneDir = getEnv("REPO_CLONE_DIR", "/tmp/repos");
        this.harnessConfig = HarnessConfig.fromEnvironment();
        this.sandboxConfig = SandboxConfig.fromEnvironment();
        if (!isPlanner() && !isMerger() && hasRepoCoordinates()) {
            // Read through the getter so a test (or wrapper) can point the
            // validation at its own directory instead of the shared default.
            validateCloneDir(getRepoCloneDir());
        }
    }

    private static void validateCloneDir(String dir) {
        Path path = Paths.get(dir);
        if (!Files.exists(path)) {
            try {
                Files.createDirectories(path);
            } catch (IOException e) {
                throw new IllegalStateException(
                    "Cannot create REPO_CLONE_DIR: " + dir + " - " + describe(e));
            }
        }
        if (!Files.isDirectory(path) || !Files.isWritable(path)) {
            throw new IllegalStateException("REPO_CLONE_DIR is not writable: " + dir);
        }
        try {
            // A fixed probe name races with other agent processes and with a
            // leftover from a crashed run; a unique file only touches our own.
            Path testFile = Files.createTempFile(path, ".write-test", ".tmp");
            Files.delete(testFile);
        } catch (IOException e) {
            throw new IllegalStateException(
                "Cannot write to REPO_CLONE_DIR: " + dir + " - " + describe(e));
        }
    }

    private static String describe(IOException failure) {
        if (failure instanceof java.nio.file.FileSystemException fs && fs.getReason() != null) {
            return fs.getReason();
        }
        return failure.getClass().getSimpleName() + ": " + failure.getMessage();
    }

    public String getBackendUrl() { return backendUrl; }
    public String getEnrollmentToken() { return enrollmentToken; }
    public String getCredentialsFile() { return credentialsFile; }

    /** Node id assigned by enrollment (server-authenticated, never trusted from env). */
    public String getNodeId() { return nodeId; }

    public void setNodeId(String nodeId) { this.nodeId = nodeId; }

    /** Runtime id assigned by the supervisor/server config for this child. */
    public String getRuntimeId() { return runtimeId; }

    public void setRuntimeId(String runtimeId) { this.runtimeId = runtimeId; }

    /** 0600 file holding this runtime's per-runtime credential, or null. */
    public String getRuntimeCredentialFile() { return runtimeCredentialFile; }

    /** False when AGENT_RUNTIME_CREDENTIALS_ENABLED disables runtime credentials. */
    public boolean isRuntimeCredentialsEnabled() { return runtimeCredentialsEnabled; }

    /** True when this child authenticates with a per-runtime credential file. */
    public boolean usesRuntimeCredential() {
        return runtimeCredentialFile != null && !runtimeCredentialFile.isBlank();
    }

    /** Closed runtime role from the server: worker, reviewer, planner or merger. */
    public String getRole() { return role; }

    /** Model reference declared by the supervisor/server: `<credential>/<model>`. */
    public String getModelRef() { return modelRef; }

    /** Runtime effort override; null means the model default applies. */
    public String getEffort() { return effort; }

    /** Declared concurrency for this runtime section (server-side `concurrency`). */
    public int getRuntimeConcurrency() { return runtimeConcurrency; }

    /** Marker written when the server permanently denies this runtime. */
    public String getRuntimeStopFile() { return runtimeStopFile; }

    /**
     * Fill in the runtime identity resolved from the node config when the
     * supervisor could not pass it (for example during a backend retry).
     */
    public void setRuntimeIdentity(String runtimeId, String role, String modelRef, String effort) {
        if (runtimeId != null && !runtimeId.isBlank()) {
            this.runtimeId = runtimeId;
        }
        if (role != null && !role.isBlank()) {
            this.role = parseRole(role);
        }
        if (modelRef != null && !modelRef.isBlank()) {
            this.modelRef = modelRef;
        }
        if (effort != null && !effort.isBlank()) {
            this.effort = parseEffort(effort);
        }
    }

    /** Current project hint; the backend enforces the grant, not this value. */
    public String getProjectId() { return projectId; }

    /** Set from a lease/config response; client PROJECT_ID is only a hint. */
    public void setProjectId(String projectId) { this.projectId = projectId; }

    public boolean hasEnrollmentSource() {
        return (enrollmentToken != null && !enrollmentToken.isBlank())
            || (credentialsFile != null && !credentialsFile.isBlank());
    }

    /** Node enrollment is the credential source outside ephemeral pool mode. */
    public boolean usesEnrollment() {
        return !poolLeaseMode;
    }

    /** fg-155: single-ticket ephemeral worker bootstrap (off by default). */
    public boolean isPoolLeaseMode() { return poolLeaseMode; }

    /** Short-lived revocable lease token injected by the pool driver. */
    public String getPoolLeaseToken() { return poolLeaseToken; }

    /** Lease id supplied by the driver; validated against the bootstrap. */
    public String getPoolLeaseId() { return poolLeaseId; }

    /** The one assigned ticket; the worker refuses any other ticket/project. */
    public String getPoolLeaseTicketId() { return poolLeaseTicketId; }

    /** fg-40: optional task-mode context injected by the fg-155 task lease. */
    public boolean isWorkTaskMode() { return workTaskId != null && !workTaskId.isBlank(); }
    public String getWorkTaskId() { return workTaskId; }
    public String getWorkTaskRole() { return workTaskRole; }
    public String getWorkTaskPlanId() { return workTaskPlanId; }
    public String getWorkTaskBranch() { return workTaskBranch; }
    public String getWorkTaskBaseBranch() { return workTaskBaseBranch; }
    public String getWorkTaskBaseSha() { return workTaskBaseSha; }
    public java.util.List<String> getWorkTaskWriteScope() { return workTaskWriteScope; }
    public String getWorkTaskHandoffPath() { return workTaskHandoffPath; }
    public String getWorkTaskAttempt() { return workTaskAttempt; }

    private static String trimmedOrNull(String value) {
        if (value == null) return null;
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static boolean runtimeCredentialsEnabled(String raw) {
        if (raw == null || raw.isBlank()) return true;
        String value = raw.trim().toLowerCase(java.util.Locale.ROOT);
        return !(value.equals("0") || value.equals("false")
            || value.equals("off") || value.equals("no"));
    }

    private static java.util.List<String> parseScopeEnv(String raw) {
        if (raw == null || raw.isBlank()) return java.util.List.of();
        String text = raw.trim();
        java.util.List<String> values = new java.util.ArrayList<>();
        try {
            if (text.startsWith("[")) {
                com.fasterxml.jackson.databind.ObjectMapper mapper =
                    new com.fasterxml.jackson.databind.ObjectMapper();
                java.util.List<?> parsed = mapper.readValue(text, java.util.List.class);
                for (Object item : parsed) {
                    if (item == null) continue;
                    values.add(String.valueOf(item));
                }
            } else {
                for (String part : text.split(",")) {
                    if (!part.isBlank()) values.add(part.trim());
                }
            }
        } catch (Exception e) {
            throw new IllegalStateException("WORK_TASK_WRITE_SCOPE must be a JSON string array");
        }
        if (values.size() > 64) {
            throw new IllegalStateException("WORK_TASK_WRITE_SCOPE exceeds 64 entries");
        }
        for (String value : values) {
            if (value.isBlank() || value.startsWith("/") || value.contains("..")
                || value.indexOf('\u0000') >= 0 || value.length() > 512) {
                throw new IllegalStateException("WORK_TASK_WRITE_SCOPE contains an invalid path");
            }
        }
        return java.util.List.copyOf(values);
    }

    public String getEnrollmentUrl() {
        if (enrollmentUrl != null && !enrollmentUrl.isBlank()) return enrollmentUrl;
        return getApiUrl() + "/agent-nodes/enroll";
    }

    public String getRefreshUrl() {
        String explicit = getEnv("AGENT_NODE_REFRESH_URL", null);
        if (explicit != null && !explicit.isBlank()) return explicit;
        String enroll = getEnrollmentUrl();
        return enroll.endsWith("/enroll")
            ? enroll.substring(0, enroll.length() - "/enroll".length()) + "/refresh"
            : getApiUrl() + "/agent-nodes/refresh";
    }

    public String getRepoOwner() { return repoOwner; }
    public String getRepoName() { return repoName; }

    /** Canonical repository URL from the backend; falls back to GitHub coordinates. */
    public String getRepoUrl() {
        if (repoUrl != null && !repoUrl.isBlank()) {
            String value = repoUrl.trim();
            // GitHub accepts the owner/repo shorthand; the clone needs a URL.
            if ("github".equals(repoProvider)
                && value.matches("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")) {
                String slug = value.endsWith(".git")
                    ? value.substring(0, value.length() - ".git".length())
                    : value;
                if (slug.matches("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")) {
                    return "https://github.com/" + slug + ".git";
                }
            }
            return value;
        }
        if (hasRepoCoordinates()) {
            return "https://github.com/" + repoOwner + "/" + repoName + ".git";
        }
        return null;
    }

    public void setRepoUrl(String repoUrl) {
        this.repoUrl = repoUrl;
    }

    public String getRepoProvider() { return repoProvider; }

    /** Provider base URL from the backend (self-hosted hosts); null for GitHub. */
    public String getRepoBaseUrl() { return repoBaseUrl; }

    public void setRepoBaseUrl(String repoBaseUrl) {
        this.repoBaseUrl = repoBaseUrl == null || repoBaseUrl.isBlank()
            ? null
            : repoBaseUrl.trim();
    }

    public void setRepoProvider(String provider) {
        if (provider != null && !provider.isBlank()) {
            this.repoProvider = provider.trim().toLowerCase();
        }
    }

    public String getRepoAuthMode() {
        return repoAuthMode != null && !repoAuthMode.isBlank()
            ? repoAuthMode
            : githubAuthMode;
    }

    public void setRepoAuthMode(String authMode) {
        if (authMode != null && !authMode.isBlank()) {
            this.repoAuthMode = authMode.trim().toLowerCase();
        }
    }

    /** Set from the project's configured repository (server wins over env). */
    public void setRepoCoordinates(String owner, String name) {
        // Validate before mutating so a failure leaves env fallback intact.
        if (owner != null && !owner.isBlank()) {
            validateCloneDir(getRepoCloneDir());
        }
        this.repoOwner = owner;
        this.repoName = name;
    }

    public boolean hasRepoCoordinates() {
        return repoOwner != null && !repoOwner.isBlank()
            && repoName != null && !repoName.isBlank();
    }

    /** A worker may claim/build; reviewers and planners may not. */
    public boolean isBuildMode() {
        return "worker".equals(getRole());
    }

    /**
     * Review/planning runtimes do not run the build loop. The role decides
     * this; the old client-asserted mode is gone.
     */
    public boolean isReviewMode() {
        return "reviewer".equals(getRole()) || "planner".equals(getRole());
    }

    public boolean isReviewer() {
        return "reviewer".equals(getRole());
    }

    public boolean isPlanner() {
        return "planner".equals(getRole());
    }

    /** fg-139: merger runtimes request merges only; they never build or review. */
    public boolean isMerger() {
        return "merger".equals(getRole());
    }

    static String parseRole(String raw) {
        String value = raw == null ? "" : raw.trim().toLowerCase();
        if (value.isBlank()) return "worker";
        if ("worker".equals(value) || "reviewer".equals(value) || "planner".equals(value)
                || "merger".equals(value)) {
            return value;
        }
        throw new IllegalStateException(
            "AGENT_ROLE must be worker, reviewer, planner or merger (got '" + raw + "')");
    }

    static String parseEffort(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try {
            return com.vibecode.agent.service.ProviderEffort.canonical(raw);
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException(e.getMessage(), e);
        }
    }
    public Duration getPollInterval() { return pollInterval; }
    public Duration getStaleTimeout() { return staleTimeout; }
    public String getAiProvider() { return aiProvider; }
    public String getAiModel() { return aiModel; }
    public String getAiApiKey() { return aiApiKey; }
    public String getAiEndpointUrl() { return aiEndpointUrl; }
    public int getAiMaxTokens() { return aiMaxTokens; }
    public boolean isDryRun() { return dryRun; }
    public int getMaxTicketsPerCycle() { return maxTicketsPerCycle; }

    /** A worker that also drains the fix queue; never enabled on non-workers. */
    public boolean isFixWorkerEnabled() {
        return fixWorkerAllowed(fixWorkerEnabled, isReviewMode() || isMerger());
    }

    /** fg-159: opt-in behavioral QA claiming on reviewer runtimes. */
    public boolean isQaVerificationEnabled() {
        return qaVerificationEnabled && isReviewer();
    }

    /** Reviewers and planners never drain the fix queue, whatever the flag. */
    static boolean fixWorkerAllowed(boolean enabled, boolean reviewMode) {
        return enabled && !reviewMode;
    }

    /** Clamp an env value into its supported range (floors also cap growth). */
    static int boundedInt(int value, int floor, int ceiling) {
        return Math.min(ceiling, Math.max(floor, value));
    }
    public int getFixMaxDurationMinutes() { return fixMaxDurationMinutes; }

    /** Claim lease: the fix budget plus ten minutes of publish headroom. */
    public int getFixLeaseSeconds() {
        return fixLeaseSeconds;
    }

    static int fixLeaseSeconds(int budgetMinutes) {
        return fixLeaseSeconds(budgetMinutes, null);
    }

    /**
     * Resolve the claim lease. An explicit {@code FIX_LEASE_SECONDS} override
     * may only shorten the derived budget + 10 min lease (fg-32-d8), so a
     * shorter crash-recovery window cannot cut off a fix that uses its budget.
     */
    static int fixLeaseSeconds(int budgetMinutes, Integer overrideSeconds) {
        int derived = Math.min(86_400, (budgetMinutes + 10) * 60);
        if (overrideSeconds == null) {
            return derived;
        }
        if (overrideSeconds < 60 || overrideSeconds > derived) {
            throw new IllegalStateException(
                "FIX_LEASE_SECONDS must be between 60 and " + derived
                    + " (the budget + 10 min); got " + overrideSeconds);
        }
        return overrideSeconds;
    }
    public String getRepoCloneDir() { return repoCloneDir; }
    public String getGitHubToken() { return githubToken; }
    public String getGitHubAuthMode() { return githubAuthMode; }
    public String getGitAuthMode() { return githubAuthMode; }
    public String getGitToken() { return githubToken; }
    public String getGitSshKeyFile() { return gitSshKeyFile; }
    public String getGitSshKnownHosts() { return gitSshKnownHosts; }

    /** Project deploy key from the backend; never logged or persisted by us. */
    public String getGitSshKeyPem() { return gitSshKeyPem; }

    public void setGitSshKeyPem(String pem) {
        this.gitSshKeyPem = pem == null || pem.isBlank() ? null : pem;
    }

    /** Root under which local filesystem repositories may be cloned. */
    public String getLocalRepoRoot() { return localRepoRoot; }
    public boolean isAllowPat() { return allowPat; }

    public HarnessConfig getHarnessConfig() { return harnessConfig; }
    public SandboxConfig getSandboxConfig() { return sandboxConfig; }
    public String getHarnessBin() { return harnessConfig.binary(); }
    public long getHarnessStartupTimeoutMs() { return harnessConfig.startupTimeout().toMillis(); }
    public long getHarnessMaxDurationMinutes() { return harnessConfig.maxDuration().toMinutes(); }
    public java.util.List<String> getHarnessVerifyCommands() { return harnessConfig.verificationCommands(); }
    public java.util.List<String> getHarnessProtectedPaths() { return harnessConfig.protectedPaths(); }
    public String getHarnessModel() { return harnessConfig.modelOverride(); }

    public String getApiUrl() {
        return backendUrl.endsWith("/") ? backendUrl + "api/v1" : backendUrl + "/api/v1";
    }

    public String getGitHubBranchName(Long ticketId, String ticketTitle) {
        String slug = ticketTitle.toLowerCase()
            .replaceAll("[^a-z0-9]+", "-")
            .replaceAll("^-|-$", "");
        if (slug.length() > 50) {
            slug = slug.substring(0, 50);
        }
        return "vibecode/ticket-" + ticketId + "-" + slug;
    }

    private static String requireEnv(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) {
            throw new IllegalStateException("Required environment variable not set: " + name);
        }
        return value;
    }

    private static String getEnv(String name, String defaultValue) {
        String value = System.getenv(name);
        return (value != null && !value.isBlank()) ? value : defaultValue;
    }

    private static long getLongEnv(String name, long defaultValue) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) return defaultValue;
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException e) {
            return defaultValue;
        }
    }

    private static int getIntEnv(String name, int defaultValue) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) return defaultValue;
        try {
            return Integer.parseInt(value);
        } catch (NumberFormatException e) {
            return defaultValue;
        }
    }

    /** An optional integer env value; a present but malformed value fails fast. */
    private static Integer optionalIntEnv(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return Integer.valueOf(value.trim());
        } catch (NumberFormatException e) {
            throw new IllegalStateException(
                name + " must be an integer (got '" + value + "')");
        }
    }

    @Override
    public String toString() {
        return "AgentConfig{" +
            "backendUrl='" + backendUrl + '\'' +
            ", projectId='" + projectId + '\'' +
            ", repo='" + repoOwner + "/" + repoName + '\'' +
            ", aiProvider='" + aiProvider + '\'' +
            ", aiModel='" + aiModel + '\'' +
            ", aiMaxTokens=" + aiMaxTokens +
            ", dryRun=" + dryRun +
            ", maxTicketsPerCycle=" + maxTicketsPerCycle +
            ", role='" + role + '\'' +
            ", runtimeId='" + runtimeId + '\'' +
            ", runtimeCredentialFile='" + runtimeCredentialFile + '\'' +
            ", poolLeaseMode=" + poolLeaseMode +
            ", modelRef='" + modelRef + '\'' +
            ", effort='" + effort + '\'' +
            ", repoCloneDir='" + repoCloneDir + '\'' +
            ", sandboxMode='" + sandboxConfig.mode() + '\'' +
            '}';
    }
}
