package com.vibecode.agent.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.ApiResponse;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.model.TicketMessage;
import com.vibecode.agent.harness.RedactionRegistry;
import com.vibecode.agent.harness.HarnessPrivacyGuard;
import com.vibecode.agent.harness.EgressMtlsMaterial;
import com.vibecode.agent.harness.QuestionBridge;
import com.vibecode.agent.harness.RepoProfileSnapshot;
import com.vibecode.agent.harness.MergeSmokeJob;
import com.vibecode.agent.harness.QaJob;
import com.vibecode.agent.harness.RepoProfileValidation;
import com.fasterxml.jackson.databind.JsonNode;
import okhttp3.*;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * HTTP client for communicating with the Vibecode backend API.
 * Handles authentication, request/response parsing, and error handling.
 */
public class ApiService implements QuestionBridge.Transport {

    private final OkHttpClient httpClient;
    private final OkHttpClient eventHttpClient;
    private final ObjectMapper objectMapper;
    private final AgentConfig config;
    private final AgentAuthManager authManager;
    private final String baseUrl;
    private final java.nio.file.Path runtimeCredentialFile;
    private volatile Map<String, Object> lastBudgetPolicy;
    private volatile Map<String, Object> lastPrivacyPolicy;
    private volatile String providerBaseUrlContext;
    private volatile String providerRegionContext;

    public ApiService(AgentConfig config) {
        this(config, null);
    }

    public ApiService(AgentConfig config, AgentAuthManager authManager) {
        this.config = config;
        this.authManager = authManager;
        this.baseUrl = config.getApiUrl();
        String credentialPath = config.getRuntimeCredentialFile();
        this.runtimeCredentialFile = credentialPath == null || credentialPath.isBlank()
            ? null
            : java.nio.file.Path.of(credentialPath);
        this.objectMapper = new ObjectMapper();
        this.objectMapper.registerModule(new JavaTimeModule());
        this.httpClient = new OkHttpClient.Builder()
            .connectTimeout(java.time.Duration.ofSeconds(10))
            .readTimeout(java.time.Duration.ofSeconds(30))
            .writeTimeout(java.time.Duration.ofSeconds(30))
            .addInterceptor(new AgentAuthInterceptor())
            .build();
        // Event emission runs on the supervisor's tool-event path. Use a short,
        // event-specific timeout so a slow observability backend cannot stall
        // the harness itself.
        this.eventHttpClient = new OkHttpClient.Builder()
            .connectTimeout(java.time.Duration.ofSeconds(2))
            .readTimeout(java.time.Duration.ofSeconds(3))
            .writeTimeout(java.time.Duration.ofSeconds(3))
            .addInterceptor(new AgentAuthInterceptor())
            .build();
    }

    /**
     * Injects the current credential and retries once after a 401.
     *
     * <p>When a per-runtime credential file is configured, runtime-scoped
     * calls use that credential (fg-177) and no {@code X-Agent-Runtime} header
     * is needed; a 401 reloads the file so a supervisor rotation is picked up.
     * Otherwise the legacy node credential + runtime header is sent and a 401
     * refreshes the node token. A configured-but-unreadable/mismatched runtime
     * credential fails closed and never falls back to the shared node token.</p>
     */
    private final class AgentAuthInterceptor implements Interceptor {
        @Override
        public Response intercept(Chain chain) throws IOException {
            boolean runtimeCredential = usesRuntimeCredential();
            String token = currentAccessToken();
            if (token == null || token.isBlank()) {
                throw new IOException("Agent credential is not initialized");
            }
            Request request = withRuntime(chain.request().newBuilder()
                .header("X-API-Key", token), runtimeCredential);
            Response response = chain.proceed(request);
            if (response.code() == 401 && runtimeCredential) {
                response.close();
                String rotated = currentAccessToken();
                Response retry = chain.proceed(withRuntime(chain.request().newBuilder()
                    .header("X-API-Key", rotated), true));
                if (retry.code() == 401) {
                    // Terminal denial (revoked/expired): remove the local file
                    // so the supervisor reissues on its next sync instead of
                    // this child crash-looping with the same dead token.
                    invalidateRuntimeCredentialFile();
                }
                return retry;
            }
            if (response.code() == 401 && authManager != null && !config.isPoolLeaseMode()) {
                response.close();
                authManager.refreshAfterUnauthorized(token);
                String refreshed = authManager.ensureValidAccessToken();
                Response retry = chain.proceed(withRuntime(chain.request().newBuilder()
                    .header("X-API-Key", refreshed), false));
                return retry;
            }
            return response;
        }

        private Request withRuntime(Request.Builder builder, boolean runtimeCredential) {
            if (runtimeCredential) {
                // The runtime credential identifies the runtime; do not select
                // a runtime through the shared header.
                return builder.build();
            }
            String runtimeId = config.getRuntimeId();
            if (runtimeId != null && !runtimeId.isBlank()) {
                builder.header("X-Agent-Runtime", runtimeId);
            }
            return builder.build();
        }
    }

    /** True when this process has a per-runtime credential file configured. */
    public boolean usesRuntimeCredential() {
        return runtimeCredentialFile != null;
    }

    private void invalidateRuntimeCredentialFile() {
        if (runtimeCredentialFile != null) {
            new RuntimeCredentialStore(runtimeCredentialFile).invalidate();
        }
    }

    /**
     * Read the fresh per-runtime credential file. Always re-reads so a
     * supervisor rotation is observed without restarting the child. Rejects a
     * file bound to another runtime id.
     */
    private String runtimeCredentialToken() throws IOException {
        RuntimeCredentialStore.Credential credential =
            new RuntimeCredentialStore(runtimeCredentialFile).load();
        String expectedRuntimeId = config.getRuntimeId();
        if (expectedRuntimeId != null && !expectedRuntimeId.isBlank()
                && !expectedRuntimeId.equals(credential.runtimeId())) {
            throw new IOException("Runtime credential file belongs to a different runtime");
        }
        if (credential.token() == null || credential.token().isBlank()) {
            throw new IOException("Runtime credential file has no token");
        }
        RedactionRegistry.register(credential.token());
        return credential.token();
    }

    /**
     * Current API credential: pool lease token in ephemeral mode, otherwise
     * the per-runtime credential when configured, otherwise the node access
     * token.
     */
    public String currentAccessToken() throws IOException {
        if (config.isPoolLeaseMode()) {
            return config.getPoolLeaseToken();
        }
        if (runtimeCredentialFile != null) {
            return runtimeCredentialToken();
        }
        return authManager != null ? authManager.ensureValidAccessToken() : null;
    }

    /**
     * List available backlog tickets for the project.
     */
    public List<Ticket> listBacklogTickets() throws IOException {
        if (config.isPoolLeaseMode()) {
            throw new IOException("Pool lease workers must not poll the backlog");
        }
        String url = baseUrl + "/tickets/project/" + config.getProjectId() + "/backlog";
        ApiResponse<List<Ticket>> response = executeGet(url, new TypeReference<ApiResponse<List<Ticket>>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to list tickets: " + response.getError());
        }
        
        return response.getData() != null ? response.getData() : Collections.emptyList();
    }

    /**
     * Pick up a ticket (assign to self, set status to in_progress).
     */
    public Ticket pickUpTicket(Long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/pickup";
        ApiResponse<Ticket> response = executePost(url, null, new TypeReference<ApiResponse<Ticket>>() {});

        if (response.hasError()) {
            if (isReadinessFailed(response)) {
                throw new ReadinessException(response.getError().getMessage(),
                    response.getError().getDetails());
            }
            throw new IOException("Failed to pick up ticket " + ticketId + ": " + response.getError());
        }

        return response.getData();
    }

    /** fg-45: `READINESS_FAILED` has a machine-readable issue list. */
    private static boolean isReadinessFailed(ApiResponse<?> response) {
        return response.getError() != null
            && "READINESS_FAILED".equalsIgnoreCase(response.getError().getCode());
    }

    /**
     * Release a ticket (clear ownership, set status back to backlog).
     */
    public Ticket releaseTicket(Long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/release";
        ApiResponse<Ticket> response = executePost(url, null, new TypeReference<ApiResponse<Ticket>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to release ticket " + ticketId + ": " + response.getError());
        }
        
        return response.getData();
    }

    /**
     * Update ticket status.
     */
    public Ticket updateTicketStatus(Long ticketId, String newStatus) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId;
        Map<String, String> body = Map.of("status", newStatus);
        ApiResponse<Ticket> response = executePut(url, body, new TypeReference<ApiResponse<Ticket>>() {});

        if (response.hasError()) {
            if (isReadinessFailed(response)) {
                throw new ReadinessException(response.getError().getMessage(),
                    response.getError().getDetails());
            }
            throw new IOException("Failed to update ticket status: " + response.getError());
        }

        return response.getData();
    }

    /**
     * Update ticket PR URL (called after PR creation).
     */
    public void updateTicketPrUrl(Long ticketId, String prUrl) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId;
        Map<String, String> body = Map.of("prUrl", prUrl);
        ApiResponse<Ticket> response = executePut(url, body, new TypeReference<ApiResponse<Ticket>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to update ticket pr_url: " + response.getError());
        }
    }

    /**
     * Create or reuse the ticket review request through the backend, which owns
     * the connected provider and resolves the branch/base. Returns the provider
     * payload; branch-only providers return no `url`.
     */
    public Map<String, Object> createReviewRequest(
        long ticketId,
        String description,
        String headBranch,
        String baseBranch,
        String provider
    ) throws IOException {
        String url = baseUrl + "/git/" + ticketId + "/review";
        Map<String, Object> body = new HashMap<>();
        if (description != null && !description.isBlank()) {
            body.put("description", description);
        }
        if (headBranch != null && !headBranch.isBlank()) {
            body.put("headBranch", headBranch);
        }
        if (baseBranch != null && !baseBranch.isBlank()) {
            body.put("baseBranch", baseBranch);
        }
        if (provider != null && !provider.isBlank()) {
            body.put("provider", provider);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to create review request: " + response.getError());
        }
        return response.getData();
    }

    /**
     * fg-159: publish or update a marker-keyed QA report through the backend's
     * provider-neutral Git path. Returns { reviewId, updated }.
     */
    public Map<String, Object> publishReviewReport(
        long ticketId,
        String headSha,
        String marker,
        String body
    ) throws IOException {
        String url = baseUrl + "/git/" + ticketId + "/review/report";
        Map<String, Object> payload = new HashMap<>();
        payload.put("headSha", headSha);
        payload.put("marker", marker);
        payload.put("body", body);
        ApiResponse<Map<String, Object>> response = executePost(
            url, payload, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to publish review report: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * Persist a durable harness run before starting side effects (fg-33).
     */
    public Map<String, Object> startHarnessRun(
        Long ticketId,
        String branch,
        String workspacePath,
        String provider,
        String model,
        int attempt
    ) throws IOException {
        return startHarnessRun(ticketId, branch, workspacePath, provider, model, attempt,
            null, null);
    }

    public Map<String, Object> startHarnessRun(
        Long ticketId,
        String branch,
        String workspacePath,
        String provider,
        String model,
        int attempt,
        String repoProfileId,
        Integer repoProfileVersion
    ) throws IOException {
        return startHarnessRun(ticketId, branch, workspacePath, provider, model,
            attempt, repoProfileId, repoProfileVersion,
            providerBaseUrlContext, providerRegionContext);
    }

    /**
     * Provider metadata for the next run start (fg-42). The supervisor sets it
     * from the resolved provider settings so the backend can enforce
     * residency/local-only policy before the model is called.
     */
    public void setProviderContext(String baseUrl, String region) {
        this.providerBaseUrlContext = baseUrl;
        this.providerRegionContext = region;
    }

    /**
     * Start a fixer run: the fixed ticket already has a PR, so the backend
     * authorises it from the claimed fix request instead of the publish guard.
     */
    public Map<String, Object> startFixHarnessRun(
        Long ticketId,
        String branch,
        String workspacePath,
        String provider,
        String model,
        int attempt,
        String fixRequestId,
        String baseSha
    ) throws IOException {
        if (fixRequestId == null || fixRequestId.isBlank()) {
            throw new IllegalArgumentException("fixRequestId is required for a fix run");
        }
        if (baseSha == null || baseSha.isBlank()) {
            throw new IllegalArgumentException("baseSha is required for a fix run");
        }
        return startHarnessRun(
            ticketId, branch, workspacePath, provider, model, attempt,
            null, null, providerBaseUrlContext, providerRegionContext,
            "fix", fixRequestId, baseSha);
    }

    /**
     * Fixer run with a repo profile, for parity with the build path: the
     * profile drives dependency install and verification. Without one the
     * harness autodetects, as it does for a build run.
     */
    public Map<String, Object> startFixHarnessRun(
        Long ticketId,
        String branch,
        String workspacePath,
        String provider,
        String model,
        int attempt,
        String fixRequestId,
        String baseSha,
        String repoProfileId,
        Integer repoProfileVersion
    ) throws IOException {
        if (repoProfileId == null || repoProfileId.isBlank()) {
            if (repoProfileVersion != null) {
                throw new IllegalArgumentException(
                    "repoProfileVersion requires repoProfileId");
            }
            return startFixHarnessRun(ticketId, branch, workspacePath, provider, model,
                attempt, fixRequestId, baseSha);
        }
        if (repoProfileVersion == null || repoProfileVersion <= 0) {
            throw new IllegalArgumentException(
                "repoProfileVersion must be positive with repoProfileId");
        }
        if (fixRequestId == null || fixRequestId.isBlank()) {
            throw new IllegalArgumentException("fixRequestId is required for a fix run");
        }
        if (baseSha == null || baseSha.isBlank()) {
            throw new IllegalArgumentException("baseSha is required for a fix run");
        }
        return startHarnessRun(
            ticketId, branch, workspacePath, provider, model, attempt,
            repoProfileId, repoProfileVersion, providerBaseUrlContext, providerRegionContext,
            "fix", fixRequestId, baseSha);
    }

    public Map<String, Object> startHarnessRun(
        Long ticketId,
        String branch,
        String workspacePath,
        String provider,
        String model,
        int attempt,
        String repoProfileId,
        Integer repoProfileVersion,
        String providerBaseUrl,
        String providerRegion
    ) throws IOException {
        return startHarnessRun(
            ticketId, branch, workspacePath, provider, model, attempt,
            repoProfileId, repoProfileVersion, providerBaseUrl, providerRegion,
            "build", null, null);
    }

    private Map<String, Object> startHarnessRun(
        Long ticketId,
        String branch,
        String workspacePath,
        String provider,
        String model,
        int attempt,
        String repoProfileId,
        Integer repoProfileVersion,
        String providerBaseUrl,
        String providerRegion,
        String purpose,
        String fixRequestId,
        String baseSha
    ) throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("ticketId", ticketId);
        body.put("branch", branch);
        body.put("attempt", attempt);
        if (baseSha != null && !baseSha.isBlank()) {
            body.put("baseSha", baseSha);
        }
        if (purpose != null && !purpose.isBlank() && !"build".equals(purpose)) {
            body.put("purpose", purpose);
        }
        if (fixRequestId != null && !fixRequestId.isBlank()) {
            body.put("fixRequestId", fixRequestId);
        }
        if (workspacePath != null && !workspacePath.isBlank()) {
            body.put("workspacePath", workspacePath);
        }
        if (provider != null && !provider.isBlank()) {
            body.put("provider", provider);
        }
        if (model != null && !model.isBlank()) {
            body.put("model", model);
        }
        if (providerBaseUrl != null && !providerBaseUrl.isBlank()) {
            body.put("providerBaseUrl", providerBaseUrl);
        }
        if (providerRegion != null && !providerRegion.isBlank()) {
            body.put("providerRegion", providerRegion);
        }
        if (repoProfileId != null && !repoProfileId.isBlank()) {
            body.put("repoProfileId", repoProfileId);
            if (repoProfileVersion != null && repoProfileVersion > 0) {
                body.put("repoProfileVersion", repoProfileVersion);
            }
        }

        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            if (isFatalRunError(response)) {
                throw new FatalRunException(
                    "Harness run rejected: " + response.getError());
            }
            throw new IOException("Failed to start harness run: " + response.getError());
        }
        this.lastBudgetPolicy = response.getBudgetPolicy();
        this.lastPrivacyPolicy = response.getPrivacyPolicy();
        return response.getData();
    }

    /**
     * Budget/routing policy returned with the most recent run start, or null
     * when the backend did not include one.
     */
    public Map<String, Object> getLastBudgetPolicy() {
        return lastBudgetPolicy;
    }

    /**
     * Privacy/data-governance policy returned with the most recent run start.
     */
    public Map<String, Object> getLastPrivacyPolicy() {
        return lastPrivacyPolicy;
    }

    /**
     * Append a structured harness event. Best effort: the caller owns failure
     * handling, because observability must never abort a ticket.
     */
    public void emitHarnessEvent(Map<String, Object> event) throws IOException {
        ApiResponse<Map<String, Object>> response = executePostWithClient(
            eventHttpClient,
            baseUrl + "/harness/events",
            event,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            throw new IOException("Failed to emit harness event: " + response.getError());
        }
    }

    /**
     * Persist a human question for a run (fg-55). The OpenCode prompt stays
     * blocked while the bridge polls; this call is the persistence half.
     */
    @Override
    public long createHarnessQuestion(
        String runId,
        String externalId,
        String kind,
        String prompt,
        JsonNode options,
        Instant expiresAt
    ) throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("kind", kind == null ? "question" : kind);
        body.put("prompt", prompt);
        if (externalId != null && !externalId.isBlank()) {
            body.put("externalId", externalId);
        }
        if (options != null && !options.isMissingNode() && !options.isNull()) {
            body.put("options", objectMapper.convertValue(options, Object.class));
        }
        if (expiresAt != null) {
            body.put("expiresAt", expiresAt.toString());
        }
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/questions",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            throw new IOException("Failed to create harness question: " + response.getError());
        }
        Object id = response.getData() == null ? null : response.getData().get("id");
        if (id == null) {
            throw new IOException("Harness question response had no id");
        }
        return Long.parseLong(String.valueOf(id));
    }

    @Override
    public Map<String, Object> getHarnessQuestion(String runId, long questionId)
        throws IOException {
        ApiResponse<Map<String, Object>> response = executeGet(
            baseUrl + "/harness/runs/" + runId + "/questions/" + questionId,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            throw new IOException("Failed to read harness question: " + response.getError());
        }
        return response.getData() == null ? Map.of() : response.getData();
    }

    @Override
    public void expireHarnessQuestion(String runId, long questionId) throws IOException {
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/questions/" + questionId + "/expire",
            Map.of(),
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            throw new IOException("Failed to expire harness question: " + response.getError());
        }
    }

    /**
     * Report a cumulative usage snapshot for a run. The backend prices it from
     * the versioned table and keeps the greatest value.
     */
    public boolean recordHarnessUsage(String runId, Map<String, Object> usage) throws IOException {
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/usage",
            usage,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            if (isRunOrLeaseGone(response)) {
                throw new RunGoneException(
                    "Harness run/lease is no longer active for usage: " + response.getError());
            }
            throw new IOException("Failed to record harness usage: " + response.getError());
        }
        Object exceeded = response.getData() == null
            ? null
            : response.getData().get("quotaExceeded");
        return Boolean.TRUE.equals(exceeded) || "true".equals(String.valueOf(exceeded));
    }

    public void checkpointHarnessRun(
        String runId,
        String step,
        Map<String, Object> payload
    ) throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("step", step);
        body.put("payload", payload == null ? Map.of() : payload);

        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/checkpoints",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            if (isErrorCode(response, "NOT_FOUND") || isErrorCode(response, "CONFLICT")) {
                throw new RunGoneException(
                    "Harness run is no longer active: " + response.getError());
            }
            throw new IOException("Failed to record harness checkpoint: " + response.getError());
        }
    }

    public void heartbeatHarnessRun(String runId, String step) throws IOException {
        Map<String, Object> body = new HashMap<>();
        if (step != null && !step.isBlank()) {
            body.put("step", step);
        }

        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/heartbeat",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            if (isErrorCode(response, "NOT_FOUND") || isErrorCode(response, "CONFLICT")) {
                throw new RunGoneException(
                    "Harness run is no longer active: " + response.getError());
            }
            throw new IOException("Failed to heartbeat harness run: " + response.getError());
        }
    }

    /**
     * Finish a run and return its terminal status. The backend finish is
     * idempotent, so retrying after a lost response is safe.
     */
    public String finishHarnessRun(
        String runId,
        String status,
        String error,
        String headSha,
        String prUrl
    ) throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("status", status);
        if (error != null && !error.isBlank()) {
            body.put("error", error);
        }
        if (headSha != null && !headSha.isBlank()) {
            body.put("headSha", headSha);
        }
        if (prUrl != null && !prUrl.isBlank()) {
            body.put("prUrl", prUrl);
        }

        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/finish",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            throw new IOException("Failed to finish harness run: " + response.getError());
        }
        Object terminalStatus = response.getData() == null
            ? null
            : response.getData().get("status");
        return terminalStatus == null ? status : String.valueOf(terminalStatus);
    }

    /**
     * Claim the ticket lease. False means another unexpired run owns it;
     * transient errors throw so the caller can fail closed.
     */
    public boolean claimHarnessLease(Long ticketId, String runId, int ttlSeconds) throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("ticketId", ticketId);
        body.put("runId", runId);
        body.put("ttlSeconds", ttlSeconds);

        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/leases",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            if (isErrorCode(response, "CONFLICT")) {
                return false;
            }
            throw new IOException("Failed to claim harness lease: " + response.getError());
        }
        return response.getData() != null;
    }

    /**
     * Renew an already-held lease. False means the lease was lost; transient
     * errors throw so the heartbeat can retry on the next tick.
     */
    public boolean renewHarnessLease(Long ticketId, String runId, int ttlSeconds) throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("runId", runId);
        body.put("ttlSeconds", ttlSeconds);

        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/leases/" + ticketId + "/renew",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            if (isErrorCode(response, "CONFLICT")) {
                return false;
            }
            throw new IOException("Failed to renew harness lease: " + response.getError());
        }
        return response.getData() != null;
    }

    /**
     * Active runs owned by this agent, used for startup recovery.
     */
    public List<Map<String, Object>> listActiveHarnessRuns(long agentId) throws IOException {
        ApiResponse<List<Map<String, Object>>> response = executeGet(
            baseUrl + "/harness/agents/" + agentId + "/runs",
            new TypeReference<ApiResponse<List<Map<String, Object>>>>() {}
        );

        if (response.hasError()) {
            throw new IOException("Failed to list active harness runs: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyList();
    }

    /**
     * Due fix requests for the runtime's project (fg-32c2c2).
     *
     * @param limit 0 uses the backend default
     */
    public List<Map<String, Object>> listFixQueue(long projectId, int limit)
        throws IOException {
        String path = "/agents/fix-queue?projectId=" + projectId
            + (limit > 0 ? "&limit=" + limit : "");
        ApiResponse<List<Map<String, Object>>> response = executeGet(
            baseUrl + path,
            new TypeReference<ApiResponse<List<Map<String, Object>>>>() {}
        );
        if (response.hasError()) {
            throw new IOException("Failed to list the fix queue: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyList();
    }

    /**
     * Acceptance criteria for the fix prompt (fg-32c2c3b3b, FR6).
     *
     * <p>The endpoint returns rows; the prompt only needs the text. A failure
     * is not fatal for the fix: the caller logs it and prompts without
     * criteria rather than refusing to fix a finding.</p>
     */
    public List<String> listAcceptanceCriteria(long ticketId) throws IOException {
        ApiResponse<List<Map<String, Object>>> response = executeGet(
            baseUrl + "/tickets/" + ticketId + "/acceptance-criteria",
            new TypeReference<ApiResponse<List<Map<String, Object>>>>() {}
        );
        if (response.hasError()) {
            throw new IOException("Failed to list acceptance criteria: " + response.getError());
        }
        if (response.getData() == null) {
            return Collections.emptyList();
        }
        List<String> criteria = new ArrayList<>();
        for (Map<String, Object> row : response.getData()) {
            Object text = row == null ? null : row.get("text");
            if (text != null && !String.valueOf(text).isBlank()) {
                criteria.add(String.valueOf(text).trim());
            }
        }
        return criteria;
    }

    /**
     * Claim a fix request. A live lease owned by another runtime is a normal
     * "skip", so a CONFLICT returns null instead of failing the poll.
     */
    public Map<String, Object> claimFix(long ticketId, Integer leaseSeconds)
        throws IOException {
        Map<String, Object> body = new HashMap<>();
        if (leaseSeconds != null && leaseSeconds > 0) {
            body.put("leaseSeconds", leaseSeconds);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/tickets/" + ticketId + "/fix/claim",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            // CONFLICT: another live lease owns it. NOT_FOUND: the request
            // completed/requeued, the ticket left in_progress, or the ticket
            // was deleted between the queue list and this claim. All are a
            // normal skip; the backend does not separate the 404 causes.
            if (isErrorCode(response, "CONFLICT") || isErrorCode(response, "NOT_FOUND")) {
                return null;
            }
            throw new IOException("Failed to claim the fix request: " + response.getError());
        }
        return response.getData();
    }

    /**
     * Extend the fix lease. False means the lease is gone (expired or moved),
     * which the worker treats as "stop before publishing".
     */
    public boolean renewFix(long ticketId, Integer leaseSeconds) throws IOException {
        Map<String, Object> body = new HashMap<>();
        if (leaseSeconds != null && leaseSeconds > 0) {
            body.put("leaseSeconds", leaseSeconds);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/tickets/" + ticketId + "/fix/renew",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            // CONFLICT or NOT_FOUND both mean the lease is gone (or the
            // ticket was deleted); the worker stops before publishing rather
            // than retrying, which is safe in either case.
            if (isErrorCode(response, "CONFLICT") || isErrorCode(response, "NOT_FOUND")) {
                return false;
            }
            throw new IOException("Failed to renew the fix lease: " + response.getError());
        }
        return response.getData() != null;
    }

    /**
     * Mark a claimed fix request complete (fg-32d2a). The backend moves the
     * ticket back to review in the same transaction; a retry is idempotent by
     * request id, so a lost response is safe to repeat.
     */
    public Map<String, Object> completeFix(
        long ticketId,
        String requestId,
        String headSha
    ) throws IOException {
        if (requestId == null || requestId.isBlank()) {
            throw new IllegalArgumentException("requestId is required to complete a fix");
        }
        if (headSha == null || headSha.isBlank()) {
            throw new IllegalArgumentException("headSha is required to complete a fix");
        }
        Map<String, Object> body = new HashMap<>();
        body.put("requestId", requestId);
        body.put("headSha", headSha);
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/tickets/" + ticketId + "/fix/complete",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            String code = response.getError() == null ? null : response.getError().getCode();
            String message = "Failed to complete the fix request: " + response.getError();
            if (isPermanentErrorCode(code)) {
                throw new NonRetryableApiException(code, message);
            }
            throw new IOException(message);
        }
        return response.getData();
    }

    /**
     * 4xx codes the agent must not retry. 429 (rate limited) and anything
     * without a code stay retryable, as do 5xx responses.
     */
    static boolean isPermanentErrorCode(String code) {
        if (code == null || code.isBlank()) {
            return false;
        }
        return switch (code.trim().toUpperCase(java.util.Locale.ROOT)) {
            case "BAD_REQUEST", "VALIDATION_ERROR", "UNAUTHORIZED", "FORBIDDEN",
                 "NOT_FOUND", "CONFLICT", "RUNTIME_REQUIRED", "PROJECT_SCOPE_REQUIRED",
                 "AGENT_NOT_ASSIGNED" -> true;
            default -> false;
        };
    }

    /**
     * Record a failed fix attempt (fg-32d2b). The backend requeues with
     * backoff or escalates at the attempt limit; a retry after a lost response
     * is a conflict, so a rejection is terminal for the caller.
     */
    public Map<String, Object> failFix(
        long ticketId,
        String requestId,
        String error
    ) throws IOException {
        return failFix(ticketId, requestId, error, null);
    }

    /**
     * Record a failed fix attempt (fg-32d2b), including the attempt started by
     * this worker so a retry after a same-runtime re-claim is idempotent
     * (fg-32d17). A retry after a lost response no longer consumes a second
     * attempt.
     */
    public Map<String, Object> failFix(
        long ticketId,
        String requestId,
        String error,
        Integer attempt
    ) throws IOException {
        if (requestId == null || requestId.isBlank()) {
            throw new IllegalArgumentException("requestId is required to fail a fix");
        }
        Map<String, Object> body = new HashMap<>();
        body.put("requestId", requestId);
        if (error != null && !error.isBlank()) {
            body.put("error", error);
        }
        if (attempt != null) {
            body.put("attempt", attempt);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/tickets/" + ticketId + "/fix/fail",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );
        if (response.hasError()) {
            String code = response.getError() == null ? null : response.getError().getCode();
            String message = "Failed to record the fix failure: " + response.getError();
            if (isPermanentErrorCode(code)) {
                throw new NonRetryableApiException(code, message);
            }
            throw new IOException(message);
        }
        return response.getData();
    }

    /**
     * Workspace paths protected by a running run or an unexpired lease.
     * Workspace cleanup must fail closed when this call fails.
     */
    public List<String> listActiveWorkspacePaths(long agentId) throws IOException {
        ApiResponse<List<String>> response = executeGet(
            baseUrl + "/harness/agents/" + agentId + "/workspaces",
            new TypeReference<ApiResponse<List<String>>>() {}
        );

        if (response.hasError()) {
            throw new IOException("Failed to list active harness workspaces: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyList();
    }

    /**
     * Persist publish evidence before the terminal finish so recovery can adopt
     * a run whose finish response was lost.
     */
    public void recordHarnessPublish(String runId, String headSha, String prUrl) throws IOException {
        Map<String, Object> body = new HashMap<>();
        if (headSha != null && !headSha.isBlank()) {
            body.put("headSha", headSha);
        }
        if (prUrl != null && !prUrl.isBlank()) {
            body.put("prUrl", prUrl);
        }
        if (body.isEmpty()) {
            return;
        }

        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/publish",
            body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            throw new IOException("Failed to record harness publish: " + response.getError());
        }
    }

    /**
     * Ask the backend to reconcile a terminal run immediately. This closes the
     * window where recovery has finished a published run but the ticket is
     * still in backlog until the next reaper sweep.
     */
    public Map<String, Object> reconcileHarnessRun(String runId) throws IOException {
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/reconcile",
            Map.of(),
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            throw new IOException("Failed to reconcile harness run: " + response.getError());
        }
        return response.getData();
    }

    /**
     * Return the ticket to backlog after recovery failed its run. The backend
     * only releases when the ticket is still in_progress with no PR.
     */
    public boolean releaseHarnessTicket(String runId) throws IOException {
        ApiResponse<Map<String, Object>> response = executePost(
            baseUrl + "/harness/runs/" + runId + "/release-ticket",
            Map.of(),
            new TypeReference<ApiResponse<Map<String, Object>>>() {}
        );

        if (response.hasError()) {
            throw new IOException("Failed to release harness ticket: " + response.getError());
        }
        Object released = response.getData() == null
            ? null
            : response.getData().get("released");
        return Boolean.TRUE.equals(released) || "true".equals(String.valueOf(released));
    }

    private static boolean isErrorCode(ApiResponse<?> response, String code) {
        return response.getError() != null && code.equals(response.getError().getCode());
    }

    /**
     * True when an error means the run or its pool/task lease is gone or
     * revoked, so the agent must stop instead of treating it as transient.
     */
    static boolean isRunOrLeaseGone(ApiResponse<?> response) {
        if (response == null || response.getError() == null) return false;
        String code = response.getError().getCode();
        if (code == null) return false;
        String normalised = code.toUpperCase(java.util.Locale.ROOT);
        return normalised.startsWith("LEASE_")
            || "TASK_LEASE_LOST".equals(normalised)
            || "NOT_FOUND".equals(normalised)
            || "CONFLICT".equals(normalised)
            || "KILL_SWITCH_ACTIVE".equals(normalised)
            || "BUDGET_EXHAUSTED".equals(normalised)
            || "PRIVACY_DENIED".equals(normalised)
            || "RUNTIME_INACTIVE".equals(normalised)
            || "RUNTIME_REVOKED".equals(normalised)
            || "FORBIDDEN".equals(normalised)
            || "UNAUTHORIZED".equals(normalised);
    }

    /** A backend decision (401/403/409/400) that must stop the run immediately. */
    static boolean isFatalRunError(ApiResponse<?> response) {
        if (response == null) {
            return false;
        }
        return isErrorCode(response, "CONFLICT")
            || isErrorCode(response, "FORBIDDEN")
            || isErrorCode(response, "VALIDATION_ERROR")
            || isErrorCode(response, "UNAUTHORIZED")
            || isErrorCode(response, "KEY_EXPIRED");
    }

    /** The run was reaped or finished while this agent was still working. */
    public static class RunGoneException extends IOException {
        public RunGoneException(String message) {
            super(message);
        }
    }

    /** The backend refused the run for an authorization/conflict reason. */
    public static class FatalRunException extends IOException {
        public FatalRunException(String message) {
            super(message);
        }
    }

    /**
     * The backend permanently rejected the request (4xx). Retrying the same
     * call cannot succeed until something else changes, so callers must drop
     * it instead of keeping it in a retry loop.
     */
    public static class NonRetryableApiException extends IOException {
        private final String code;

        public NonRetryableApiException(String code, String message) {
            super(message);
            this.code = code;
        }

        public String getCode() {
            return code;
        }
    }

    /**
     * Post a message on a ticket.
     */
    public TicketMessage postMessage(Long ticketId, String messageType, String content) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/messages";
        Map<String, Object> body = Map.of(
            "messageType", messageType,
            "content", HarnessPrivacyGuard.forStorage(content)
        );
        ApiResponse<TicketMessage> response = executePost(url, body, new TypeReference<ApiResponse<TicketMessage>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to post message: " + response.getError());
        }
        
        return response.getData();
    }

    /**
     * Get messages for a ticket.
     */
    public List<TicketMessage> getMessages(Long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/messages";
        ApiResponse<List<TicketMessage>> response = executeGet(url, new TypeReference<ApiResponse<List<TicketMessage>>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to get messages: " + response.getError());
        }
        
        return response.getData() != null ? response.getData() : Collections.emptyList();
    }

    /**
     * fg-140: trigger/retry the project's default or named allowlisted Jenkins
     * job for a ticket head. Only worker runtimes may call this route; the
     * Jenkins credential stays in the backend broker.
     */
    public Map<String, Object> triggerCiBuild(
        long ticketId,
        String job,
        String sha
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/ci/builds";
        Map<String, Object> body = new HashMap<>();
        if (job != null && !job.isBlank()) {
            body.put("job", job.trim());
        }
        if (sha != null && !sha.isBlank()) {
            body.put("sha", sha.trim());
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to trigger CI build: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** List ticket-linked CI builds (worker/reviewer read-only broker). */
    public Map<String, Object> listCiBuilds(long ticketId, int limit, int offset) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/ci/builds"
            + "?limit=" + Math.max(1, limit) + "&offset=" + Math.max(0, offset);
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to list CI builds: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** Read one ticket-linked CI build status. */
    public Map<String, Object> getCiBuild(long ticketId, String buildId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/ci/builds/"
            + java.net.URLEncoder.encode(String.valueOf(buildId), StandardCharsets.UTF_8);
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to read CI build: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** Read a bounded redacted chunk of a ticket-linked Jenkins build log. */
    public Map<String, Object> getCiBuildLogs(
        long ticketId,
        String buildId,
        int offset,
        int limit
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/ci/builds/"
            + java.net.URLEncoder.encode(String.valueOf(buildId), StandardCharsets.UTF_8)
            + "/logs?offset=" + Math.max(0, offset) + "&limit=" + Math.max(1, limit);
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to read CI build logs: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    private static String providerQuery(String provider) {
        if (provider == null || provider.isBlank()) return "";
        return "?provider=" + java.net.URLEncoder.encode(provider.trim(), StandardCharsets.UTF_8);
    }

    private <T> ApiResponse<T> executeGet(String url, TypeReference<ApiResponse<T>> typeRef) throws IOException {
        Request request = new Request.Builder()
            .url(url)
            .get()
            .build();

        try (Response response = httpClient.newCall(request).execute()) {
            String body = response.body() != null ? response.body().string() : "";
            return objectMapper.readValue(body, typeRef);
        }
    }

    private <T> ApiResponse<T> executePost(String url, Object body, TypeReference<ApiResponse<T>> typeRef) throws IOException {
        return executePostWithClient(httpClient, url, body, typeRef);
    }

    private <T> ApiResponse<T> executePostWithClient(
            OkHttpClient client,
            String url,
            Object body,
            TypeReference<ApiResponse<T>> typeRef) throws IOException {
        String json = body != null ? objectMapper.writeValueAsString(body) : "{}";
        RequestBody requestBody = RequestBody.create(json, MediaType.get("application/json"));

        Request request = new Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .post(requestBody)
            .build();

        try (Response response = client.newCall(request).execute()) {
            String responseBody = response.body() != null ? response.body().string() : "";
            return objectMapper.readValue(responseBody, typeRef);
        }
    }

    private <T> ApiResponse<T> executePatch(String url, Object body, TypeReference<ApiResponse<T>> typeRef) throws IOException {
        String json = body != null ? objectMapper.writeValueAsString(body) : "{}";
        RequestBody requestBody = RequestBody.create(json, MediaType.get("application/json"));

        Request request = new Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .patch(requestBody)
            .build();

        try (Response response = httpClient.newCall(request).execute()) {
            String responseBody = response.body() != null ? response.body().string() : "";
            return objectMapper.readValue(responseBody, typeRef);
        }
    }

    private <T> ApiResponse<T> executePut(String url, Object body, TypeReference<ApiResponse<T>> typeRef) throws IOException {
        String json = body != null ? objectMapper.writeValueAsString(body) : "{}";
        RequestBody requestBody = RequestBody.create(json, MediaType.get("application/json"));

        Request request = new Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .put(requestBody)
            .build();

        try (Response response = httpClient.newCall(request).execute()) {
            String responseBody = response.body() != null ? response.body().string() : "";
            return objectMapper.readValue(responseBody, typeRef);
        }
    }

    /** Read the single lease-scoped bootstrap context for pool lease mode. */
    public Map<String, Object> getPoolLeaseContext() throws IOException {
        if (!config.isPoolLeaseMode()) {
            throw new IOException("Agent is not in pool lease mode");
        }
        String url = baseUrl + "/pool/leases/current";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to read pool lease context: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** fg-40: read the task-bound context/handoff dependencies for a task. */
    public Map<String, Object> getWorkTaskContext(long ticketId, String taskId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/work/tasks/" + taskId + "/context";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to get work task context: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** fg-40: start the durable task run for a claimed task lease. */
    public Map<String, Object> startWorkTaskRun(
        long ticketId, String taskId, Map<String, Object> body) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/work/tasks/" + taskId + "/run";
        ApiResponse<Map<String, Object>> response = executePost(
            url, body == null ? new HashMap<>() : body,
            new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to start work task run: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * fg-40: renew a task-bound run lease and heartbeat the task run.
     * A 404/409/lease-lost response throws {@link RunGoneException} so the
     * executor can stop the model turn instead of continuing without a lease.
     */
    public Map<String, Object> heartbeatWorkTask(
        long ticketId, String taskId, String runId, Integer ttlSeconds
    ) throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("runId", runId);
        if (ttlSeconds != null) body.put("ttlSeconds", ttlSeconds);
        String url = baseUrl + "/tickets/" + ticketId + "/work/tasks/" + taskId + "/heartbeat";
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            if (isRunOrLeaseGone(response)) {
                throw new RunGoneException(
                    "Work task lease/run is no longer active: " + response.getError());
            }
            throw new IOException("Failed to heartbeat work task: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** fg-40: submit a validated task handoff to the backend. */
    public void submitWorkTaskHandoff(
        long ticketId, String taskId, Map<String, Object> payload) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/work/tasks/" + taskId + "/handoff";
        ApiResponse<Object> response = executePost(
            url, payload, new TypeReference<ApiResponse<Object>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to submit work task handoff: " + response.getError());
        }
    }

    /** Fetch the one assigned ticket; lease mode never lists backlog. */
    public Ticket getTicket(Long ticketId) throws IOException {
        if (ticketId == null) throw new IOException("ticketId is required");
        String url = baseUrl + "/tickets/" + ticketId;
        ApiResponse<Ticket> response = executeGet(url, new TypeReference<ApiResponse<Ticket>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to get assigned ticket " + ticketId + ": " + response.getError());
        }
        return response.getData();
    }

    /** Report the single-ticket terminal state; backend revokes the token. */
    public void reportPoolLeaseResult(String state, String errorCode) throws IOException {
        if (!config.isPoolLeaseMode()) {
            throw new IOException("Agent is not in pool lease mode");
        }
        String url = baseUrl + "/pool/leases/current/result";
        Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("state", state == null ? "failed" : state);
        if (errorCode != null && !errorCode.isBlank()) {
            body.put("errorCode", errorCode);
        }
        ApiResponse<Object> response = executePost(
            url, body, new TypeReference<ApiResponse<Object>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to report pool lease result: " + response.getError());
        }
    }

    /**
     * Send a runtime heartbeat. The backend binds the runtime header to a
     * runtime owned by the presented node credential. In pool lease mode the
     * worker heartbeats its lease-scoped endpoint instead.
     */
    public void sendHeartbeat(String runtimeId, String status, Object currentProjectId) throws IOException {
        if (config.isPoolLeaseMode()) {
            sendPoolLeaseHeartbeat();
            return;
        }
        String url = baseUrl + "/agent-runtimes/" + runtimeId + "/heartbeat";
        Map<String, Object> body = new java.util.HashMap<>();
        if (status != null) body.put("status", status);
        if (currentProjectId != null) body.put("currentProjectId", currentProjectId);
        String json = objectMapper.writeValueAsString(body);
        Request request = new Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .post(RequestBody.create(json, MediaType.get("application/json")))
            .build();
        try (Response response = httpClient.newCall(request).execute()) {
            if (response.code() == 401 || response.code() == 403 || response.code() == 404) {
                throw new RuntimeRevokedException(
                    "Runtime or node is no longer authorized (HTTP " + response.code() + ")");
            }
            if (!response.isSuccessful()) {
                throw new IOException("Heartbeat failed with HTTP " + response.code());
            }
            String responseBody = response.body() != null ? response.body().string() : "";
            ApiResponse<Object> parsed = objectMapper.readValue(
                responseBody, new TypeReference<ApiResponse<Object>>() {});
            if (parsed.hasError()) {
                throw new IOException("Heartbeat failed: " + parsed.getError());
            }
        }
    }

    private void sendPoolLeaseHeartbeat() throws IOException {
        String url = baseUrl + "/pool/leases/current/heartbeat";
        Map<String, Object> body = new java.util.HashMap<>();
        String json = objectMapper.writeValueAsString(body);
        Request request = new Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .post(RequestBody.create(json, MediaType.get("application/json")))
            .build();
        try (Response response = httpClient.newCall(request).execute()) {
            if (response.code() == 401 || response.code() == 403 || response.code() == 404) {
                throw new RuntimeRevokedException(
                    "Pool lease is no longer active (HTTP " + response.code() + ")");
            }
            if (!response.isSuccessful()) {
                throw new IOException("Pool lease heartbeat failed with HTTP " + response.code());
            }
            String responseBody = response.body() != null ? response.body().string() : "";
            ApiResponse<Object> parsed = objectMapper.readValue(
                responseBody, new TypeReference<ApiResponse<Object>>() {});
            if (parsed.hasError()) {
                throw new IOException("Pool lease heartbeat failed: " + parsed.getError());
            }
        }
    }

    /** The node/runtime credential was revoked, drained or removed. */
    public static class RuntimeRevokedException extends IOException {
        public RuntimeRevokedException(String message) {
            super(message);
        }
    }

    /**
     * Get the decrypted provider config for this runtime. The node credential
     * and runtime header bind the request; the response is no-store.
     */
    public Map<String, Object> getProviderConfig() throws IOException {
        String url;
        if (config.isPoolLeaseMode()) {
            if (config.getPoolLeaseToken() == null || config.getPoolLeaseToken().isBlank()) {
                throw new IOException("Pool lease token is not initialized");
            }
            url = baseUrl + "/pool/leases/current/provider-config";
        } else {
            String nodeId = authManager != null ? authManager.getNodeId() : config.getNodeId();
            if (nodeId == null || config.getRuntimeId() == null) {
                throw new IOException("Node/runtime credential is not initialized");
            }
            url = baseUrl + "/agent-nodes/" + nodeId
                + "/runtimes/" + config.getRuntimeId() + "/provider-config";
        }
        ApiResponse<Map<String, Object>> response = executeGet(url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to get provider config: " + response.getError());
        }
        
        return response.getData();
    }

    /**
     * Request a short-lived, provider-scoped Git credential for the project.
     * The backend chooses App/self-hosted mode and enforces the fallback flag.
     */
    public Map<String, Object> requestGitHubToken(String projectId) throws IOException {
        return requestGitHubToken(projectId, null, false);
    }

    public Map<String, Object> requestGitHubToken(String projectId, boolean forceRefresh)
            throws IOException {
        return requestGitHubToken(projectId, null, forceRefresh);
    }

    /**
     * Request the credential for one connected provider. Passing the provider
     * keeps the token bound to the repository the workspace was configured
     * with when a project has more than one active repo.
     */
    public Map<String, Object> requestGitHubToken(
            String projectId, String provider, boolean forceRefresh) throws IOException {
        String url = baseUrl + "/git/" + projectId + "/token" + providerQuery(provider);
        Map<String, Object> body = new java.util.HashMap<>();
        body.put("operation", "agent");
        body.put("forceRefresh", forceRefresh);
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            ApiResponse.Error error = response.getError();
            throw new GitHubTokenRequestException(
                error == null ? null : error.getCode(),
                error == null ? "token request failed" : error.getMessage());
        }

        return response.getData();
    }

    /**
     * Get the provider-neutral repository config (provider, URL, auth mode and
     * any self-hosted credential) for the project.
     *
     * This discovery call is intentionally unscoped: the agent learns the
     * provider from the response and sends it on subsequent token requests, so
     * a multi-provider project binds the credential to the repository it was
     * configured with.
     */
    public Map<String, Object> getRepoConfig(String projectId) throws IOException {
        String url = baseUrl + "/git/" + projectId + "/repo/agent";
        ApiResponse<Map<String, Object>> response = executeGet(url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to get repo config: " + response.getError());
        }
        
        return response.getData();
    }

    /**
     * Fetch the backend-resolved base branch (fg-36a). Returns null only when
     * an older backend does not expose the route; the caller falls back to
     * `main`.
     */
    public String getBaseBranch(String projectId) throws IOException {
        String url = baseUrl + "/git/" + projectId + "/base-branch";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to get base branch: " + response.getError());
        }
        if (response.getData() == null) {
            return null;
        }
        Object value = response.getData().get("branch");
        if (value == null || String.valueOf(value).isBlank()) {
            return null;
        }
        return String.valueOf(value).trim();
    }

    /**
     * Fetch the project's active repo profile (fg-39). Returns null when the
     * project has no active profile.
     */
    public RepoProfileSnapshot getRepoProfile(String projectId) throws IOException {
        String url = baseUrl + "/projects/" + projectId + "/repo-profile/agent";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to get repo profile: " + response.getError());
        }
        if (response.getData() == null) {
            return null;
        }
        return objectMapper.convertValue(response.getData(), RepoProfileSnapshot.class);
    }


    /**
     * Fetch one exact profile revision's scoped client-certificate material.
     * The private key is returned only to the agent and is never part of the
     * profile JSON or ordinary profile responses.
     */
    public EgressMtlsMaterial getRepoProfileMtls(
        String projectId,
        String profileId,
        int profileVersion,
        long expectedCredentialId
    ) throws IOException {
        String url = baseUrl + "/projects/" + projectId + "/repo-profile/agent/mtls"
            + "?profileId=" + profileId + "&profileVersion=" + profileVersion;
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to get repo profile mTLS material: " + response.getError());
        }
        if (response.getData() == null) {
            return null;
        }
        Map<String, Object> data = response.getData();
        Object versionValue = data.get("profile_version");
        if (!String.valueOf(profileId).equals(String.valueOf(data.get("profile_id")))
            || !String.valueOf(profileVersion).equals(String.valueOf(versionValue))) {
            throw new IllegalArgumentException(
                "repo profile mTLS response is for a different profile revision");
        }
        // pg returns BIGSERIAL ids as strings. Compare as strings so large ids
        // keep their exact value and a JSON string does not fail the check.
        Object credentialValue = data.get("credential_id");
        if (credentialValue == null
            || !String.valueOf(expectedCredentialId)
                .equals(String.valueOf(credentialValue))) {
            throw new IllegalArgumentException(
                "repo profile mTLS response is for a different credential");
        }
        Object hostsValue = data.get("hosts");
        if (!(hostsValue instanceof List<?> rawHosts)) {
            throw new IllegalArgumentException("repo profile mTLS response has no hosts");
        }
        List<String> hosts = new ArrayList<>();
        for (Object host : rawHosts) {
            hosts.add(String.valueOf(host));
        }
        String certB64 = data.get("cert_b64") == null ? null : String.valueOf(data.get("cert_b64"));
        String keyB64 = data.get("key_b64") == null ? null : String.valueOf(data.get("key_b64"));
        if (certB64 == null || keyB64 == null) {
            throw new IllegalArgumentException("repo profile mTLS response has no certificate/key");
        }
        String certPem = new String(Base64.getDecoder().decode(certB64), StandardCharsets.UTF_8);
        String keyPem = new String(Base64.getDecoder().decode(keyB64), StandardCharsets.UTF_8);
        EgressMtlsMaterial material = new EgressMtlsMaterial(hosts, certPem, keyPem);
        if (data.get("cert_sha256") != null
            && !material.certSha256().equals(String.valueOf(data.get("cert_sha256")))) {
            throw new IllegalArgumentException(
                "repo profile mTLS certificate fingerprint does not match the response");
        }
        return material;
    }

    /**
     * Claim the next queued repo-profile dry run for this project. Returns
     * null when the queue is empty.
     */
    public RepoProfileValidation claimRepoProfileValidation(String projectId) throws IOException {
        String url = baseUrl + "/projects/" + projectId
            + "/repo-profile/validations/claim";
        ApiResponse<Map<String, Object>> response = executePost(
            url, Map.of(), new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to claim repo profile validation: " + response.getError());
        }
        if (response.getData() == null) {
            return null;
        }
        return objectMapper.convertValue(response.getData(), RepoProfileValidation.class);
    }

    /**
     * Report a repo-profile dry-run result. Retried calls return the first
     * terminal result, so a lost response is safe.
     */
    public RepoProfileValidation finishRepoProfileValidation(
        String projectId,
        String validationId,
        String status,
        Map<String, Object> result,
        String error
    ) throws IOException {
        String url = baseUrl + "/projects/" + projectId
            + "/repo-profile/validations/" + validationId + "/finish";
        Map<String, Object> body = new HashMap<>();
        body.put("status", status);
        body.put("result", result == null ? Map.of() : result);
        if (error != null && !error.isBlank()) {
            body.put("error", error);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to finish repo profile validation: " + response.getError());
        }
        return response.getData() == null
            ? null
            : objectMapper.convertValue(response.getData(), RepoProfileValidation.class);
    }

    /** fg-115: claim the oldest queued post-merge smoke job for a project. */
    public MergeSmokeJob claimMergeSmoke(long projectId, Integer leaseSeconds)
        throws IOException {
        Map<String, Object> body = new HashMap<>();
        if (leaseSeconds != null && leaseSeconds > 0) {
            body.put("leaseSeconds", leaseSeconds);
        }
        String url = baseUrl + "/projects/" + projectId + "/merge-smoke/claim";
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to claim merge smoke job: " + response.getError());
        }
        return response.getData() == null
            ? null
            : objectMapper.convertValue(response.getData(), MergeSmokeJob.class);
    }

    /** fg-115: report a terminal result for the claimed smoke job. */
    public Map<String, Object> finishMergeSmoke(
        long projectId,
        String jobId,
        String status,
        Integer exitCode,
        String output,
        String error
    ) throws IOException {
        String url = baseUrl + "/projects/" + projectId
            + "/merge-smoke/" + jobId + "/finish";
        Map<String, Object> body = new HashMap<>();
        body.put("status", status);
        if (exitCode != null) body.put("exitCode", exitCode);
        if (output != null) body.put("output", output);
        if (error != null) body.put("error", error);
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to finish merge smoke job: " + response.getError());
        }
        return response.getData();
    }

    /** fg-159: claim one queued or lease-expired behavioral QA job. */
    public QaJob claimQaVerification(long projectId, Integer leaseSeconds)
        throws IOException {
        Map<String, Object> body = new HashMap<>();
        body.put("projectId", projectId);
        if (leaseSeconds != null && leaseSeconds > 0) {
            body.put("leaseSeconds", leaseSeconds);
        }
        String url = baseUrl + "/harness/qa/claim";
        String json = objectMapper.writeValueAsString(body);
        Request request = new Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .post(RequestBody.create(json, MediaType.get("application/json")))
            .build();
        try (Response response = httpClient.newCall(request).execute()) {
            if (response.code() == 204) return null;
            String responseBody = response.body() != null ? response.body().string() : "";
            ApiResponse<Map<String, Object>> parsed = objectMapper.readValue(
                responseBody, new TypeReference<ApiResponse<Map<String, Object>>>() {});
            if (parsed.hasError()) {
                throw new IOException("Failed to claim QA verification: " + parsed.getError());
            }
            return parsed.getData() == null
                ? null
                : objectMapper.convertValue(parsed.getData(), QaJob.class);
        }
    }

    public Map<String, Object> heartbeatQaVerification(String qaId, Integer leaseSeconds)
        throws IOException {
        String url = baseUrl + "/harness/qa/" + qaId + "/heartbeat";
        Map<String, Object> body = new HashMap<>();
        if (leaseSeconds != null && leaseSeconds > 0) {
            body.put("leaseSeconds", leaseSeconds);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to heartbeat QA verification: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    public Map<String, Object> completeQaVerification(
        String qaId,
        String verdict,
        String summary,
        Map<String, Object> evidence
    ) throws IOException {
        String url = baseUrl + "/harness/qa/" + qaId + "/complete";
        Map<String, Object> body = new HashMap<>();
        body.put("verdict", verdict);
        body.put("summary", summary);
        body.put("evidence", evidence == null ? Map.of() : evidence);
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to complete QA verification: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    public Map<String, Object> failQaVerification(
        String qaId,
        String errorCode,
        String summary
    ) throws IOException {
        String url = baseUrl + "/harness/qa/" + qaId + "/fail";
        Map<String, Object> body = new HashMap<>();
        body.put("errorCode", errorCode == null ? "qa_failed" : errorCode);
        if (summary != null && !summary.isBlank()) body.put("summary", summary);
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            throw new IOException("Failed to fail QA verification: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * Return the underlying OkHttpClient for reuse by in-process helpers.
     */
    public OkHttpClient getHttpClient() {
        return httpClient;
    }

    /**
     * List tickets in review status (legacy behaviour). The legacy reviewer
     * keeps using this because build tickets reach `status=review` with a
     * draft/in-progress phase and never reconcile.
     */
    public List<Ticket> listReviewTickets() throws IOException {
        return listTickets("?status=review");
    }

    /**
     * List tickets that are actually waiting for a code review (fg-138). The
     * phase filter keeps `human_approval` tickets out: they also map to
     * `status=review` but a human owns them. Only the harness reviewer, which
     * reconciles the phase first, uses this.
     */
    public List<Ticket> listPhaseReviewTickets() throws IOException {
        return listTickets("?status=review&phase=review");
    }

    /**
     * fg-52: tickets whose planning spec may need an independent review and
     * assessment. The review can start while the spec is being written and
     * still applies at plan approval, so both phases are listed. The autonomy
     * policy still decides whether a pass runs.
     */
    public List<Ticket> listPhasePlanningTickets() throws IOException {
        List<Ticket> tickets = new ArrayList<>(
            listTickets("?status=backlog&phase=planning"));
        java.util.Set<Long> seen = new java.util.HashSet<>();
        for (Ticket ticket : tickets) {
            if (ticket != null && ticket.getId() != null) {
                seen.add(ticket.getId());
            }
        }
        for (Ticket ticket : listTickets("?status=backlog&phase=plan_approved")) {
            if (ticket != null && ticket.getId() != null && seen.add(ticket.getId())) {
                tickets.add(ticket);
            }
        }
        return tickets;
    }

    /**
     * fg-52: current spec revision, latest review/assessment and the project
     * autonomy policy for one ticket.
     */
    public Map<String, Object> getAutonomyState(long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/autonomy";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to read autonomy state: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** fg-52: persist one structured spec review for the current revision. */
    public Map<String, Object> recordSpecReview(
        long ticketId,
        Map<String, Object> body
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/autonomy/spec-reviews";
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to record the spec review: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** fg-52: persist the independent effort/risk/confidence assessment. */
    public Map<String, Object> recordAutonomyAssessment(
        long ticketId,
        Map<String, Object> body
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/autonomy/assessments";
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException(
                "Failed to record the autonomy assessment: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * fg-139 FR2/FR3/FR4: request a merge through the backend merge queue. The
     * body pins the reviewed head SHA; the backend re-checks the autonomy
     * allow decision, final-diff re-score, actor separation, policy and queue
     * before merging.
     */
    public Map<String, Object> requestReviewMerge(
        long ticketId,
        String expectedHeadSha
    ) throws IOException {
        if (expectedHeadSha == null || expectedHeadSha.isBlank()) {
            throw new IllegalArgumentException("expectedHeadSha is required for a merge request");
        }
        String url = baseUrl + "/git/" + ticketId + "/review/merge";
        Map<String, Object> body = new HashMap<>();
        body.put("expectedHeadSha", expectedHeadSha);
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to request the review merge: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    private List<Ticket> listTickets(String query) throws IOException {
        String url = baseUrl + "/tickets/project/" + config.getProjectId() + query;
        ApiResponse<List<Ticket>> response = executeGet(url, new TypeReference<ApiResponse<List<Ticket>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to list review tickets: " + response.getError());
        }

        return response.getData() != null ? response.getData() : Collections.emptyList();
    }

    /**
     * Read the normalized review mergeability state, including the exact head
     * branch/SHA to clone (fg-138).
     */
    public Map<String, Object> getReviewMergeability(long ticketId) throws IOException {
        String url = baseUrl + "/git/" + ticketId + "/review/mergeability";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to read review mergeability: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * Current ticket phase; the reviewer reconciles it to `review` before the
     * run and re-checks it before an approval.
     */
    public String getReviewPhase(long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/phases/current";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to read ticket phase: " + response.getError());
        }
        Object phase = response.getData() == null ? null : response.getData().get("phase");
        return phase == null ? null : String.valueOf(phase);
    }

    /**
     * Reconcile a `status=review` ticket from a draft/in-progress phase to
     * `review`. Idempotent; the backend rejects unsafe phases.
     */
    public Map<String, Object> reconcileReviewPhase(long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/phases/reconcile";
        ApiResponse<Map<String, Object>> response = executePost(
            url, null, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to reconcile ticket phase: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * Move an approved review to `human_approval`. Agents can never reach
     * `done`; a human still approves and merges.
     */
    public Map<String, Object> approveReview(long ticketId, String attemptId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/approve";
        Map<String, Object> body = new HashMap<>();
        if (attemptId != null && !attemptId.isBlank()) {
            body.put("attempt_id", attemptId);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to approve review: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * Start or reuse the harness review attempt for a reviewed SHA.
     */
    public Map<String, Object> startReviewAttempt(
        long ticketId,
        String reviewedSha,
        String provider,
        String model
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/attempts";
        Map<String, Object> body = new HashMap<>();
        body.put("reviewedSha", reviewedSha);
        if (provider != null && !provider.isBlank()) {
            body.put("provider", provider);
        }
        if (model != null && !model.isBlank()) {
            body.put("model", model);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to start review attempt: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * fg-47: start or reuse the second-pass attempt linked to the completed
     * primary attempt for the same SHA.
     */
    public Map<String, Object> startSecondReviewAttempt(
        long ticketId,
        String reviewedSha,
        String parentAttemptId,
        String provider,
        String model,
        String triggerReason,
        String promptVersion
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/attempts";
        Map<String, Object> body = new HashMap<>();
        body.put("reviewedSha", reviewedSha);
        body.put("reviewPass", "second");
        body.put("parentAttemptId", parentAttemptId);
        if (provider != null && !provider.isBlank()) {
            body.put("provider", provider);
        }
        if (model != null && !model.isBlank()) {
            body.put("model", model);
        }
        if (triggerReason != null && !triggerReason.isBlank()) {
            body.put("triggerReason", triggerReason);
        }
        if (promptVersion != null && !promptVersion.isBlank()) {
            body.put("promptVersion", promptVersion);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to start second review attempt: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * fg-47: ask the backend whether a second pass may run. The backend owns
     * the trigger policy and returns the configured provider/model/caps.
     */
    public Map<String, Object> secondReviewDecision(
        long ticketId,
        String primaryAttemptId,
        List<String> files,
        boolean disagreement
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/second-pass";
        Map<String, Object> body = new HashMap<>();
        body.put("parentAttemptId", primaryAttemptId);
        body.put("files", files == null ? List.of() : files);
        body.put("disagreement", disagreement);
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to decide the second review pass: " + response.getError());
        }
        Map<String, Object> data = response.getData();
        if (data == null) {
            return Collections.emptyMap();
        }
        // #535 exposes { decision, pass, caps }; flatten it for the worker.
        // fg-175 D11: gate the resolved pass/verdict on decision.run so a
        // skipped response can never leak a pass or executed second attempt,
        // even if a future/legacy backend includes one.
        Map<String, Object> decision = asMap(data.get("decision"));
        Map<String, Object> flat = new HashMap<>(decision);
        boolean run = Boolean.TRUE.equals(decision.get("run"));
        if (run) {
            Map<String, Object> pass = asMap(data.get("pass"));
            flat.put("provider", pass.get("provider"));
            flat.put("model", pass.get("model"));
            flat.put("promptVersion", pass.get("promptVersion"));
            flat.put("independent", pass.get("independent"));
            flat.put("fallback", pass.get("fallback"));
            Map<String, Object> caps = asMap(data.get("caps"));
            flat.put("maxTokens", caps.get("maxTokens"));
            flat.put("maxDurationMinutes", caps.get("maxDurationMinutes"));
            flat.put("previousFindings", data.get("previousFindings"));
            flat.put("second", data.get("second"));
        } else {
            flat.put("provider", null);
            flat.put("model", null);
            flat.put("promptVersion", null);
            flat.put("independent", false);
            flat.put("fallback", null);
            flat.put("maxTokens", null);
            flat.put("maxDurationMinutes", null);
            flat.put("previousFindings", List.of());
            flat.put("second", null);
        }
        flat.put("primary", data.get("primary"));
        flat.put("eventId", data.get("eventId"));
        return flat;
    }

    /**
     * fg-162 D6: resolve the backend-owned credential for the configured
     * cross-provider second review pass. The response is no-store; the caller
     * must never log or persist `apiKey`.
     */
    public Map<String, Object> getSecondReviewProviderConfig(
        long ticketId,
        String parentAttemptId
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/second-pass/provider-config";
        Map<String, Object> body = new HashMap<>();
        body.put("parentAttemptId", parentAttemptId);
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        if (response.hasError()) {
            String code = response.getError() == null || response.getError().getCode() == null
                ? "SECOND_PROVIDER_UNAVAILABLE"
                : response.getError().getCode();
            String message = response.getError() == null
                ? "second-pass provider config unavailable"
                : response.getError().getMessage();
            throw new ProviderConfigUnavailableException(code, message);
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /** Backend refused or could not resolve the configured second-pass provider. */
    public static class ProviderConfigUnavailableException extends IOException {
        private final String code;

        public ProviderConfigUnavailableException(String code, String message) {
            super("Second-pass provider config unavailable (" + code + "): " + message);
            this.code = code == null || code.isBlank() ? "SECOND_PROVIDER_UNAVAILABLE" : code;
        }

        public String getCode() {
            return code;
        }
    }

    private static Map<String, Object> asMap(Object value) {
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> copy = new HashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                copy.put(String.valueOf(entry.getKey()), entry.getValue());
            }
            return copy;
        }
        return Collections.emptyMap();
    }

    /**
     * fg-47: aggregate the two completed passes and return the blocking /
     * escalation decision.
     */
    public Map<String, Object> aggregateReviewPasses(
        long ticketId,
        String primaryAttemptId,
        String secondAttemptId,
        String mode
    ) throws IOException {
        StringBuilder url = new StringBuilder(baseUrl)
            .append("/tickets/").append(ticketId)
            .append("/review/passes/aggregate?primaryAttemptId=")
            .append(java.net.URLEncoder.encode(primaryAttemptId, StandardCharsets.UTF_8))
            .append("&secondAttemptId=")
            .append(java.net.URLEncoder.encode(secondAttemptId, StandardCharsets.UTF_8));
        if (mode != null && !mode.isBlank()) {
            url.append("&mode=")
                .append(java.net.URLEncoder.encode(mode, StandardCharsets.UTF_8));
        }
        ApiResponse<Map<String, Object>> response = executeGet(
            url.toString(), new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to aggregate review passes: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * fg-47: record a second-pass lifecycle event. Best-effort callers must not
     * fail the review when the event write fails.
     */
    public Map<String, Object> recordReviewPassEvent(
        long ticketId,
        Map<String, Object> event
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/pass-events";
        ApiResponse<Map<String, Object>> response = executePost(
            url, event, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to record review pass event: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * fg-47: escalate a disagreement or exhausted second pass to a human.
     */
    public Map<String, Object> escalateFix(long ticketId, String reason) throws IOException {
        return escalateFix(ticketId, reason, null);
    }

    /**
     * fg-162 D9: escalate with both passes' evidence sets recorded in phase
     * history. Callers must pass already-redacted, bounded details.
     */
    public Map<String, Object> escalateFix(
        long ticketId,
        String reason,
        Map<String, Object> details
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/fix/escalate";
        Map<String, Object> body = new HashMap<>();
        body.put("reason", reason == null ? "second_review_escalation" : reason);
        if (details != null && !details.isEmpty()) {
            body.put("details", details);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to escalate the review: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    public Map<String, Object> completeReviewAttempt(
        long ticketId,
        String attemptId,
        Map<String, Object> completion
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/attempts/"
            + attemptId + "/complete";
        ApiResponse<Map<String, Object>> response = executePost(
            url, completion, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to complete review attempt: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    public Map<String, Object> failReviewAttempt(
        long ticketId,
        String attemptId,
        String reason
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/attempts/"
            + attemptId + "/fail";
        ApiResponse<Map<String, Object>> response = executePost(
            url, Map.of("reason", reason == null ? "review failed" : reason),
            new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to fail review attempt: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * fg-32 handoff after a completed request_changes attempt.
     */
    public Map<String, Object> requestReviewChanges(
        long ticketId,
        String attemptId,
        String feedback
    ) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/request-changes";
        Map<String, Object> body = new HashMap<>();
        body.put("attempt_id", attemptId);
        if (feedback != null && !feedback.isBlank()) {
            body.put("feedback", feedback);
        }
        ApiResponse<Map<String, Object>> response = executePost(
            url, body, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to request changes: " + response.getError());
        }
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * Get PR diff for a ticket.
     */
    public Map<String, Object> getPRDiff(Long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/review/diff";
        ApiResponse<Map<String, Object>> response = executeGet(url, new TypeReference<ApiResponse<Map<String, Object>>>() {});
        
        if (response.hasError()) {
            throw new IOException("Failed to get PR diff: " + response.getError());
        }
        
        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }

    /**
     * Latest requirement traceability snapshot for a ticket (fg-51).
     * The review prompt consumes the gap report; a missing snapshot returns an
     * empty report from the backend rather than an error.
     */
    public Map<String, Object> getTraceability(Long ticketId) throws IOException {
        String url = baseUrl + "/tickets/" + ticketId + "/traceability";
        ApiResponse<Map<String, Object>> response = executeGet(
            url, new TypeReference<ApiResponse<Map<String, Object>>>() {});

        if (response.hasError()) {
            throw new IOException("Failed to get traceability: " + response.getError());
        }

        return response.getData() != null ? response.getData() : Collections.emptyMap();
    }
}
