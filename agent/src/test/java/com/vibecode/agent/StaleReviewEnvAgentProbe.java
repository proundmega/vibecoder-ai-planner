package com.vibecode.agent;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.RepoProfileValidation;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.model.TicketMessage;
import com.vibecode.agent.service.ApiService;

import java.io.IOException;
import java.lang.reflect.Field;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * Child-JVM probe for fg-157 FR1: starts AgentApp as a reviewer with the
 * removed REVIEW_HARNESS_MODE/REVIEW_LEGACY_SHADOW variables set. The test
 * fails if legacy reviewer/mode state is constructed or the harness reviewer
 * is missing.
 */
public class StaleReviewEnvAgentProbe {

    static class ReviewerConfig extends AgentConfig {
        @Override public String getRole() { return "reviewer"; }
    }

    static class StubApi extends ApiService {
        volatile Map<String, Object> providerConfig = Map.of(
            "provider_type", "generic",
            "base_url", "https://api.example.test/v1",
            "api_key", "probe-key-123456",
            "model", "probe-model"
        );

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
            return Map.of("token", "ghs_stale_env_probe", "mode", "app");
        }

        @Override
        public TicketMessage postMessage(
                Long ticketId, String messageType, String content) throws IOException {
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

    public static void main(String[] args) throws Exception {
        ReviewerConfig config = new ReviewerConfig();
        config.setRuntimeId("77");
        config.setProjectId("5");
        StubApi api = new StubApi(config);

        AgentApp app = new AgentApp(config, null, api);
        boolean hasLegacyState = Arrays.stream(AgentApp.class.getDeclaredFields())
            .map(Field::getName)
            .anyMatch(name -> name.equals("reviewProcessor") || name.equals("reviewMode"));
        Field workerField = AgentApp.class.getDeclaredField("reviewWorker");
        workerField.setAccessible(true);
        Object worker = workerField.get(app);
        if (hasLegacyState || worker == null) {
            System.err.println("legacy state present or ReviewWorker missing: "
                + "hasLegacyState=" + hasLegacyState + " worker=" + worker);
            System.exit(2);
        }
        System.out.println("REVIEW_WORKER_ONLY");
    }
}
