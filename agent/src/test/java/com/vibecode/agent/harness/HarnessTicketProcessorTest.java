package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.model.TicketMessage;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.GitHubService;
import com.vibecode.agent.service.GitService;
import com.vibecode.agent.service.ReadinessException;
import com.vibecode.agent.service.WorkspaceManager;
import com.fasterxml.jackson.databind.ObjectMapper;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class HarnessTicketProcessorTest {

    @Test
    void tokenOriginPrefersTheProviderBaseUrl() {
        AgentConfig tokenConfig = new AgentConfig();
        tokenConfig.setRepoUrl("https://github.com/owner/repo.git");
        assertEquals("https://github.com/owner/repo.git",
            HarnessTicketProcessor.tokenOrigin(tokenConfig));

        tokenConfig.setRepoBaseUrl("https://git.example.com");
        assertEquals("https://git.example.com",
            HarnessTicketProcessor.tokenOrigin(tokenConfig));
    }

    @TempDir
    Path tempDir;

    private AgentConfig config;
    private ApiService apiService;
    private GitHubService gitHubService;
    private WorkspaceManager workspace;
    private HarnessClient harness;
    private PlanningDocFetcher planningDocFetcher;
    private VerificationRunner verificationRunner;
    private HarnessTicketProcessor processor;

    private final ProviderSettings provider = new ProviderSettings(
        "opencode-go", "secret-key", null, "beam-free", 4096);

    private final HarnessConfig harnessConfig = new HarnessConfig(
        
            "opencode", Duration.ofSeconds(30),
        Duration.ofMinutes(45), List.of("npm test"),
        List.of(".env*", ".github/workflows/**", "**/secrets/**"), null, "restart");

    @BeforeEach
    void setUp() throws Exception {
        config = mock(AgentConfig.class);
        when(config.getRepoName()).thenReturn("repo");
        when(config.getRepoOwner()).thenReturn("owner");
        when(config.getRepoCloneDir()).thenReturn(tempDir.toString());
        when(config.getProjectId()).thenReturn("1");
        when(config.isDryRun()).thenReturn(false);
        when(config.getGitHubBranchName(1L, "Add filtering"))
            .thenReturn("vibecode/ticket-1-add-filtering");

        Ticket ticket = new Ticket();
        ticket.setId(1L);
        ticket.setTitle("Add filtering");
        ticket.setDescription("Filter tickets by status.");
        ticket.setStatus("in_progress");

        apiService = mock(ApiService.class);
        when(apiService.pickUpTicket(1L)).thenReturn(ticket);
        when(apiService.postMessage(any(), anyString(), anyString()))
            .thenReturn(new TicketMessage());
        when(apiService.releaseTicket(1L)).thenReturn(ticket);
        when(apiService.updateTicketStatus(1L, "review")).thenReturn(ticket);

        gitHubService = mock(GitHubService.class);
        when(gitHubService.createPullRequest(anyString(), anyString(), anyString(), anyString()))
            .thenReturn("https://github.com/owner/repo/pull/7");

        workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        when(workspace.stageFreshDiff()).thenReturn(new DiffSummary(
            List.of(new DiffSummary.ChangedFile("src/App.java", "modified")), 12, 3));
        when(workspace.guardedChangedBlobs()).thenReturn(List.of());
        when(workspace.guardedTreePaths()).thenReturn(List.of("src/App.java"));
        when(workspace.commitAndPushStaged(anyString(), anyString())).thenReturn("abc1234");

        harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("ses_test");

        when(apiService.startHarnessRun(
            any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.startHarnessRun(
            any(), anyString(), any(), any(), any(), anyInt(), any(), anyInt()))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(any(), anyString(), anyInt())).thenReturn(true);
        when(apiService.renewHarnessLease(any(), anyString(), anyInt())).thenReturn(true);

        planningDocFetcher = mock(PlanningDocFetcher.class);
        when(planningDocFetcher.fetch(1L)).thenReturn(List.of("=== 01 ===\nRequirement"));

        verificationRunner = mock(VerificationRunner.class);
        when(verificationRunner.resolveCommands(any())).thenReturn(List.of("npm test"));
        when(verificationRunner.resolveInstallCommands(any())).thenReturn(List.of());
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 0, "ok", false)));

        processor = new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            harnessConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> harness,
            planningDocFetcher,
            verificationRunner,
            new PublishingGuard(harnessConfig.protectedPaths())
        );
    }

    private HarnessTicketProcessor processorWithProfile(RepoProfileSource source) {
        return new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            harnessConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> harness,
            planningDocFetcher,
            source,
            verificationRunner,
            new PublishingGuard(harnessConfig.protectedPaths()),
            SandboxConfig.defaults(),
            SandboxRunnerFactory.hostOnly()
        );
    }

    private HarnessTicketProcessor processorWithProfileAndFactory(
        RepoProfileSource source,
        HarnessTicketProcessor.HarnessClientFactory factory
    ) {
        return new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            harnessConfig,
            repoName -> workspace,
            factory,
            planningDocFetcher,
            source,
            verificationRunner,
            new PublishingGuard(harnessConfig.protectedPaths()),
            SandboxConfig.defaults(),
            SandboxRunnerFactory.hostOnly()
        );
    }

    private RepoProfileSnapshot profileSnapshot() throws Exception {
        return profileSnapshot("develop");
    }

    private RepoProfileSnapshot profileSnapshot(String baseBranch) throws Exception {
        RepoProfileSnapshot snapshot = new ObjectMapper().readValue("""
            {
              "id": "11111111-1111-4111-8111-111111111111",
              "version": 7,
              "status": "active",
              "profile": {
                "schema_version": 1,
                "repo_url": "https://github.com/owner/repo",
                "base_branch": "%s",
                "image": "node@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "setup": ["profile-setup"],
                "verify": ["profile-verify"],
                "env": {"PROFILE_FLAG": "on"}
              }
            }
            """.formatted(baseBranch), RepoProfileSnapshot.class);
        snapshot.validate();
        return snapshot;
    }

    private HarnessTicketProcessor processorWithSandbox(
        RepoProfileSource source,
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner
    ) {
        return new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            harnessConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> harness,
            planningDocFetcher,
            source,
            verificationRunner,
            new PublishingGuard(harnessConfig.protectedPaths()),
            sandboxConfig,
            sandboxRunner
        );
    }

    private HarnessTicketProcessor processorWithQuestionLoop(long timeoutMs) {
        return processorWithQuestionLoop(timeoutMs, 3, 3,
            HarnessConfig.StuckPatternConfig.defaults());
    }

    private HarnessTicketProcessor processorWithQuestionLoop(
        long timeoutMs,
        int doomLoopMax,
        int doomLoopContinues,
        HarnessConfig.StuckPatternConfig stuckPatterns
    ) {
        HarnessConfig questionConfig = new HarnessConfig(
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of("npm test"),
            List.of(".env*", ".github/workflows/**", "**/secrets/**"),
            null,
            "restart",
            new HarnessConfig.QuestionLoopConfig(
                true,
                Duration.ofMillis(timeoutMs),
                Duration.ofMillis(5),
                doomLoopMax,
                doomLoopContinues),
            stuckPatterns
        );
        return new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            questionConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> harness,
            planningDocFetcher,
            verificationRunner,
            new PublishingGuard(questionConfig.protectedPaths())
        );
    }

    private HarnessEvent questionEvent() throws Exception {
        return new HarnessEvent("question.asked",
            new ObjectMapper().readTree(
                "{\"id\":\"evt_1\",\"type\":\"question.asked\",\"properties\":{"
                    + "\"id\":\"que_1\",\"sessionID\":\"ses_test\",\"questions\":[{"
                    + "\"question\":\"Which helper?\",\"header\":\"Helper\","
                    + "\"options\":[{\"label\":\"Use the helper.\","
                    + "\"description\":\"Reuse the existing helper\"}]}]}}"),
            System.currentTimeMillis());
    }

    private HarnessEvent questionEventWithoutNestedId() throws Exception {
        return new HarnessEvent("question.asked",
            new ObjectMapper().readTree(
                "{\"id\":\"evt_1\",\"type\":\"question.asked\",\"properties\":{"
                    + "\"sessionID\":\"ses_test\",\"questions\":[{"
                    + "\"question\":\"Which helper?\"}]}}"),
            System.currentTimeMillis());
    }

    private HarnessEvent questionRepliedEvent() throws Exception {
        return new HarnessEvent("question.replied",
            new ObjectMapper().readTree(
                "{\"id\":\"evt_reply\",\"type\":\"question.replied\",\"properties\":{"
                    + "\"sessionID\":\"ses_test\",\"requestID\":\"que_1\","
                    + "\"answers\":[[\"Use the helper.\"]]}}"),
            System.currentTimeMillis());
    }

    private HarnessEvent toolEvent(ObjectMapper mapper, String callId) throws Exception {
        return toolEvent(mapper, callId, "npm test");
    }

    private HarnessEvent toolEvent(
        ObjectMapper mapper,
        String callId,
        String command
    ) throws Exception {
        return new HarnessEvent("message.part.updated",
            mapper.readTree(
                "{\"type\":\"message.part.updated\",\"properties\":{\"part\":{"
                    + "\"type\":\"tool\",\"tool\":\"bash\",\"callID\":\"" + callId + "\","
                    + "\"state\":{\"status\":\"running\",\"input\":{\"command\":\""
                    + command + "\"}}}}}"),
            System.currentTimeMillis());
    }

    private HarnessTicketProcessor processorWithResumeMode() {        HarnessConfig resumeConfig = new HarnessConfig(
            
            "opencode", Duration.ofSeconds(30),
            Duration.ofMinutes(45), List.of("npm test"),
            List.of(".env*", ".github/workflows/**", "**/secrets/**"), null, "resume");
        return new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            resumeConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> harness,
            planningDocFetcher,
            verificationRunner,
            new PublishingGuard(resumeConfig.protectedPaths())
        );
    }

    @Test
    void startupRecoverySkipsARunWithAFreshHeartbeatOrLease() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-live",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "prompting",
            "heartbeat_at", Instant.now().toString(),
            "lease_expires_at", Instant.now().plusSeconds(600).toString()
        )));

        assertEquals(0, processor.recoverActiveRuns());
        assertTrue(processor.isRecoveryDeferred());

        verify(apiService, never()).finishHarnessRun(
            anyString(), anyString(), any(), any(), any());
        verify(apiService, never()).releaseHarnessTicket(anyString());
        verify(apiService, never()).reconcileHarnessRun(anyString());
    }

    @Test
    void startupRecoverySkipsFreshHeartbeatWithAnExpiredLease() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-fresh-heartbeat",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "heartbeat_at", Instant.now().toString(),
            "lease_expires_at", Instant.now().minusSeconds(60).toString()
        )));

        assertEquals(0, processor.recoverActiveRuns());
        assertTrue(processor.isRecoveryDeferred());
        verify(apiService, never()).releaseHarnessTicket(anyString());
    }

    @Test
    void startupRecoverySkipsAnUnexpiredLeaseWithAStaleHeartbeat() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-fresh-lease",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "heartbeat_at", Instant.now().minusSeconds(3600).toString(),
            "lease_expires_at", Instant.now().plusSeconds(60).toString()
        )));

        assertEquals(0, processor.recoverActiveRuns());
        assertTrue(processor.isRecoveryDeferred());
        verify(apiService, never()).releaseHarnessTicket(anyString());
    }

    @Test
    void startupRecoveryProceedsAfterTheHeartbeatAndLeaseAreStale() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-stale",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "prompting",
            "heartbeat_at", Instant.now().minusSeconds(3600).toString(),
            "lease_expires_at", Instant.now().minusSeconds(3600).toString()
        )));
        when(apiService.finishHarnessRun(
            eq("run-stale"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("failed");
        when(apiService.releaseHarnessTicket("run-stale")).thenReturn(true);

        assertEquals(1, processor.recoverActiveRuns());
        assertFalse(processor.isRecoveryDeferred());

        verify(apiService).finishHarnessRun(
            eq("run-stale"), eq("failed"), anyString(), isNull(), isNull());
        verify(apiService).releaseHarnessTicket("run-stale");
    }

    @Test
    void startupRecoveryExpiresAWaitingQuestionEvenWithAFreshHeartbeat() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-waiting",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "prompting",
            "waiting_since", Instant.now().toString(),
            "heartbeat_at", Instant.now().toString(),
            "lease_expires_at", Instant.now().plusSeconds(600).toString()
        )));
        when(apiService.finishHarnessRun(
            "run-waiting", "failed", "question_timeout", null, null))
            .thenReturn("failed");
        when(apiService.releaseHarnessTicket("run-waiting")).thenReturn(true);

        assertEquals(1, processor.recoverActiveRuns());

        verify(apiService).finishHarnessRun(
            "run-waiting", "failed", "question_timeout", null, null);
        verify(apiService).releaseHarnessTicket("run-waiting");
        verify(apiService).reconcileHarnessRun("run-waiting");
    }

    @Test
    void startupRecoveryFailsInterruptedRunsAndReleasesThroughTheGuard() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "prompting",
            "last_checkpoint_payload", Map.of()
        )));
        when(apiService.finishHarnessRun(
            eq("run-old"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("failed");
        when(apiService.releaseHarnessTicket("run-old")).thenReturn(true);

        assertEquals(1, processor.recoverActiveRuns());

        verify(apiService).finishHarnessRun(
            eq("run-old"), eq("failed"), anyString(), isNull(), isNull());
        verify(apiService).releaseHarnessTicket("run-old");
        verify(apiService).reconcileHarnessRun("run-old");
        verify(apiService, never()).finishHarnessRun(
            eq("run-old"), eq("succeeded"), any(), any(), any());
    }

    @Test
    void startupRecoveryAdoptsAPublishedRunAndKeepsTheTicketInReview() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "done",
            "ticket_status", "in_progress",
            "head_sha", "abc1234",
            "pr_url", "https://github.com/owner/repo/pull/7"
        )));
        when(apiService.finishHarnessRun(
            "run-old", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7"))
            .thenReturn("succeeded");

        assertEquals(1, processor.recoverActiveRuns());

        verify(apiService).updateTicketPrUrl(
            1L, "https://github.com/owner/repo/pull/7");
        verify(apiService).updateTicketStatus(1L, "review");
        verify(apiService).reconcileHarnessRun("run-old");
        verify(apiService, never()).releaseHarnessTicket("run-old");
        verify(apiService, never()).releaseTicket(1L);
        verify(apiService, never()).finishHarnessRun(
            eq("run-old"), eq("failed"), any(), any(), any());
    }

    @Test
    void startupRecoveryKeepsANewerTicketPrInsteadOfOverwritingIt() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "done",
            "ticket_status", "review",
            "ticket_pr_url", "https://github.com/owner/repo/pull/new",
            "pr_url", "https://github.com/owner/repo/pull/old"
        )));
        when(apiService.finishHarnessRun(
            "run-old", "succeeded", null, null,
            "https://github.com/owner/repo/pull/old"))
            .thenReturn("succeeded");

        assertEquals(1, processor.recoverActiveRuns());

        verify(apiService, never()).updateTicketPrUrl(any(), anyString());
        verify(apiService, never()).updateTicketStatus(any(), anyString());
        verify(apiService, never()).releaseHarnessTicket("run-old");
    }

    @Test
    void startupRecoveryLeavesABacklogStatusForBackendReconciliation() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "done",
            "ticket_status", "backlog",
            "pr_url", "https://github.com/owner/repo/pull/9"
        )));
        when(apiService.finishHarnessRun(
            "run-old", "succeeded", null, null,
            "https://github.com/owner/repo/pull/9"))
            .thenReturn("succeeded");

        assertEquals(1, processor.recoverActiveRuns());

        verify(apiService).updateTicketPrUrl(
            1L, "https://github.com/owner/repo/pull/9");
        // backlog -> review is not a valid API transition; the synchronous
        // reconcile call lets the backend own it.
        verify(apiService, never()).updateTicketStatus(any(), anyString());
        verify(apiService).reconcileHarnessRun("run-old");
        verify(apiService, never()).releaseHarnessTicket("run-old");
    }

    @Test
    void resumeModeFindsTheExistingPrForAPublishingRun() throws Exception {
        HarnessTicketProcessor resumeProcessor = processorWithResumeMode();
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "publishing",
            "ticket_status", "in_progress",
            "head_sha", "abc1234",
            "last_checkpoint_payload", Map.of()
        )));
        when(gitHubService.findPullRequestUrl("vibecode/ticket-1-add-filtering"))
            .thenReturn("https://github.com/owner/repo/pull/7");
        when(apiService.finishHarnessRun(
            "run-old", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7"))
            .thenReturn("succeeded");

        assertEquals(1, resumeProcessor.recoverActiveRuns());

        verify(gitHubService).findPullRequestUrl("vibecode/ticket-1-add-filtering");
        verify(apiService).finishHarnessRun(
            "run-old", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7");
        verify(apiService, never()).releaseHarnessTicket("run-old");
    }

    @Test
    void resumeModeAdoptsAHeadOnlyPublishingRunWithoutAGitHubLookup() throws Exception {
        HarnessTicketProcessor resumeProcessor = processorWithResumeMode();
        resumeProcessor.setGitService(GitService.branchOnly(
            "local", "ssh://git@git.example.com/group/repo.git", "repo"));
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "publishing",
            "ticket_status", "in_progress",
            "head_sha", "abc1234",
            "last_checkpoint_payload", Map.of()
        )));
        when(apiService.finishHarnessRun(
            "run-old", "succeeded", null, "abc1234", null))
            .thenReturn("succeeded");

        assertEquals(1, resumeProcessor.recoverActiveRuns());

        verify(gitHubService, never()).findPullRequestUrl(anyString());
        verify(apiService).recordHarnessPublish("run-old", "abc1234", null);
        verify(apiService).finishHarnessRun(
            "run-old", "succeeded", null, "abc1234", null);
        verify(apiService).reconcileHarnessRun("run-old");
        verify(apiService, never()).releaseHarnessTicket("run-old");
    }

    @Test
    void startupRecoveryNeverRegressesADoneTicket() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "done",
            "ticket_status", "done",
            "pr_url", "https://github.com/owner/repo/pull/7"
        )));
        when(apiService.finishHarnessRun(
            "run-old", "succeeded", null, null,
            "https://github.com/owner/repo/pull/7"))
            .thenReturn("succeeded");

        assertEquals(1, processor.recoverActiveRuns());

        verify(apiService, never()).updateTicketStatus(any(), anyString());
        verify(apiService, never()).updateTicketPrUrl(any(), anyString());
        verify(apiService, never()).releaseHarnessTicket("run-old");
    }

    @Test
    void startupRecoveryDoesNotAdoptAStaleTicketPrWithoutRunEvidence() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "prompting",
            "ticket_status", "review",
            "ticket_pr_url", "https://github.com/owner/repo/pull/4"
        )));
        when(apiService.finishHarnessRun(
            eq("run-old"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("failed");
        when(apiService.releaseHarnessTicket("run-old")).thenReturn(false);

        assertEquals(1, processor.recoverActiveRuns());

        verify(apiService, never()).updateTicketPrUrl(any(), anyString());
        verify(apiService, never()).updateTicketStatus(any(), anyString());
        verify(apiService, never()).finishHarnessRun(
            eq("run-old"), eq("succeeded"), any(), any(), any());
    }

    @Test
    void startupRecoveryDoesNotReleaseWhenAFinishReturnsTheWrongTerminalStatus() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "prompting",
            "ticket_status", "in_progress"
        )));
        when(apiService.finishHarnessRun(
            eq("run-old"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("succeeded");

        assertEquals(0, processor.recoverActiveRuns());

        verify(apiService, never()).releaseHarnessTicket("run-old");
        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void startupRecoveryReportsListFailureSoTheAppCanRetry() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L))
            .thenThrow(new IOException("backend down"));

        assertEquals(-1, processor.recoverActiveRuns());
    }

    @Test
    void startupRecoveryLeavesTheRunWhenFinishCannotBeConfirmed() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveHarnessRuns(7L)).thenReturn(List.of(Map.of(
            "id", "run-old",
            "ticket_id", "1",
            "branch", "vibecode/ticket-1-add-filtering",
            "step", "prompting"
        )));
        when(apiService.finishHarnessRun(
            eq("run-old"), eq("failed"), anyString(), isNull(), isNull()))
            .thenThrow(new IOException("backend down"))
            .thenThrow(new IOException("backend down"))
            .thenThrow(new IOException("backend down"));

        assertEquals(0, processor.recoverActiveRuns());

        verify(apiService, never()).releaseHarnessTicket("run-old");
        verify(apiService, never()).releaseTicket(1L);
    }

    private Ticket ticket() {
        Ticket ticket = new Ticket();
        ticket.setId(1L);
        ticket.setTitle("Add filtering");
        ticket.setDescription("Filter tickets by status.");
        return ticket;
    }

    private void withoutDurableRun() throws IOException {
        doThrow(new IOException("persistence unavailable"))
            .when(apiService).startHarnessRun(
                any(), anyString(), any(), any(), any(), anyInt());
    }


    @Test
    void profilePointingAtAnotherRepositoryIsRejectedBeforeRunStart() throws Exception {
        RepoProfileSnapshot snapshot = new ObjectMapper().readValue("""
            {
              "id": "11111111-1111-4111-8111-111111111111",
              "version": 7,
              "status": "active",
              "profile": {
                "schema_version": 1,
                "repo_url": "https://github.com/other/repo",
                "verify": ["npm test"]
              }
            }
            """, RepoProfileSnapshot.class);
        snapshot.validate();

        processorWithProfile(() -> snapshot).processTicket(ticket());

        verify(apiService, never()).startHarnessRun(
            any(), anyString(), any(), any(), any(), anyInt());
        verify(workspace, never()).cloneRepo(anyString(), anyString(), any(), any());
        verify(apiService).releaseTicket(1L);
    }

    @Test
    void profileDrivesBaseBranchCommandsEnvironmentAndRunEvidence() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = profileSnapshot();
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(verificationRunner.run(any(Path.class), anyList(), any(Duration.class), anyMap()))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });

        processorWithProfile(() -> snapshot).processTicket(ticket());

        verify(workspace).cloneRepo(
            eq("https://github.com/owner/repo.git"), eq(branch), eq("develop"), any(Duration.class));
        ArgumentCaptor<List<String>> commands = ArgumentCaptor.forClass(List.class);
        ArgumentCaptor<Map<String, String>> environment = ArgumentCaptor.forClass(Map.class);
        verify(verificationRunner, times(2)).run(
            any(Path.class), commands.capture(), any(Duration.class), environment.capture());
        assertEquals(List.of("profile-setup"), commands.getAllValues().get(0));
        assertEquals(List.of("profile-verify"), commands.getAllValues().get(1));
        assertEquals("on", environment.getAllValues().get(0).get("PROFILE_FLAG"));
        verify(gitHubService).createPullRequest(
            anyString(), anyString(), anyString(), eq("develop"));
        verify(apiService).startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7);
    }


    @Test
    void profileRunsTestDataHooksAndPassesTheFlakyPolicyToVerification() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = new ObjectMapper().readValue("""
            {
              "id": "11111111-1111-4111-8111-111111111111",
              "version": 7,
              "status": "active",
              "profile": {
                "schema_version": 1,
                "repo_url": "https://github.com/owner/repo",
                "base_branch": "develop",
                "setup": ["profile-setup"],
                "verify": ["profile-verify"],
                "env": {"PROFILE_FLAG": "on"},
                "test_data": {
                  "setup": ["seed-data"],
                  "cleanup": ["clean-data"]
                },
                "flaky_tests": ["known-flake.test.js"],
                "flaky_retries": 1
              }
            }
            """, RepoProfileSnapshot.class);
        snapshot.validate();
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(workspace.worktreeTreeId()).thenReturn("clean");
        when(verificationRunner.run(any(Path.class), anyList(), any(Duration.class), anyMap()))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });
        when(verificationRunner.run(
            any(Path.class), anyList(), any(Duration.class), anyMap(),
            any(VerificationRunner.FlakyPolicy.class)))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });

        processorWithProfile(() -> snapshot).processTicket(ticket());

        ArgumentCaptor<List<String>> commands = ArgumentCaptor.forClass(List.class);
        verify(verificationRunner, times(3)).run(
            any(Path.class), commands.capture(), any(Duration.class), anyMap());
        assertEquals(List.of("profile-setup"), commands.getAllValues().get(0));
        assertEquals(List.of("seed-data"), commands.getAllValues().get(1));
        assertEquals(List.of("clean-data"), commands.getAllValues().get(2));

        ArgumentCaptor<VerificationRunner.FlakyPolicy> policy =
            ArgumentCaptor.forClass(VerificationRunner.FlakyPolicy.class);
        verify(verificationRunner).run(
            any(Path.class), anyList(), any(Duration.class), anyMap(), policy.capture());
        assertEquals(List.of("known-flake.test.js"), policy.getValue().tests());
        assertEquals(1, policy.getValue().maxRetries());

        ArgumentCaptor<Map<String, Object>> events = ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(events.capture());
        Map<String, Object> verification = events.getAllValues().stream()
            .filter(event -> "verification.result".equals(event.get("type")))
            .findFirst()
            .orElseThrow();
        Map<?, ?> payload = (Map<?, ?>) verification.get("payload");
        assertEquals(1, payload.get("attempts"));
        assertEquals(false, payload.get("flaky"));
        verify(gitHubService).createPullRequest(
            anyString(), anyString(), anyString(), eq("develop"));
    }

    private RepoProfileSnapshot testDataProfile(String setup, String cleanup) throws Exception {
        RepoProfileSnapshot snapshot = new ObjectMapper().readValue("""
            {
              "id": "11111111-1111-4111-8111-111111111111",
              "version": 7,
              "status": "active",
              "profile": {
                "schema_version": 1,
                "repo_url": "https://github.com/owner/repo",
                "base_branch": "develop",
                "setup": ["profile-setup"],
                "verify": ["profile-verify"],
                "env": {"PROFILE_FLAG": "on"},
                "test_data": { "setup": %s, "cleanup": %s }
              }
            }
            """.formatted(setup, cleanup), RepoProfileSnapshot.class);
        snapshot.validate();
        return snapshot;
    }

    private void stubRunStart(String branch, RepoProfileSnapshot snapshot) throws Exception {
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
    }

    @Test
    void cleanupOnlyFailureStopsPublishing() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = testDataProfile("[]", "[\"clean-data\"]");
        stubRunStart(branch, snapshot);
        when(workspace.worktreeTreeId()).thenReturn("clean");
        when(verificationRunner.run(any(Path.class), anyList(), any(Duration.class), anyMap()))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                if (commands.equals(List.of("clean-data"))) {
                    return List.of(new VerificationResult("clean-data", 1, "cleanup failed", false));
                }
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });

        processorWithProfile(() -> snapshot).processTicket(ticket());

        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        ArgumentCaptor<String> error = ArgumentCaptor.forClass(String.class);
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), error.capture(), isNull(), isNull());
        assertTrue(error.getValue().contains("cleanup"), error.getValue());
    }

    @Test
    void testDataSetupFailureSkipsVerificationAndStillCleansUp() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = testDataProfile("[\"seed-data\"]", "[\"clean-data\"]");
        stubRunStart(branch, snapshot);
        when(workspace.worktreeTreeId()).thenReturn("clean");
        when(verificationRunner.run(any(Path.class), anyList(), any(Duration.class), anyMap()))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                if (commands.equals(List.of("seed-data"))) {
                    return List.of(new VerificationResult("seed-data", 1, "seed failed", false));
                }
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });

        processorWithProfile(() -> snapshot).processTicket(ticket());

        ArgumentCaptor<List<String>> commands = ArgumentCaptor.forClass(List.class);
        verify(verificationRunner, org.mockito.Mockito.atLeastOnce()).run(
            any(Path.class), commands.capture(), any(Duration.class), anyMap());
        assertTrue(commands.getAllValues().contains(List.of("clean-data")),
            "cleanup must run after a setup failure");
        assertFalse(commands.getAllValues().contains(List.of("profile-verify")),
            "verification must be skipped after a setup failure");
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull());
    }

    @Test
    void cleanupThatChangesTheWorktreeTreeStopsPublishing() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = testDataProfile("[]", "[\"clean-data\"]");
        stubRunStart(branch, snapshot);
        when(workspace.worktreeTreeId()).thenReturn("clean", "dirty");
        when(verificationRunner.run(any(Path.class), anyList(), any(Duration.class), anyMap()))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });

        processorWithProfile(() -> snapshot).processTicket(ticket());

        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        ArgumentCaptor<String> error = ArgumentCaptor.forClass(String.class);
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), error.capture(), isNull(), isNull());
        assertTrue(error.getValue().contains("tree"), error.getValue());
    }

    @Test
    void profileMaxRoundMinutesCapsTheVerificationBudget() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = new ObjectMapper().readValue("""
            {
              "id": "11111111-1111-4111-8111-111111111111",
              "version": 7,
              "status": "active",
              "profile": {
                "schema_version": 1,
                "repo_url": "https://github.com/owner/repo",
                "verify": ["npm test"],
                "max_round_minutes": 1
              }
            }
            """, RepoProfileSnapshot.class);
        snapshot.validate();
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);

        AtomicReference<HarnessConfig> seen = new AtomicReference<>();
        processorWithProfileAndFactory(
            () -> snapshot,
            (temp, bridge, effectiveConfig) -> {
                seen.set(effectiveConfig);
                return harness;
            }
        ).processTicket(ticket());

        assertEquals(Duration.ofMinutes(1), seen.get().maxDuration());
        ArgumentCaptor<Duration> timeout = ArgumentCaptor.forClass(Duration.class);
        verify(verificationRunner).run(any(Path.class), anyList(), timeout.capture());
        assertTrue(timeout.getValue().toMillis() <= 60_000,
            "verification budget exceeded the profile max_round_minutes: " + timeout.getValue());
    }

    @Test
    void profileMtlsMaterialIsFetchedAndAttachedToTheSandbox() throws Exception {
        Path repoDir = java.nio.file.Files.createDirectories(tempDir.resolve("mtls-run"));
        java.nio.file.Files.createDirectories(repoDir.resolve(".git"));
        when(workspace.getRepoDir()).thenReturn(repoDir);
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = new ObjectMapper().readValue("""
            {
              "id": "11111111-1111-4111-8111-111111111111",
              "version": 7,
              "status": "active",
              "profile": {
                "schema_version": 1,
                "repo_url": "https://github.com/owner/repo",
                "verify": ["npm test"],
                "egress": {
                  "tls_mode": "terminate",
                  "mtls": {
                    "credential_id": 5,
                    "hosts": ["registry.example.com"]
                  }
                }
              }
            }
            """, RepoProfileSnapshot.class);
        snapshot.validate();
        EgressMtlsMaterial material = new EgressMtlsMaterial(
            List.of("registry.example.com"),
            java.nio.file.Files.readString(
                Path.of("src/test/resources/egress-client-cert.pem")),
            java.nio.file.Files.readString(
                Path.of("src/test/resources/egress-client-key.pem")));
        SandboxConfig docker = SandboxConfig.from(new HashMap<>(Map.of(
            "SANDBOX_MODE", "docker",
            "SANDBOX_IMAGE", "test:img",
            "SANDBOX_NETWORK", "allowlist",
            "SANDBOX_ALLOWED_HOSTS", "registry.example.com",
            "SANDBOX_EGRESS_TLS_MODE", "terminate"
        ))::get);
        SandboxRunner runner = mock(SandboxRunner.class);
        SandboxHandle handle = new SandboxHandle("sbx", repoDir, false, Instant.now());
        when(runner.create(any(SandboxSpec.class))).thenReturn(handle);
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getRepoProfileMtls("1", snapshot.id(), 7, 5)).thenReturn(material);
        when(verificationRunner.run(eq(runner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm test", 0, "ok", false)));

        processorWithSandbox(() -> snapshot, docker, runner).processTicket(ticket());

        ArgumentCaptor<SandboxSpec> spec = ArgumentCaptor.forClass(SandboxSpec.class);
        verify(runner).create(spec.capture());
        assertEquals(List.of("registry.example.com"), spec.getValue().egressMtls().hosts());
        assertFalse(spec.getValue().toString().contains("PRIVATE KEY"));
        verify(apiService).getRepoProfileMtls("1", snapshot.id(), 7, 5);
        verify(runner).destroy(handle);
    }

    @Test
    void blankProfileBaseUsesTheBackendResolvedBranch() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = profileSnapshot("");
        when(apiService.getBaseBranch("1")).thenReturn("release");
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(verificationRunner.run(any(Path.class), anyList(), any(Duration.class), anyMap()))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });

        processorWithProfile(() -> snapshot).processTicket(ticket());

        verify(workspace).cloneRepo(
            eq("https://github.com/owner/repo.git"), eq(branch), eq("release"),
            any(Duration.class));
        verify(gitHubService).createPullRequest(
            anyString(), anyString(), anyString(), eq("release"));
        verify(apiService).getBaseBranch("1");
    }

    @Test
    void blankProfileBaseFallsBackToMainWhenTheBackendFails() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        RepoProfileSnapshot snapshot = profileSnapshot("");
        when(apiService.getBaseBranch("1")).thenThrow(new IOException("backend down"));
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1, snapshot.id(), 7))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(verificationRunner.run(any(Path.class), anyList(), any(Duration.class), anyMap()))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(1);
                return commands.stream()
                    .map(command -> new VerificationResult(command, 0, "ok", false))
                    .toList();
            });

        processorWithProfile(() -> snapshot).processTicket(ticket());

        verify(workspace).cloneRepo(
            eq("https://github.com/owner/repo.git"), eq(branch), isNull(),
            any(Duration.class));
        verify(gitHubService).createPullRequest(
            anyString(), anyString(), anyString(), eq("main"));
    }

    @Test
    void profileFetchFailureFallsBackToAutodetection() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);

        processorWithProfile(() -> {
            throw new IOException("backend down");
        }).processTicket(ticket());

        verify(workspace).cloneRepo(
            eq("https://github.com/owner/repo.git"), eq(branch), isNull(), any(Duration.class));
        verify(verificationRunner).resolveCommands(any());
        verify(gitHubService).createPullRequest(
            anyString(), anyString(), anyString(), eq("main"));
    }

    @Test
    void noProfileUsesTheBackendResolvedBaseBranch() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.getBaseBranch("1")).thenReturn("develop");
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);

        processorWithProfile(() -> null).processTicket(ticket());

        verify(workspace).cloneRepo(
            eq("https://github.com/owner/repo.git"), eq(branch), eq("develop"),
            any(Duration.class));
        verify(gitHubService).createPullRequest(
            anyString(), anyString(), anyString(), eq("develop"));
        verify(apiService).getBaseBranch("1");
    }

    @Test
    void readinessFailurePostsIssuesAndStartsNoHarness() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        when(apiService.pickUpTicket(1L)).thenThrow(new ReadinessException(
            "Ticket is not ready",
            mapper.readTree("{\"issues\":[{\"code\":\"MISSING_TEMPLATE\"},"
                + "{\"code\":\"PLAN_NOT_APPROVED\"}]}")));

        processor.processTicket(ticket());

        assertEquals("readiness_blocked", processor.getLastOutcome());
        verify(apiService).postMessage(eq(1L), eq("status"),
            contains("MISSING_TEMPLATE"));
        verify(apiService).postMessage(eq(1L), eq("status"),
            contains("PLAN_NOT_APPROVED"));
        verify(apiService, never()).startHarnessRun(
            any(), anyString(), any(), any(), any(), anyInt());
    }

    @Test
    void failedPickupReportsPickupFailedOutcome() throws Exception {
        when(apiService.pickUpTicket(1L)).thenReturn(null);

        processor.processTicket(ticket());

        assertEquals("pickup_failed", processor.getLastOutcome());
        verify(apiService, never()).startHarnessRun(
            any(), anyString(), any(), any(), any(), anyInt());
    }

    @Test
    void pullRequestBodyIsRedactedBeforePublishing() throws Exception {
        Ticket ticket = ticket();
        ticket.setDescription("Do not leak ghp_abcdefghijklmnopqrstuvwxyz012345 "
            + "or password=super-secret");
        when(apiService.pickUpTicket(1L)).thenReturn(ticket);

        processor.processTicket(ticket);

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(gitHubService).createPullRequest(
            anyString(), body.capture(), anyString(), anyString());
        assertFalse(body.getValue().contains("ghp_abcdefghijklmnopqrstuvwxyz012345"),
            "Leaked GitHub-shaped token into the PR body");
        assertFalse(body.getValue().contains("super-secret"),
            "Leaked password into the PR body");
        assertTrue(body.getValue().contains("Add filtering"), body.getValue());
    }

    @Test
    void pullRequestTitleAndCommitMessageAreRedactedBeforePublishing() throws Exception {
        String token = "ghp_abcdefghijklmnopqrstuvwxyz012345";
        Ticket ticket = ticket();
        ticket.setTitle("Add filtering " + token);
        when(apiService.pickUpTicket(1L)).thenReturn(ticket);
        when(config.getGitHubBranchName(1L, "Add filtering [REDACTED]"))
            .thenReturn("vibecode/ticket-1-redacted");

        processor.processTicket(ticket);

        ArgumentCaptor<String> title = ArgumentCaptor.forClass(String.class);
        verify(gitHubService).createPullRequest(
            title.capture(), anyString(), anyString(), anyString());
        assertFalse(title.getValue().contains(token), "Leaked token into the PR title");
        assertTrue(title.getValue().contains("Add filtering"), title.getValue());

        ArgumentCaptor<String> commitMessage = ArgumentCaptor.forClass(String.class);
        verify(workspace).commitAndPushStaged(commitMessage.capture(), anyString());
        assertFalse(commitMessage.getValue().contains(token),
            "Leaked token into the commit message");
    }

    @Test
    void branchNameIsDerivedFromTheRedactedTitle() throws Exception {
        String token = "ghp_abcdefghijklmnopqrstuvwxyz012345";
        Ticket ticket = ticket();
        ticket.setTitle("Add filtering " + token);
        when(apiService.pickUpTicket(1L)).thenReturn(ticket);
        when(config.getGitHubBranchName(1L, "Add filtering [REDACTED]"))
            .thenReturn("vibecode/ticket-1-add-filtering-redacted");

        processor.processTicket(ticket);

        verify(config).getGitHubBranchName(1L, "Add filtering [REDACTED]");
        verify(apiService).startHarnessRun(
            1L, "vibecode/ticket-1-add-filtering-redacted",
            null, "opencode-go", "beam-free", 1);

        ArgumentCaptor<String> pushedBranch = ArgumentCaptor.forClass(String.class);
        verify(workspace).commitAndPushStaged(anyString(), pushedBranch.capture());
        assertFalse(pushedBranch.getValue().contains(token), pushedBranch.getValue());

        ArgumentCaptor<String> prBranch = ArgumentCaptor.forClass(String.class);
        verify(gitHubService).createPullRequest(
            anyString(), anyString(), prBranch.capture(), anyString());
        assertFalse(prBranch.getValue().contains(token), prBranch.getValue());
    }

    @Test
    void happyPathPromptsVerifiesPublishesAndSetsReview() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        processor.processTicket(ticket());

        assertEquals("succeeded", processor.getLastOutcome());
        verify(harness).start(tempDir);
        verify(harness).sendPrompt(eq("ses_test"), contains("Add filtering"));
        verify(verificationRunner).run(eq(tempDir), eq(List.of("npm test")), any());
        verify(workspace).stageFreshDiff();
        verify(workspace).setPublishOwner("7", 1);
        verify(workspace).commitAndPushStaged("feat: Add filtering", "vibecode/ticket-1-add-filtering");
        verify(workspace).discardStaged();
        verify(gitHubService).createPullRequest(
            eq("feat: Add filtering"), anyString(),
            eq("vibecode/ticket-1-add-filtering"), eq("main"));
        verify(apiService).updateTicketPrUrl(1L, "https://github.com/owner/repo/pull/7");
        verify(apiService).updateTicketStatus(1L, "review");
        verify(harness).close();
        verify(workspace).cleanup("1");
    }

    @Test
    void branchOnlyPublishSkipsTheReviewRequestAndMarksReview() throws Exception {
        processor.setGitService(GitService.branchOnly(
            "local", "ssh://git@git.example.com/group/repo.git", "repo"));

        processor.processTicket(ticket());

        verify(workspace).cloneRepo(
            eq("ssh://git@git.example.com/group/repo.git"),
            eq("vibecode/ticket-1-add-filtering"),
            isNull(),
            any(Duration.class));
        verify(workspace).commitAndPushStaged(
            "feat: Add filtering", "vibecode/ticket-1-add-filtering");
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        verify(apiService, never()).updateTicketPrUrl(anyLong(), anyString());
        verify(apiService).recordHarnessPublish("run-1", "abc1234", null);
        verify(apiService).finishHarnessRun(
            "run-1", "succeeded", null, "abc1234", null);
        verify(apiService).updateTicketStatus(1L, "review");
    }

    @Test
    void questionLoopResumesTheSameSessionAfterAHumanAnswer() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        HarnessEvent event = questionEvent();
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(event);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "Use the helper."));

        processorWithQuestionLoop(2000).processTicket(ticket());

        verify(apiService).createHarnessQuestion(
            eq("run-1"), eq("que_1"), eq("question"), eq("Which helper?"),
            any(), any());
        verify(harness).replyToQuestion(
            "ses_test", "que_1", "question", "Use the helper.");
        verify(harness, never()).findQuestionRequestId(anyString());
        verify(apiService, never()).expireHarnessQuestion(anyString(), anyLong());
        verify(apiService, atLeastOnce()).emitHarnessEvent(argThat(
            (Map<String, Object> emitted) -> "question.asked".equals(emitted.get("type"))));
        verify(apiService, atLeastOnce()).emitHarnessEvent(argThat(
            (Map<String, Object> emitted) -> "question.answered".equals(emitted.get("type"))));
    }

    @Test
    void questionLoopResolvesThePendingQuestionIdWhenTheEventOnlyHasTheEnvelopeId()
        throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        HarnessEvent event = questionEventWithoutNestedId();
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(event);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(harness.findQuestionRequestId("ses_test")).thenReturn("que_1");
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "Use the helper."));

        processorWithQuestionLoop(2000).processTicket(ticket());

        verify(harness).findQuestionRequestId("ses_test");
        verify(apiService).createHarnessQuestion(
            eq("run-1"), eq("que_1"), eq("question"), eq("Which helper?"),
            any(), any());
        verify(harness).replyToQuestion(
            "ses_test", "que_1", "question", "Use the helper.");
        verify(apiService, never()).createHarnessQuestion(
            eq("run-1"), eq("evt_1"), anyString(), anyString(), any(), any());
    }

    @Test
    void questionRepliedEventDoesNotCreateAPhantomQuestion() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        HarnessEvent asked = questionEvent();
        HarnessEvent replied = questionRepliedEvent();
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(asked);
            listener.get().accept(replied);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "Use the helper."));

        processorWithQuestionLoop(2000).processTicket(ticket());

        verify(apiService, times(1)).createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any());
        verify(apiService).createHarnessQuestion(
            eq("run-1"), eq("que_1"), eq("question"), eq("Which helper?"),
            any(), any());
        verify(apiService, never()).createHarnessQuestion(
            eq("run-1"), eq("evt_reply"), anyString(), anyString(), any(), any());
        verify(harness, times(1)).replyToQuestion(
            anyString(), anyString(), anyString(), anyString());
        verify(harness).replyToQuestion(
            "ses_test", "que_1", "question", "Use the helper.");
        verify(apiService, never()).finishHarnessRun(
            eq("run-1"), eq("failed"), eq("question_timeout"), any(), any());
    }

    @Test
    void questionTimeoutFailsTheRunWithoutPublishing() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        HarnessEvent event = questionEvent();
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(event);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "pending"));
        when(apiService.finishHarnessRun(
            "run-1", "failed", "question_timeout", null, null))
            .thenReturn("failed");

        processorWithQuestionLoop(25).processTicket(ticket());

        verify(apiService).expireHarnessQuestion("run-1", 7L);
        verify(apiService).finishHarnessRun(
            "run-1", "failed", "question_timeout", null, null);
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
    }

    @Test
    void doomLoopEscalatesRepeatedToolCallsToAHuman() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        ObjectMapper mapper = new ObjectMapper();
        HarnessEvent first = toolEvent(mapper, "call-1");
        HarnessEvent second = toolEvent(mapper, "call-2");
        HarnessEvent third = toolEvent(mapper, "call-3");
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(first);
            listener.get().accept(second);
            listener.get().accept(third);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "continue"));

        processorWithQuestionLoop(2000).processTicket(ticket());

        verify(apiService).createHarnessQuestion(
            eq("run-1"), anyString(), eq("doom_loop"), contains("repeated"),
            isNull(), any());
        ArgumentCaptor<Map<String, Object>> emitted =
            ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(emitted.capture());
        Map<String, Object> escalated = emitted.getAllValues().stream()
            .filter(event -> "doom_loop.escalated".equals(event.get("type")))
            .findFirst()
            .orElseThrow();
        Map<?, ?> payload = (Map<?, ?>) escalated.get("payload");
        assertEquals("bash", payload.get("tool"));
        assertEquals(3, payload.get("repeats"));
        assertFalse(escalated.toString().contains("npm test"),
            "tool arguments must not be emitted");
        verify(workspace).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void closesHarnessAndStagesBeforePublishing() throws Exception {
        processor.processTicket(ticket());

        org.mockito.InOrder order = org.mockito.Mockito.inOrder(harness, workspace);
        order.verify(harness).sendPrompt(eq("ses_test"), anyString());
        order.verify(harness).close();
        order.verify(workspace).stageFreshDiff();
        order.verify(workspace).commitAndPushStaged(
            "feat: Add filtering", "vibecode/ticket-1-add-filtering");
    }

    @Test
    void failsClosedWhenThePrivacyPolicyCannotBeResolved() throws Exception {
        withoutDurableRun();

        processor.processTicket(ticket());

        verify(workspace, never()).cloneRepo(anyString(), anyString(), any(), any());
        verify(harness, never()).start(any());
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Could not start a durable harness run")));
    }

    @Test
    void refusesToPublishWhenNoVerificationCommandsExist() throws Exception {
        when(verificationRunner.resolveCommands(any())).thenReturn(List.of());

        processor.processTicket(ticket());

        verify(harness, never()).start(any());
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(apiService).releaseHarnessTicket("run-1");
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("No verification commands")));
    }

    @Test
    void dependencyInstallFailureStopsBeforeVerification() throws Exception {
        when(verificationRunner.resolveInstallCommands(any())).thenReturn(List.of("npm ci"));
        when(verificationRunner.run(any(), eq(List.of("npm ci")), any()))
            .thenReturn(List.of(new VerificationResult("npm ci", 1, "install exploded", false)));

        processor.processTicket(ticket());

        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(apiService).releaseHarnessTicket("run-1");
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Dependency installation failed")
                && message.contains("install exploded")));
    }

    @Test
    void postPublishBookkeepingFailureDoesNotDiscardThePush() throws Exception {
        doThrow(new IOException("ticket API down"))
            .when(apiService).updateTicketPrUrl(1L, "https://github.com/owner/repo/pull/7");
        doThrow(new IOException("ticket API down"))
            .when(apiService).updateTicketStatus(1L, "review");

        processor.processTicket(ticket());

        verify(workspace).commitAndPushStaged(
            "feat: Add filtering", "vibecode/ticket-1-add-filtering");
        verify(apiService, never()).releaseTicket(1L);
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Harness completed")));
    }

    @Test
    void postPublishFailureWithoutADurableRunNeverReleasesTheTicket() throws Exception {
        doThrow(new IOException("github down"))
            .when(gitHubService).createPullRequest(
                anyString(), anyString(), anyString(), anyString());

        processor.processTicket(ticket());

        verify(workspace).commitAndPushStaged(
            "feat: Add filtering", "vibecode/ticket-1-add-filtering");
        verify(apiService, never()).releaseTicket(1L);
        verify(apiService, never()).releaseHarnessTicket(anyString());
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("already published")
                && message.contains("operator review")));
    }

    @Test
    void postPublishFailureWithADurableRunPersistsHeadShaAndNeverReleases() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        doThrow(new IOException("github down"))
            .when(gitHubService).createPullRequest(
                anyString(), anyString(), anyString(), anyString());

        processor.processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), eq("abc1234"), isNull());
        verify(apiService, never()).releaseHarnessTicket("run-1");
        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void redactsSecretsAndPiiBeforePromptingAndEmitsAPrivacyDecision() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        String token = "ghp_abcdefghijklmnopqrstuvwxyz012345";
        Ticket ticket = ticket();
        ticket.setTitle("Add filtering " + token);
        ticket.setDescription("Contact alice@example.com for details.");
        when(apiService.pickUpTicket(1L)).thenReturn(ticket);
        when(config.getGitHubBranchName(1L, "Add filtering [REDACTED]"))
            .thenReturn(branch);
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);

        processor.processTicket(ticket);

        ArgumentCaptor<String> prompt = ArgumentCaptor.forClass(String.class);
        verify(harness).sendPrompt(eq("ses_test"), prompt.capture());
        assertFalse(prompt.getValue().contains(token), prompt.getValue());
        assertFalse(prompt.getValue().contains("alice@example.com"), prompt.getValue());
        assertTrue(prompt.getValue().contains("[REDACTED]"), prompt.getValue());
        assertTrue(prompt.getValue().contains("[REDACTED_EMAIL]"), prompt.getValue());

        ArgumentCaptor<Map<String, Object>> events = ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(events.capture());
        Map<String, Object> decision = events.getAllValues().stream()
            .filter(event -> "privacy.decision".equals(event.get("type")))
            .findFirst()
            .orElseThrow();
        Map<?, ?> payload = (Map<?, ?>) decision.get("payload");
        assertEquals("secret", payload.get("level"));
        assertEquals(true, payload.get("sensitive"));
        assertEquals(true, payload.get("pii"));
        assertFalse(decision.toString().contains(token), decision.toString());
        assertFalse(decision.toString().contains("alice@example.com"), decision.toString());
    }

    @Test
    void durableRunErrorIsRedactedBeforeFinishing() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        String token = "ghp_abcdefghijklmnopqrstuvwxyz012345";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        doThrow(new IOException("github failed with " + token))
            .when(gitHubService).createPullRequest(
                anyString(), anyString(), anyString(), anyString());

        processor.processTicket(ticket());

        ArgumentCaptor<String> error = ArgumentCaptor.forClass(String.class);
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), error.capture(), eq("abc1234"), isNull());
        assertFalse(error.getValue().contains(token), error.getValue());
        assertTrue(error.getValue().contains("[REDACTED]"), error.getValue());
    }

    @Test
    void processingLogDoesNotContainTheRawTicketTitle() throws Exception {
        String token = "ghp_abcdefghijklmnopqrstuvwxyz012345";
        Ticket ticket = ticket();
        ticket.setTitle("Add filtering " + token);
        when(apiService.pickUpTicket(1L)).thenReturn(ticket);
        when(config.getGitHubBranchName(1L, "Add filtering [REDACTED]"))
            .thenReturn("vibecode/ticket-1-redacted");

        Logger logger = (Logger) LoggerFactory.getLogger(HarnessTicketProcessor.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            processor.processTicket(ticket);
        } finally {
            logger.detachAppender(appender);
        }

        assertTrue(appender.list.stream()
            .anyMatch(event -> event.getFormattedMessage().contains("[REDACTED]")));
        for (ILoggingEvent event : appender.list) {
            assertFalse(event.getFormattedMessage().contains(token),
                event.getFormattedMessage());
        }
    }

    @Test
    void postPublishFailureAfterASuccessfulPrSendsBothEvidenceFields() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        doThrow(new AssertionError("publish evidence store exploded"))
            .when(apiService).recordHarnessPublish(
                "run-1", null, "https://github.com/owner/repo/pull/7");

        processor.processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), eq("abc1234"),
            eq("https://github.com/owner/repo/pull/7"));
        verify(apiService, never()).releaseHarnessTicket("run-1");
        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void retryDelayPinsAtTheMaximumAfterConfiguredAttempts() {
        assertEquals(1_000, HarnessTicketProcessor.retryDelayMillis(1, 3, 1_000, 10_000));
        assertEquals(2_000, HarnessTicketProcessor.retryDelayMillis(2, 3, 1_000, 10_000));
        assertEquals(10_000, HarnessTicketProcessor.retryDelayMillis(3, 3, 1_000, 10_000));
        assertEquals(10_000, HarnessTicketProcessor.retryDelayMillis(4, 3, 1_000, 10_000));
    }

    @Test
    void retryExhaustionIsTerminalAndLeavesTheTicketForRecovery() throws Exception {
        when(apiService.startHarnessRun(
            eq(1L), eq("vibecode/ticket-1-add-filtering"), isNull(),
            eq("opencode-go"), eq("beam-free"), anyInt()))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.releaseHarnessTicket("run-1")).thenReturn(true);
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 1, "failed", false)));

        Field maxField = HarnessTicketProcessor.class.getDeclaredField("maxAttempts");
        maxField.setAccessible(true);
        int maxAttempts = (int) maxField.get(processor);

        for (int i = 0; i < maxAttempts; i++) {
            if (i > 0) {
                clearBackoff(1L);
            }
            processor.processTicket(ticket());
        }

        verify(apiService, times(maxAttempts)).pickUpTicket(1L);
        verify(apiService, times(maxAttempts - 1)).releaseHarnessTicket("run-1");
        verify(apiService, never()).releaseTicket(1L);
        verify(apiService, times(1)).finishHarnessRun(
            eq("run-1"), eq("dead_letter"), anyString(), isNull(), isNull());

        ArgumentCaptor<String> messages = ArgumentCaptor.forClass(String.class);
        verify(apiService, atLeastOnce()).postMessage(eq(1L), eq("update"), messages.capture());
        assertTrue(messages.getAllValues().stream()
            .anyMatch(message -> message.contains("marked dead_letter")));

        // A terminal ticket that reappears in the backlog is skipped instead of
        // consuming another cycle.
        processor.processTicket(ticket());
        verify(apiService, times(maxAttempts)).pickUpTicket(1L);
    }

    @Test
    void anOperatorDeadLetterIsNeverUndoneByTheAgentFailurePath() throws Exception {
        when(apiService.startHarnessRun(
            eq(1L), eq("vibecode/ticket-1-add-filtering"), isNull(),
            eq("opencode-go"), eq("beam-free"), anyInt()))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("dead_letter");
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 1, "failed", false)));

        processor.processTicket(ticket());

        verify(apiService, never()).releaseHarnessTicket("run-1");
        verify(apiService, never()).releaseTicket(1L);
        ArgumentCaptor<String> messages = ArgumentCaptor.forClass(String.class);
        verify(apiService, atLeastOnce()).postMessage(eq(1L), eq("update"), messages.capture());
        assertTrue(messages.getAllValues().stream()
            .anyMatch(message -> message.contains("already dead_letter")));
    }

    @Test
    void aDifferentActualTerminalStatusIsNotReleased() throws Exception {
        when(apiService.startHarnessRun(
            eq(1L), eq("vibecode/ticket-1-add-filtering"), isNull(),
            eq("opencode-go"), eq("beam-free"), anyInt()))
            .thenReturn(Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull()))
            .thenThrow(new IOException("finish down"))
            .thenThrow(new IOException("finish down"))
            .thenThrow(new IOException("finish down"))
            .thenReturn("succeeded");
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 1, "failed", false)));

        processor.processTicket(ticket());

        verify(apiService, never()).releaseHarnessTicket("run-1");
        verify(apiService, never()).releaseTicket(1L);
        ArgumentCaptor<String> messages = ArgumentCaptor.forClass(String.class);
        verify(apiService, atLeastOnce()).postMessage(eq(1L), eq("update"), messages.capture());
        assertTrue(messages.getAllValues().stream()
            .anyMatch(message -> message.contains("already succeeded")));
    }

    private void clearBackoff(long ticketId) throws Exception {
        Field failuresField = HarnessTicketProcessor.class.getDeclaredField("failures");
        failuresField.setAccessible(true);
        Map<?, ?> failures = (Map<?, ?>) failuresField.get(processor);
        Object state = failures.get(ticketId);
        assertNotNull(state, "failure state must exist before the next attempt");
        Field nextAttemptAt = state.getClass().getDeclaredField("nextAttemptAt");
        nextAttemptAt.setAccessible(true);
        nextAttemptAt.setLong(state, 0L);
    }

    @Test
    void failedTicketIsBackedOffInsteadOfRetriedOnTheNextPoll() throws Exception {
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 1, "failed", false)));

        processor.processTicket(ticket());
        processor.processTicket(ticket());

        verify(apiService, org.mockito.Mockito.times(1)).pickUpTicket(1L);
    }

    @Test
    void verificationFailurePostsOutputReleasesAndNeverPushes() throws Exception {
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult(
                "npm test", 1, "AssertionError: expected 2 but was 1", false)));

        processor.processTicket(ticket());

        verify(workspace, never()).commitAndPush(anyString(), anyString());
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        verify(apiService).releaseHarnessTicket("run-1");
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Verification failed")
                && message.contains("AssertionError")));
    }

    @Test
    void verificationFailureOutputIsRedactedBeforePosting() throws Exception {
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult(
                "npm test", 1,
                "leak secret-key and ghp_token and test-key and "
                    + "ghp_abcdefghijklmnopqrstuvwxyz012345 and "
                    + "sk-abcdefghijklmnopqrstuvwxyz012345 and "
                    + "password=super-secret",
                false)));

        processor.processTicket(ticket());

        for (String message : postedMessages()) {
            assertFalse(message.contains("secret-key"), "Leaked provider key in: " + message);
            assertFalse(message.contains("ghp_token"), "Leaked GitHub token in: " + message);
            assertFalse(message.contains("test-key"), "Leaked agent API key in: " + message);
            assertFalse(message.contains("ghp_abcdefghijklmnopqrstuvwxyz012345"),
                "Leaked GitHub-shaped token in: " + message);
            assertFalse(message.contains("sk-abcdefghijklmnopqrstuvwxyz012345"),
                "Leaked OpenAI-shaped key in: " + message);
            assertFalse(message.contains("super-secret"), "Leaked password in: " + message);
        }
    }

    @Test
    void protectedPathBlocksPublishingAndReleases() throws Exception {
        when(workspace.stageFreshDiff()).thenReturn(new DiffSummary(
            List.of(new DiffSummary.ChangedFile(".env", "modified")), 1, 0));

        processor.processTicket(ticket());

        verify(workspace, never()).commitAndPush(anyString(), anyString());
        verify(apiService).releaseHarnessTicket("run-1");
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Publishing blocked") && message.contains(".env")));
    }

    @Test
    void credentialInStagedDiffBlocksPublishingAndReleases() throws Exception {
        when(workspace.guardedChangedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob(
                "README.md", "token: secret-key\n".getBytes(StandardCharsets.UTF_8),
                new byte[0], true)));

        processor.processTicket(ticket());

        verify(workspace, never()).commitAndPush(anyString(), anyString());
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(apiService).releaseHarnessTicket("run-1");
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Publishing blocked")
                && message.contains("configured credential")));
    }

    @Test
    void harnessStartupFailureReleasesAndCleansUp() throws Exception {
        doThrow(new IOException("server exploded")).when(harness).start(any());

        processor.processTicket(ticket());

        verify(workspace, never()).commitAndPush(anyString(), anyString());
        verify(apiService).releaseHarnessTicket("run-1");
        verify(harness).close();
        verify(workspace).cleanup("1");
    }

    @Test
    void providerKeyNeverAppearsInPostedMessages() throws Exception {
        doThrow(new IOException("server exploded with secret-key")).when(harness).start(any());

        processor.processTicket(ticket());

        for (String message : postedMessages()) {
            assertFalse(message.contains("secret-key"), "Leaked provider key in: " + message);
            assertFalse(message.contains("ghp_token"), "Leaked GitHub token in: " + message);
        }
    }

    @Test
    void persistsRunClaimsLeaseAndRecordsCheckpoints() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);

        processor.processTicket(ticket());

        verify(apiService).claimHarnessLease(1L, "run-1", 600);
        verify(apiService).checkpointHarnessRun(
            "run-1", "cloned", java.util.Map.of("workspacePath", tempDir.toString()));
        verify(apiService).checkpointHarnessRun(
            "run-1", "session_ready", java.util.Map.of("sessionId", "ses_test"));
        verify(apiService).checkpointHarnessRun("run-1", "prompting", java.util.Map.of());
        verify(apiService).checkpointHarnessRun("run-1", "verifying", java.util.Map.of());
        verify(apiService).checkpointHarnessRun("run-1", "publishing", java.util.Map.of());
        verify(apiService).checkpointHarnessRun(
            "run-1", "done",
            java.util.Map.of(
                "headSha", "abc1234",
                "prUrl", "https://github.com/owner/repo/pull/7"));
        verify(apiService).recordHarnessPublish("run-1", "abc1234", null);
        verify(apiService).recordHarnessPublish(
            "run-1", null, "https://github.com/owner/repo/pull/7");
        verify(apiService).finishHarnessRun(
            "run-1", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7");
    }

    @Test
    void leaseConflictSkipsCloningAndLeavesTheTicketForRecovery() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(false);

        processor.processTicket(ticket());

        verify(workspace, never()).cloneRepo(anyString(), anyString(), any(), any());
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("leased by another"), isNull(), isNull());
        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void verificationFailureFinishesThePersistedRun() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 1, "failed", false)));

        processor.processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("Verification failed"), isNull(), isNull());
        verify(apiService).releaseHarnessTicket("run-1");
        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void verificationFailureRedactsPiiFromMessagesAndRunError() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        String email = "alice@example.com";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult(
                "npm test", 1, "mail " + email + " failed", false)));

        processor.processTicket(ticket());

        List<String> messages = postedMessages();
        assertTrue(messages.stream().noneMatch(message -> message.contains(email)),
            messages.toString());
        assertTrue(messages.stream().anyMatch(message -> message.contains("[REDACTED_EMAIL]")),
            messages.toString());

        ArgumentCaptor<String> error = ArgumentCaptor.forClass(String.class);
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), error.capture(), isNull(), isNull());
        assertFalse(error.getValue().contains(email), error.getValue());
    }

    @Test
    void checkpointFailureDoesNotAbortTheRun() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        doThrow(new IOException("checkpoint API down"))
            .when(apiService).checkpointHarnessRun(anyString(), anyString(), any());

        processor.processTicket(ticket());

        verify(apiService).finishHarnessRun(
            "run-1", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7");
        verify(workspace).commitAndPushStaged(
            "feat: Add filtering", "vibecode/ticket-1-add-filtering");
    }

    @Test
    void leaseClaimErrorAfterRunCreationFailsClosed() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600))
            .thenThrow(new IOException("backend 500"));

        processor.processTicket(ticket());

        verify(workspace, never()).cloneRepo(anyString(), anyString(), any(), any());
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("lease claim failed"), isNull(), isNull());
        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void runGoneCheckpointBlocksPublishing() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        doThrow(new ApiService.RunGoneException("run was reaped"))
            .when(apiService).checkpointHarnessRun("run-1", "verifying", java.util.Map.of());

        processor.processTicket(ticket());

        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("lease lost"), isNull(), isNull());
        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void heartbeatKeepsRetryingOnTransientErrorsButStopsOnLeaseLoss() throws Exception {
        when(apiService.renewHarnessLease(1L, "run-1", 600))
            .thenThrow(new IOException("backend 500"))
            .thenReturn(false);

        assertTrue(processor.heartbeatOnce(1L, "run-1"));
        assertFalse(processor.heartbeatOnce(1L, "run-1"));

        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        doThrow(new ApiService.RunGoneException("reaped"))
            .when(apiService).heartbeatHarnessRun("run-1", null);
        assertFalse(processor.heartbeatOnce(1L, "run-1"));
    }

    @Test
    void successfulPublishRetriesFinishUntilTheRunIsTerminal() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.finishHarnessRun(
            "run-1", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7"))
            .thenThrow(new IOException("response lost"))
            .thenThrow(new IOException("response lost"))
            .thenReturn("succeeded");

        processor.processTicket(ticket());

        verify(workspace).commitAndPushStaged(
            "feat: Add filtering", "vibecode/ticket-1-add-filtering");
        verify(apiService, org.mockito.Mockito.times(3)).finishHarnessRun(
            "run-1", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7");
    }

    @Test
    void fatalStartErrorSkipsCloningAndLeavesTheTicketForRecovery() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenThrow(new ApiService.FatalRunException("CONFLICT: active run"));

        processor.processTicket(ticket());

        verify(workspace, never()).cloneRepo(anyString(), anyString(), any(), any());
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(apiService, never()).claimHarnessLease(any(), anyString(), org.mockito.ArgumentMatchers.anyInt());
        verify(apiService, never()).releaseTicket(1L);
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Could not start a durable harness run")
                && message.contains("CONFLICT: active run")
                && message.contains("no new run was started")));
    }

    @Test
    void leaseExpiryBeforePublishStopsThePush() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(false);

        processor.processTicket(ticket());

        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("lease lost"), isNull(), isNull());
    }

    @Test
    void finishFailureDoesNotReleaseTheTicket() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 1, "failed", false)));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull()))
            .thenThrow(new IOException("finish API down"));

        processor.processTicket(ticket());

        verify(apiService, never()).releaseTicket(1L);
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("leaving the ticket assigned for recovery")));
    }

    @Test
    void successFinishFailureNeverResetsAReviewedTicket() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.finishHarnessRun(
            "run-1", "succeeded", null, "abc1234",
            "https://github.com/owner/repo/pull/7"))
            .thenThrow(new IOException("finish API down"));

        processor.processTicket(ticket());

        verify(apiService).updateTicketStatus(1L, "review");
        verify(apiService, never()).releaseTicket(1L);
        verify(apiService, never()).finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), any(), any());
        ArgumentCaptor<String> errorCaptor = ArgumentCaptor.forClass(String.class);
        verify(apiService, atLeastOnce()).finishHarnessRun(
            eq("run-1"), eq("succeeded"), errorCaptor.capture(),
            eq("abc1234"), eq("https://github.com/owner/repo/pull/7"));
        for (String error : errorCaptor.getAllValues()) {
            assertNull(error, "succeeded finish must not carry an error message");
        }
    }

    @Test
    void leaseLossFinishRetryNeverReleasesTheTicket() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        doThrow(new ApiService.RunGoneException("run was reaped"))
            .when(apiService).checkpointHarnessRun("run-1", "verifying", java.util.Map.of());
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), contains("lease lost"), isNull(), isNull()))
            .thenThrow(new IOException("finish API down"))
            .thenThrow(new IOException("finish API down"))
            .thenThrow(new IOException("finish API down"))
            .thenReturn("failed");

        processor.processTicket(ticket());

        verify(apiService, never()).releaseTicket(1L);
    }

    @Test
    void normalFailureReleasesWithBackoffAfterFinallyFinishesTheRun() throws Exception {
        String branch = "vibecode/ticket-1-add-filtering";
        when(apiService.startHarnessRun(
            1L, branch, null, "opencode-go", "beam-free", 1))
            .thenReturn(java.util.Map.of("id", "run-1"));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(verificationRunner.run(any(), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 1, "failed", false)));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull()))
            .thenThrow(new IOException("finish API down"))
            .thenThrow(new IOException("finish API down"))
            .thenThrow(new IOException("finish API down"))
            .thenReturn("failed");

        processor.processTicket(ticket());

        verify(apiService).releaseHarnessTicket("run-1");
        verify(apiService, never()).releaseTicket(1L);
        assertTrue(postedMessages().stream().anyMatch(message ->
            message.contains("Verification failed") && message.contains("attempt 1/3")));
    }

    @Test
    void workspacePruneSkipsWhenProtectedPathsAreUnavailable() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveWorkspacePaths(7L))
            .thenThrow(new IOException("backend down"));

        assertEquals(0, processor.pruneStaleWorkspaces());
        verify(workspace, never()).pruneStaleWorkspaces(any(), anyCollection());
    }

    @Test
    void workspacePruneUsesProtectedPathsFromTheBackend() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.listActiveWorkspacePaths(7L))
            .thenReturn(List.of("/tmp/protected-workspace"));
        when(workspace.pruneStaleWorkspaces(any(), anyCollection())).thenReturn(2);
        when(workspace.pruneStaleTempDirectories(any())).thenReturn(1);

        assertEquals(3, processor.pruneStaleWorkspaces());
        verify(workspace).pruneStaleWorkspaces(
            any(), eq(List.of("/tmp/protected-workspace")));
    }

    @Test
    void dockerModeRunsVerificationInTheSandboxAndDestroysIt() throws Exception {
        SandboxHandle handle = new SandboxHandle("sandbox-1", tempDir, false, null);
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        when(sandboxRunner.create(any())).thenReturn(handle);
        when(verificationRunner.run(eq(sandboxRunner), eq(handle), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 0, "ok", false)));

        HarnessTicketProcessor dockerProcessor = dockerProcessor(sandboxRunner);
        dockerProcessor.processTicket(apiService.pickUpTicket(1L));

        verify(sandboxRunner).create(any());
        verify(verificationRunner).run(
            eq(sandboxRunner), eq(handle), eq(List.of("npm test")), any());
        verify(sandboxRunner).destroy(handle);
    }

    @Test
    void dockerSandboxCreateFailureIsFatalAndSkipsTheHarness() throws Exception {
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        when(sandboxRunner.create(any())).thenThrow(new IOException("docker down"));

        HarnessTicketProcessor dockerProcessor = dockerProcessor(sandboxRunner);
        dockerProcessor.processTicket(apiService.pickUpTicket(1L));

        verify(harness, never()).start(any());
        verify(verificationRunner, never()).run(any(), anyList(), any());
        assertTrue(postedMessages().stream()
            .anyMatch(message -> message.contains("Sandbox creation failed")));
    }

    @Test
    void dockerModeDestroysTheSandboxBeforeStaging() throws Exception {
        SandboxHandle handle = new SandboxHandle("sandbox-1", tempDir, false, null);
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        when(sandboxRunner.create(any())).thenReturn(handle);
        when(verificationRunner.run(eq(sandboxRunner), eq(handle), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 0, "ok", false)));

        dockerProcessor(sandboxRunner).processTicket(apiService.pickUpTicket(1L));

        InOrder inOrder = inOrder(sandboxRunner, workspace);
        inOrder.verify(sandboxRunner).destroy(handle);
        inOrder.verify(workspace).stageFreshDiff();
    }

    @Test
    void dockerSandboxDestroyFailureStopsPublishing() throws Exception {
        SandboxHandle handle = new SandboxHandle("sandbox-1", tempDir, false, null);
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        when(sandboxRunner.create(any())).thenReturn(handle);
        when(verificationRunner.run(eq(sandboxRunner), eq(handle), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 0, "ok", false)));
        doThrow(new IOException("rm failed")).when(sandboxRunner).destroy(handle);

        dockerProcessor(sandboxRunner).processTicket(apiService.pickUpTicket(1L));

        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        assertTrue(postedMessages().stream()
            .anyMatch(message -> message.contains(
                "Could not destroy the sandbox before publishing")));
    }

    @Test
    void compromisedSandboxWithNoVerificationCommandsStopsPublishing() throws Exception {
        SandboxHandle handle = new SandboxHandle("sandbox-1", tempDir, false, null);
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        when(sandboxRunner.create(any())).thenReturn(handle);
        // No verification commands: a compromised quiescence check must still
        // block publishing through the pre-publish destroy gate.
        when(verificationRunner.run(eq(sandboxRunner), eq(handle), anyList(), any()))
            .thenReturn(List.of());
        doThrow(new IOException(
            "compromised by an unverified quiescence check; refusing to publish"))
            .when(sandboxRunner).destroy(handle);

        dockerProcessor(sandboxRunner).processTicket(apiService.pickUpTicket(1L));

        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
        assertTrue(postedMessages().stream()
            .anyMatch(message -> message.contains(
                "Could not destroy the sandbox before publishing")));
    }

    @Test
    void dockerSandboxDestroyIsRetriedInTheFinally() throws Exception {
        SandboxHandle handle = new SandboxHandle("sandbox-1", tempDir, false, null);
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        when(sandboxRunner.create(any())).thenReturn(handle);
        when(verificationRunner.run(eq(sandboxRunner), eq(handle), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 0, "ok", false)));
        doThrow(new IOException("first"))
            .doNothing()
            .when(sandboxRunner).destroy(handle);

        dockerProcessor(sandboxRunner).processTicket(apiService.pickUpTicket(1L));

        verify(sandboxRunner, times(2)).destroy(handle);
        verify(workspace, never()).stageFreshDiff();
    }

    @Test
    void dockerModeStartsTheBashBridgeAndPassesItToTheHarness() throws Exception {
        SandboxHandle handle = new SandboxHandle("sandbox-1", tempDir, false, null);
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        when(sandboxRunner.create(any())).thenReturn(handle);
        when(verificationRunner.run(eq(sandboxRunner), eq(handle), anyList(), any()))
            .thenReturn(List.of(new VerificationResult("npm test", 0, "ok", false)));

        AtomicReference<SandboxBashBridge> captured = new AtomicReference<>();
        SandboxConfig sandboxConfig = SandboxConfig.from(Map.of(
            "SANDBOX_MODE", "docker",
            "SANDBOX_IMAGE", "test:img",
            "SANDBOX_USER", "1000:1000"
        )::get);
        HarnessTicketProcessor dockerProcessor = new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            harnessConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> {
                captured.set(bridge);
                assertNotNull(bridge, "docker mode must route bash through a sandbox bridge");
                assertNotNull(bridge.baseUrl(), "the bridge must be listening before the harness starts");
                return harness;
            },
            planningDocFetcher,
            verificationRunner,
            new PublishingGuard(harnessConfig.protectedPaths()),
            sandboxConfig,
            sandboxRunner
        );

        dockerProcessor.processTicket(apiService.pickUpTicket(1L));

        assertNotNull(captured.get());
        assertNull(captured.get().baseUrl(), "the bridge must be closed after the prompt");
    }

    @Test
    void stopsAtAHardBudgetLimitWithoutPublishingAndReturnsTheTicket() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 1,
                "maxOutputTokens", 1000,
                "maxCostUsd", 5,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "routing", Map.of(
                "policy", "free_only",
                "freeModel", "beam-free",
                "complexityThreshold", 3)));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull()))
            .thenReturn("budget_exceeded");
        when(apiService.releaseHarnessTicket("run-1")).thenReturn(true);
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(tokenEvent(100));
            return null;
        }).when(harness).subscribe(anyString(), any());

        processor.processTicket(ticket());

        verify(harness, atLeastOnce()).close();
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull());
        verify(apiService).releaseHarnessTicket("run-1");
        verify(workspace, never()).stageFreshDiff();
        verify(gitHubService, never()).createPullRequest(
            anyString(), anyString(), anyString(), anyString());
    }

    @Test
    void emitsACompleteCorrelatedTimelineForASuccessfulRun() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);

        processor.processTicket(ticket());

        ArgumentCaptor<Map<String, Object>> events =
            ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(events.capture());
        List<String> types = events.getAllValues().stream()
            .map(event -> String.valueOf(event.get("type")))
            .toList();
        assertTrue(types.contains("run.started"), types.toString());
        assertTrue(types.contains("routing.decided"), types.toString());
        assertTrue(types.contains("prompt.sent"), types.toString());
        assertTrue(types.contains("verification.result"), types.toString());
        assertTrue(types.contains("diff.collected"), types.toString());
        assertTrue(types.contains("publish.started"), types.toString());
        assertTrue(types.contains("pr.opened"), types.toString());
        assertTrue(types.contains("run.succeeded"), types.toString());
        assertEquals(1, types.stream().filter("prompt.sent"::equals).count());
        verify(harness, times(1)).subscribe(anyString(), any());

        Map<String, Object> started = events.getAllValues().stream()
            .filter(event -> "run.started".equals(event.get("type")))
            .findFirst()
            .orElseThrow();
        assertEquals(started.get("traceId"), events.getAllValues().stream()
            .filter(event -> "run.succeeded".equals(event.get("type")))
            .findFirst()
            .orElseThrow()
            .get("traceId"));
        assertEquals(UUID.nameUUIDFromBytes("run-1".getBytes(java.nio.charset.StandardCharsets.UTF_8))
                .toString(),
            started.get("runId"));
    }

    @Test
    void retriesOnceWithTheFallbackModelOnATransientProviderFailure() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 100000,
                "maxOutputTokens", 100000,
                "maxCostUsd", 5,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "routing", Map.of(
                "policy", "free_then_paid",
                "freeModel", "beam-free",
                "paidModel", "gpt-4o",
                "complexityThreshold", 3),
            "prices", Map.of(
                "beam-free", Map.of(
                    "inputPerMillion", 0, "outputPerMillion", 0, "cachedPerMillion", 0),
                "gpt-4o", Map.of(
                    "inputPerMillion", 2.5, "outputPerMillion", 10, "cachedPerMillion", 1.25))));
        doThrow(new IOException("503 provider unavailable"))
            .doNothing()
            .when(harness).sendPrompt(anyString(), anyString());

        processor.processTicket(ticket());

        verify(harness, times(2)).sendPrompt(eq("ses_test"), anyString());
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("succeeded"), isNull(), eq("abc1234"),
            eq("https://github.com/owner/repo/pull/7"));

        ArgumentCaptor<Map<String, Object>> events =
            ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(events.capture());
        boolean fellBack = events.getAllValues().stream()
            .filter(event -> "routing.decided".equals(event.get("type")))
            .anyMatch(event -> {
                Object payload = event.get("payload");
                return payload instanceof Map<?, ?> map
                    && "gpt-4o".equals(map.get("selected"));
            });
        assertTrue(fellBack, "expected a routing.decided event selecting the fallback model");
    }

    @Test
    void stopsMidRunWhenTheProjectDailyBudgetIsExhausted() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 100000,
                "maxOutputTokens", 100000,
                "maxCostUsd", 5,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "quotas", Map.of("dailyCostUsd", 10),
            "dailySpendUsd", 9.99,
            "routing", Map.of(
                "policy", "free_only",
                "freeModel", "beam-free",
                "complexityThreshold", 3)));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull()))
            .thenReturn("budget_exceeded");
        when(apiService.releaseHarnessTicket("run-1")).thenReturn(true);
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(costEvent(0.25));
            return null;
        }).when(harness).subscribe(anyString(), any());

        processor.processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull());
        verify(workspace, never()).stageFreshDiff();
    }

    private HarnessEvent costEvent(double costUsd) {
        try {
            return new HarnessEvent("message.updated", new ObjectMapper().readTree(
                "{\"type\":\"message.updated\",\"properties\":{\"info\":{"
                    + "\"id\":\"msg-cost\",\"cost\":" + costUsd
                    + ",\"tokens\":{\"input\":1,\"output\":1}}}}"),
                System.currentTimeMillis());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private HarnessEvent tokenEvent(int inputTokens) {
        try {
            return new HarnessEvent("message.updated", new ObjectMapper().readTree(
                "{\"type\":\"message.updated\",\"properties\":{\"info\":{"
                    + "\"id\":\"msg-1\",\"tokens\":{\"input\":" + inputTokens
                    + ",\"output\":1}}}}"), System.currentTimeMillis());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private HarnessTicketProcessor dockerProcessor(SandboxRunner sandboxRunner) {
        SandboxConfig sandboxConfig = SandboxConfig.from(Map.of(
            "SANDBOX_MODE", "docker",
            "SANDBOX_IMAGE", "test:img",
            "SANDBOX_USER", "1000:1000"
        )::get);
        return new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            harnessConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> harness,
            planningDocFetcher,
            verificationRunner,
            new PublishingGuard(harnessConfig.protectedPaths()),
            sandboxConfig,
            sandboxRunner
        );
    }

    private List<String> postedMessages() throws Exception {
        ArgumentCaptor<String> captor = ArgumentCaptor.forClass(String.class);
        verify(apiService, atLeastOnce()).postMessage(any(), anyString(), captor.capture());
        return captor.getAllValues();
    }
    @Test
    void stuckPatternAbortsWithoutAskingWhenQuestionLoopIsDisabled() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        ObjectMapper mapper = new ObjectMapper();
        HarnessEvent first = toolEvent(mapper, "call-1");
        HarnessEvent second = toolEvent(mapper, "call-2");
        HarnessEvent third = toolEvent(mapper, "call-3");
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(first);
            listener.get().accept(second);
            listener.get().accept(third);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null)).thenReturn("failed");

        processor.processTicket(ticket());

        verify(apiService, never()).createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any());
        verify(apiService).finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null);
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
        ArgumentCaptor<Map<String, Object>> emitted = ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(emitted.capture());
        Map<String, Object> aborted = emitted.getAllValues().stream()
            .filter(event -> "doom_loop.escalated".equals(event.get("type")))
            .map(event -> (Map<?, ?>) event.get("payload"))
            .map(payload -> {
                Map<String, Object> copy = new LinkedHashMap<>();
                payload.forEach((key, value) -> copy.put(String.valueOf(key), value));
                return copy;
            })
            .filter(payload -> Boolean.TRUE.equals(payload.get("aborted")))
            .findFirst()
            .orElseThrow();
        assertEquals("repeated_tool_call", aborted.get("pattern"));
        assertFalse(aborted.toString().contains("npm test"),
            "tool arguments must not be emitted");
    }

    @Test
    void alternatingPingPongEscalatesWithPatternMetadata() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        ObjectMapper mapper = new ObjectMapper();
        List<HarnessEvent> events = List.of(
            toolEvent(mapper, "call-1", "first"),
            toolEvent(mapper, "call-2", "second"),
            toolEvent(mapper, "call-3", "first"),
            toolEvent(mapper, "call-4", "second"));
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            events.forEach(event -> listener.get().accept(event));
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "continue"));

        HarnessConfig.StuckPatternConfig patterns =
            new HarnessConfig.StuckPatternConfig(0, 2, 0, 0);
        processorWithQuestionLoop(2000, 3, 3, patterns).processTicket(ticket());

        verify(apiService).createHarnessQuestion(
            eq("run-1"), anyString(), eq("doom_loop"),
            contains("alternating_ping_pong"), isNull(), any());
        ArgumentCaptor<Map<String, Object>> emitted = ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(emitted.capture());
        Map<String, Object> escalated = emitted.getAllValues().stream()
            .filter(event -> "doom_loop.escalated".equals(event.get("type")))
            .findFirst()
            .orElseThrow();
        Map<?, ?> payload = (Map<?, ?>) escalated.get("payload");
        assertEquals("alternating_ping_pong", payload.get("pattern"));
        assertFalse(escalated.toString().contains("first"));
        assertFalse(escalated.toString().contains("second"));
        verify(workspace).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void enabledQuestionLoopAbortsAtContinueCapWithoutPublishing() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        ObjectMapper mapper = new ObjectMapper();
        HarnessEvent first = toolEvent(mapper, "call-1");
        HarnessEvent second = toolEvent(mapper, "call-2");
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(first);
            listener.get().accept(second);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "continue"));
        when(apiService.finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null)).thenReturn("failed");

        processorWithQuestionLoop(2000, 1, 2,
            HarnessConfig.StuckPatternConfig.defaults()).processTicket(ticket());

        verify(apiService, times(2)).createHarnessQuestion(
            eq("run-1"), anyString(), eq("doom_loop"), anyString(), isNull(), any());
        verify(apiService).finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null);
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void continueCapAbortKeepsNonRepeatedPatternMetadata() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        ObjectMapper mapper = new ObjectMapper();
        HarnessEvent first = toolEvent(mapper, "call-1", "first");
        HarnessEvent second = toolEvent(mapper, "call-2", "second");
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(first);
            listener.get().accept(second);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "continue"));
        when(apiService.finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null)).thenReturn("failed");

        processorWithQuestionLoop(2000, 3, 1,
            new HarnessConfig.StuckPatternConfig(0, 1, 0, 0)).processTicket(ticket());

        verify(apiService).createHarnessQuestion(
            eq("run-1"), anyString(), eq("doom_loop"),
            contains("alternating_ping_pong"), isNull(), any());
        verify(apiService).finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null);
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());

        ArgumentCaptor<Map<String, Object>> emitted = ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(emitted.capture());
        Map<String, Object> aborted = emitted.getAllValues().stream()
            .filter(event -> "doom_loop.escalated".equals(event.get("type")))
            .map(event -> (Map<?, ?>) event.get("payload"))
            .filter(payload -> Boolean.TRUE.equals(payload.get("aborted")))
            .findFirst()
            .map(payload -> {
                Map<String, Object> copy = new LinkedHashMap<>();
                payload.forEach((key, value) -> copy.put(String.valueOf(key), value));
                return copy;
            })
            .orElseThrow();
        assertEquals("alternating_ping_pong", aborted.get("pattern"));
        assertEquals(1, aborted.get("repeats"));
        assertEquals("bash", aborted.get("tool"));
        assertEquals(12, ((String) aborted.get("signature")).length());
    }

    @Test
    void operatorAbortFailsWithoutPublishingAndKeepsPatternMetadata() throws Exception {
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        ObjectMapper mapper = new ObjectMapper();
        HarnessEvent first = toolEvent(mapper, "call-1", "first");
        HarnessEvent second = toolEvent(mapper, "call-2", "second");
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(first);
            listener.get().accept(second);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "abort"));
        when(apiService.finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null)).thenReturn("failed");

        processorWithQuestionLoop(2000, 3, 3,
            new HarnessConfig.StuckPatternConfig(0, 1, 0, 0)).processTicket(ticket());

        verify(apiService).createHarnessQuestion(
            eq("run-1"), anyString(), eq("doom_loop"),
            contains("alternating_ping_pong"), isNull(), any());
        verify(apiService).finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null);
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());

        ArgumentCaptor<Map<String, Object>> emitted = ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).emitHarnessEvent(emitted.capture());
        Map<?, ?> aborted = emitted.getAllValues().stream()
            .filter(event -> "doom_loop.escalated".equals(event.get("type")))
            .map(event -> (Map<?, ?>) event.get("payload"))
            .filter(payload -> Boolean.TRUE.equals(payload.get("aborted")))
            .findFirst()
            .orElseThrow();
        assertEquals("alternating_ping_pong", aborted.get("pattern"));
        assertEquals(1, aborted.get("repeats"));
    }

    @Test
    void stuckAbortDoesNotRetryFallbackAfterQuestionFailure() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 100000,
                "maxOutputTokens", 100000,
                "maxCostUsd", 5,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "routing", Map.of(
                "policy", "free_then_paid",
                "freeModel", "beam-free",
                "paidModel", "gpt-4o",
                "complexityThreshold", 3),
            "prices", Map.of(
                "beam-free", Map.of(
                    "inputPerMillion", 0, "outputPerMillion", 0, "cachedPerMillion", 0),
                "gpt-4o", Map.of(
                    "inputPerMillion", 2.5, "outputPerMillion", 10, "cachedPerMillion", 1.25))));
        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        ObjectMapper mapper = new ObjectMapper();
        HarnessEvent first = toolEvent(mapper, "call-1", "first");
        HarnessEvent second = toolEvent(mapper, "call-2", "second");
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        when(apiService.createHarnessQuestion(
            anyString(), anyString(), anyString(), anyString(), any(), any()))
            .thenReturn(7L);
        when(apiService.getHarnessQuestion("run-1", 7L))
            .thenReturn(Map.of("status", "answered", "answer", "continue"));
        when(apiService.finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null)).thenReturn("failed");
        doAnswer(invocation -> {
            listener.get().accept(first);
            listener.get().accept(second);
            throw new IOException("503 provider unavailable after stuck abort");
        }).when(harness).sendPrompt(anyString(), anyString());

        processorWithQuestionLoop(2000, 3, 1,
            new HarnessConfig.StuckPatternConfig(0, 1, 0, 0)).processTicket(ticket());

        verify(harness, times(1)).sendPrompt(anyString(), anyString());
        verify(harness, times(1)).createSession(anyString());
        verify(apiService).finishHarnessRun(
            "run-1", "failed", "doom_loop", null, null);
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void workerPromptClarifySectionFollowsTheQuestionLoopFlag() throws Exception {
        ArgumentCaptor<String> disabledPrompt = ArgumentCaptor.forClass(String.class);
        processor.processTicket(ticket());
        verify(harness).sendPrompt(eq("ses_test"), disabledPrompt.capture());
        assertFalse(disabledPrompt.getValue().contains("Clarify before implementation"));

        ArgumentCaptor<String> enabledPrompt = ArgumentCaptor.forClass(String.class);
        processorWithQuestionLoop(2000).processTicket(ticket());
        verify(harness, times(2)).sendPrompt(eq("ses_test"), enabledPrompt.capture());
        assertTrue(enabledPrompt.getAllValues().get(1)
            .contains("Clarify before implementation"));
        assertTrue(enabledPrompt.getAllValues().get(1)
            .contains("at most 5 targeted questions"));
    }

    private static final class JudgeHarnessFake implements HarnessClient {
        private static final ObjectMapper JSON = new ObjectMapper();
        final Deque<String> responses = new ArrayDeque<>();
        final List<String> prompts = new ArrayList<>();
        List<String> sequence;
        Consumer<HarnessEvent> listener;
        IOException failure;
        boolean emitNothing;
        Long inputTokens;
        boolean blockUntilClosed;
        volatile boolean wasClosedWhileBlocked;
        final CountDownLatch closeSignal = new CountDownLatch(1);
        boolean closed;

        @Override
        public void start(Path workspace) {
        }

        @Override
        public String createSession(String title) {
            return "judge-session";
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) throws IOException {
            if (sequence != null) {
                sequence.add("judge-prompt");
            }
            prompts.add(prompt);
            if (failure != null) {
                throw failure;
            }
            if (emitNothing) {
                return;
            }
            if (inputTokens != null) {
                com.fasterxml.jackson.databind.node.ObjectNode usage =
                    JSON.createObjectNode();
                usage.put("type", "session.usage.updated");
                com.fasterxml.jackson.databind.node.ObjectNode data =
                    usage.putObject("data");
                data.put("sessionID", "judge-session");
                com.fasterxml.jackson.databind.node.ObjectNode tokens =
                    data.putObject("tokens");
                tokens.put("input", inputTokens);
                tokens.put("output", 0);
                if (listener != null) {
                    listener.accept(new HarnessEvent("session.usage.updated", usage, 0));
                }
            }
            if (blockUntilClosed) {
                try {
                    wasClosedWhileBlocked = closeSignal.await(2, TimeUnit.SECONDS);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
                throw new IOException("OpenCode client closed");
            }
            String response = responses.isEmpty()
                ? "{\"complete\":true,\"score\":1.0,\"missing\":\"\"}"
                : responses.removeFirst();
            com.fasterxml.jackson.databind.node.ObjectNode payload =
                JSON.createObjectNode();
            payload.put("type", "message.part.updated");
            com.fasterxml.jackson.databind.node.ObjectNode part =
                payload.putObject("properties").putObject("part");
            part.put("type", "text");
            part.put("messageID", "judge-msg");
            part.put("text", response);
            if (listener != null) {
                listener.accept(new HarnessEvent("message.part.updated", payload, 0));
                listener.accept(new HarnessEvent(
                    "session.idle", JSON.createObjectNode(), 0));
            }
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> listener) {
            this.listener = listener;
        }

        @Override
        public DiffSummary getDiff(String sessionId) {
            return null;
        }

        @Override
        public boolean isHealthy() {
            return true;
        }

        @Override
        public void close() {
            closed = true;
            closeSignal.countDown();
        }
    }

    private HarnessTicketProcessor processorWithGoalJudge(
        GoalJudgeRunner runner,
        GoalJudgeConfig judgeConfig
    ) {
        HarnessConfig judgeHarnessConfig = new HarnessConfig(
            "opencode", Duration.ofSeconds(30), Duration.ofMinutes(45),
            List.of("npm test"),
            List.of(".env*", ".github/workflows/**", "**/secrets/**"),
            null, "restart",
            HarnessConfig.QuestionLoopConfig.disabled(),
            HarnessConfig.StuckPatternConfig.defaults(),
            false,
            judgeConfig);
        HarnessTicketProcessor judgeProcessor = new HarnessTicketProcessor(
            config, apiService, provider, gitHubService, "ghp_token",
            judgeHarnessConfig,
            repoName -> workspace,
            (ignored, bridge, effectiveConfig) -> harness,
            planningDocFetcher,
            verificationRunner,
            new PublishingGuard(judgeHarnessConfig.protectedPaths())
        );
        judgeProcessor.setGoalJudgeRunner(runner);
        return judgeProcessor;
    }

    private GoalJudgeRunner goalJudgeRunner(Deque<HarnessClient> sessions) {
        return new GoalJudgeRunner(
            (tempDir, judgeWorkspace, config) -> {
                if (sessions.isEmpty()) {
                    throw new IOException("no scripted judge session");
                }
                return sessions.removeFirst();
            },
            new GoalJudgePromptBuilder(SecretRedactor.patternsOnly(), () -> "judge-nonce"),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly(),
            Duration.ofSeconds(2));
    }

    @Test
    void goalJudgeDisabledDoesNotOpenAJudgeSession() throws Exception {
        AtomicInteger opens = new AtomicInteger();
        GoalJudgeRunner runner = new GoalJudgeRunner(
            (tempDir, judgeWorkspace, config) -> {
                opens.incrementAndGet();
                return new JudgeHarnessFake();
            },
            new GoalJudgePromptBuilder(),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly());
        processorWithGoalJudge(runner, GoalJudgeConfig.disabled()).processTicket(ticket());

        assertEquals(0, opens.get());
        verify(workspace).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void goalJudgeCompleteRunsBeforeCloseVerificationAndPublish() throws Exception {
        List<String> sequence = new ArrayList<>();
        doAnswer(invocation -> {
            sequence.add("worker-close");
            return null;
        }).when(harness).close();
        doAnswer(invocation -> {
            sequence.add("verify");
            return List.of(new VerificationResult("npm test", 0, "ok", false));
        }).when(verificationRunner).run(any(), anyList(), any());
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.sequence = sequence;
        judge.responses.add("{\"complete\":true,\"score\":0.9,\"missing\":\"\"}");
        Deque<HarnessClient> sessions = new ArrayDeque<>();
        sessions.add(judge);

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());

        assertEquals(1, judge.prompts.size());
        assertTrue(judge.prompts.get(0).contains("independent completion judge"));
        assertTrue(judge.closed);
        assertTrue(sequence.indexOf("judge-prompt") < sequence.indexOf("worker-close"),
            sequence.toString());
        assertTrue(sequence.indexOf("worker-close") < sequence.indexOf("verify"),
            sequence.toString());
        verify(workspace).commitAndPushStaged(anyString(), anyString());
        verify(workspace).stageFreshDiff();
    }

    @Test
    void goalJudgeIncompletePromptsSameLiveSessionThenReJudges() throws Exception {
        JudgeHarnessFake first = new JudgeHarnessFake();
        first.responses.add(
            "{\"complete\":false,\"score\":0.4,\"missing\":\"FR1 tests were not run\"}");
        JudgeHarnessFake second = new JudgeHarnessFake();
        second.responses.add("{\"complete\":true,\"score\":0.95,\"missing\":\"\"}");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(first, second));

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());

        ArgumentCaptor<String> workerPrompts = ArgumentCaptor.forClass(String.class);
        verify(harness, times(2)).sendPrompt(eq("ses_test"), workerPrompts.capture());
        String followUp = workerPrompts.getAllValues().get(1);
        assertTrue(followUp.contains("audit round 1 of 2"));
        assertTrue(followUp.contains("FR1 tests were not run"));
        assertEquals(1, first.prompts.size());
        assertEquals(1, second.prompts.size());
        verify(workspace).commitAndPushStaged(anyString(), anyString());
        verify(workspace).stageFreshDiff();
    }

    @Test
    void goalJudgeIncompleteAfterMaxRoundsFailsWithoutPublishing() throws Exception {
        JudgeHarnessFake first = new JudgeHarnessFake();
        first.responses.add("{\"complete\":false,\"score\":0.4,\"missing\":\"missing one\"}");
        JudgeHarnessFake second = new JudgeHarnessFake();
        second.responses.add("{\"complete\":false,\"score\":0.5,\"missing\":\"missing two\"}");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(first, second));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("failed");

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("Goal judge incomplete after 2 round(s)"),
            isNull(), isNull());
        verify(harness, times(2)).sendPrompt(eq("ses_test"), anyString());
        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void goalJudgeParseFailureFailsWithoutFollowUpOrPublishing() throws Exception {
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.responses.add("not json");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(judge));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("failed");

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 3, null)
        ).processTicket(ticket());

        verify(harness, times(1)).sendPrompt(eq("ses_test"), anyString());
        assertEquals(1, judge.prompts.size());
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("Goal judge failed"), isNull(), isNull());
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void goalJudgeSessionFailureFailsWithoutPublishing() throws Exception {
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.failure = new IOException("503 provider unavailable");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(judge));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("failed"), anyString(), isNull(), isNull()))
            .thenReturn("failed");

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("failed"), contains("Goal judge failed"), isNull(), isNull());
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void goalJudgeUsageIsTrackedAndBudgetBreachStopsPublish() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 100000,
                "maxOutputTokens", 100000,
                "maxCostUsd", 5,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "routing", Map.of(
                "policy", "free_only",
                "freeModel", "beam-free",
                "complexityThreshold", 3)));
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.inputTokens = 1234L;
        judge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(judge));

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());

        ArgumentCaptor<Map<String, Object>> usage =
            ArgumentCaptor.forClass(Map.class);
        verify(apiService, atLeastOnce()).recordHarnessUsage(eq("run-1"), usage.capture());
        assertTrue(usage.getAllValues().stream()
            .anyMatch(body -> ((Number) body.get("inputTokens")).longValue() >= 1234L));
        verify(workspace).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void goalJudgeBudgetBreachStopsRunWithoutPublishing() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 1,
                "maxOutputTokens", 1000,
                "maxCostUsd", 5,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "routing", Map.of(
                "policy", "free_only",
                "freeModel", "beam-free",
                "complexityThreshold", 3)));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull()))
            .thenReturn("budget_exceeded");
        when(apiService.releaseHarnessTicket("run-1")).thenReturn(true);
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.inputTokens = 100L;
        judge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(judge));

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull());
        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void goalJudgeModelOverrideIsPricedAtJudgeRateAndCanBreachCostBudget() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 100000,
                "maxOutputTokens", 100000,
                "maxCostUsd", 0.01,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "routing", Map.of(
                "policy", "free_only",
                "freeModel", "beam-free",
                "complexityThreshold", 3),
            "prices", Map.of(
                "beam-free", Map.of(
                    "inputPerMillion", 0, "outputPerMillion", 0, "cachedPerMillion", 0),
                "paid-judge", Map.of(
                    "inputPerMillion", 1_000_000, "outputPerMillion", 0,
                    "cachedPerMillion", 0))));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull()))
            .thenReturn("budget_exceeded");
        when(apiService.releaseHarnessTicket("run-1")).thenReturn(true);
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.inputTokens = 10L;
        judge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(judge));

        processorWithGoalJudge(
            goalJudgeRunner(sessions),
            new GoalJudgeConfig(true, 2, "opencode-go/paid-judge")
        ).processTicket(ticket());

        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), contains("cost budget exhausted"),
            isNull(), isNull());
        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    void goalJudgeClientIsClosedWhenBudgetBreachHappensDuringJudgePrompt() throws Exception {
        when(config.getRuntimeId()).thenReturn("7");
        when(apiService.startHarnessRun(any(), anyString(), any(), any(), any(), anyInt()))
            .thenReturn(Map.of("id", "run-1", "project_id", 7L));
        when(apiService.claimHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.renewHarnessLease(1L, "run-1", 600)).thenReturn(true);
        when(apiService.getLastBudgetPolicy()).thenReturn(Map.of(
            "limits", Map.of(
                "maxDurationSeconds", 3600,
                "maxInputTokens", 1,
                "maxOutputTokens", 1000,
                "maxCostUsd", 5,
                "maxToolCalls", 100,
                "maxRetries", 2,
                "warnRatio", 0.8),
            "routing", Map.of(
                "policy", "free_only",
                "freeModel", "beam-free",
                "complexityThreshold", 3)));
        when(apiService.finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull()))
            .thenReturn("budget_exceeded");
        when(apiService.releaseHarnessTicket("run-1")).thenReturn(true);
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.inputTokens = 100L;
        judge.blockUntilClosed = true;
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(judge));

        long started = System.nanoTime();
        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());
        long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

        assertTrue(judge.closed);
        assertTrue(judge.wasClosedWhileBlocked,
            "judge client must be closed while its prompt is still blocked");
        assertTrue(elapsedMs < 1_500, "budget breach waited for the judge timeout: "
            + elapsedMs + "ms");
        verify(apiService).finishHarnessRun(
            eq("run-1"), eq("budget_exceeded"), anyString(), isNull(), isNull());
        verify(workspace, never()).stageFreshDiff();
        verify(workspace, never()).commitAndPushStaged(anyString(), anyString());
    }

    @Test
    @DisplayName("FR2 NFR1 taskless judge evidence redacts before truncation")
    void FR2_NFR1_goalJudgeToolEvidenceAndClaimRedactBeforeTruncation() throws Exception {
        String secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
        ObjectMapper mapper = new ObjectMapper();

        ObjectNode toolPayload = mapper.createObjectNode();
        toolPayload.put("type", "message.part.updated");
        ObjectNode toolPart = toolPayload.putObject("properties").putObject("part");
        toolPart.put("type", "tool");
        toolPart.put("tool", "sandbox_bash");
        toolPart.put("callID", "call-boundary");
        ObjectNode state = toolPart.putObject("state");
        state.put("status", "completed");
        state.putObject("input").put("command", "npm test");
        // Secret starts at index 381 so the raw 400-char snippet cut would keep
        // a partial "ghp_..." prefix that no longer matches credential patterns.
        state.put("output", "x".repeat(380) + " " + secret + " tail");
        HarnessEvent toolEvent = new HarnessEvent("message.part.updated", toolPayload, 0);

        ObjectNode assistantPayload = mapper.createObjectNode();
        assistantPayload.put("type", "message.part.updated");
        ObjectNode properties = assistantPayload.putObject("properties");
        properties.putObject("info").put("role", "assistant");
        ObjectNode textPart = properties.putObject("part");
        textPart.put("type", "text");
        // The token suffix sits across the left edge of the 8,000-char tail.
        textPart.put("text", "a".repeat(99) + " " + secret + " " + "b".repeat(7_995));
        HarnessEvent assistantEvent =
            new HarnessEvent("message.part.updated", assistantPayload, 0);

        AtomicReference<Consumer<HarnessEvent>> listener = new AtomicReference<>();
        doAnswer(invocation -> {
            listener.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(anyString(), any());
        doAnswer(invocation -> {
            listener.get().accept(toolEvent);
            listener.get().accept(assistantEvent);
            return null;
        }).when(harness).sendPrompt(anyString(), anyString());
        JudgeHarnessFake judge = new JudgeHarnessFake();
        judge.responses.add("{\"complete\":true,\"score\":0.95,\"missing\":\"\"}");
        Deque<HarnessClient> sessions = new ArrayDeque<>(List.of(judge));

        processorWithGoalJudge(
            goalJudgeRunner(sessions), new GoalJudgeConfig(true, 2, null)
        ).processTicket(ticket());

        assertEquals(1, judge.prompts.size());
        String prompt = judge.prompts.get(0);
        assertTrue(prompt.contains("sandbox_bash completed command=npm test result="));
        assertTrue(prompt.contains("[REDACTED]"));
        assertFalse(prompt.contains(secret));
        assertFalse(prompt.contains("ghp_"));
        assertFalse(prompt.contains("3456"));
        assertTrue(prompt.contains("b".repeat(100)));
        verify(workspace).commitAndPushStaged(anyString(), anyString());
    }

}
