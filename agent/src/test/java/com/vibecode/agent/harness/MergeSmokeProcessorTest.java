package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class MergeSmokeProcessorTest {

    @TempDir
    Path tempDir;

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String JOB_ID = "22222222-2222-4222-8222-222222222222";

    private AgentConfig config;
    private ApiService api;
    private WorkspaceManager workspace;
    private VerificationRunner runner;
    private SandboxRunner sandboxRunner;
    private SandboxConfig sandboxConfig;
    private SandboxSpec sandboxSpec;
    private SandboxHandle handle;
    private Path cacheDir;

    @BeforeEach
    void setUp() throws Exception {
        config = mock(AgentConfig.class);
        when(config.getProjectId()).thenReturn("1");
        when(config.getRepoUrl()).thenReturn("https://github.com/acme/app.git");
        when(config.getRepoCloneDir()).thenReturn(tempDir.toString());
        when(config.isDryRun()).thenReturn(false);
        api = mock(ApiService.class);
        workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        cacheDir = tempDir.resolve("cache");
        when(workspace.getCacheDir()).thenReturn(cacheDir);
        runner = mock(VerificationRunner.class);
        sandboxRunner = mock(SandboxRunner.class);
        sandboxConfig = mock(SandboxConfig.class);
        sandboxSpec = mock(SandboxSpec.class);
        handle = mock(SandboxHandle.class);
        when(sandboxConfig.isDocker()).thenReturn(true);
        when(sandboxConfig.specFor(any(Path.class))).thenReturn(sandboxSpec);
        when(sandboxRunner.create(sandboxSpec)).thenReturn(handle);
    }

    private MergeSmokeProcessor processor() {
        return new MergeSmokeProcessor(
            config, api, sandboxConfig, sandboxRunner,
            name -> workspace, runner);
    }

    private MergeSmokeProcessor processor(AtomicLong clock) {
        return new MergeSmokeProcessor(
            config, api, sandboxConfig, sandboxRunner,
            name -> workspace, runner, clock::get);
    }

    private MergeSmokeProcessor processor(AtomicLong clock, RepoProfileSource source) {
        return new MergeSmokeProcessor(
            config, api, sandboxConfig, sandboxRunner,
            name -> workspace, runner, clock::get, source);
    }

    private MergeSmokeJob job(String extra) throws Exception {
        // Mirrors MergeSmokeService.mapRow (camelCase) exactly.
        return MAPPER.readValue("""
            {
              "id": "%s",
              "verificationId": "11111111-1111-4111-8111-111111111111",
              "projectId": 1,
              "ticketId": 42,
              "provider": "github",
              "mergeCommitSha": "%s",
              "baseBranch": "main",
              "command": "npm run smoke",
              "timeoutSeconds": 120,
              "status": "claimed"%s
            }
            """.formatted(JOB_ID, "c".repeat(40), extra), MergeSmokeJob.class);
    }

    @Test
    void runsTheCommandAtTheMergeCommitAndReportsPassed() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 0, "ok", false)));

        processor(new AtomicLong(0)).pollOnce();

        verify(sandboxRunner).create(sandboxSpec);
        verify(workspace).cloneAtCommit(
            "https://github.com/acme/app.git", "main", "c".repeat(40),
            Duration.ofSeconds(120));
        verify(runner).run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class));
        verify(sandboxRunner).destroy(handle);
        verify(api).finishMergeSmoke(
            1L, JOB_ID, "passed", 0, "ok", null);
        verify(workspace).cleanup();
    }

    // FG-124 FR1: the active profile supplies the sandbox image/env/caches.
    @Test
    void appliesTheActiveRepoProfileToTheSmokeSandbox() throws Exception {
        RepoProfile profile = mock(RepoProfile.class);
        RepoProfileSnapshot snapshot = mock(RepoProfileSnapshot.class);
        when(snapshot.profile()).thenReturn(profile);
        when(snapshot.version()).thenReturn(3);
        SandboxConfig profileConfig = mock(SandboxConfig.class);
        SandboxSpec profileSpec = mock(SandboxSpec.class);
        when(sandboxConfig.withRepoProfile(profile, "1", 3, tempDir, cacheDir))
            .thenReturn(profileConfig);
        when(profileConfig.specFor(any(Path.class))).thenReturn(profileSpec);
        when(sandboxRunner.create(profileSpec)).thenReturn(handle);
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 0, "ok", false)));

        processor(new AtomicLong(0), () -> snapshot).pollOnce();

        verify(sandboxConfig).withRepoProfile(profile, "1", 3, tempDir, cacheDir);
        verify(sandboxRunner).create(profileSpec);
        verify(api).finishMergeSmoke(1L, JOB_ID, "passed", 0, "ok", null);
    }

    @Test
    void failsAnInvalidRepoProfileBeforeClone() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));

        processor(new AtomicLong(0), () -> {
            throw new IllegalArgumentException("bad image");
        }).pollOnce();

        verify(api).finishMergeSmoke(
            1L, JOB_ID, "failed", null, null, "invalid repo profile: bad image");
        verify(workspace, never()).cloneAtCommit(
            anyString(), anyString(), anyString(), any(Duration.class));
    }

    @Test
    void refusesAProfileThatRequiresMtls() throws Exception {
        RepoProfile profile = mock(RepoProfile.class);
        RepoProfile.Egress egress = mock(RepoProfile.Egress.class);
        when(profile.egress()).thenReturn(egress);
        when(egress.mtls()).thenReturn(mock(RepoProfile.Mtls.class));
        RepoProfileSnapshot snapshot = mock(RepoProfileSnapshot.class);
        when(snapshot.profile()).thenReturn(profile);
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));

        processor(new AtomicLong(0), () -> snapshot).pollOnce();

        verify(api).finishMergeSmoke(
            1L, JOB_ID, "failed", null, null,
            "the active repo profile requires mTLS, which the smoke sandbox "
                + "does not support");
        verify(workspace, never()).cloneAtCommit(
            anyString(), anyString(), anyString(), any(Duration.class));
    }

    // FG-124 FR2: a profile bound to another repository must not be applied.
    @Test
    void refusesAProfileThatPointsAtADifferentRepository() throws Exception {
        RepoProfile profile = mock(RepoProfile.class);
        when(profile.repoUrl()).thenReturn("https://github.com/other/repo");
        RepoProfileSnapshot snapshot = mock(RepoProfileSnapshot.class);
        when(snapshot.profile()).thenReturn(profile);
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));

        processor(new AtomicLong(0), () -> snapshot).pollOnce();

        verify(api).finishMergeSmoke(
            1L, JOB_ID, "failed", null, null,
            "the active repo profile points at a different repository than the "
                + "one this agent clones; refusing to run the smoke command");
        verify(workspace, never()).cloneAtCommit(
            anyString(), anyString(), anyString(), any(Duration.class));
        verify(sandboxRunner, never()).create(any(SandboxSpec.class));
    }

    // FG-124 FR2: SSH and HTTPS forms of the same repository still match.
    @Test
    void acceptsAProfileForTheSameRepositoryInAnotherUrlForm() throws Exception {
        RepoProfile profile = mock(RepoProfile.class);
        when(profile.repoUrl()).thenReturn("git@github.com:acme/app.git");
        RepoProfileSnapshot snapshot = mock(RepoProfileSnapshot.class);
        when(snapshot.profile()).thenReturn(profile);
        when(snapshot.version()).thenReturn(1);
        SandboxConfig profileConfig = mock(SandboxConfig.class);
        when(sandboxConfig.withRepoProfile(profile, "1", 1, tempDir, cacheDir))
            .thenReturn(profileConfig);
        when(profileConfig.specFor(any(Path.class))).thenReturn(sandboxSpec);
        when(sandboxRunner.create(sandboxSpec)).thenReturn(handle);
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 0, "ok", false)));

        processor(new AtomicLong(0), () -> snapshot).pollOnce();

        verify(sandboxConfig).withRepoProfile(profile, "1", 1, tempDir, cacheDir);
        verify(api).finishMergeSmoke(1L, JOB_ID, "passed", 0, "ok", null);
    }

    // FG-124 FR2: a transient fetch failure logs and keeps the default sandbox.
    @Test
    void fallsBackToTheDefaultSandboxWhenTheProfileFetchFails() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 0, "ok", false)));

        processor(new AtomicLong(0), () -> {
            throw new IOException("backend unavailable");
        }).pollOnce();

        verify(sandboxConfig).specFor(tempDir);
        verify(sandboxRunner).create(sandboxSpec);
        verify(sandboxConfig, never()).withRepoProfile(
            any(), anyString(), anyInt(), any(), any());
        verify(runner).run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class));
        verify(api).finishMergeSmoke(1L, JOB_ID, "passed", 0, "ok", null);
    }

    // FG-124 FR1: a missing profile keeps the default sandbox.
    @Test
    void keepsTheDefaultSandboxWhenNoProfileIsActive() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 0, "ok", false)));

        processor(new AtomicLong(0), () -> null).pollOnce();

        verify(sandboxConfig).specFor(tempDir);
        verify(sandboxRunner).create(sandboxSpec);
        verify(sandboxConfig, never()).withRepoProfile(
            any(), anyString(), anyInt(), any(), any());
        verify(api).finishMergeSmoke(1L, JOB_ID, "passed", 0, "ok", null);
    }

    @Test
    void reportsAFailedCommandWithoutPublishing() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 1, "boom", false)));

        processor().pollOnce();

        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("failed"), eq(1), eq("boom"),
            eq("smoke command exited 1"));
    }

    @Test
    void reportsATimedOutCommand() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", -1, "timeout", true)));

        processor().pollOnce();

        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("timed_out"), eq(-1), eq("timeout"),
            eq("smoke command timed out"));
    }

    @Test
    void refusesHostModeBeforeClaiming() throws Exception {
        when(sandboxConfig.isDocker()).thenReturn(false);

        processor().pollOnce();

        verify(api, never()).claimMergeSmoke(anyLong(), any());
        verify(api, never()).finishMergeSmoke(
            anyLong(), anyString(), anyString(), any(), any(), any());
        verify(workspace, never()).cloneAtCommit(
            anyString(), anyString(), anyString(), any());
        verify(runner, never()).run(
            any(SandboxRunner.class), any(SandboxHandle.class), anyList(), any());
    }

    @Test
    void refusesWhenNoSandboxRunnerIsAvailable() throws Exception {
        MergeSmokeProcessor processor = new MergeSmokeProcessor(
            config, api, sandboxConfig, null, name -> workspace, runner);

        processor.pollOnce();

        verify(api, never()).claimMergeSmoke(anyLong(), any());
        verify(api, never()).finishMergeSmoke(
            anyLong(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void chargesCloneAndCommandAgainstOneTotalDeadline() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        AtomicLong clock = new AtomicLong(TimeUnit.SECONDS.toNanos(1_000));
        doAnswer(invocation -> {
            clock.addAndGet(TimeUnit.SECONDS.toNanos(60));
            return null;
        }).when(workspace).cloneAtCommit(
            anyString(), anyString(), anyString(), any(Duration.class));
        when(runner.run(eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 0, "ok", false)));

        processor(clock).pollOnce();

        ArgumentCaptor<Duration> cloneBudget = ArgumentCaptor.forClass(Duration.class);
        verify(workspace).cloneAtCommit(
            anyString(), anyString(), anyString(), cloneBudget.capture());
        assertEquals(Duration.ofSeconds(120), cloneBudget.getValue());
        ArgumentCaptor<Duration> commandBudget = ArgumentCaptor.forClass(Duration.class);
        verify(runner).run(
            eq(sandboxRunner), eq(handle), anyList(), commandBudget.capture());
        assertEquals(Duration.ofSeconds(60), commandBudget.getValue());
    }

    @Test
    void reportsATimeoutWhenTheDeadlineIsAlreadySpent() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        AtomicLong clock = new AtomicLong(TimeUnit.SECONDS.toNanos(1_000));
        doAnswer(invocation -> {
            clock.addAndGet(TimeUnit.SECONDS.toNanos(120));
            return null;
        }).when(workspace).cloneAtCommit(
            anyString(), anyString(), anyString(), any(Duration.class));

        processor(clock).pollOnce();

        verify(runner, never()).run(
            any(SandboxRunner.class), any(SandboxHandle.class), anyList(), any());
        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("timed_out"), eq(null), eq(null),
            eq("smoke command timed out"));
    }

    @Test
    void failsClosedWhenTheSandboxIsUnavailable() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(sandboxRunner.create(sandboxSpec)).thenReturn(null);

        processor().pollOnce();

        verify(runner, never()).run(
            any(SandboxRunner.class), any(SandboxHandle.class), anyList(), any());
        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("failed"), eq(null), eq(null),
            eq("sandbox is unavailable for the smoke command"));
    }

    @Test
    void failsClosedWhenTheJobHasNoBaseBranch() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(", \"baseBranch\": null"));

        processor().pollOnce();

        verify(workspace, never()).cloneAtCommit(
            anyString(), anyString(), anyString(), any());
        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("failed"), eq(null), eq(null),
            eq("smoke job has no base branch"));
    }

    @Test
    void doesNothingWhenNoJobIsQueued() throws Exception {
        when(api.claimMergeSmoke(anyLong(), any())).thenReturn(null);

        processor().pollOnce();

        verify(api, never()).finishMergeSmoke(
            anyLong(), anyString(), anyString(), any(), any(), any());
        verify(workspace, never()).cloneAtCommit(
            anyString(), anyString(), anyString(), any());
    }

    @Test
    void reportsAnUnexpectedRunFailure() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        doThrow(new java.io.IOException("clone failed"))
            .when(workspace).cloneAtCommit(
                anyString(), anyString(), anyString(), any());

        processor().pollOnce();

        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("failed"), eq(null), eq(null),
            eq("smoke run failed: clone failed"));
    }
}
