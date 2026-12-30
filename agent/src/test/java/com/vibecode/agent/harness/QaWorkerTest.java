package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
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

    @Test
    void skipsPrPublicationOnlyForBranchOnlyProvidersOrMissingPrUrl() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        QaJob job = mapper.readValue("""
            {"id":"33333333-3333-4333-8333-333333333333","projectId":1,"ticketId":42,
             "prUrl":"https://git.example.com/acme/app/pulls/9","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
            """, QaJob.class);
        QaJob noPr = mapper.readValue("""
            {"id":"33333333-3333-4333-8333-333333333333","projectId":1,"ticketId":42,
             "prUrl":null,"headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
            """, QaJob.class);
        AgentConfig local = mock(AgentConfig.class);
        when(local.getRepoProvider()).thenReturn("local");
        AgentConfig forgejo = mock(AgentConfig.class);
        when(forgejo.getRepoProvider()).thenReturn("forgejo");

        assertFalse(QaWorker.shouldPublishReport(local, job));
        assertFalse(QaWorker.shouldPublishReport(forgejo, noPr));
        assertTrue(QaWorker.shouldPublishReport(forgejo, job));
    }

    @Test
    void boundsEvidenceToTheBackendLimitWithTruncationMarker() throws Exception {
        Map<String, Object> evidence = new LinkedHashMap<>();
        Map<String, Object> report = new LinkedHashMap<>();
        report.put("verdict", "fail");
        report.put("summary", "failed");
        evidence.put("report", report);
        List<Map<String, Object>> outcomes = new ArrayList<>();
        for (int i = 0; i < 80; i += 1) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("phase", "exercise");
            row.put("command", "npm run smoke " + i);
            row.put("output", "x".repeat(2000));
            outcomes.add(row);
        }
        evidence.put("command_outcomes", outcomes);
        Map<String, Object> base = new LinkedHashMap<>();
        base.put("attempted", true);
        base.put("commands", List.of(Map.of("output", "y".repeat(10_000))));
        evidence.put("base_reproduction", base);

        Map<String, Object> bounded = QaWorker.boundEvidence(evidence);

        ObjectMapper mapper = new ObjectMapper();
        assertTrue(mapper.writeValueAsBytes(bounded).length <= QaWorker.MAX_EVIDENCE_BYTES);
        assertEquals(Boolean.TRUE, bounded.get("evidence_truncated"));
        assertEquals(report, bounded.get("report"));
    }
}
