package com.vibecode.agent;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.HarnessTicketProcessor;
import com.vibecode.agent.harness.ProviderSettings;
import com.vibecode.agent.harness.ReviewMode;
import com.vibecode.agent.harness.RedactionRegistry;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.GitHubService;
import com.vibecode.agent.service.GitHubTokenProvider;
import com.vibecode.agent.service.TicketWorker;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Function;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-35: AgentApp must build its GitHub clients from the provider object so
 * refresh() reaches GitHubTokenProvider instead of the interface default.
 */
class AgentAppWiringTest {

    private static Object field(Object target, String name) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(target);
    }

    @SuppressWarnings("unchecked")
    private static WorkspaceManager workspaceFor(TicketWorker worker) throws Exception {
        assertTrue(worker instanceof HarnessTicketProcessor,
            "unexpected ticket worker: " + worker.getClass());
        Function<String, WorkspaceManager> factory =
            (Function<String, WorkspaceManager>) field(worker, "workspaceFactory");
        return factory.apply("wiring-test");
    }

    @Test
    void selectsTheReviewerForEachMode() {
        ReviewMode legacy = ReviewMode.from(name -> null);
        assertTrue(AgentApp.shouldRunLegacyReviewer(legacy));
        assertFalse(AgentApp.shouldRunHarnessReviewer(legacy));

        ReviewMode harness = ReviewMode.from(
            Map.of("REVIEW_HARNESS_MODE", "opencode")::get);
        assertFalse(AgentApp.shouldRunLegacyReviewer(harness));
        assertTrue(AgentApp.shouldRunHarnessReviewer(harness));

        Map<String, String> shadowEnv = new HashMap<>();
        shadowEnv.put("REVIEW_HARNESS_MODE", "opencode");
        shadowEnv.put("REVIEW_LEGACY_SHADOW", "true");
        ReviewMode shadowed = ReviewMode.from(shadowEnv::get);
        assertTrue(AgentApp.shouldRunHarnessReviewer(shadowed));
        assertTrue(AgentApp.shouldRunLegacyReviewer(shadowed));
        assertFalse(shadowed.legacyWritesAllowed());
    }

    @Test
    void registersProviderAndGitHubSecretsForRedaction() {
        RedactionRegistry.reset();
        AgentConfig config = new AgentConfig();
        ApiService apiService = new ApiService(config);
        GitHubTokenProvider provider = new GitHubTokenProvider(
            force -> Map.of("token", "custom-github-token-123456", "mode", "app"));
        try {
            AgentApp.createGitHubWiring(
                config, apiService,
                new ProviderSettings("generic", "custom-provider-key-123456",
                    null, "model", 1024),
                provider, "custom-github-token-123456", config.getHarnessConfig());

            assertEquals("[REDACTED]",
                RedactionRegistry.redact("custom-provider-key-123456"));
            assertEquals("[REDACTED]",
                RedactionRegistry.redact("custom-github-token-123456"));
        } finally {
            RedactionRegistry.reset();
        }
    }

    @Test
    void buildsClientsFromTheProviderObject() throws Exception {
        AgentConfig config = new AgentConfig();
        ApiService apiService = new ApiService(config);
        GitHubTokenProvider provider = new GitHubTokenProvider(
            force -> Map.of("token", "ghs_wiring", "mode", "app"));

        AgentApp.GitHubWiring wiring = AgentApp.createGitHubWiring(
            config, apiService, null, provider, "ghs_wiring",
            config.getHarnessConfig());

        assertSame(provider, field(wiring.gitHubService(), "tokenSource"),
            "GitHubService must hold the provider object");
        WorkspaceManager workspace = workspaceFor(wiring.ticketWorker());
        assertSame(provider, field(workspace, "tokenSource"),
            "the workspace must hold the provider object");
    }

    @Test
    void derivesTheFixWorkerRepoNameFromConfigOrUrl() {
        AgentConfig config = new AgentConfig();
        config.setRepoCoordinates("owner", "my-repo");
        assertEquals("my-repo", AgentApp.repoName(config));

        AgentConfig urlOnly = new AgentConfig() {
            @Override
            public String getRepoName() {
                return null;
            }

            @Override
            public String getRepoUrl() {
                return "https://github.com/owner/url-repo.git";
            }
        };
        assertEquals("url-repo", AgentApp.repoName(urlOnly));

        AgentConfig bare = new AgentConfig() {
            @Override
            public String getRepoName() {
                return null;
            }

            @Override
            public String getRepoUrl() {
                return null;
            }
        };
        assertEquals("repo", AgentApp.repoName(bare));
    }
}
