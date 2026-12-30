package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.WorkspaceManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * fg-40: focused task-mode worker.
 *
 * Runs one orchestrated work task from its fg-155 task lease. It validates the
 * server-provided task role/branch/scope envelope, enforces read-only roles
 * and scoped worker writes, verifies in the sandbox, publishes branch-only to
 * the task branch (never a PR or the integration branch), and submits a
 * validated versioned handoff. The taskless ticket flow is untouched.
 */
public final class WorkTaskProcessor {

    private static final Logger log = LoggerFactory.getLogger(WorkTaskProcessor.class);
    private static final Pattern TASK_BRANCH =
        Pattern.compile("^vibecode/ticket-(\\d+)/[0-9]+/[a-z][a-z0-9_-]{0,63}$");
    private static final Map<String, String> ROLE_MAP = Map.of(
        "architect", "planner",
        "builder", "worker",
        "fixer", "worker",
        "reviewer", "reviewer"
    );
    private static final Duration CLONE_TIMEOUT = Duration.ofMinutes(5);

    @FunctionalInterface
    public interface TaskExecutor {
        TaskExecution execute(WorkTaskContext context) throws IOException;
    }

    public interface TaskWorkspace {
        void cloneTaskBranch(String repoUrl, String branch, String baseBranch, Duration timeout)
            throws IOException;
        DiffSummary stageFreshDiff() throws IOException;
        String commitAndPushStaged(String message, String branch) throws IOException;

        /** Root directory of the cloned task workspace, once available. */
        default Path workspaceRoot() {
            return null;
        }

        /** Runtime cache directory for repo-profile caches, when available. */
        default Path cacheRoot() {
            return null;
        }

        /** Guarded tree paths for PublishingGuard alias checks. */
        default List<String> guardedTreePaths() throws IOException {
            return List.of();
        }

        /** Changed blobs in the guarded tree for SecretLeakGuard. */
        default List<WorkspaceManager.GuardedBlob> guardedChangedBlobs() throws IOException {
            return List.of();
        }

        default void discardStaged() {
            // Test workspaces may not maintain a staged index.
        }
    }

    public interface TaskBackend {
        Map<String, Object> startTaskRun(long ticketId, String taskId, Map<String, Object> body)
            throws IOException;
        void submitHandoff(long ticketId, String taskId, Map<String, Object> payload)
            throws IOException;
        void finishRun(String runId, String status, String error) throws IOException;
    }

    public static final class TaskExecution {
        private final boolean succeeded;
        private final boolean verificationPassed;
        private final List<Map<String, Object>> checks;
        private final List<Map<String, Object>> findings;
        private final List<String> decisions;
        private final List<String> residualRisks;
        private final List<String> openQuestions;
        private final String errorCode;

        private TaskExecution(
            boolean succeeded,
            boolean verificationPassed,
            List<Map<String, Object>> checks,
            List<Map<String, Object>> findings,
            List<String> decisions,
            List<String> residualRisks,
            List<String> openQuestions,
            String errorCode
        ) {
            this.succeeded = succeeded;
            this.verificationPassed = verificationPassed;
            this.checks = checks == null ? List.of() : List.copyOf(checks);
            this.findings = findings == null ? List.of() : List.copyOf(findings);
            this.decisions = decisions == null ? List.of() : List.copyOf(decisions);
            this.residualRisks = residualRisks == null ? List.of() : List.copyOf(residualRisks);
            this.openQuestions = openQuestions == null ? List.of() : List.copyOf(openQuestions);
            this.errorCode = errorCode;
        }

        public static TaskExecution failed(String errorCode) {
            return new TaskExecution(false, false, List.of(), List.of(), List.of(), List.of(), List.of(), errorCode);
        }

        public static TaskExecution of(
            boolean succeeded,
            boolean verificationPassed,
            List<Map<String, Object>> checks,
            List<Map<String, Object>> findings,
            List<String> decisions,
            List<String> residualRisks,
            List<String> openQuestions,
            String errorCode
        ) {
            return new TaskExecution(succeeded, verificationPassed, checks, findings,
                decisions, residualRisks, openQuestions, errorCode);
        }

        public boolean isSucceeded() { return succeeded; }
        public boolean verificationPassed() { return verificationPassed; }
        public List<Map<String, Object>> checks() { return checks; }
        public List<Map<String, Object>> findings() { return findings; }
        public List<String> decisions() { return decisions; }
        public List<String> residualRisks() { return residualRisks; }
        public List<String> openQuestions() { return openQuestions; }
        public String errorCode() { return errorCode; }
    }

    public static final class WorkTaskContext {
        private final AgentConfig config;
        private final Ticket ticket;
        private final String taskId;
        private final String taskRole;
        private final String runtimeRole;
        private final String branch;
        private final Path workspaceRoot;
        private final Path cacheRoot;
        private final String runId;
        private final Map<String, Object> runData;

        WorkTaskContext(AgentConfig config, Ticket ticket, String taskId,
                        String taskRole, String runtimeRole, String branch) {
            this(config, ticket, taskId, taskRole, runtimeRole, branch, null, null, null, Map.of());
        }

        WorkTaskContext(AgentConfig config, Ticket ticket, String taskId,
                        String taskRole, String runtimeRole, String branch,
                        Path workspaceRoot) {
            this(config, ticket, taskId, taskRole, runtimeRole, branch, workspaceRoot,
                null, null, Map.of());
        }

        WorkTaskContext(AgentConfig config, Ticket ticket, String taskId,
                        String taskRole, String runtimeRole, String branch,
                        Path workspaceRoot, String runId, Map<String, Object> runData) {
            this(config, ticket, taskId, taskRole, runtimeRole, branch, workspaceRoot,
                null, runId, runData);
        }

        WorkTaskContext(AgentConfig config, Ticket ticket, String taskId,
                        String taskRole, String runtimeRole, String branch,
                        Path workspaceRoot, Path cacheRoot, String runId,
                        Map<String, Object> runData) {
            this.config = config;
            this.ticket = ticket;
            this.taskId = taskId;
            this.taskRole = taskRole;
            this.runtimeRole = runtimeRole;
            this.branch = branch;
            this.workspaceRoot = workspaceRoot;
            this.cacheRoot = cacheRoot;
            this.runId = runId;
            this.runData = runData == null ? Map.of() : Map.copyOf(runData);
        }

        public AgentConfig getConfig() { return config; }
        public Ticket getTicket() { return ticket; }
        public String getTaskId() { return taskId; }
        public String getTaskRole() { return taskRole; }
        public String getRuntimeRole() { return runtimeRole; }
        public String getBranch() { return branch; }
        public Path getWorkspaceRoot() { return workspaceRoot; }
        public Path getCacheRoot() { return cacheRoot; }
        public String getRunId() { return runId; }
        public Map<String, Object> getRunData() { return runData; }
        public List<String> getWriteScope() { return config.getWorkTaskWriteScope(); }
        public boolean isReadOnly() { return isReadOnlyRole(runtimeRole); }
    }

    public static final class WorkTaskResult {
        private final String taskId;
        private final String branch;
        private final String headSha;
        private final String status;
        private final String outcome;
        private final String errorCode;
        private final String runId;
        private final WorkTaskHandoff handoff;

        WorkTaskResult(String taskId, String branch, String headSha, String status,
                       String outcome, String errorCode, String runId,
                       WorkTaskHandoff handoff) {
            this.taskId = taskId;
            this.branch = branch;
            this.headSha = headSha;
            this.status = status;
            this.outcome = outcome;
            this.errorCode = errorCode;
            this.runId = runId;
            this.handoff = handoff;
        }

        public String getTaskId() { return taskId; }
        public String getBranch() { return branch; }
        public String getHeadSha() { return headSha; }
        public String getStatus() { return status; }
        public String getOutcome() { return outcome; }
        public String getErrorCode() { return errorCode; }
        public String getRunId() { return runId; }
        public WorkTaskHandoff getHandoff() { return handoff; }
        public boolean isSuccess() { return "succeeded".equals(status); }
    }

    private final AgentConfig config;
    private final ApiService apiService;
    private final TaskExecutor executor;
    private final TaskWorkspace workspaceOverride;
    private final TaskBackend backend;
    private final PublishingGuard publishingGuard;
    private final SecretLeakGuard secretLeakGuard;
    private final HarnessPrivacyPipeline privacyPipeline;
    private volatile ProviderSettings providerSettings;

    public WorkTaskProcessor(AgentConfig config, ApiService apiService) {
        this(config, apiService, null, null, null);
    }

    public WorkTaskProcessor(
        AgentConfig config,
        ApiService apiService,
        TaskExecutor executor,
        TaskWorkspace workspace,
        TaskBackend backend
    ) {
        this(config, apiService, executor, workspace, backend,
            new PublishingGuard(config != null && config.getHarnessConfig() != null
                ? config.getHarnessConfig().protectedPaths() : List.of()),
            new SecretLeakGuard(List.of()),
            new HarnessPrivacyPipeline());
    }

    public WorkTaskProcessor(
        AgentConfig config,
        ApiService apiService,
        TaskExecutor executor,
        TaskWorkspace workspace,
        TaskBackend backend,
        PublishingGuard publishingGuard,
        SecretLeakGuard secretLeakGuard,
        HarnessPrivacyPipeline privacyPipeline
    ) {
        this.config = config;
        this.apiService = apiService;
        this.executor = executor == null
            ? context -> {
                throw new IOException("No work task executor is configured");
            }
            : executor;
        this.workspaceOverride = workspace;
        this.backend = backend == null && apiService != null ? defaultBackend(apiService) : backend;
        this.publishingGuard = publishingGuard == null
            ? new PublishingGuard(List.of()) : publishingGuard;
        this.secretLeakGuard = secretLeakGuard == null
            ? new SecretLeakGuard(List.of()) : secretLeakGuard;
        this.privacyPipeline = privacyPipeline == null
            ? new HarnessPrivacyPipeline() : privacyPipeline;
    }

    /** Provider attribution for the task run start (budget/model/privacy). */
    public void setProviderSettings(ProviderSettings value) {
        this.providerSettings = value;
    }

    private static TaskBackend defaultBackend(ApiService apiService) {
        return new TaskBackend() {
            @Override
            public Map<String, Object> startTaskRun(long ticketId, String taskId, Map<String, Object> body)
                    throws IOException {
                return apiService.startWorkTaskRun(ticketId, taskId, body);
            }

            @Override
            public void submitHandoff(long ticketId, String taskId, Map<String, Object> payload)
                    throws IOException {
                apiService.submitWorkTaskHandoff(ticketId, taskId, payload);
            }

            @Override
            public void finishRun(String runId, String status, String error) throws IOException {
                apiService.finishHarnessRun(runId, status, error, null, null);
            }
        };
    }

    public static String mapTaskRole(String taskRole) {
        if (taskRole == null) return null;
        String normalized = taskRole.trim().toLowerCase();
        String mapped = ROLE_MAP.get(normalized);
        if (mapped == null) {
            throw new IllegalArgumentException("Unsupported task role: " + taskRole);
        }
        return mapped;
    }

    public static boolean isReadOnlyRole(String runtimeRole) {
        return "planner".equals(runtimeRole) || "reviewer".equals(runtimeRole);
    }

    /** fg-166: completion-judge failures fail the task without publish/handoff. */
    public static boolean isTaskGoalJudgeFailure(String errorCode) {
        return "TASK_GOAL_JUDGE_FAILED".equals(errorCode)
            || "TASK_GOAL_JUDGE_INCOMPLETE".equals(errorCode);
    }

    public static String validateTaskBranch(long ticketId, String branch) {
        if (branch == null || branch.isBlank()) {
            throw new IllegalArgumentException("Task branch is required");
        }
        String value = branch.trim();
        if (value.endsWith("/integration")) {
            throw new IllegalArgumentException("Task branch cannot be the integration branch");
        }
        java.util.regex.Matcher matcher = TASK_BRANCH.matcher(value);
        if (!matcher.matches() || !matcher.group(1).equals(String.valueOf(ticketId))) {
            throw new IllegalArgumentException(
                "Task branch must match vibecode/ticket-" + ticketId + "/<planVersion>/<taskKey>");
        }
        return value;
    }

    public static String normalizeScopePath(String scope) {
        if (scope == null) throw new IllegalArgumentException("Scope entry is required");
        String value = scope.trim().replace('\\', '/');
        while (value.startsWith("./")) value = value.substring(2);
        if (value.isEmpty() || value.startsWith("/") || value.startsWith("~")
            || value.length() > 512 || value.indexOf('\u0000') >= 0
            || value.matches(".*[\\u0000-\\u001f].*")) {
            throw new IllegalArgumentException("Unsafe scope path");
        }
        List<String> segments = new ArrayList<>();
        for (String segment : value.split("/")) {
            if (segment.isEmpty()) continue;
            if ("." .equals(segment) || "..".equals(segment) || ".git".equals(segment)) {
                throw new IllegalArgumentException("Unsafe scope path");
            }
            segments.add(segment);
        }
        if (segments.isEmpty()) throw new IllegalArgumentException("Unsafe scope path");
        return String.join("/", segments);
    }

    private static Pattern globToRegex(String glob) {
        String normalized = normalizeScopePath(glob);
        StringBuilder regex = new StringBuilder("^");
        for (int i = 0; i < normalized.length(); i++) {
            char ch = normalized.charAt(i);
            if (ch == '*') {
                if (i + 1 < normalized.length() && normalized.charAt(i + 1) == '*') {
                    i++;
                    if (i + 1 < normalized.length() && normalized.charAt(i + 1) == '/') {
                        i++;
                        regex.append("(?:.*/)?");
                    } else {
                        regex.append(".*");
                    }
                } else {
                    regex.append("[^/]*");
                }
            } else if (ch == '?') {
                regex.append("[^/]");
            } else if ("\\.[]{}()+-^$|".indexOf(ch) >= 0) {
                regex.append('\\').append(ch);
            } else {
                regex.append(ch);
            }
        }
        regex.append('$');
        return Pattern.compile(regex.toString());
    }

    public static boolean matchesScope(String scope, String path) {
        try {
            String patternValue = normalizeScopePath(scope);
            String pathValue = normalizeScopePath(path);
            if (globToRegex(patternValue).matcher(pathValue).matches()) return true;
            if (!patternValue.contains("*") && !patternValue.contains("?")) {
                return pathValue.equals(patternValue) || pathValue.startsWith(patternValue + "/");
            }
            return false;
        } catch (IllegalArgumentException unsafe) {
            return false;
        }
    }

    /**
     * Worker task changes must all stay inside the declared scopes; read-only
     * roles must not change any file.
     */
    public static void validateChangedPaths(
        Collection<String> paths,
        String runtimeRole,
        List<String> writeScope
    ) throws IOException {
        List<String> changed = paths == null ? List.of() : new ArrayList<>(paths);
        if (isReadOnlyRole(runtimeRole)) {
            if (!changed.isEmpty()) {
                throw new ScopeViolationException("Read-only task role cannot change files");
            }
            return;
        }
        if (writeScope == null || writeScope.isEmpty()) {
            throw new ScopeViolationException("Worker task has no declared write scope");
        }
        List<String> normalizedScopes = new ArrayList<>();
        for (String scope : writeScope) {
            normalizedScopes.add(normalizeScopePath(scope));
        }
        for (String path : changed) {
            String normalized = normalizeScopePath(path);
            boolean allowed = normalizedScopes.stream()
                .anyMatch(scope -> matchesScope(scope, normalized));
            if (!allowed) {
                throw new ScopeViolationException(
                    "Changed path is outside the task write scope: " + normalized);
            }
        }
    }

    public static final class ScopeViolationException extends IOException {
        public ScopeViolationException(String message) {
            super(message);
        }
    }

    private TaskWorkspace workspaceFor(WorkTaskContext context, String repoUrl) throws IOException {
        if (workspaceOverride != null) return workspaceOverride;
        WorkspaceManager manager = new WorkspaceManager(
            config.getRepoCloneDir(),
            config.getRepoName() == null ? "repo" : config.getRepoName(),
            config.isDryRun(),
            config.getGitHubToken()
        );
        manager.setLocalRepoRoot(config.getLocalRepoRoot());
        manager.setSshCredentials(
            config.getGitSshKeyPem(),
            config.getGitSshKeyFile(),
            config.getGitSshKnownHosts());
        manager.configureTaskPublish(context.getBranch());
        return new TaskWorkspace() {
            @Override
            public void cloneTaskBranch(String repoUrlValue, String branch, String baseBranch,
                                        Duration timeout) throws IOException {
                manager.cloneRepo(repoUrlValue, branch, baseBranch, timeout);
            }

            @Override
            public DiffSummary stageFreshDiff() throws IOException {
                return manager.stageFreshDiff();
            }

            @Override
            public String commitAndPushStaged(String message, String branch) throws IOException {
                return manager.commitAndPushStaged(message, branch);
            }

            @Override
            public Path workspaceRoot() {
                return manager.getRepoDir();
            }

            @Override
            public Path cacheRoot() {
                return manager.getCacheDir();
            }

            @Override
            public List<String> guardedTreePaths() throws IOException {
                return manager.guardedTreePaths();
            }

            @Override
            public List<WorkspaceManager.GuardedBlob> guardedChangedBlobs() throws IOException {
                return manager.guardedChangedBlobs();
            }

            @Override
            public void discardStaged() {
                manager.discardStaged();
            }
        };
    }

    private static final class PublishBlockedException extends IOException {
        PublishBlockedException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    @SuppressWarnings("unchecked")
    private static List<String> changedPaths(DiffSummary summary) {
        if (summary == null) return List.of();
        List<String> paths = new ArrayList<>();
        for (DiffSummary.ChangedFile file : summary.files()) {
            if (file != null && file.path() != null) paths.add(file.path());
        }
        return paths;
    }

    public WorkTaskResult processTask(Ticket ticket) throws IOException {
        return processTask(ticket, Map.of());
    }

    public WorkTaskResult processTask(Ticket ticket, Map<String, Object> leaseContext)
            throws IOException {
        if (config == null || !config.isWorkTaskMode()) {
            throw new IllegalStateException("WorkTaskProcessor requires WORK_TASK_ID mode");
        }
        if (ticket == null || ticket.getId() == null) {
            throw new IllegalArgumentException("Assigned ticket is required");
        }
        String expectedTicket = config.getPoolLeaseTicketId();
        if (expectedTicket != null && !expectedTicket.isBlank()
            && !expectedTicket.trim().equals(String.valueOf(ticket.getId()))) {
            throw new IllegalStateException("Task ticket does not match the assigned pool lease");
        }
        String taskId = config.getWorkTaskId();
        if (leaseContext != null && leaseContext.get("workTaskId") != null
            && !String.valueOf(leaseContext.get("workTaskId")).equals(taskId)) {
            throw new IllegalStateException("Task lease context workTaskId mismatch");
        }
        String taskRole = config.getWorkTaskRole();
        String runtimeRole = mapTaskRole(taskRole);
        if ("merger".equals(config.getRole()) || !runtimeRole.equals(config.getRole())) {
            throw new IllegalStateException(
                "Task role " + taskRole + " requires runtime role " + runtimeRole);
        }
        String branch = validateTaskBranch(ticket.getId(), config.getWorkTaskBranch());
        List<String> scope = config.getWorkTaskWriteScope();
        if (isReadOnlyRole(runtimeRole) && !scope.isEmpty()) {
            throw new IllegalStateException("Read-only task role cannot declare a write scope");
        }
        if (!isReadOnlyRole(runtimeRole) && scope.isEmpty()) {
            throw new IllegalStateException("Worker task requires a declared write scope");
        }
        if (!isReadOnlyRole(runtimeRole) && scope.size() > 64) {
            throw new IllegalStateException("Task write scope exceeds 64 entries");
        }
        for (String entry : scope) normalizeScopePath(entry);

        String repoUrl = config.getRepoUrl();
        if (repoUrl == null || repoUrl.isBlank()) {
            if (apiService != null && config.getProjectId() != null) {
                Map<String, Object> repo = apiService.getRepoConfig(config.getProjectId());
                if (repo != null && repo.get("repoUrl") != null) {
                    repoUrl = String.valueOf(repo.get("repoUrl"));
                    config.setRepoUrl(repoUrl);
                }
            }
        }
        if (repoUrl == null || repoUrl.isBlank()) {
            throw new IOException("Repository URL is unavailable for work task execution");
        }

        WorkTaskContext context = new WorkTaskContext(
            config, ticket, taskId, taskRole.toLowerCase(), runtimeRole, branch);
        String runId = null;
        Map<String, Object> runData = Map.of();
        if (backend != null) {
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("branch", branch);
            if (config.getWorkTaskBaseSha() != null) {
                body.put("baseSha", config.getWorkTaskBaseSha());
            }
            ProviderSettings provider = providerSettings;
            if (provider != null) {
                if (provider.type() != null && !provider.type().isBlank()) {
                    body.put("provider", provider.normalizedType());
                }
                if (provider.model() != null && !provider.model().isBlank()) {
                    body.put("model", provider.model());
                }
                if (provider.baseUrl() != null && !provider.baseUrl().isBlank()) {
                    body.put("providerBaseUrl", provider.baseUrl());
                }
            }
            Map<String, Object> run = backend.startTaskRun(ticket.getId(), taskId, body);
            if (run != null) {
                runData = new LinkedHashMap<>(run);
                if (run.get("id") != null) runId = String.valueOf(run.get("id"));
            }
        }
        Map<String, Object> privacyPolicyRaw = mapValue(runData.get("privacy_policy"));
        HarnessPrivacyPolicy privacyPolicy = HarnessPrivacyPolicy.from(privacyPolicyRaw);

        List<String> changed = List.of();
        String headSha = config.getWorkTaskBaseSha() != null
            && config.getWorkTaskBaseSha().matches("^[0-9a-fA-F]{7,64}$")
            ? config.getWorkTaskBaseSha() : "0000000";
        TaskExecution execution = null;
        String failureCode = null;
        String status = "failed";
        WorkTaskHandoff handoff = null;
        TaskWorkspace workspace = null;
        try {
            workspace = workspaceFor(context, repoUrl);
            workspace.cloneTaskBranch(
                repoUrl, branch, config.getWorkTaskBaseBranch(), CLONE_TIMEOUT);
            WorkTaskContext executionContext = new WorkTaskContext(
                config, ticket, taskId, taskRole.toLowerCase(), runtimeRole, branch,
                workspace.workspaceRoot(), workspace.cacheRoot(), runId, runData);
            HarnessPrivacyGuard.configure(privacyPolicy);
            try {
                execution = executor.execute(executionContext);
            } finally {
                HarnessPrivacyGuard.configure(null);
            }
            if (execution == null) {
                throw new IOException("Work task executor returned no execution result");
            }
            if (!assertLeaseHeld(ticket.getId(), taskId, runId)) {
                failureCode = "TASK_LEASE_LOST";
                if (runId != null && backend != null) {
                    try {
                        backend.finishRun(runId, "failed", failureCode);
                    } catch (IOException ignored) {
                        // Best effort; the lease/run is already gone.
                    }
                }
                return new WorkTaskResult(
                    taskId, branch, headSha, "failed", "lease_lost",
                    failureCode, runId, null);
            }
            DiffSummary diff = workspace.stageFreshDiff();
            changed = changedPaths(diff);
            validateChangedPaths(changed, runtimeRole, scope);
            boolean budgetExceeded = "BUDGET_EXCEEDED".equals(execution.errorCode());
            boolean leaseLost = "TASK_LEASE_LOST".equals(execution.errorCode());
            boolean judgeFailed = isTaskGoalJudgeFailure(execution.errorCode());
            boolean success = execution.isSucceeded() && execution.verificationPassed();
            if (success) {
                if (isReadOnlyRole(runtimeRole)) {
                    status = "succeeded";
                } else {
                    try {
                        publishingGuard.assertPublishable(
                            diff, workspace.guardedTreePaths());
                        secretLeakGuard.assertClean(workspace.guardedChangedBlobs());
                    } catch (IllegalStateException blocked) {
                        throw new PublishBlockedException(blocked.getMessage(), blocked);
                    }
                    String message = "task(" + taskId + "): " + taskRole + " work";
                    try {
                        message = privacyPipeline.postflight(message, privacyPolicy).text();
                    } catch (HarnessPrivacyPipeline.PrivacyViolationException blocked) {
                        throw new PublishBlockedException(blocked.getMessage(), blocked);
                    }
                    if (!assertLeaseHeld(ticket.getId(), taskId, runId)) {
                        failureCode = "TASK_LEASE_LOST";
                        if (runId != null && backend != null) {
                            try {
                                backend.finishRun(runId, "failed", failureCode);
                            } catch (IOException ignored) {
                                // Best effort; the lease/run is already gone.
                            }
                        }
                        return new WorkTaskResult(
                            taskId, branch, headSha, "failed", "lease_lost",
                            failureCode, runId, null);
                    }
                    headSha = workspace.commitAndPushStaged(message, branch);
                    status = "succeeded";
                }
            } else {
                failureCode = execution.errorCode() != null
                    ? execution.errorCode()
                    : (execution.verificationPassed() ? "TASK_FAILED" : "TASK_VERIFICATION_FAILED");
            }
            if (!budgetExceeded && !leaseLost && !judgeFailed) {
                handoff = buildHandoff(
                    taskId, runtimeRole, status, branch, headSha, changed, execution, context);
                if (backend != null) {
                    backend.submitHandoff(ticket.getId(), taskId, handoff.toMap());
                }
            }
            if (runId != null && backend != null) {
                String finishStatus = "succeeded".equals(status)
                    ? "succeeded"
                    : (budgetExceeded ? "budget_exceeded" : "failed");
                backend.finishRun(runId, finishStatus, failureCode);
            }
            return new WorkTaskResult(
                taskId, branch, headSha, status,
                "succeeded".equals(status) ? "succeeded"
                    : (budgetExceeded ? "budget_exceeded" : "failed"),
                failureCode, runId, handoff);
        } catch (ScopeViolationException scopeError) {
            failureCode = "SCOPE_DENIED";
            if (runId != null && backend != null) {
                try {
                    backend.finishRun(runId, "failed", failureCode);
                } catch (IOException ignored) {
                    // Best effort; backend reaper recovers the task run.
                }
            }
            return new WorkTaskResult(
                taskId, branch, headSha, "failed", "scope_denied",
                failureCode, runId, null);
        } catch (PublishBlockedException blocked) {
            failureCode = "PUBLISH_BLOCKED";
            if (runId != null && backend != null) {
                try {
                    backend.finishRun(runId, "failed", failureCode);
                } catch (IOException ignored) {
                    // Best effort; backend reaper recovers the task run.
                }
            }
            return new WorkTaskResult(
                taskId, branch, headSha, "failed", "publish_blocked",
                failureCode, runId, null);
        } catch (IOException | RuntimeException error) {
            failureCode = "TASK_EXECUTION_FAILED";
            if (runId != null && backend != null) {
                try {
                    backend.finishRun(runId, "failed", failureCode);
                } catch (IOException ignored) {
                    // Best effort; backend reaper recovers the task run.
                }
            }
            return new WorkTaskResult(
                taskId, branch, headSha, "failed", "failed",
                failureCode, runId, null);
        } finally {
            if (workspace != null) {
                workspace.discardStaged();
            }
        }
    }

    /**
     * Verify the task lease/run is still held immediately before staging and
     * publishing. A revoked/expired lease or gone run fails closed.
     */
    private boolean assertLeaseHeld(long ticketId, String taskId, String runId) {
        if (apiService == null || runId == null || runId.isBlank()) {
            return true;
        }
        try {
            apiService.heartbeatWorkTask(ticketId, taskId, runId, null);
            return true;
        } catch (IOException | RuntimeException error) {
            log.warn("Could not verify the task lease before publish: {}",
                RedactionRegistry.redact(String.valueOf(error.getMessage())));
            return false;
        }
    }

    private static Map<String, Object> mapValue(Object value) {
        if (!(value instanceof Map<?, ?> map)) return Map.of();
        Map<String, Object> result = new LinkedHashMap<>();
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            if (entry.getKey() != null) {
                result.put(String.valueOf(entry.getKey()), entry.getValue());
            }
        }
        return result;
    }

    private WorkTaskHandoff buildHandoff(
        String taskId,
        String runtimeRole,
        String status,
        String branch,
        String headSha,
        List<String> changed,
        TaskExecution execution,
        WorkTaskContext context
    ) throws IOException {
        String taskRole = context.getTaskRole();
        Map<String, Object> planRef = new LinkedHashMap<>();
        if (config.getWorkTaskPlanId() != null) {
            planRef.put("planId", config.getWorkTaskPlanId());
        } else {
            planRef.put("planId", "unknown");
        }
        int attempt = 1;
        if (config.getWorkTaskAttempt() != null) {
            try {
                attempt = Math.max(1, Integer.parseInt(config.getWorkTaskAttempt()));
            } catch (NumberFormatException ignored) {
                attempt = 1;
            }
        }
        String safeHead = headSha != null && headSha.matches("^[0-9a-fA-F]{7,64}$")
            ? headSha : "0000000";
        try {
            return WorkTaskHandoff.builder()
                .taskId(taskId)
                .attempt(attempt)
                .role(taskRole)
                .status(status)
                .planRef(planRef)
                .branch(branch)
                .headSha(safeHead)
                .diffPaths(changed)
                .verification(execution.verificationPassed(), execution.checks())
                .findings(execution.findings())
                .decisions(execution.decisions())
                .residualRisks(execution.residualRisks())
                .openQuestions(execution.openQuestions())
                .build();
        } catch (IllegalArgumentException invalid) {
            // A rejected handoff is itself a failed task; never submit a
            // malformed/leaky artifact.
            throw new IOException("Invalid task handoff: " + invalid.getMessage(), invalid);
        }
    }
}
