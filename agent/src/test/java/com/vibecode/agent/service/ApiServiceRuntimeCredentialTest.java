package com.vibecode.agent.service;

import com.sun.net.httpserver.HttpServer;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.RedactionRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** fg-177 FR6, NFR1, NFR2, NFR3: the agent sends its per-runtime credential and fails closed. */
class ApiServiceRuntimeCredentialTest {

    @TempDir
    Path tempDir;

    private record RecordedRequest(String method, String path, String apiKey, String runtime) {}

    private HttpServer server;
    private final List<RecordedRequest> requests =
        Collections.synchronizedList(new ArrayList<>());
    private final AtomicInteger requestsSeen = new AtomicInteger();
    private volatile Path rotateFile;
    private volatile String rotatedToken;
    private volatile boolean alwaysUnauthorized;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requests.add(new RecordedRequest(
                exchange.getRequestMethod(),
                exchange.getRequestURI().getPath(),
                exchange.getRequestHeaders().getFirst("X-API-Key"),
                exchange.getRequestHeaders().getFirst("X-Agent-Runtime")));
            int count = requestsSeen.incrementAndGet();
            if (alwaysUnauthorized) {
                byte[] bytes = "{\"success\":false,\"error\":{\"code\":\"RUNTIME_CREDENTIAL_REVOKED\",\"message\":\"revoked\"}}"
                    .getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(401, bytes.length);
                exchange.getResponseBody().write(bytes);
                exchange.close();
                return;
            }
            if (rotateFile != null && count == 1) {
                try {
                    new RuntimeCredentialStore(rotateFile).save(new RuntimeCredentialStore.Credential(
                        "3", rotatedToken, Instant.now().plusSeconds(3600)));
                } catch (IOException e) {
                    throw new RuntimeException(e);
                }
                byte[] bytes = "{\"success\":false,\"error\":{\"code\":\"RUNTIME_CREDENTIAL_REVOKED\",\"message\":\"rotated\"}}"
                    .getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(401, bytes.length);
                exchange.getResponseBody().write(bytes);
                exchange.close();
                return;
            }
            byte[] bytes = (exchange.getRequestURI().getPath().endsWith("/provider-config")
                ? "{\"success\":true,\"data\":{\"api_key\":\"sk-runtime-provider\",\"model\":\"m\"}}"
                : "{\"success\":true,\"data\":[]}").getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        if (server != null) server.stop(0);
        RedactionRegistry.reset();
    }

    private AgentConfig config(String runtimeCredentialFile, String runtimeId) {
        AgentConfig config = mock(AgentConfig.class);
        when(config.getApiUrl())
            .thenReturn("http://127.0.0.1:" + server.getAddress().getPort() + "/api/v1");
        when(config.getRuntimeId()).thenReturn(runtimeId);
        when(config.getRuntimeCredentialFile()).thenReturn(runtimeCredentialFile);
        return config;
    }

    private Path credentialFile(String runtimeId, String token) throws IOException {
        Path file = RuntimeCredentialStore.pathFor(tempDir, runtimeId);
        new RuntimeCredentialStore(file).save(new RuntimeCredentialStore.Credential(
            runtimeId, token, Instant.now().plusSeconds(3600)));
        return file;
    }

    @Test
    void usesTheRuntimeCredentialWithoutTheSharedRuntimeHeader() throws Exception {
        Path file = credentialFile("3", "rt_runtime_secret_one");
        AgentConfig config = config(file.toString(), "3");
        AgentAuthManager auth = mock(AgentAuthManager.class);
        ApiService api = new ApiService(config, auth);

        assertTrue(api.usesRuntimeCredential());
        assertEquals("rt_runtime_secret_one", api.currentAccessToken());
        api.listFixQueue(5, 3);

        RecordedRequest request = requests.get(requests.size() - 1);
        assertEquals("rt_runtime_secret_one", request.apiKey());
        assertNull(request.runtime());
        verify(auth, never()).ensureValidAccessToken();
        assertEquals("[REDACTED]", RedactionRegistry.redact("rt_runtime_secret_one"));
    }

    @Test
    void reloadsARotatedCredentialFileOnceAfterA401WithoutNodeFallback() throws Exception {
        rotateFile = credentialFile("3", "rt_runtime_secret_old");
        rotatedToken = "rt_runtime_secret_new";
        AgentConfig config = config(rotateFile.toString(), "3");
        AgentAuthManager auth = mock(AgentAuthManager.class);
        when(auth.ensureValidAccessToken()).thenReturn("node-token");
        ApiService api = new ApiService(config, auth);

        api.listFixQueue(5, 3);

        assertEquals(2, requests.size());
        assertEquals("rt_runtime_secret_old", requests.get(0).apiKey());
        assertEquals("rt_runtime_secret_new", requests.get(1).apiKey());
        assertNull(requests.get(0).runtime());
        assertNull(requests.get(1).runtime());
        verify(auth, never()).refreshAfterUnauthorized(anyString());
        verify(auth, never()).ensureValidAccessToken();
    }

    @Test
    void failsClosedWhenTheRuntimeCredentialFileIsMissingOrBoundToAnotherRuntime() throws Exception {
        AgentAuthManager auth = mock(AgentAuthManager.class);
        Path missing = RuntimeCredentialStore.pathFor(tempDir, "3");
        ApiService missingApi = new ApiService(config(missing.toString(), "3"), auth);
        assertThrows(IOException.class, () -> missingApi.listFixQueue(5, 3));
        assertTrue(requests.isEmpty());

        Path wrongRuntime = credentialFile("4", "rt_wrong_runtime_secret");
        ApiService wrongApi = new ApiService(config(wrongRuntime.toString(), "3"), auth);
        IOException error = assertThrows(IOException.class, () -> wrongApi.listFixQueue(5, 3));
        assertTrue(error.getMessage().contains("different runtime"));
        assertTrue(!error.getMessage().contains("rt_wrong_runtime_secret"));
        assertTrue(requests.isEmpty());
        verify(auth, never()).ensureValidAccessToken();
    }

    @Test
    void keepsTheLegacyNodeCredentialAndRuntimeHeaderWithoutAFile() throws Exception {
        AgentConfig config = config(null, "3");
        AgentAuthManager auth = mock(AgentAuthManager.class);
        when(auth.ensureValidAccessToken()).thenReturn("node-token");
        ApiService api = new ApiService(config, auth);

        api.listFixQueue(5, 3);

        RecordedRequest request = requests.get(requests.size() - 1);
        assertEquals("node-token", request.apiKey());
        assertEquals("3", request.runtime());
    }

    @Test
    void sendsTheRuntimeCredentialOnHeartbeatWithoutAHeader() throws Exception {
        Path file = credentialFile("3", "rt_heartbeat_secret");
        AgentAuthManager auth = mock(AgentAuthManager.class);
        when(auth.ensureValidAccessToken()).thenReturn("node-token");
        ApiService api = new ApiService(config(file.toString(), "3"), auth);

        api.sendHeartbeat("3", "running", 42);

        RecordedRequest request = requests.get(requests.size() - 1);
        assertEquals("rt_heartbeat_secret", request.apiKey());
        assertNull(request.runtime());
        verify(auth, never()).ensureValidAccessToken();
    }

    @Test
    void terminal401InvalidatesTheLocalFileAndNeverFallsBackToTheNodeToken() throws Exception {
        alwaysUnauthorized = true;
        Path file = credentialFile("3", "rt_revoked_secret");
        AgentConfig config = config(file.toString(), "3");
        AgentAuthManager auth = mock(AgentAuthManager.class);
        when(auth.ensureValidAccessToken()).thenReturn("node-token");
        ApiService api = new ApiService(config, auth);

        assertThrows(ApiService.RuntimeRevokedException.class,
            () -> api.sendHeartbeat("3", "running", 42));

        assertEquals(2, requests.size());
        assertTrue(requests.stream().allMatch(r -> "rt_revoked_secret".equals(r.apiKey())));
        assertTrue(requests.stream().allMatch(r -> r.runtime() == null));
        assertFalse(Files.exists(file),
            "terminal 401 removes the stale runtime file so the supervisor reissues");
        verify(auth, never()).ensureValidAccessToken();
    }

    @Test
    void runtimeCredentialChildNeedsNoNodeCredentialManagerForProviderConfig() throws Exception {
        Path file = credentialFile("3", "rt_provider_secret");
        AgentConfig config = config(file.toString(), "3");
        when(config.getNodeId()).thenReturn("12");
        ApiService api = new ApiService(config, null);

        assertTrue(api.usesRuntimeCredential());
        Map<String, Object> provider = api.getProviderConfig();
        assertEquals("sk-runtime-provider", provider.get("api_key"));

        RecordedRequest request = requests.get(requests.size() - 1);
        assertEquals("/api/v1/agent-nodes/12/runtimes/3/provider-config", request.path());
        assertEquals("rt_provider_secret", request.apiKey());
        assertNull(request.runtime());
    }
}
