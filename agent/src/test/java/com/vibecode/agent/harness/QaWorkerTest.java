package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class QaWorkerTest {

    @TempDir
    Path tempDir;

    private HarnessConfig harnessConfig() {
        return new HarnessConfig(
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of(),
            List.of(".env*"),
            null,
            "restart");
    }

    @Test
    void constructsWithoutGitHubServiceOnProviderNeutralBackend() {
        AgentConfig config = mock(AgentConfig.class);
        when(config.getRepoProvider()).thenReturn("forgejo");
        when(config.getRepoCloneDir()).thenReturn(tempDir.resolve("repos").toString());
        ApiService api = mock(ApiService.class);
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);

        assertDoesNotThrow(() -> new QaWorker(
            config,
            api,
            provider,
            null,
            null,
            null,
            harnessConfig(),
            SandboxConfig.defaults(),
            mock(SandboxRunner.class)));
    }

    @Test
    void pollOnceIsANoOpWhenQaVerificationIsDisabled() {
        AgentConfig config = mock(AgentConfig.class);
        when(config.isQaVerificationEnabled()).thenReturn(false);
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);
        QaWorker worker = new QaWorker(
            config,
            mock(ApiService.class),
            provider,
            null,
            null,
            null,
            harnessConfig(),
            SandboxConfig.defaults(),
            null);

        assertDoesNotThrow(worker::pollOnce);
    }
}
