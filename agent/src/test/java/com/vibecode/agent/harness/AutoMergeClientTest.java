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
 * fg-139 FR2/FR4: the merger client is merge-only. It requests the merge
 * pinned to the reviewed SHA; the backend merge route re-checks the role/grant,
 * allow decision, final-diff re-score, actor separation and queue, and every
 * rejection fails closed without reporting a merge.
 */
class AutoMergeClientTest {

    private record StubResponse(int status, String body) {
    }

    private record RecordedRequest(
        String method, String path, String apiKey, String runtime, String body
    ) {
    }

    private static final String SHA = "abcdef1234567890abcdef1234567890abcdef12";
    private static final String MERGE_PATH = "/api/v1/git/42/review/merge";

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

    private static String error(String code, String message) {
        return "{\"success\":false,\"error\":{\"code\":\"" + code
            + "\",\"message\":\"" + message + "\"}}";
    }

    @Test
    void mergeOnlyClientExposesOnlyMergeOperations() {
        Set<String> methods = Arrays.stream(AutoMergeClient.class.getDeclaredMethods())
            .filter(method -> Modifier.isPublic(method.getModifiers()))
            .filter(method -> !method.isSynthetic())
            .map(Method::getName)
            .collect(Collectors.toSet());
        assertEquals(Set.of("requestMerge", "attemptMerge"), methods,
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
    void aQueuedMergeRequestIsPinnedToTheReviewedSha() {
        respond(MERGE_PATH, 202,
            ok("{\"queued\":true,\"entry\":{\"id\":\"queue-1\"},"
                + "\"autonomy\":{\"decisionId\":\"decision-1\",\"reviewedSha\":\"" + SHA + "\"}}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L, SHA);

        assertFalse(result.blocked());
        assertEquals(AutoMergeClient.Status.QUEUED, result.status());
        assertEquals(SHA, result.reviewedSha());
        assertEquals(1, requests.size());
        assertEquals("POST", requests.get(0).method());
        assertEquals(MERGE_PATH, requests.get(0).path());
        assertEquals("test-agent-key", requests.get(0).apiKey());
        assertEquals("9", requests.get(0).runtime());
        assertTrue(requests.get(0).body().contains("\"expectedHeadSha\":\"" + SHA + "\""),
            requests.get(0).body());
        assertTrue(result.merge().containsKey("queued"));
    }

    @Test
    void aSynchronousMergeIsReportedAsMerged() {
        respond(MERGE_PATH, 200,
            ok("{\"merged\":true,\"mergeCommitSha\":\"1234\"}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L, SHA);

        assertEquals(AutoMergeClient.Status.MERGED, result.status());
        assertFalse(result.blocked());
        assertEquals(1, requests.size());
    }

    @Test
    void aReplayedMergeReportsAlreadyMerged() {
        respond(MERGE_PATH, 200,
            ok("{\"alreadyMerged\":true,\"mergeCommitSha\":\"1234\"}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L, SHA);

        assertEquals(AutoMergeClient.Status.MERGED, result.status());
        assertFalse(result.blocked());
    }

    @Test
    void anUnknownSuccessShapeIsReportedAsRequestedNotMerged() {
        respond(MERGE_PATH, 200, ok("{\"queueEntry\":{\"id\":\"queue-1\"}}"));

        AutoMergeClient.AttemptResult result = client.attemptMerge(42L, SHA);

        assertEquals(AutoMergeClient.Status.REQUESTED, result.status());
        assertFalse(result.blocked());
    }

    @Test
    void everyBackendBlockFailsClosedWithoutReportingSuccess() {
        List<String[]> blocks = List.of(
            new String[]{"403", "FORBIDDEN", "merger role denied"},
            new String[]{"409", "CANARY_NOT_ENABLED", "mode is off"},
            new String[]{"409", "KILL_SWITCH", "kill switch active"},
            new String[]{"409", "ACTOR_SEPARATION_FAILED", "merger cannot merge its own work"},
            new String[]{"409", "HEAD_NOT_APPROVED", "expectedHeadSha must match the reviewed SHA"},
            new String[]{"409", "TICKET_NOT_APPROVED", "ticket must be in human_approval"},
            new String[]{"409", "FINAL_DIFF_BLOCKED", "final-diff downgraded"},
            new String[]{"409", "AUTO_MERGE_QUOTA", "daily cap reached"},
            new String[]{"409", "AUTO_MERGE_BLOCKED", "readiness blocked"},
            new String[]{"500", "MERGE_FAILED", "provider unavailable"});
        for (String[] block : blocks) {
            requests.clear();
            respond(MERGE_PATH, Integer.parseInt(block[0]), error(block[1], block[2]));

            AutoMergeClient.AttemptResult result = client.attemptMerge(42L, SHA);

            assertEquals(AutoMergeClient.Status.BLOCKED, result.status(), block[1]);
            assertEquals("merge_error", result.reason(), block[1]);
            assertTrue(result.blocked(), block[1]);
            assertEquals(1, requests.size(), block[1]);
            assertEquals(MERGE_PATH, requests.get(0).path(), block[1]);
        }
    }

    @Test
    void invalidTicketAndMissingShaBlockWithoutCallingTheBackend() {
        AutoMergeClient.AttemptResult invalid = client.attemptMerge(0L, SHA);
        assertEquals(AutoMergeClient.Status.BLOCKED, invalid.status());
        assertEquals("invalid_ticket", invalid.reason());

        AutoMergeClient.AttemptResult blank = client.attemptMerge(42L, " ");
        assertEquals(AutoMergeClient.Status.BLOCKED, blank.status());
        assertEquals("reviewed_sha_missing", blank.reason());

        AutoMergeClient.AttemptResult missing = client.attemptMerge(42L, null);
        assertEquals(AutoMergeClient.Status.BLOCKED, missing.status());
        assertEquals("reviewed_sha_missing", missing.reason());
        assertTrue(requests.isEmpty());
    }

    @Test
    void requestMergeRejectsABlankHeadShaWithoutCallingTheBackend() {
        assertThrows(IllegalArgumentException.class, () -> client.requestMerge(42L, " "));
        assertThrows(IllegalArgumentException.class, () -> client.requestMerge(42L, null));
        assertTrue(requests.isEmpty());
    }

    @Test
    void requestMergeReturnsTheBackendPayloadAndTrimsTheSha() throws IOException {
        respond(MERGE_PATH, 200, ok("{\"merged\":true}"));

        Map<String, Object> result = client.requestMerge(42L, "  " + SHA + "  ");

        assertEquals(Boolean.TRUE, result.get("merged"));
        assertEquals(1, requests.size());
        assertTrue(requests.get(0).body().contains("\"expectedHeadSha\":\"" + SHA + "\""),
            requests.get(0).body());
    }
}
