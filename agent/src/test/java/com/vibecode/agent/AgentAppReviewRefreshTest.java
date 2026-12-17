package com.vibecode.agent;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.ReviewMode;
import com.vibecode.agent.harness.ReviewWorker;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.ReviewProcessor;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.lang.reflect.Field;
import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-138 FR4 regression: a provider refresh must rebuild both reviewer paths.
 * Rebuilding only the legacy processor re-enabled its status writes in shadow
 * mode (the human-approval bypass) and left the harness on the old key/model.
 */
class AgentAppReviewRefreshTest {

    static class ModeConfig extends AgentConfig {
        @Override public boolean isReviewMode() { return true; }
        @Override public boolean isBuildMode() { return false; }
        @Override public boolean isReviewer() { return true; }
    }

    static class RotatingApi extends ApiService {
        volatile Map<String, Object> providerConfig;

        RotatingApi(AgentConfig config) {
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
            return Map.of("token", "ghs_refresh_test", "mode", "app");
        }
    }

    private static Object field(Object target, String name) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(target);
    }

    private static Map<String, Object> provider(String model, String key) {
        Map<String, Object> config = new HashMap<>();
        config.put("provider_type", "generic");
        config.put("base_url", "https://api.example.test/v1");
        config.put("api_key", key);
        config.put("model", model);
        return config;
    }

    @Test
    void providerRefreshKeepsShadowSafetyAndRebuildsTheHarness() throws Exception {
        ModeConfig config = new ModeConfig();
        config.setRuntimeId("77");
        config.setProjectId("5");
        RotatingApi api = new RotatingApi(config);
        api.providerConfig = provider("model/one", "key-one-123456");
        ReviewMode shadow = ReviewMode.from(Map.of(
            "REVIEW_HARNESS_MODE", "opencode",
            "REVIEW_LEGACY_SHADOW", "true")::get);

        AgentApp app = new AgentApp(config, null, api, shadow);

        ReviewProcessor before = (ReviewProcessor) field(app, "reviewProcessor");
        Object workerBefore = field(app, "reviewWorker");
        Object specBefore = field(app, "specReviewWorker");
        assertNotNull(before);
        assertNotNull(workerBefore);
        assertNotNull(specBefore, "fg-52 spec passes are enabled on the reviewer runtime");
        assertFalse((Boolean) field(before, "writeStatus"));
        assertTrue((Boolean) field(before, "phaseScoped"));

        // Force the next poll to refresh and rotate the provider config.
        java.lang.reflect.Field refreshAt = AgentApp.class.getDeclaredField("lastProviderRefreshAt");
        refreshAt.setAccessible(true);
        refreshAt.setLong(app, 0L);
        api.providerConfig = provider("model/two", "key-two-654321");

        app.refreshProviderSettingsIfDue();

        ReviewProcessor after = (ReviewProcessor) field(app, "reviewProcessor");
        Object workerAfter = field(app, "reviewWorker");
        Object specAfter = field(app, "specReviewWorker");
        assertNotSame(before, after, "the legacy processor must be rebuilt");
        assertFalse((Boolean) field(after, "writeStatus"),
            "shadow must not regain status writes after a refresh");
        assertTrue((Boolean) field(after, "phaseScoped"),
            "shadow must keep the phase-scoped list after a refresh");
        assertNotNull(workerAfter);
        assertNotSame(workerBefore, workerAfter, "the harness must be rebuilt");
        assertEquals("model/two", field(workerAfter, "model"));
        assertNotNull(specAfter, "the spec passes must survive a refresh");
        assertNotSame(specBefore, specAfter, "the spec passes must use the refreshed model");
        assertEquals("model/two", field(specAfter, "model"));
    }

    @Test
    void plainLegacyKeepsStatusWritesAfterRefresh() throws Exception {
        ModeConfig config = new ModeConfig();
        config.setRuntimeId("77");
        config.setProjectId("5");
        RotatingApi api = new RotatingApi(config);
        api.providerConfig = provider("model/one", "key-one-123456");
        ReviewMode legacy = ReviewMode.from(name -> null);

        AgentApp app = new AgentApp(config, null, api, legacy);
        java.lang.reflect.Field refreshAt = AgentApp.class.getDeclaredField("lastProviderRefreshAt");
        refreshAt.setAccessible(true);
        refreshAt.setLong(app, 0L);
        api.providerConfig = provider("model/two", "key-two-654321");

        app.refreshProviderSettingsIfDue();

        assertEquals(null, field(app, "reviewWorker"),
            "plain legacy never builds a harness reviewer");
        assertNotNull(field(app, "specReviewWorker"),
            "fg-52 spec passes do not depend on REVIEW_HARNESS_MODE");
        ReviewProcessor after = (ReviewProcessor) field(app, "reviewProcessor");
        assertTrue((Boolean) field(after, "writeStatus"),
            "plain legacy keeps its status writes after a refresh");
        assertFalse((Boolean) field(after, "phaseScoped"));
    }
}
