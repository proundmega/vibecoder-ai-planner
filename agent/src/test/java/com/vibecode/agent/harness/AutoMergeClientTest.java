package com.vibecode.agent.harness;

import com.sun.net.httpserver.HttpServer;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.AgentAuthManager;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * fg-139 FR2/FR4: the merger client is merge-only, calls the decision read,
 * final-diff and merge endpoints in that order and fails closed on any
 * non-allow decision, downgraded/error final diff or moved head.
 */
class AutoMergeClientTest {

    private record StubResponse(int status, String body) {
    }

    private record RecordedRequest(
        String method, String path, String apiKey, String runtime, String body
    ) {
    }

    private static final String SHA = "abcdef1234567890abcdef1234567890abcdef12";

    private HttpServer server;
    private ApiService api;
    private AutoMergeClient client;
    private AgentConfig config;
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
                exchange.getRequestHeaders().getFirst("X-API-Key"),
                exchange.getRequestHeaders().getFirst("X-Agent-Runtime"),
                body));
            StubResponse response = responses.getOrDefault(
                exchange.getRequestURI().getPath(),
                new StubResponse(403,
                    "{\"success\":false,\"error\":{\"code\":\"FORBIDDEN\","
                        + "\"message\":\"merger role denied\"}}"));
            byte[] bytes = response.body().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(response.status(), bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();

        config = mock(AgentConfig.class);
        when(config.isMerger()).thenReturn(true);
        when(config.getApiUrl())
            .thenReturn("http://127.0.0.1:" + server.getAddress().getPort() + "/api/v1");
        when(config.getProjectId()).thenReturn("5");
        when(config.getRuntimeId()).thenReturn("9");
        AgentAuthManager authManager = mock(AgentAuthManager.class);
        when(authManager.ensureValidAccessToken()).thenReturn("test-agent-key");
        api = new ApiService(config, authManager);
        client = new AutoMergeClient(config, api);
    }

    @AfterEach
    void stopServer() {
        if (server != null) {
            server.stop(0);
        }
    }

    private void respond(String path, int status, String body) {
        responses.put(path, new StubResponse(status, body));
    }

    private static String ok(String data) {
        return "{\"success\":true,\"data\":" + data + "}";
    }

    private static String stateWithDecision(String decision, String sha) {
        String shaJson = sha == null ? "null" : "\"" + sha + "\"";
        return ok("{\"policy\":{\"mode\":\"auto_merge_low_risk\"},"
            + "\"killSwitch\":{\"active\":false},"
            + "\"decisions\":[{\"decision\":\"" + decision + "\","
            + "\"reviewed_sha\":" + shaJson + "}]}");
    }

    private void allowAll() {
        respond("/api/v1/tickets/42/autonomy", 200, stateWithDecision("allow", SHA));
        respond("/api/v1/tickets/42/autonomy/final-diff", 200,
            ok("{\"decision\":\"allow\",\"reviewedSha\":\"" + SHA + "\"}"));
        respond("/api/v1/git/42/review/merge", 202,
            ok("{\"queued\":true,\"entry\":{\"id\":\"queue-1\"}}"));
    }

    @Test
    void mergeOnlyClientExposesOnlyDecisionFinalDiffAndMergeOperations() {
        Set<String> methods = Arrays.stream(AutoMergeClient.class.getDeclaredMethods())
            .filter(method -> Modifier.isPublic(method.getModifiers()))
            .filter(method -> !method.isSynthetic())
            .map(Method::getName)
            .collect(Collectors.toSet());
        assertEquals(Set.of("readDecision", "runFinalDiff", "requestMerge", "attemptMerge"),
            methods,
            "the merger client must not expose edit/push/approve/review/estimate operations");
    }

    @Test
    void onlyTheMergerRoleCanConstructTheClient() {
        AgentConfig worker = mock(AgentConfig.class);
        when(worker.isMerger()).thenReturn(false);
        IllegalStateException error = assertThrows(IllegalStateException.class,
            () -> new AutoMergeClient(worker, api));
        assertTrue(error.getMessage().contains("merger runtime"));
    }

    @Test
    void anAllowDecisionAndFinalDiffRequestAMergeForTheReviewedSha() {
        allowAll();

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertFalse(result.blocked());
        assertEquals(AutoMergeClient.Status.QUEUED, result.status());
        assertEquals(SHA, result.reviewedSha());
        assertEquals(3, requests.size());
        assertEquals("GET", requests.get(0).method());
        assertEquals("/api/v1/tickets/42/autonomy", requests.get(0).path());
        assertEquals("test-agent-key", requests.get(0).apiKey());
        assertEquals("9", requests.get(0).runtime());
        assertEquals("POST", requests.get(1).method());
        assertEquals("/api/v1/tickets/42/autonomy/final-diff", requests.get(1).path());
        assertEquals("POST", requests.get(2).method());
        assertEquals("/api/v1/git/42/review/merge", requests.get(2).path());
        assertTrue(requests.get(2).body().contains("\"expectedHeadSha\":\"" + SHA + "\""),
            requests.get(2).body());
    }

    @Test
    void aNonAllowDecisionNeverCallsFinalDiffOrMerge() {
        for (String decision : List.of("would_merge", "downgraded", "human", "vetoed")) {
            requests.clear();
            respond("/api/v1/tickets/42/autonomy", 200, stateWithDecision(decision, SHA));
            respond("/api/v1/tickets/42/autonomy/final-diff", 200,
                ok("{\"decision\":\"allow\"}"));
            allowAll();
            respond("/api/v1/tickets/42/autonomy", 200, stateWithDecision(decision, SHA));

            AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

            assertEquals(AutoMergeClient.Status.BLOCKED, result.status(), decision);
            assertEquals("decision_not_allow", result.reason(), decision);
            assertEquals(1, requests.size(), decision);
            assertEquals("/api/v1/tickets/42/autonomy", requests.get(0).path(), decision);
        }
    }

    @Test
    void aDowngradedFinalDiffBlocksTheMerge() {
        allowAll();
        respond("/api/v1/tickets/42/autonomy/final-diff", 200,
            ok("{\"decision\":\"downgraded\",\"reasons\":[{\"code\":\"diff_grew\"}]}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("final_diff_not_allow", result.reason());
        assertEquals(2, requests.size());
        assertFalse(requests.stream().anyMatch(request ->
            request.path().endsWith("/review/merge")));
    }

    @Test
    void aFinalDiffErrorBlocksTheMerge() {
        allowAll();
        respond("/api/v1/tickets/42/autonomy/final-diff", 500,
            "{\"success\":false,\"error\":{\"code\":\"FINAL_DIFF_ERROR\",\"message\":\"diff unavailable\"}}");

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("final_diff_error", result.reason());
        assertEquals(2, requests.size());
        assertFalse(requests.stream().anyMatch(request ->
            request.path().endsWith("/review/merge")));
    }

    @Test
    void aMovedHeadOrDifferentFinalDiffShaBlocksTheMerge() {
        allowAll();
        respond("/api/v1/tickets/42/autonomy/final-diff", 200,
            ok("{\"decision\":\"allow\",\"reviewedSha\":\"0000000000000000000000000000000000000000\"}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("final_diff_sha_mismatch", result.reason());
        assertEquals(2, requests.size());
        assertFalse(requests.stream().anyMatch(request ->
            request.path().endsWith("/review/merge")));
    }

    @Test
    void aFinalDiffWithoutAReviewedShaBlocksTheMerge() {
        allowAll();
        respond("/api/v1/tickets/42/autonomy/final-diff", 200,
            ok("{\"decision\":\"allow\"}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("final_diff_sha_missing", result.reason());
        assertEquals(2, requests.size());
        assertFalse(requests.stream().anyMatch(request ->
            request.path().endsWith("/review/merge")));
    }

    @Test
    void mergeRequestErrorsBlockWithoutReportingSuccess() {
        allowAll();
        respond("/api/v1/git/42/review/merge", 500,
            "{\"success\":false,\"error\":{\"code\":\"MERGE_FAILED\","
                + "\"message\":\"provider unavailable\"}}");

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("merge_error", result.reason());
        assertEquals(3, requests.size());
    }

    @Test
    void invalidTicketIdsAndNullStateFailClosed() {
        AutoMergeClient.AttemptResult invalid = client.attemptMerge(0L);
        assertEquals(AutoMergeClient.Status.BLOCKED, invalid.status());
        assertEquals("invalid_ticket", invalid.reason());
        assertTrue(requests.isEmpty());

        respond("/api/v1/tickets/42/autonomy", 200, "{\"success\":true,\"data\":null}");
        AutoMergeClient.AttemptResult nullState = client.attemptMerge(42L);
        assertEquals(AutoMergeClient.Status.BLOCKED, nullState.status());
        assertEquals("mode_not_low_risk", nullState.reason());
        assertEquals(1, requests.size());
    }

    @Test
    void aNonLowRiskPolicyModeBlocksBeforeFinalDiff() {
        respond("/api/v1/tickets/42/autonomy", 200,
            ok("{\"policy\":{\"mode\":\"shadow\"},"
                + "\"killSwitch\":{\"active\":false},"
                + "\"decisions\":[{\"decision\":\"allow\",\"reviewed_sha\":\""
                + SHA + "\"}]}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("mode_not_low_risk", result.reason());
        assertEquals(1, requests.size());
    }

    @Test
    void latestDecisionSelectsTheNewestRowByTimestamp() {
        allowAll();
        respond("/api/v1/tickets/42/autonomy", 200,
            ok("{\"policy\":{\"mode\":\"auto_merge_low_risk\"},"
                + "\"killSwitch\":{\"active\":false},"
                + "\"decisions\":["
                + "{\"decision\":\"allow\",\"reviewed_sha\":\"" + SHA + "\","
                + "\"created_at\":\"2026-12-14T10:00:00Z\"},"
                + "{\"decision\":\"downgraded\",\"reviewed_sha\":\"" + SHA + "\","
                + "\"created_at\":\"2026-12-14T11:00:00Z\"}]}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("decision_not_allow", result.reason(),
            "the newer downgraded decision must win even if the allow row is listed first");
        assertEquals(1, requests.size());
    }

    @Test
    void aMissingReviewedShaBlocksBeforeAnyFinalDiffOrMerge() {
        respond("/api/v1/tickets/42/autonomy", 200, stateWithDecision("allow", null));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("reviewed_sha_missing", result.reason());
        assertEquals(1, requests.size());
    }

    @Test
    void anActiveKillSwitchBlocksBeforeAnyFinalDiffOrMerge() {
        respond("/api/v1/tickets/42/autonomy", 200,
            ok("{\"killSwitch\":{\"active\":true},"
                + "\"decisions\":[{\"decision\":\"allow\",\"reviewed_sha\":\"" + SHA + "\"}]}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("kill_switch", result.reason());
        assertEquals(1, requests.size());
    }

    @Test
    void aDecisionReadErrorBlocksTheMerge() {
        respond("/api/v1/tickets/42/autonomy", 500,
            "{\"success\":false,\"error\":{\"code\":\"BACKEND_DOWN\",\"message\":\"down\"}}");

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.BLOCKED, result.status());
        assertEquals("decision_error", result.reason());
        assertEquals(1, requests.size());
    }

    @Test
    void aCompletedMergeIsReportedAsMerged() {
        allowAll();
        respond("/api/v1/git/42/review/merge", 200,
            ok("{\"merged\":true,\"mergeCommitSha\":\"1234\"}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L);

        assertEquals(AutoMergeClient.Status.MERGED, result.status());
        assertFalse(result.blocked());
    }

    @Test
    void requestMergeRejectsABlankHeadShaWithoutCallingTheBackend() {
        assertThrows(IllegalArgumentException.class, () -> client.requestMerge(42L, " "));
        assertTrue(requests.isEmpty());
    }

    @Test
    void readDecisionReturnsTheLatestDecisionRow() throws IOException {
        respond("/api/v1/tickets/42/autonomy", 200, stateWithDecision("allow", SHA));

        Map<String, Object> decision = client.readDecision(42L);

        assertEquals("allow", decision.get("decision"));
        assertEquals(SHA, decision.get("reviewed_sha"));
        assertEquals(1, requests.size());
        assertEquals("GET", requests.get(0).method());
        assertEquals("/api/v1/tickets/42/autonomy", requests.get(0).path());
    }
}
