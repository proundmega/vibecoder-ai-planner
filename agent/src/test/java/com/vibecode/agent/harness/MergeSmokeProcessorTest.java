package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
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

    @BeforeEach
    void setUp() {
        config = mock(AgentConfig.class);
        when(config.getProjectId()).thenReturn("1");
        when(config.getRepoUrl()).thenReturn("https://github.com/acme/app.git");
        when(config.getRepoCloneDir()).thenReturn(tempDir.toString());
        when(config.isDryRun()).thenReturn(false);
        api = mock(ApiService.class);
        workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        runner = mock(VerificationRunner.class);
        sandboxRunner = mock(SandboxRunner.class);
    }

    private MergeSmokeProcessor processor() {
        return new MergeSmokeProcessor(
            config, api, SandboxConfig.defaults(), sandboxRunner,
            name -> workspace, runner);
    }

    private MergeSmokeJob job(String extra) throws Exception {
        return MAPPER.readValue("""
            {
              "id": "%s",
              "merge_commit_sha": "%s",
              "base_branch": "main",
              "command": "npm run smoke",
              "timeout_seconds": 120,
              "status": "claimed"%s
            }
            """.formatted(JOB_ID, "c".repeat(40), extra), MergeSmokeJob.class);
    }

    @Test
    void runsTheCommandAtTheMergeCommitAndReportsPassed() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(any(Path.class), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 0, "ok", false)));

        processor().pollOnce();

        verify(workspace).cloneExistingBranch(
            "https://github.com/acme/app.git", "main", "c".repeat(40),
            Duration.ofSeconds(120));
        verify(api).finishMergeSmoke(
            1L, JOB_ID, "passed", 0, "ok", null);
        verify(workspace).cleanup();
    }

    @Test
    void reportsAFailedCommandWithoutPublishing() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(any(Path.class), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", 1, "boom", false)));

        processor().pollOnce();

        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("failed"), eq(1), eq("boom"),
            eq("smoke command exited 1"));
    }

    @Test
    void reportsATimedOutCommand() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        when(runner.run(any(Path.class), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm run smoke", -1, "timeout", true)));

        processor().pollOnce();

        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("timed_out"), eq(-1), eq("timeout"),
            eq("smoke command timed out"));
    }

    @Test
    void failsClosedWhenTheJobHasNoBaseBranch() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(", \"base_branch\": null"));

        processor().pollOnce();

        verify(workspace, never()).cloneExistingBranch(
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
        verify(workspace, never()).cloneExistingBranch(
            anyString(), anyString(), anyString(), any());
    }

    @Test
    void reportsAnUnexpectedRunFailure() throws Exception {
        when(api.claimMergeSmoke(1L, 900)).thenReturn(job(""));
        doThrow(new java.io.IOException("clone failed"))
            .when(workspace).cloneExistingBranch(
                anyString(), anyString(), anyString(), any());

        processor().pollOnce();

        verify(api).finishMergeSmoke(
            eq(1L), eq(JOB_ID), eq("failed"), eq(null), eq(null),
            eq("smoke run failed: clone failed"));
    }
}
