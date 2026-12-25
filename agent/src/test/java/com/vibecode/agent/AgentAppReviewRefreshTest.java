package com.vibecode.agent;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.ReviewWorker;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

/**
 * fg-157 FR2: provider refreshes rebuild the single harness reviewer path.
 * There is no legacy direct-API reviewer or shadow status-write path anymore.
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
    void FR2ProviderRefreshRebuildsOnlyTheHarnessReviewer() throws Exception {
        ModeConfig config = new ModeConfig();
        config.setRuntimeId("77");
        config.setProjectId("5");
        RotatingApi api = new RotatingApi(config);
        api.providerConfig = provider("model/one", "key-one-123456");

        AgentApp app = new AgentApp(config, null, api);

        assertThrows(NoSuchFieldException.class,
            () -> AgentApp.class.getDeclaredField("reviewProcessor"));
        assertThrows(NoSuchFieldException.class,
            () -> AgentApp.class.getDeclaredField("reviewMode"));
        Object workerBefore = field(app, "reviewWorker");
        Object specBefore = field(app, "specReviewWorker");
        assertNotNull(workerBefore, "reviewer runtime must build ReviewWorker");
        assertNotNull(specBefore, "fg-52 spec passes are enabled on the reviewer runtime");

        java.lang.reflect.Field refreshAt = AgentApp.class.getDeclaredField("lastProviderRefreshAt");
        refreshAt.setAccessible(true);
        refreshAt.setLong(app, 0L);
        api.providerConfig = provider("model/two", "key-two-654321");

        app.refreshProviderSettingsIfDue();

        Object workerAfter = field(app, "reviewWorker");
        Object specAfter = field(app, "specReviewWorker");
        assertNotNull(workerAfter);
        assertNotSame(workerBefore, workerAfter, "the harness must be rebuilt");
        assertEquals("model/two", field(workerAfter, "model"));
        assertNotNull(specAfter, "the spec passes must survive a refresh");
        assertNotSame(specBefore, specAfter, "the spec passes must use the refreshed model");
        assertEquals("model/two", field(specAfter, "model"));
        assertNull(safeField(app, "reviewProcessor"));
    }

    private static Object safeField(Object target, String name) {
        try {
            return field(target, name);
        } catch (NoSuchFieldException e) {
            return null;
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }
}
