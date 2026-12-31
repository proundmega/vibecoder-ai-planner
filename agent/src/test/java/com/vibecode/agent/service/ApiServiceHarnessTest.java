package com.vibecode.agent.service;

import com.sun.net.httpserver.HttpServer;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.AgentAuthManager;
import com.vibecode.agent.harness.EgressMtlsMaterial;
import com.vibecode.agent.harness.RedactionRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * HTTP contract tests for the durable-run client: real sockets, no backend.
 */
class ApiServiceHarnessTest {

    private record StubResponse(int status, String body) {}

    private record RecordedRequest(
        String method, String path, String query, String apiKey, String body) {}

    private HttpServer server;
    private ApiService api;
    private final Map<String, StubResponse> responses = new ConcurrentHashMap<>();
    private final List<RecordedRequest> requests =
        Collections.synchronizedList(new ArrayList<>());

    @BeforeEach
    void startServer() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String body = new String(
                exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            requests.add(new RecordedRequest(
                exchange.getRequestMethod(),
                exchange.getRequestURI().getPath(),
                exchange.getRequestURI().getQuery(),
                exchange.getRequestHeaders().getFirst("X-API-Key"),
                body
            ));

            StubResponse response = responses.getOrDefault(
                exchange.getRequestURI().getPath(),
                new StubResponse(404,
                    "{\"success\":false,\"error\":{\"code\":\"NOT_FOUND\",\"message\":\"missing\"}}")
            );
            byte[] bytes = response.body().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(response.status(), bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();

        AgentConfig config = mock(AgentConfig.class);
        when(config.getApiUrl())
            .thenReturn("http://127.0.0.1:" + server.getAddress().getPort() + "/api/v1");
        when(config.getProjectId()).thenReturn("5");
        AgentAuthManager authManager = mock(AgentAuthManager.class);
        when(authManager.ensureValidAccessToken()).thenReturn("test-agent-key");
        api = new ApiService(config, authManager);
    }

    @AfterEach
    void stopServer() {
        if (server != null) {
            server.stop(0);
        }
        RedactionRegistry.reset();
    }

    private void respond(String path, int status, String body) {
        responses.put(path, new StubResponse(status, body));
    }

    private RecordedRequest lastRequest() {
        return requests.get(requests.size() - 1);
    }

    private static String ok(String data) {
        return "{\"success\":true,\"data\":" + data + "}";
    }

    private static String error(String code) {
        return "{\"success\":false,\"error\":{\"code\":\"" + code
            + "\",\"message\":\"" + code + "\"}}";
    }

    @Test
    void baseBranchParsesTheResolvedBranch() throws Exception {
        respond("/api/v1/git/7/base-branch", 200,
            ok("{\"branch\":\"develop\",\"source\":\"project\"}"));

        assertEquals("develop", api.getBaseBranch("7"));
        RecordedRequest request = lastRequest();
        assertEquals("GET", request.method());
        assertEquals("/api/v1/git/7/base-branch", request.path());
    }

    @Test
    void baseBranchReturnsNullForAnEmptyResponse() throws Exception {
        respond("/api/v1/git/7/base-branch", 200, ok("null"));
        assertNull(api.getBaseBranch("7"));

        respond("/api/v1/git/7/base-branch", 200, ok("{\"branch\":\"  \"}"));
        assertNull(api.getBaseBranch("7"));
    }

    @Test
    void baseBranchSurfacesABackendError() {
        respond("/api/v1/git/7/base-branch", 500, error("BACKEND_DOWN"));

        IOException error = assertThrows(IOException.class,
            () -> api.getBaseBranch("7"));
        assertTrue(error.getMessage().contains("base branch"));
    }

    @Test
    void heartbeatOmitsStatusWhenNullSoAdminDrainIsPreserved() throws Exception {
        respond("/api/v1/agent-runtimes/3/heartbeat", 200, ok("{}"));

        api.sendHeartbeat("3", null, 1);

        RecordedRequest request = lastRequest();
        assertEquals("POST", request.method());
        assertFalse(request.body().contains("\"status\""), request.body());
        assertTrue(request.body().contains("\"currentProjectId\":1"));
    }

    @Test
    void heartbeatTreatsA403AsARevokedRuntime() {
        respond("/api/v1/agent-runtimes/3/heartbeat", 403, error("TOKEN_REVOKED"));

        assertThrows(ApiService.RuntimeRevokedException.class,
            () -> api.sendHeartbeat("3", "running", 1));
    }

    @Test
    void workTaskHeartbeatTreatsRevokedLeaseAndKillSwitchAsRunGone() {
        String taskId = "22222222-2222-4222-8222-222222222222";
        String runId = "44444444-4444-4444-8444-444444444444";
        String path = "/api/v1/tickets/42/work/tasks/" + taskId + "/heartbeat";

        respond(path, 401, error("LEASE_TOKEN_REVOKED"));
        assertThrows(ApiService.RunGoneException.class,
            () -> api.heartbeatWorkTask(42L, taskId, runId, null));

        respond(path, 403, error("KILL_SWITCH_ACTIVE"));
        assertThrows(ApiService.RunGoneException.class,
            () -> api.heartbeatWorkTask(42L, taskId, runId, null));

        respond(path, 500, error("INTERNAL_ERROR"));
        IOException transientFailure = assertThrows(IOException.class,
            () -> api.heartbeatWorkTask(42L, taskId, runId, null));
        assertFalse(transientFailure instanceof ApiService.RunGoneException);
    }

    @Test
    void recordHarnessUsageTreatsRevokedLeaseAsRunGone() {
        String runId = "44444444-4444-4444-8444-444444444444";
        respond("/api/v1/harness/runs/" + runId + "/usage", 401,
            error("LEASE_TOKEN_REVOKED"));
        assertThrows(ApiService.RunGoneException.class,
            () -> api.recordHarnessUsage(runId, Map.of("model", "m")));

        respond("/api/v1/harness/runs/" + runId + "/usage", 500,
            error("INTERNAL_ERROR"));
        IOException transientFailure = assertThrows(IOException.class,
            () -> api.recordHarnessUsage(runId, Map.of("model", "m")));
        assertFalse(transientFailure instanceof ApiService.RunGoneException);
    }

    @Test
    void pickupSurfacesReadinessIssuesAsAStructuredException() {
        respond("/api/v1/tickets/5/pickup", 409,
            "{\"success\":false,\"error\":{\"code\":\"READINESS_FAILED\","
                + "\"message\":\"Ticket is not ready\",\"details\":{\"issues\":["
                + "{\"code\":\"MISSING_TEMPLATE\"},"
                + "{\"code\":\"PLAN_NOT_APPROVED\"}]}}}");

        ReadinessException error = assertThrows(ReadinessException.class,
            () -> api.pickUpTicket(5L));

        assertEquals("READINESS_FAILED", error.getCode());
        assertEquals(List.of("MISSING_TEMPLATE", "PLAN_NOT_APPROVED"), error.issueCodes());
        assertEquals("MISSING_TEMPLATE, PLAN_NOT_APPROVED", error.summary());
    }

    @Test
    void redactsCredentialsBeforePostingTicketMessages() throws Exception {
        respond("/api/v1/tickets/1/messages", 200, ok("{}"));
        String token = "custom-provider-key-123456";
        RedactionRegistry.register(token);

        api.postMessage(1L, "update", "token=" + token);

        RecordedRequest request = lastRequest();
        assertFalse(request.body().contains(token), request.body());
        assertTrue(request.body().contains("[REDACTED]"), request.body());
    }

    @Test
    void startsARunWithTheExpectedPathBodyAndAuth() throws Exception {
        respond("/api/v1/harness/runs", 201, ok("{\"id\":\"run-1\"}"));

        Map<String, Object> run = api.startHarnessRun(
            42L, "feat/fg-33", "/tmp/ws", "anthropic", "claude", 2);

        assertEquals("run-1", run.get("id"));
        RecordedRequest request = lastRequest();
        assertEquals("POST", request.method());
        assertEquals("/api/v1/harness/runs", request.path());
        assertEquals("test-agent-key", request.apiKey());
        assertTrue(request.body().contains("\"ticketId\":42"));
        assertTrue(request.body().contains("\"branch\":\"feat/fg-33\""));
        assertTrue(request.body().contains("\"workspacePath\":\"/tmp/ws\""));
        assertTrue(request.body().contains("\"attempt\":2"));
    }

    @Test
    void classifiesStartAuthorizationErrorsAsFatal() {
        respond("/api/v1/harness/runs", 401, error("UNAUTHORIZED"));
        assertThrows(ApiService.FatalRunException.class, () ->
            api.startHarnessRun(42L, "b", null, null, null, 1));

        respond("/api/v1/harness/runs", 401, error("KEY_EXPIRED"));
        assertThrows(ApiService.FatalRunException.class, () ->
            api.startHarnessRun(42L, "b", null, null, null, 1));

        respond("/api/v1/harness/runs", 409, error("CONFLICT"));
        assertThrows(ApiService.FatalRunException.class, () ->
            api.startHarnessRun(42L, "b", null, null, null, 1));
    }

    @Test
    void classifiesStartTransportAndMissingEndpointErrorsAsBestEffort() {
        respond("/api/v1/harness/runs", 500, error("INTERNAL_ERROR"));
        IOException serverError = assertThrows(IOException.class, () ->
            api.startHarnessRun(42L, "b", null, null, null, 1));
        assertFalse(serverError instanceof ApiService.FatalRunException);

        respond("/api/v1/harness/runs", 404, error("NOT_FOUND"));
        IOException missing = assertThrows(IOException.class, () ->
            api.startHarnessRun(42L, "b", null, null, null, 1));
        assertFalse(missing instanceof ApiService.FatalRunException);
    }

    @Test
    void checkpointSendsTheContractAndMapsRunGone() throws Exception {
        respond("/api/v1/harness/runs/run-1/checkpoints", 201, ok("{}"));
        api.checkpointHarnessRun("run-1", "verifying", Map.of("files", 1));

        RecordedRequest request = lastRequest();
        assertEquals("/api/v1/harness/runs/run-1/checkpoints", request.path());
        assertTrue(request.body().contains("\"step\":\"verifying\""));
        assertTrue(request.body().contains("\"payload\":{\"files\":1}"));

        respond("/api/v1/harness/runs/run-1/checkpoints", 409, error("CONFLICT"));
        assertThrows(ApiService.RunGoneException.class, () ->
            api.checkpointHarnessRun("run-1", "done", Map.of()));
    }

    @Test
    void heartbeatAndFinishUseTheExpectedEndpoints() throws Exception {
        respond("/api/v1/harness/runs/run-1/heartbeat", 200, ok("{}"));
        api.heartbeatHarnessRun("run-1", "verifying");
        RecordedRequest heartbeat = lastRequest();
        assertEquals("/api/v1/harness/runs/run-1/heartbeat", heartbeat.path());
        assertTrue(heartbeat.body().contains("\"step\":\"verifying\""));

        respond("/api/v1/harness/runs/run-1/finish", 200,
            ok("{\"status\":\"succeeded\"}"));
        String terminal = api.finishHarnessRun(
            "run-1", "succeeded", null, "abc123", "https://example/pull/1");
        assertEquals("succeeded", terminal);
        RecordedRequest finish = lastRequest();
        assertEquals("/api/v1/harness/runs/run-1/finish", finish.path());
        assertTrue(finish.body().contains("\"status\":\"succeeded\""));
        assertTrue(finish.body().contains("\"headSha\":\"abc123\""));
    }

    @Test
    void leaseClaimAndRenewDistinguishConflictFromTransientErrors() throws Exception {
        respond("/api/v1/harness/leases", 409, error("CONFLICT"));
        assertFalse(api.claimHarnessLease(42L, "run-1", 60));

        respond("/api/v1/harness/leases", 500, error("INTERNAL_ERROR"));
        assertThrows(IOException.class, () -> api.claimHarnessLease(42L, "run-1", 60));

        respond("/api/v1/harness/leases/42/renew", 409, error("CONFLICT"));
        assertFalse(api.renewHarnessLease(42L, "run-1", 60));

        respond("/api/v1/harness/leases/42/renew", 500, error("INTERNAL_ERROR"));
        assertThrows(IOException.class, () -> api.renewHarnessLease(42L, "run-1", 60));
    }

    @Test
    void recoveryListsRunsThroughTheAgentScopedPath() throws Exception {
        respond("/api/v1/harness/agents/7/runs", 200,
            ok("[{\"id\":\"run-1\",\"status\":\"running\"}]"));

        List<Map<String, Object>> runs = api.listActiveHarnessRuns(7L);

        assertEquals(1, runs.size());
        assertEquals("run-1", runs.get(0).get("id"));
        RecordedRequest request = lastRequest();
        assertEquals("GET", request.method());
        assertEquals("/api/v1/harness/agents/7/runs", request.path());
        assertEquals("test-agent-key", request.apiKey());
    }

    @Test
    void workspaceRecoveryUsesTheAgentScopedPath() throws Exception {
        respond("/api/v1/harness/agents/7/workspaces", 200,
            ok("[\"/tmp/ws\"]"));

        List<String> paths = api.listActiveWorkspacePaths(7L);

        assertEquals(List.of("/tmp/ws"), paths);
        assertEquals("/api/v1/harness/agents/7/workspaces", lastRequest().path());
    }

    @Test
    void publishEvidenceUsesTheRunPublishEndpoint() throws Exception {
        respond("/api/v1/harness/runs/run-1/publish", 200, ok("{}"));

        api.recordHarnessPublish("run-1", "abc123", null);

        RecordedRequest request = lastRequest();
        assertEquals("/api/v1/harness/runs/run-1/publish", request.path());
        assertTrue(request.body().contains("\"headSha\":\"abc123\""));
        assertFalse(request.body().contains("prUrl"));
    }

    @Test
    void reconciliationUsesTheRunReconcileEndpoint() throws Exception {
        respond("/api/v1/harness/runs/run-1/reconcile", 200,
            ok("{\"adopted\":true,\"released\":false,\"marked\":true}"));

        Map<String, Object> result = api.reconcileHarnessRun("run-1");

        assertEquals(true, result.get("adopted"));
        assertEquals("/api/v1/harness/runs/run-1/reconcile", lastRequest().path());
    }

    @Test
    void startRunIncludesTheRepoProfileRevisionWhenProvided() throws Exception {
        respond("/api/v1/harness/runs", 201, ok("{\"id\":\"run-1\"}"));

        api.startHarnessRun(
            42L, "feat/fg-39", null, "anthropic", "claude", 2,
            "11111111-1111-4111-8111-111111111111", 3);

        RecordedRequest request = lastRequest();
        assertTrue(request.body().contains(
            "\"repoProfileId\":\"11111111-1111-4111-8111-111111111111\""), request.body());
        assertTrue(request.body().contains("\"repoProfileVersion\":3"), request.body());
    }

    @Test
    void fetchesTheActiveRepoProfileForTheAgent() throws Exception {
        respond("/api/v1/projects/1/repo-profile/agent", 200, ok("""
            {"id":"11111111-1111-4111-8111-111111111111","version":3,"status":"active",
             "profile":{"schema_version":1,"verify":["npm test"],"env":{"NODE_ENV":"test"}}}
            """));

        var snapshot = api.getRepoProfile("1");

        assertEquals("11111111-1111-4111-8111-111111111111", snapshot.id());
        assertEquals(3, snapshot.version());
        assertEquals(List.of("npm test"), snapshot.profile().verify());
        RecordedRequest request = lastRequest();
        assertEquals("GET", request.method());
        assertEquals("/api/v1/projects/1/repo-profile/agent", request.path());
        assertEquals("test-agent-key", request.apiKey());
    }

    @Test
    void returnsNullWhenTheProjectHasNoActiveProfile() throws Exception {
        respond("/api/v1/projects/1/repo-profile/agent", 200, ok("null"));
        assertEquals(null, api.getRepoProfile("1"));
    }

    @Test
    void claimsAndFinishesRepoProfileValidations() throws Exception {
        respond("/api/v1/projects/1/repo-profile/validations/claim", 200, ok("""
            {"id":"22222222-2222-4222-8222-222222222222","profile_version":3,
             "status":"running","profile":{"schema_version":1,"verify":["npm test"]}}
            """));
        var claimed = api.claimRepoProfileValidation("1");
        assertEquals("22222222-2222-4222-8222-222222222222", claimed.id());
        assertEquals("POST", lastRequest().method());
        assertEquals("/api/v1/projects/1/repo-profile/validations/claim",
            lastRequest().path());

        respond("/api/v1/projects/1/repo-profile/validations/22222222-2222-4222-8222-222222222222/finish",
            200, ok("""
            {"id":"22222222-2222-4222-8222-222222222222","status":"succeeded"}
            """));
        var finished = api.finishRepoProfileValidation(
            "1", "22222222-2222-4222-8222-222222222222", "succeeded",
            Map.of("commands", List.of()), null);
        assertEquals("succeeded", finished.status());
        RecordedRequest request = lastRequest();
        assertEquals(
            "/api/v1/projects/1/repo-profile/validations/22222222-2222-4222-8222-222222222222/finish",
            request.path());
        assertTrue(request.body().contains("\"status\":\"succeeded\""), request.body());
        assertFalse(request.body().contains("\"error\""), request.body());
    }


    @Test
    void fetchesScopedMtlsMaterialForTheAgent() throws Exception {
        String cert = java.nio.file.Files.readString(
            java.nio.file.Path.of("src/test/resources/egress-client-cert.pem"));
        String key = java.nio.file.Files.readString(
            java.nio.file.Path.of("src/test/resources/egress-client-key.pem"));
        EgressMtlsMaterial expected = new EgressMtlsMaterial(
            List.of("registry.example.com"), cert, key);
        String body = "{\"profile_id\":\"11111111-1111-4111-8111-111111111111\","
            + "\"profile_version\":3,\"credential_id\":\"5\","
            + "\"cert_sha256\":\"" + expected.certSha256() + "\","
            + "\"hosts\":[\"registry.example.com\"],"
            + "\"cert_b64\":\"" + java.util.Base64.getEncoder()
                .encodeToString(cert.getBytes(java.nio.charset.StandardCharsets.UTF_8)) + "\","
            + "\"key_b64\":\"" + java.util.Base64.getEncoder()
                .encodeToString(key.getBytes(java.nio.charset.StandardCharsets.UTF_8)) + "\"}";
        respond("/api/v1/projects/1/repo-profile/agent/mtls", 200, ok(body));

        var material = api.getRepoProfileMtls(
            "1", "11111111-1111-4111-8111-111111111111", 3, 5);

        assertEquals(List.of("registry.example.com"), material.hosts());
        assertTrue(material.certSha256().matches("[a-f0-9]{64}"));
        assertTrue(material.toString().contains("key=<redacted>"));
        RecordedRequest request = lastRequest();
        assertEquals("GET", request.method());
        assertEquals("/api/v1/projects/1/repo-profile/agent/mtls", request.path());
        assertEquals("test-agent-key", request.apiKey());

        respond("/api/v1/projects/1/repo-profile/agent/mtls", 200, ok("null"));
        assertEquals(null, api.getRepoProfileMtls(
            "1", "11111111-1111-4111-8111-111111111111", 3, 5));
    }

    @Test
    void guardedTicketReleaseReturnsTheBackendBoolean() throws Exception {
        respond("/api/v1/harness/runs/run-1/release-ticket", 200,
            ok("{\"released\":true}"));
        assertTrue(api.releaseHarnessTicket("run-1"));
        assertEquals(
            "/api/v1/harness/runs/run-1/release-ticket", lastRequest().path());

        respond("/api/v1/harness/runs/run-1/release-ticket", 200,
            ok("{\"released\":false}"));
        assertFalse(api.releaseHarnessTicket("run-1"));
    }

    @Test
    void emitsHarnessEventsThroughTheAppendOnlyEndpoint() throws Exception {
        respond("/api/v1/harness/events", 201, ok("{\"event_id\":\"event-1\"}"));

        api.emitHarnessEvent(Map.of(
            "eventId", "event-1",
            "traceId", "trace-1",
            "runId", "run-1",
            "type", "tool.called"));

        RecordedRequest request = lastRequest();
        assertEquals("/api/v1/harness/events", request.path());
        assertTrue(request.body().contains("\"type\":\"tool.called\""));
    }

    @Test
    void capturesTheBudgetPolicyFromTheStartResponse() throws Exception {
        respond("/api/v1/harness/runs", 201,
            "{\"success\":true,\"data\":{\"id\":\"run-1\"},"
                + "\"budgetPolicy\":{\"limits\":{\"maxCostUsd\":5},"
                + "\"routing\":{\"policy\":\"free_then_paid\"}}}");

        Map<String, Object> run = api.startHarnessRun(
            42L, "feat/fg-38", null, "opencode-go", "beam-free", 1);

        assertEquals("run-1", run.get("id"));
        Map<String, Object> policy = api.getLastBudgetPolicy();
        assertNotNull(policy);
        assertEquals("free_then_paid",
            ((Map<?, ?>) policy.get("routing")).get("policy"));
    }

    @Test
    void sendsProviderContextAndCapturesThePrivacyPolicy() throws Exception {
        respond("/api/v1/harness/runs", 201,
            "{\"success\":true,\"data\":{\"id\":\"run-1\"},"
                + "\"privacyPolicy\":{\"maxDataClass\":\"internal\","
                + "\"allowedProviders\":[\"opencode-go\"],\"policyVersion\":2}}");

        api.setProviderContext("https://api.example.com/v1", "eu");
        Map<String, Object> run = api.startHarnessRun(
            42L, "feat/fg-42", null, "generic", "local-model", 1);

        assertEquals("run-1", run.get("id"));
        RecordedRequest request = lastRequest();
        assertTrue(request.body().contains(
            "\"providerBaseUrl\":\"https://api.example.com/v1\""), request.body());
        assertTrue(request.body().contains("\"providerRegion\":\"eu\""), request.body());
        Map<String, Object> privacy = api.getLastPrivacyPolicy();
        assertNotNull(privacy);
        assertEquals("internal", privacy.get("maxDataClass"));
        assertEquals(2, privacy.get("policyVersion"));
    }

    @Test
    void recordsUsageSnapshotsOnTheRunScopedEndpoint() throws Exception {
        respond("/api/v1/harness/runs/run-1/usage", 201, ok("{}"));

        api.recordHarnessUsage("run-1", Map.of(
            "model", "gpt-4o", "inputTokens", 100, "outputTokens", 20));

        RecordedRequest request = lastRequest();
        assertEquals("/api/v1/harness/runs/run-1/usage", request.path());
        assertTrue(request.body().contains("\"inputTokens\":100"));

        respond("/api/v1/harness/runs/run-1/usage", 201,
            ok("{\"quotaExceeded\":true}"));
        assertTrue(api.recordHarnessUsage("run-1", Map.of("model", "gpt-4o")));
    }

    @Test
    void createsTheTicketReviewThroughTheBackend() throws Exception {
        respond("/api/v1/git/42/review", 201, ok(
            "{\"url\":\"https://git.example.com/group/repo/pulls/7\","
                + "\"state\":\"open\",\"ticketId\":42}"));

        Map<String, Object> data = api.createReviewRequest(
            42, "PR body", "vibecode/ticket-42", "main", "forgejo");

        RecordedRequest request = lastRequest();
        assertEquals("POST", request.method());
        assertEquals("/api/v1/git/42/review", request.path());
        assertTrue(request.body().contains("\"description\":\"PR body\""), request.body());
        assertTrue(request.body().contains("\"headBranch\":\"vibecode/ticket-42\""),
            request.body());
        assertTrue(request.body().contains("\"baseBranch\":\"main\""), request.body());
        assertTrue(request.body().contains("\"provider\":\"forgejo\""), request.body());
        assertEquals("https://git.example.com/group/repo/pulls/7", data.get("url"));
    }

    @Test
    void fetchesRepoConfigFromTheProviderNeutralGitRoute() throws Exception {
        respond("/api/v1/git/7/repo/agent", 200, ok(
            "{\"provider\":\"forgejo\",\"repoUrl\":\"https://git.example.com/g/r.git\","
                + "\"authMode\":\"pat\"}"));

        Map<String, Object> data = api.getRepoConfig("7");

        RecordedRequest request = lastRequest();
        assertEquals("GET", request.method());
        assertEquals("/api/v1/git/7/repo/agent", request.path());
        assertEquals("forgejo", data.get("provider"));
    }

    @Test
    void requestsTheTokenForTheConfiguredProvider() throws Exception {
        respond("/api/v1/git/7/token", 200, ok(
            "{\"provider\":\"forgejo\",\"token\":\"scoped\",\"mode\":\"pat\","
                + "\"expiresAt\":null}"));

        Map<String, Object> data = api.requestGitHubToken("7", "Forgejo", true);

        RecordedRequest request = lastRequest();
        assertEquals("POST", request.method());
        assertEquals("/api/v1/git/7/token", request.path());
        assertEquals("provider=Forgejo", request.query());
        assertTrue(request.body().contains("\"forceRefresh\":true"), request.body());
        assertEquals("scoped", data.get("token"));
    }
    @Test
    void secondReviewDecisionKeepsThePreviousFindings() throws Exception {
        respond("/api/v1/tickets/42/review/second-pass", 200, """
            {"success":true,"data":{
              "decision":{"run":true,"reason":"high_risk","mode":"advisory","trigger":"high_risk"},
              "pass":{"provider":"p","model":"m","promptVersion":"v1","independent":true,"fallback":null},
              "caps":{"maxTokens":1000,"maxDurationMinutes":5},
              "previousFindings":[{"severity":"warning","file":"src/old.js","line":4,"message":"old"}],
              "primary":{"attemptId":"a"},"second":null,"eventId":"e"
            }}""");

        Map<String, Object> decision = api.secondReviewDecision(
            42L, "11111111-1111-4111-8111-111111111111", List.of("src/a.js"), false);

        assertEquals(
            List.of(Map.of(
                "severity", "warning", "file", "src/old.js", "line", 4, "message", "old")),
            decision.get("previousFindings"));
    }

    @Test
    void fg175D11SecondReviewDecisionIgnoresPassAndSecondWhenRunIsFalse() throws Exception {
        respond("/api/v1/tickets/42/review/second-pass", 200, """
            {"success":true,"data":{
              "decision":{"run":false,"status":"skipped","reason":"mode_off","mode":"off"},
              "pass":{"provider":"leaked","model":"leaked","promptVersion":"v1","independent":true},
              "caps":{"maxTokens":1000,"maxDurationMinutes":5},
              "previousFindings":[{"severity":"warning","file":"src/old.js","line":4,"message":"old"}],
              "primary":{"attemptId":"a"},
              "second":{"attemptId":"b","status":"completed","verdict":"approve"},
              "skipped":true,"eventId":"e"
            }}""");

        Map<String, Object> decision = api.secondReviewDecision(
            42L, "11111111-1111-4111-8111-111111111111", List.of("src/a.js"), false);

        assertEquals(Boolean.FALSE, decision.get("run"));
        assertEquals("skipped", decision.get("status"));
        assertNull(decision.get("provider"));
        assertNull(decision.get("model"));
        assertEquals(Boolean.FALSE, decision.get("independent"));
        assertNull(decision.get("second"));
        assertEquals(List.of(), decision.get("previousFindings"));
    }

    @Test
    void fg162D6SecondReviewProviderConfigPostsParentAttemptAndReturnsCredential() throws Exception {
        respond("/api/v1/tickets/42/review/second-pass/provider-config", 200, ok(
            "{\"provider\":\"openai\",\"model\":\"gpt-second\","
                + "\"baseUrl\":\"https://api.openai.com\",\"maxTokens\":8192,"
                + "\"effort\":\"high\",\"apiKey\":\"second-provider-secret\"}"));

        Map<String, Object> config = api.getSecondReviewProviderConfig(
            42L, "11111111-1111-4111-8111-111111111111");

        RecordedRequest request = lastRequest();
        assertEquals("POST", request.method());
        assertEquals("/api/v1/tickets/42/review/second-pass/provider-config", request.path());
        assertTrue(request.body().contains("11111111-1111-4111-8111-111111111111"));
        assertEquals("second-provider-secret", config.get("apiKey"));
    }

    @Test
    void fg162D6SecondReviewProviderConfigSurfacesTheBackendCode() {
        respond("/api/v1/tickets/42/review/second-pass/provider-config", 404,
            "{\"success\":false,\"error\":{\"code\":\"SECOND_PROVIDER_UNAVAILABLE\","
                + "\"message\":\"no matching reviewer model\"}}");

        ApiService.ProviderConfigUnavailableException error = assertThrows(
            ApiService.ProviderConfigUnavailableException.class,
            () -> api.getSecondReviewProviderConfig(
                42L, "11111111-1111-4111-8111-111111111111"));

        assertEquals("SECOND_PROVIDER_UNAVAILABLE", error.getCode());
    }

    @Test
    void fg162D9EscalateFixPostsBoundedEvidenceDetails() throws Exception {
        respond("/api/v1/tickets/42/fix/escalate", 200, ok("{\"escalated\":true}"));
        Map<String, Object> details = Map.of(
            "reasons", List.of("security_sensitive"),
            "findings", List.of(Map.of("key", "SEC1", "severity", "critical")));

        api.escalateFix(42L, "second_review_security_sensitive", details);

        RecordedRequest request = lastRequest();
        assertEquals("POST", request.method());
        assertEquals("/api/v1/tickets/42/fix/escalate", request.path());
        assertTrue(request.body().contains("second_review_security_sensitive"));
        assertTrue(request.body().contains("\"reasons\":[\"security_sensitive\"]"));
        assertTrue(request.body().contains("SEC1"));
    }

    @Test
    void planningTicketsUseThePhaseScopedList() throws Exception {
        respond("/api/v1/tickets/project/5", 200, ok("[]"));

        assertTrue(api.listPhasePlanningTickets().isEmpty());

        List<String> queries = requests.stream()
            .filter(request -> "/api/v1/tickets/project/5".equals(request.path()))
            .map(RecordedRequest::query)
            .toList();
        assertEquals(
            List.of("status=backlog&phase=planning", "status=backlog&phase=plan_approved"),
            queries);
    }

    @Test
    void planningTicketsAreMergedAndDeduplicated() throws Exception {
        respond("/api/v1/tickets/project/5", 200, ok("""
            [{"id":1,"title":"one"},{"id":2,"title":"two"}]
            """));

        List<com.vibecode.agent.model.Ticket> tickets = api.listPhasePlanningTickets();

        assertEquals(2, tickets.size());
    }

    @Test
    void autonomyStateParsesTheBackendState() throws Exception {
        respond("/api/v1/tickets/42/autonomy", 200, ok("""
            {"specRevision":"abc","review":{"verdict":"approve"},
             "assessment":null,"policy":{"mode":"shadow","killSwitch":false},
             "decisions":[]}
            """));

        Map<String, Object> state = api.getAutonomyState(42L);

        assertEquals("abc", state.get("specRevision"));
        assertEquals("shadow", ((Map<?, ?>) state.get("policy")).get("mode"));
        assertEquals("GET", lastRequest().method());
        assertEquals("/api/v1/tickets/42/autonomy", lastRequest().path());
    }

    @Test
    void recordSpecReviewPostsTheStructuredBody() throws Exception {
        respond("/api/v1/tickets/42/autonomy/spec-reviews", 201,
            ok("{\"id\":\"r1\",\"verdict\":\"approve\"}"));

        Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("specRevision", "abc");
        body.put("verdict", "approve");
        body.put("findings", List.of());
        Map<String, Object> saved = api.recordSpecReview(42L, body);

        assertEquals("r1", saved.get("id"));
        RecordedRequest request = lastRequest();
        assertEquals("POST", request.method());
        assertEquals("/api/v1/tickets/42/autonomy/spec-reviews", request.path());
        assertTrue(request.body().contains("\"specRevision\":\"abc\""), request.body());
    }

    @Test
    void recordAutonomyAssessmentPostsTheScores() throws Exception {
        respond("/api/v1/tickets/42/autonomy/assessments", 201,
            ok("{\"id\":\"a1\",\"effort\":12}"));

        Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("specRevision", "abc");
        body.put("effort", 12);
        body.put("risk", 8);
        body.put("confidence", 0.9);
        body.put("signals", Map.of("files", 1));
        body.put("missingInfo", List.of());
        body.put("rationale", "One file");
        Map<String, Object> saved = api.recordAutonomyAssessment(42L, body);

        assertEquals("a1", saved.get("id"));
        RecordedRequest request = lastRequest();
        assertEquals("/api/v1/tickets/42/autonomy/assessments", request.path());
        assertTrue(request.body().contains("\"effort\":12"), request.body());
    }

    @Test
    void autonomyCallsSurfaceBackendErrors() {
        respond("/api/v1/tickets/42/autonomy", 500, error("BACKEND_DOWN"));
        respond("/api/v1/tickets/42/autonomy/spec-reviews", 500, error("BACKEND_DOWN"));
        respond("/api/v1/tickets/42/autonomy/assessments", 500, error("BACKEND_DOWN"));

        assertThrows(IOException.class, () -> api.getAutonomyState(42L));
        assertThrows(IOException.class, () -> api.recordSpecReview(42L, Map.of()));
        assertThrows(IOException.class,
            () -> api.recordAutonomyAssessment(42L, Map.of()));
    }

}
