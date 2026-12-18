package com.vibecode.agent;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.ProviderSettings;
import com.vibecode.agent.harness.RedactionRegistry;
import com.vibecode.agent.harness.RepoProfileValidation;
import com.vibecode.agent.harness.ReviewMode;
import com.vibecode.agent.harness.ReviewWorker;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.model.TicketMessage;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.CiClient;
import com.vibecode.agent.service.ReviewProcessor;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-142: OpenCode providers are harness-only. Legacy/unset review mode must
 * not construct the incompatible direct-API reviewer or post repeated ticket
 * failure messages; explicit REVIEW_HARNESS_MODE=opencode still wires the
 * ReviewWorker with its bounded CiClient.
 */
class AgentAppReviewModeTest {

    static class ReviewerConfig extends AgentConfig {
        @Override public String getRole() { return "reviewer"; }
    }

    static class StubApi extends ApiService {
        volatile Map<String, Object> providerConfig;
        final List<String> postedMessages = new ArrayList<>();

        StubApi(AgentConfig config) {
            super(config);
        }

        @Override
        public void sendHeartbeat(String runtimeId, String status, Object currentProjectId) {
        }

        @Override
        public Map<String, Object> getProviderConfig() {
            return providerConfig;
        }

        @Override
        public Map<String, Object> getRepoConfig(String projectId) {
            return Map.of();
        }

        @Override
        public Map<String, Object> requestGitHubToken(
                String projectId, String provider, boolean forceRefresh) {
            return Map.of("token", "ghs_review_mode_test", "mode", "app");
        }

        @Override
        public TicketMessage postMessage(
                Long ticketId, String messageType, String content) throws IOException {
            postedMessages.add(ticketId + ":" + messageType + ":" + content);
            return null;
        }

        @Override
        public List<Ticket> listPhasePlanningTickets() {
            return List.of();
        }

        @Override
        public RepoProfileValidation claimRepoProfileValidation(String projectId) {
            return null;
        }
    }

    @AfterEach
    void resetSecrets() {
        RedactionRegistry.reset();
    }

    private static Object field(Object target, String name) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(target);
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }

    private static Map<String, Object> provider(
            String type, String baseUrl, String key, String model) {
        Map<String, Object> config = new LinkedHashMap<>();
        config.put("provider_type", type);
        config.put("base_url", baseUrl);
        config.put("api_key", key);
        config.put("model", model);
        return config;
    }

    private static ReviewerConfig reviewerConfig() {
        ReviewerConfig config = new ReviewerConfig();
        config.setRuntimeId("77");
        config.setProjectId("5");
        return config;
    }

    private static List<String> capturedLogs(ListAppender<ILoggingEvent> appender) {
        return appender.list.stream()
            .map(ILoggingEvent::getFormattedMessage)
            .collect(Collectors.toList());
    }

    @Test
    void FR2OpenCodeLegacyModeSkipsLegacyReviewerAndPostsNoTicketMessages() throws Exception {
        ReviewerConfig config = reviewerConfig();
        StubApi api = new StubApi(config);
        String providerSecret = "super-secret-reviewer-key-123456";
        api.providerConfig = provider(
            "opencode-go", "https://opencode.example/v1", providerSecret,
            "subq-savant-1.4-free");
        ReviewMode legacy = ReviewMode.from(name -> null);

        Logger logger = (Logger) LoggerFactory.getLogger(AgentApp.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            AgentApp app = new AgentApp(config, null, api, legacy);
            setField(app, "startupRecoveryComplete", true);

            assertNull(field(app, "reviewProcessor"),
                "OpenCode providers must never construct the legacy reviewer");
            assertNull(field(app, "reviewWorker"),
                "legacy mode must not build the harness reviewer");

            String logs = String.join("\n", capturedLogs(appender));
            assertTrue(logs.contains("REVIEW_HARNESS_MODE=opencode"), logs);
            assertTrue(logs.contains("opencode-go"), logs);
            assertFalse(logs.contains(providerSecret), logs);
            assertFalse(logs.contains("ghs_review_mode_test"), logs);

            Method processCycle = AgentApp.class.getDeclaredMethod("processCycle");
            processCycle.setAccessible(true);
            processCycle.invoke(app);
            processCycle.invoke(app);
            assertTrue(api.postedMessages.isEmpty(),
                "no repeated ticket failure messages: " + api.postedMessages);
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    void FR3OpenCodeModeBuildsReviewWorkerWithCiClient() throws Exception {
        ReviewerConfig config = reviewerConfig();
        StubApi api = new StubApi(config);
        api.providerConfig = provider(
            "opencode-go", "https://opencode.example/v1", "reviewer-key-abcdef",
            "subq-savant-1.4-free");
        ReviewMode opencode = ReviewMode.from(Map.of("REVIEW_HARNESS_MODE", "opencode")::get);

        Logger logger = (Logger) LoggerFactory.getLogger(AgentApp.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            AgentApp app = new AgentApp(config, null, api, opencode);

            assertNull(field(app, "reviewProcessor"),
                "OpenCode providers must not build the incompatible legacy reviewer");
            Object worker = field(app, "reviewWorker");
            assertNotNull(worker, "opencode mode must build ReviewWorker");
            assertTrue(worker instanceof ReviewWorker);
            assertEquals("opencode-go", field(worker, "providerName"));
            assertEquals("subq-savant-1.4-free", field(worker, "model"));

            Object ciClient = field(worker, "ciClient");
            assertNotNull(ciClient, "ReviewWorker must receive the CI broker client");
            assertTrue(ciClient instanceof CiClient);
            assertEquals("reviewer", field(ciClient, "role"));
            assertTrue(((Number) field(ciClient, "maxExcerptChars")).intValue() <= 32_000);
            assertTrue(((Number) field(ciClient, "logLimit")).intValue() <= 8_192);

            String logs = String.join("\n", capturedLogs(appender));
            assertFalse(logs.contains("Review processing disabled for provider 'opencode-go'"),
                logs);
            assertFalse(logs.contains("reviewer-key-abcdef"), logs);
            assertFalse(logs.contains("ghs_review_mode_test"), logs);
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    void NFR2NonOpenCodeLegacyModeStillBuildsLegacyReviewer() throws Exception {
        ReviewerConfig config = reviewerConfig();
        StubApi api = new StubApi(config);
        api.providerConfig = provider(
            "generic", "https://api.example.test/v1", "generic-key-789012",
            "model-x");
        ReviewMode legacy = ReviewMode.from(name -> null);

        AgentApp app = new AgentApp(config, null, api, legacy);

        assertNotNull(field(app, "reviewProcessor"),
            "non-OpenCode providers keep the legacy reviewer");
        assertTrue(field(app, "reviewProcessor") instanceof ReviewProcessor);
        assertNull(field(app, "reviewWorker"),
            "plain legacy mode does not build the harness reviewer");
    }
}
