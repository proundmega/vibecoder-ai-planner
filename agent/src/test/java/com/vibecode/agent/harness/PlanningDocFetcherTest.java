package com.vibecode.agent.harness;

import com.sun.net.httpserver.HttpServer;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.AgentAuthManager;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * fg-52 regression: the planning list returns `key`, so the reviewer prompt
 * must carry the document name instead of an empty `===  ===` header.
 */
class PlanningDocFetcherTest {

    private HttpServer server;
    private AgentConfig config;
    private ApiService api;

    @BeforeEach
    void startServer() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            byte[] bytes = ("{\"success\":true,\"data\":["
                + "{\"key\":\"00_ARCHITECT_CHECKLIST.md\",\"content\":\"scope\"},"
                + "{\"file_key\":\"03_ARCHITECT_IMPLEMENTATION.md\",\"content\":\"plan\"},"
                + "{\"content\":\"anonymous\"}]}")
                .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();

        config = mock(AgentConfig.class);
        when(config.getApiUrl())
            .thenReturn("http://127.0.0.1:" + server.getAddress().getPort() + "/api/v1");
        AgentAuthManager authManager = mock(AgentAuthManager.class);
        when(authManager.ensureValidAccessToken()).thenReturn("test-agent-key");
        api = new ApiService(config, authManager);
    }

    @AfterEach
    void stopServer() {
        if (server != null) {
            server.stop(0);
        }
    }

    @Test
    void planningDocumentsKeepTheirNames() {
        List<String> docs = new PlanningDocFetcher(api, config).fetch(42L);

        assertEquals(3, docs.size());
        assertTrue(docs.get(0).startsWith("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"));
        assertTrue(docs.get(1).startsWith("=== 03_ARCHITECT_IMPLEMENTATION.md ===\nplan"));
        assertTrue(docs.get(2).startsWith("=== planning document ===\nanonymous"));
    }
}
