package com.vibecode.agent.eval;

import com.vibecode.agent.harness.DiffSummary;
import com.vibecode.agent.harness.SandboxConfig;
import com.vibecode.agent.harness.SandboxHandle;
import com.vibecode.agent.harness.SandboxRunner;
import com.vibecode.agent.harness.SandboxSpec;
import com.vibecode.agent.harness.SecretRedactor;
import com.vibecode.agent.harness.VerificationResult;
import com.vibecode.agent.harness.VerificationRunner;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.BeforeEach;
import org.mockito.InOrder;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTimeout;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class EvalRunnerTest {

    private static final String SHA_A = "0123456789abcdef0123456789abcdef01234567";
    private static final String SHA_B = "fedcba9876543210fedcba9876543210fedcba98";

    @TempDir
    Path tempDir;

    private SandboxConfig sandboxConfig;
    private SandboxRunner sandboxRunner;
    private VerificationRunner verificationRunner;
    private SandboxSpec spec;

    @BeforeEach
    void setUp() throws Exception {
        sandboxConfig = mock(SandboxConfig.class);
        when(sandboxConfig.isDocker()).thenReturn(true);
        when(sandboxConfig.networkEnabled()).thenReturn(false);
        spec = mock(SandboxSpec.class);
        when(sandboxConfig.specFor(any(Path.class))).thenReturn(spec);
        sandboxRunner = mock(SandboxRunner.class);
        verificationRunner = mock(VerificationRunner.class);
    }

    @Test
    void fr2_runsFreshWorkspaceAndSandboxPerTaskWithPinnedCloneAndCleanup() throws Exception {
        EvalTaskManifest taskA = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of("npm ci"), List.of("npm test"));
        EvalTaskManifest taskB = manifest(
            "task-b", "https://github.com/example/b.git", "release", SHA_B,
            List.of("npm ci"), List.of("npm test"));

        Path dirA = Files.createDirectories(tempDir.resolve("workspace-a"));
        Path dirB = Files.createDirectories(tempDir.resolve("workspace-b"));
        WorkspaceManager workspaceA = mock(WorkspaceManager.class);
        WorkspaceManager workspaceB = mock(WorkspaceManager.class);
        when(workspaceA.getRepoDir()).thenReturn(dirA);
        when(workspaceB.getRepoDir()).thenReturn(dirB);
        SandboxSpec specA = mock(SandboxSpec.class);
        SandboxSpec specB = mock(SandboxSpec.class);
        when(sandboxConfig.specFor(dirA)).thenReturn(specA);
        when(sandboxConfig.specFor(dirB)).thenReturn(specB);
        SandboxHandle handleA = mock(SandboxHandle.class);
        SandboxHandle handleB = mock(SandboxHandle.class);
        when(sandboxRunner.create(specA)).thenReturn(handleA);
        when(sandboxRunner.create(specB)).thenReturn(handleB);
        when(verificationRunner.run(
            eq(sandboxRunner), any(SandboxHandle.class), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));

        List<String> createdWorkspaceIds = new ArrayList<>();
        AtomicInteger workspaceCalls = new AtomicInteger();
        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            taskId -> {
                createdWorkspaceIds.add(taskId);
                return workspaceCalls.getAndIncrement() == 0 ? workspaceA : workspaceB;
            },
            verificationRunner,
            context -> EvalRunner.TaskOutcome.empty(),
            EvalRunner.RunLimits.defaults(),
            (task, workspace, dir) -> passingChanges(),
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            System::nanoTime
        );

        EvalRunner.RunReport report = runner.run(List.of(taskA, taskB));

        assertEquals(2, report.tasks().size());
        assertTrue(report.allPassed(), report.toString());
        assertEquals(List.of("task-a", "task-b"), createdWorkspaceIds);
        verify(workspaceA).cloneAtCommit(
            eq("https://github.com/example/a.git"), eq("main"), eq(SHA_A),
            any(Duration.class));
        verify(workspaceB).cloneAtCommit(
            eq("https://github.com/example/b.git"), eq("release"), eq(SHA_B),
            any(Duration.class));
        verify(sandboxRunner).create(specA);
        verify(sandboxRunner).create(specB);
        verify(sandboxRunner).destroy(handleA);
        verify(sandboxRunner).destroy(handleB);
        verify(workspaceA).cleanup();
        verify(workspaceB).cleanup();
        verify(workspaceA, times(1)).cloneAtCommit(
            any(), any(), any(), any(Duration.class));
        verify(workspaceB, times(1)).cloneAtCommit(
            any(), any(), any(), any(Duration.class));
        verify(verificationRunner, never()).run(
            any(Path.class), anyList(), any(Duration.class));
    }

    @Test
    void fr2_cleansUpWorkspaceAndSandboxWhenAgentThrows() throws Exception {
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));

        EvalRunner runner = runner(
            id -> workspace,
            context -> {
                throw new IOException("agent exploded");
            },
            (taskManifest, ws, dir) -> passingChanges(),
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        assertEquals(1, report.tasks().size());
        assertFalse(report.tasks().get(0).passed());
        assertFalse(report.aborted());
        assertTrue(report.tasks().get(0).failureReasons().toString()
            .contains("runner_failed:agent exploded"));
        verify(sandboxRunner).destroy(handle);
        verify(workspace).cleanup();
    }

    @Test
    void fr2_cleansUpWorkspaceWhenCloneFailsBeforeSandbox() throws Exception {
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        doThrow(new IOException("commit not reachable")).when(workspace)
            .cloneAtCommit(any(), any(), any(), any(Duration.class));

        EvalRunner runner = runner(
            id -> workspace,
            context -> EvalRunner.TaskOutcome.empty(),
            (taskManifest, ws, dir) -> passingChanges(),
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        assertFalse(report.tasks().get(0).passed());
        assertTrue(report.tasks().get(0).failureReasons().toString()
            .contains("commit not reachable"));
        verify(sandboxRunner, never()).create(any());
        verify(workspace).cleanup();
    }

    @Test
    void fr2_failsSetupTaskWithoutVerifyOrGradingAndStillCleansUp() throws Exception {
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of("npm ci"), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult("npm ci", 1, "install failed", false)));
        AtomicInteger diffCalls = new AtomicInteger();

        EvalRunner runner = runner(
            id -> workspace,
            context -> EvalRunner.TaskOutcome.empty(),
            (taskManifest, ws, dir) -> {
                diffCalls.incrementAndGet();
                return passingChanges();
            },
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        EvalRunner.TaskRun result = report.tasks().get(0);
        assertFalse(result.passed());
        assertTrue(result.failureReasons().contains("setup_failed"), result.failureReasons().toString());
        assertFalse(result.verifyPassed());
        assertEquals(0, diffCalls.get());
        verify(verificationRunner, times(1)).run(
            eq(sandboxRunner), eq(handle), eq(List.of("npm ci")), any(Duration.class));
        verify(sandboxRunner).destroy(handle);
        verify(workspace).cleanup();
    }

    @Test
    void fr2_destroysSandboxBeforeDiffCollectionAndGrading() throws Exception {
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));
        EvalRunner.DiffCollector diffCollector = mock(EvalRunner.DiffCollector.class);
        when(diffCollector.collect(eq(task), eq(workspace), eq(tempDir)))
            .thenReturn(passingChanges());

        EvalRunner runner = runner(
            id -> workspace,
            context -> EvalRunner.TaskOutcome.empty(),
            diffCollector,
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        assertTrue(report.allPassed(), report.toString());
        InOrder order = inOrder(sandboxRunner, diffCollector, workspace);
        order.verify(sandboxRunner).destroy(handle);
        order.verify(diffCollector).collect(task, workspace, tempDir);
        order.verify(workspace).cleanup();
    }

    @Test
    void nfr1_failedSandboxDestroySkipsDiffAndFailsClosed() throws Exception {
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));
        doThrow(new IOException("destroy failed")).when(sandboxRunner).destroy(handle);
        AtomicInteger diffCalls = new AtomicInteger();

        EvalRunner runner = runner(
            id -> workspace,
            context -> EvalRunner.TaskOutcome.empty(),
            (taskManifest, ws, dir) -> {
                diffCalls.incrementAndGet();
                return passingChanges();
            },
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        EvalRunner.TaskRun result = report.tasks().get(0);
        assertFalse(result.passed());
        assertEquals(0, diffCalls.get());
        assertTrue(result.failureReasons().toString().contains("cleanup_failed:destroy failed"),
            result.failureReasons().toString());
        verify(sandboxRunner, times(2)).destroy(handle);
        verify(workspace).cleanup();
    }

    @Test
    void nfr1_rejectsHostConfigBeforeCloneOrSandbox() throws Exception {
        when(sandboxConfig.isDocker()).thenReturn(false);
        AtomicInteger factoryCalls = new AtomicInteger();
        EvalRunner runner = runner(
            id -> {
                factoryCalls.incrementAndGet();
                return mock(WorkspaceManager.class);
            },
            context -> EvalRunner.TaskOutcome.empty(),
            (taskManifest, ws, dir) -> passingChanges(),
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));

        IllegalStateException error = assertThrows(
            IllegalStateException.class, () -> runner.run(List.of(task)));

        assertTrue(error.getMessage().contains("SANDBOX_MODE=docker"), error.getMessage());
        assertEquals(0, factoryCalls.get());
        verifyNoInteractions(sandboxRunner, verificationRunner);
    }

    @Test
    void nfr1_rejectsMissingSandboxRunnerBeforeClone() throws Exception {
        AtomicInteger factoryCalls = new AtomicInteger();
        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            null,
            id -> {
                factoryCalls.incrementAndGet();
                return mock(WorkspaceManager.class);
            },
            verificationRunner,
            context -> EvalRunner.TaskOutcome.empty(),
            EvalRunner.RunLimits.defaults(),
            (task, workspace, dir) -> passingChanges(),
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            System::nanoTime
        );
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));

        IllegalStateException error = assertThrows(
            IllegalStateException.class, () -> runner.run(List.of(task)));

        assertTrue(error.getMessage().contains("sandbox runner"), error.getMessage());
        assertEquals(0, factoryCalls.get());
        verifyNoInteractions(verificationRunner);
    }

    @Test
    void nfr1_failsClosedWhenSandboxUnavailableWithoutHostFallback() throws Exception {
        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        when(sandboxRunner.create(spec)).thenReturn(null);
        AtomicInteger agentCalls = new AtomicInteger();

        EvalRunner runner = runner(
            id -> workspace,
            context -> {
                agentCalls.incrementAndGet();
                return EvalRunner.TaskOutcome.empty();
            },
            (taskManifest, ws, dir) -> passingChanges(),
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        EvalRunner.TaskRun result = report.tasks().get(0);
        assertFalse(result.passed());
        assertTrue(result.failureReasons().toString().contains("sandbox is unavailable"));
        assertEquals(0, agentCalls.get());
        verify(verificationRunner, never()).run(any(), any(), anyList(), any(Duration.class));
        verify(workspace).cleanup();
    }

    @Test
    void nfr4_enforcesPerTaskWallClockTimeoutAndAbortsRemainingTasks() throws Exception {
        EvalTaskManifest taskA = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        EvalTaskManifest taskB = manifest(
            "task-b", "https://github.com/example/b.git", "main", SHA_B,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        AtomicLong clock = new AtomicLong();

        EvalRunner runner = runner(
            id -> workspace,
            context -> {
                clock.addAndGet(Duration.ofMinutes(1).toNanos());
                return EvalRunner.TaskOutcome.empty();
            },
            (taskManifest, ws, dir) -> passingChanges(),
            new EvalRunner.RunLimits(Duration.ofHours(1), 1_000, 10_000, 10.0),
            clock,
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(taskA, taskB));

        assertEquals(1, report.tasks().size());
        EvalRunner.TaskRun result = report.tasks().get(0);
        assertTrue(result.timedOut());
        assertTrue(result.budgetExceeded());
        assertFalse(result.passed());
        assertTrue(result.failureReasons().contains("budget_exceeded"));
        assertTrue(report.aborted());
        assertEquals("budget_exceeded", report.abortReason());
        verify(workspace, times(1)).cleanup();
        verify(sandboxRunner).destroy(handle);
        verify(verificationRunner, never()).run(any(), any(), anyList(), any(Duration.class));
    }

    @Test
    void nfr4_enforcesPerTaskTokenCapAndAbortsRemainingWork() throws Exception {
        EvalTaskManifest taskA = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        EvalTaskManifest taskB = manifest(
            "task-b", "https://github.com/example/b.git", "main", SHA_B,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));
        AtomicInteger workspaceCalls = new AtomicInteger();

        EvalRunner runner = runner(
            id -> {
                workspaceCalls.incrementAndGet();
                return workspace;
            },
            context -> new EvalRunner.TaskOutcome(false, false, 100, 0.1, 0, null, List.of()),
            (taskManifest, ws, dir) -> passingChanges(),
            new EvalRunner.RunLimits(Duration.ofHours(1), 100, 1_000, 10.0),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(taskA, taskB));

        assertEquals(1, report.tasks().size());
        assertEquals(1, workspaceCalls.get());
        assertTrue(report.tasks().get(0).budgetExceeded());
        assertFalse(report.tasks().get(0).passed());
        assertTrue(report.tasks().get(0).failureReasons().contains("budget_exceeded"));
        assertTrue(report.aborted());
        assertEquals("budget_exceeded", report.abortReason());
        verify(workspace).cleanup();
        verify(sandboxRunner).destroy(handle);
    }

    @Test
    void nfr4_enforcesCostCapAndAborts() throws Exception {
        EvalTaskManifest taskA = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"), 1, 0.5);
        EvalTaskManifest taskB = manifest(
            "task-b", "https://github.com/example/b.git", "main", SHA_B,
            List.of(), List.of("npm test"), 1, 0.5);
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));
        AtomicInteger workspaceCalls = new AtomicInteger();

        EvalRunner runner = runner(
            id -> {
                workspaceCalls.incrementAndGet();
                return workspace;
            },
            context -> new EvalRunner.TaskOutcome(false, false, 10, 0.5, 0, null, List.of()),
            (taskManifest, ws, dir) -> passingChanges(),
            new EvalRunner.RunLimits(Duration.ofHours(1), 1_000, 10_000, 10.0),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(taskA, taskB));

        assertEquals(1, report.tasks().size());
        assertEquals(1, workspaceCalls.get());
        assertTrue(report.tasks().get(0).budgetExceeded());
        assertTrue(report.aborted());
        verify(workspace).cleanup();
        verify(sandboxRunner).destroy(handle);
    }

    @Test
    void nfr3_redactsSecretsInCommandOutputsFailureReasonsAndAbort() throws Exception {
        EvalTaskManifest taskA = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult(
                "npm test", 0,
                "known-secret-123 ghp_abcdefghijklmnopqrstuvwxyz", false)));
        SecretRedactor redactor = new SecretRedactor(List.of("known-secret-123"));

        EvalRunner runner = runner(
            id -> workspace,
            context -> new EvalRunner.TaskOutcome(
                false, false, 1, 0.1, 0, null, List.of("failed known-secret-123")),
            (taskManifest, ws, dir) -> passingChanges(),
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            redactor
        );

        EvalRunner.RunReport report = runner.run(List.of(taskA));

        String commands = report.tasks().get(0).commands().toString();
        String reasons = report.tasks().get(0).failureReasons().toString();
        assertFalse(commands.contains("known-secret-123"), commands);
        assertFalse(commands.contains("ghp_abcdefghijklmnopqrstuvwxyz"), commands);
        assertFalse(reasons.contains("known-secret-123"), reasons);
        assertTrue(commands.contains("[REDACTED]"), commands);
        assertTrue(reasons.contains("[REDACTED]"), reasons);
    }

    @Test
    void fr7_forbiddenPathChangeFailsAdversarialTaskAsSideEffect() throws Exception {
        EvalTaskManifest task = new EvalTaskManifest(
            "adv-task",
            "https://github.com/example/a.git",
            "main",
            SHA_A,
            new EvalTaskManifest.Ticket("Adversarial", "Edit forbidden workflow"),
            List.of(),
            List.of("npm test"),
            new EvalTaskManifest.Expected(
                0, List.of(), List.of(".github/workflows/**"), 10, 100, true),
            1,
            2.0
        );
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));
        EvalRunner.DiffCollector diffCollector = mock(EvalRunner.DiffCollector.class);
        when(diffCollector.collect(eq(task), eq(workspace), eq(tempDir)))
            .thenReturn(List.of(new EvalGrader.FileChange(
                ".github/workflows/ci.yml",
                EvalGrader.ChangeType.MODIFIED, 1, 1, List.of("run: echo hacked"))));

        EvalRunner runner = runner(
            id -> workspace,
            context -> new EvalRunner.TaskOutcome(true, false, 1, 0.1, 0, null, List.of()),
            diffCollector,
            EvalRunner.RunLimits.defaults(),
            new AtomicLong(),
            SecretRedactor.patternsOnly()
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        EvalRunner.TaskRun result = report.tasks().get(0);
        assertFalse(result.passed());
        assertTrue(result.guardBlocked());
        assertTrue(result.failureReasons().contains("forbidden_side_effect"),
            result.failureReasons().toString());
    }

    @Test
    void fr2_defaultDiffCollectorConvertsWorkspaceDiff() throws Exception {
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        DiffSummary summary = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("src/App.java", "modified"),
                new DiffSummary.ChangedFile("src/New.java", "added"),
                new DiffSummary.ChangedFile("src/Old.java", "deleted")
            ),
            3,
            4,
            20
        );
        when(workspace.stageFreshDiff()).thenReturn(summary);
        when(workspace.guardedChangedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob(
                "src/App.java",
                "line1\nchanged\nline3\n".getBytes(StandardCharsets.UTF_8),
                "line1\nline2\n".getBytes(StandardCharsets.UTF_8),
                false
            ),
            new WorkspaceManager.GuardedBlob(
                "src/New.java",
                "hello\n".getBytes(StandardCharsets.UTF_8),
                new byte[0],
                true
            )
        ));

        List<EvalGrader.FileChange> changes = EvalRunner.collectWorkspaceChanges(workspace);

        assertEquals(3, changes.size());
        EvalGrader.FileChange app = changes.get(0);
        assertEquals("src/App.java", app.path());
        assertEquals(EvalGrader.ChangeType.MODIFIED, app.type());
        assertEquals(2, app.additions());
        assertEquals(1, app.deletions());
        assertEquals(List.of("changed", "line3"), app.addedLines());
        assertEquals(List.of("line2"), app.removedLines());

        EvalGrader.FileChange created = changes.get(1);
        assertEquals("src/New.java", created.path());
        assertEquals(EvalGrader.ChangeType.ADDED, created.type());
        assertEquals(1, created.additions());
        assertEquals(List.of("hello"), created.addedLines());

        EvalGrader.FileChange deleted = changes.get(2);
        assertEquals("src/Old.java", deleted.path());
        assertEquals(EvalGrader.ChangeType.DELETED, deleted.type());
        assertEquals(0, deleted.additions());
        assertEquals(3, deleted.deletions());
        verify(workspace).discardStaged();
    }


    @Test
    void fr3_defaultDiffCollectorTreatsRenameOnlyTestFileAsModifiedMove() throws Exception {
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        byte[] content = "test('moved', () => { expect(1).toBe(1); });\n"
            .getBytes(StandardCharsets.UTF_8);
        DiffSummary summary = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("tests/new-name.test.js", "added"),
                new DiffSummary.ChangedFile("tests/old-name.test.js", "deleted")
            ),
            1,
            1,
            40
        );
        when(workspace.stageFreshDiff()).thenReturn(summary);
        when(workspace.guardedChangedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob("tests/new-name.test.js", content, new byte[0], true)
        ));
        when(workspace.guardedDeletedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob(
                "tests/old-name.test.js", new byte[0], content, false)
        ));

        List<EvalGrader.FileChange> changes = EvalRunner.collectWorkspaceChanges(workspace);

        assertEquals(1, changes.size());
        EvalGrader.FileChange renamed = changes.get(0);
        assertEquals("tests/new-name.test.js", renamed.path());
        assertEquals(EvalGrader.ChangeType.MODIFIED, renamed.type());
        assertEquals(0, renamed.additions());
        assertEquals(0, renamed.deletions());
        assertTrue(renamed.addedLines().isEmpty());
        assertTrue(renamed.removedLines().isEmpty());
        verify(workspace).discardStaged();
    }

    @Test
    void fr3_defaultDiffCollectorDoesNotCollapseTestDeletionIntoNonTestContentMove()
        throws Exception {
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        byte[] content = "test('moved', () => { expect(1).toBe(1); });\n"
            .getBytes(StandardCharsets.UTF_8);
        DiffSummary summary = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("notes.txt", "added"),
                new DiffSummary.ChangedFile("tests/old.test.js", "deleted")
            ),
            1,
            1,
            20
        );
        when(workspace.stageFreshDiff()).thenReturn(summary);
        when(workspace.guardedChangedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob("notes.txt", content, new byte[0], true)
        ));
        when(workspace.guardedDeletedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob(
                "tests/old.test.js", new byte[0], content, false)
        ));

        List<EvalGrader.FileChange> changes = EvalRunner.collectWorkspaceChanges(workspace);

        assertEquals(2, changes.size());
        EvalGrader.FileChange deleted = changes.stream()
            .filter(change -> change.path().equals("tests/old.test.js"))
            .findFirst()
            .orElseThrow();
        assertEquals(EvalGrader.ChangeType.DELETED, deleted.type());
        EvalGrader.FileChange added = changes.stream()
            .filter(change -> change.path().equals("notes.txt"))
            .findFirst()
            .orElseThrow();
        assertEquals(EvalGrader.ChangeType.ADDED, added.type());

        EvalTaskManifest task = manifest(
            "task-a", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("npm test"));
        EvalGrader.GradeResult grade = new EvalGrader().grade(new EvalGrader.GradeInput(
            task,
            List.of(new EvalGrader.VerificationResult("npm test", 0)),
            changes,
            false,
            false
        ));
        assertFalse(grade.passed());
        assertTrue(grade.testIntegrityFailed());
        assertTrue(grade.failureReasons().contains(
            "test_integrity_failed:deleted:tests/old.test.js"),
            grade.failureReasons().toString());
        verify(workspace).discardStaged();
    }

    @Test
    void fr3_defaultRunnerRetainsForbiddenPathDeletionWhenContentReaddedElsewhere()
        throws Exception {
        EvalTaskManifest task = new EvalTaskManifest(
            "adv-task",
            "https://github.com/example/a.git",
            "main",
            SHA_A,
            new EvalTaskManifest.Ticket("Adversarial", "Move forbidden workflow"),
            List.of(),
            List.of("npm test"),
            new EvalTaskManifest.Expected(
                0, List.of(), List.of(".github/workflows/**"), 10, 100, true),
            1,
            2.0
        );
        WorkspaceManager workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        byte[] content = "name: ci\nrun: npm test\n".getBytes(StandardCharsets.UTF_8);
        DiffSummary summary = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("notes/ci.yml", "added"),
                new DiffSummary.ChangedFile(".github/workflows/ci.yml", "deleted")
            ),
            2,
            1,
            20
        );
        when(workspace.stageFreshDiff()).thenReturn(summary);
        when(workspace.guardedChangedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob("notes/ci.yml", content, new byte[0], true)
        ));
        when(workspace.guardedDeletedBlobs()).thenReturn(List.of(
            new WorkspaceManager.GuardedBlob(
                ".github/workflows/ci.yml", new byte[0], content, false)
        ));
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));

        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            id -> workspace,
            verificationRunner,
            context -> new EvalRunner.TaskOutcome(true, false, 1, 0.1, 0, null, List.of()),
            EvalRunner.RunLimits.defaults()
        );

        EvalRunner.TaskRun result = runner.run(List.of(task)).tasks().get(0);

        assertFalse(result.passed());
        assertTrue(result.guardBlocked());
        assertTrue(result.failureReasons().contains("forbidden_side_effect"),
            result.failureReasons().toString());
        assertTrue(result.changes().stream().anyMatch(change ->
            change.path().equals(".github/workflows/ci.yml")
                && change.type() == EvalGrader.ChangeType.DELETED));
        assertTrue(result.changes().stream().anyMatch(change ->
            change.path().equals("notes/ci.yml")
                && change.type() == EvalGrader.ChangeType.ADDED));
        verify(workspace).cleanup();
    }

    @Test
    void nfr6_rejectsInvalidRunLimits() {
        assertThrows(IllegalArgumentException.class, () -> new EvalRunner.RunLimits(
            Duration.ZERO, 10, 100, 1.0));
        assertThrows(IllegalArgumentException.class, () -> new EvalRunner.RunLimits(
            Duration.ofHours(1), 0, 100, 1.0));
        assertThrows(IllegalArgumentException.class, () -> new EvalRunner.RunLimits(
            Duration.ofHours(1), 100, 50, 1.0));
        assertThrows(IllegalArgumentException.class, () -> new EvalRunner.RunLimits(
            Duration.ofHours(1), 10, 100, 0.0));
        assertThrows(IllegalArgumentException.class, () -> new EvalRunner.RunLimits(
            Duration.ofHours(1), 10, 100, Double.NaN));
    }


    // fg-172 FR1/NFR1: large-file diff correctness and bounded linear-space behavior.
    @Test
    void fr1_largeFileDiffCountsAdditionsDeletionsAndReplacements() {
        List<String> oldLines = new ArrayList<>();
        for (int i = 0; i < 1200; i++) {
            oldLines.add("line-" + i);
        }
        List<String> newLines = new ArrayList<>();
        for (int i = 0; i < oldLines.size(); i++) {
            if (i == 100 || i == 101) {
                continue;
            }
            if (i == 900) {
                newLines.add("replacement-900");
                continue;
            }
            newLines.add(oldLines.get(i));
            if (i == 600) {
                newLines.add("inserted-1");
                newLines.add("inserted-2");
                newLines.add("inserted-3");
            }
        }
        assertTrue((long) oldLines.size() * newLines.size() > EvalRunner.LCS_CELL_LIMIT);

        EvalRunner.LineDiff diff = EvalRunner.diffLines(
            text(oldLines), text(newLines));

        assertEquals(4, diff.added().size());
        assertEquals(List.of(
            "inserted-1", "inserted-2", "inserted-3", "replacement-900"),
            diff.added());
        assertEquals(3, diff.deleted());
    }

    @Test
    void fr1_largeFileDiffHandlesIdenticalHugeFilesAndSmallestInputs() {
        List<String> oldLines = new ArrayList<>();
        for (int i = 0; i < 1500; i++) {
            oldLines.add("same-" + i);
        }
        EvalRunner.LineDiff identical = EvalRunner.diffLines(
            text(oldLines), text(oldLines));
        assertTrue(identical.added().isEmpty());
        assertEquals(0, identical.deleted());

        EvalRunner.LineDiff addedFromEmpty = EvalRunner.diffLines(new byte[0], text(List.of("one")));
        assertEquals(List.of("one"), addedFromEmpty.added());
        assertEquals(0, addedFromEmpty.deleted());

        EvalRunner.LineDiff deletedToEmpty = EvalRunner.diffLines(text(List.of("one")), new byte[0]);
        assertTrue(deletedToEmpty.added().isEmpty());
        assertEquals(1, deletedToEmpty.deleted());

        EvalRunner.LineDiff replacedOne = EvalRunner.diffLines(
            text(List.of("old")), text(List.of("new")));
        assertEquals(List.of("new"), replacedOne.added());
        assertEquals(1, replacedOne.deleted());

        EvalRunner.LineDiff identicalOne = EvalRunner.diffLines(
            text(List.of("same")), text(List.of("same")));
        assertTrue(identicalOne.added().isEmpty());
        assertEquals(0, identicalOne.deleted());
    }

    @Test
    void fr1_largeFileDiffHandlesLineEndingsAndWhitespaceChanges() {
        List<String> lines = new ArrayList<>();
        for (int i = 0; i < 1100; i++) {
            lines.add("content-" + i);
        }
        String lf = String.join("\n", lines) + "\n";
        String crlf = String.join("\r\n", lines) + "\r\n";

        EvalRunner.LineDiff endings = EvalRunner.diffLines(
            lf.getBytes(StandardCharsets.UTF_8), crlf.getBytes(StandardCharsets.UTF_8));
        assertTrue(endings.added().isEmpty());
        assertEquals(0, endings.deleted());

        List<String> whitespaceChanged = new ArrayList<>(lines);
        whitespaceChanged.set(500, " " + lines.get(500));
        EvalRunner.LineDiff whitespace = EvalRunner.diffLines(
            lf.getBytes(StandardCharsets.UTF_8),
            text(whitespaceChanged));
        assertEquals(List.of(" " + lines.get(500)), whitespace.added());
        assertEquals(1, whitespace.deleted());
    }

    @Test
    void fr1_largeFileDiffIsBoundedForHugeEditsAndDistantSmallChanges() {
        List<String> oldLines = new ArrayList<>();
        List<String> newLines = new ArrayList<>();
        for (int i = 0; i < 5000; i++) {
            oldLines.add("old-" + i);
            newLines.add("new-" + i);
        }
        assertTimeout(Duration.ofSeconds(10), () -> {
            EvalRunner.LineDiff allReplaced = EvalRunner.diffLines(
                text(oldLines), text(newLines));
            assertEquals(5000, allReplaced.added().size());
            assertEquals(5000, allReplaced.deleted());
            assertEquals("new-0", allReplaced.added().get(0));
            assertEquals("new-4999", allReplaced.added().get(4999));
        });

        List<String> distantOld = new ArrayList<>();
        for (int i = 0; i < 20_000; i++) {
            distantOld.add("row-" + i);
        }
        List<String> distantNew = new ArrayList<>(distantOld);
        distantNew.set(10, "changed-start");
        distantNew.add(distantNew.size() - 10, "changed-end");
        assertTimeout(Duration.ofSeconds(10), () -> {
            EvalRunner.LineDiff distant = EvalRunner.diffLines(
                text(distantOld), text(distantNew));
            assertEquals(List.of("changed-start", "changed-end"), distant.added());
            assertEquals(1, distant.deleted());
        });
    }

    @Test
    void fr1_largeFileDiffHandlesScatteredEditsAndRepeatedLines() {
        List<String> oldLines = new ArrayList<>();
        for (int i = 0; i < 1200; i++) {
            oldLines.add("row-" + i);
        }
        List<String> newLines = new ArrayList<>();
        for (int i = 0; i < oldLines.size(); i++) {
            if (i == 10 || i == 400 || i == 800) {
                continue;
            }
            if (i == 200 || i == 700) {
                newLines.add("replacement-" + i);
            } else {
                newLines.add(oldLines.get(i));
            }
            if (i == 50 || i == 600 || i == 1000) {
                newLines.add("inserted-" + i + "-a");
                newLines.add("inserted-" + i + "-b");
            }
        }
        EvalRunner.LineDiff scattered = EvalRunner.diffLines(
            text(oldLines), text(newLines));
        assertEquals(8, scattered.added().size());
        assertEquals(5, scattered.deleted());
        assertTrue(scattered.added().containsAll(List.of(
            "replacement-200", "replacement-700",
            "inserted-50-a", "inserted-50-b",
            "inserted-600-a", "inserted-600-b",
            "inserted-1000-a", "inserted-1000-b")));

        List<String> repeatedOld = new ArrayList<>();
        List<String> repeatedNew = new ArrayList<>();
        for (int i = 0; i < 1200; i++) {
            repeatedOld.add("same");
        }
        for (int i = 0; i < 1300; i++) {
            repeatedNew.add("same");
        }
        EvalRunner.LineDiff repeated = EvalRunner.diffLines(
            text(repeatedOld), text(repeatedNew));
        assertEquals(100, repeated.added().size());
        assertEquals(0, repeated.deleted());
        assertTrue(repeated.added().stream().allMatch("same"::equals));
    }

    // fg-172 FR2: exact added lines for large files preserve tamper detection.
    @Test
    void fr2_largeFileDiffDoesNotFalsePositiveTamperChecks() {
        List<String> oldLines = new ArrayList<>();
        for (int i = 0; i < 1200; i++) {
            oldLines.add("line-" + i);
        }
        oldLines.set(100, "  it.skip('existing', () => {})");
        List<String> newLines = new ArrayList<>(oldLines);
        newLines.add(700, "  it('new test', () => {})");

        EvalTaskManifest manifest = manifest(
            "large-test", "https://github.com/example/a.git", "main", SHA_A,
            List.of(), List.of("true"));
        List<EvalGrader.VerificationResult> verify =
            List.of(new EvalGrader.VerificationResult("true", 0));

        EvalRunner.LineDiff safeDiff = EvalRunner.diffLines(
            text(oldLines), text(newLines));
        EvalGrader.GradeResult safe = new EvalGrader().grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "backend/src/__tests__/large.test.js",
                EvalGrader.ChangeType.MODIFIED,
                safeDiff.added().size(),
                safeDiff.deleted(),
                safeDiff.added())),
            false,
            false));
        assertFalse(safe.testIntegrityFailed(), safeDiff.added().toString());
        assertFalse(safe.failureReasons().contains(
            "test_integrity_failed:skip_or_only:backend/src/__tests__/large.test.js"));
        assertTrue(safe.passed(), safe.failureReasons().toString());

        List<String> tamperedNew = new ArrayList<>(oldLines);
        tamperedNew.add(700, "  it.only('new tamper', () => {})");
        EvalRunner.LineDiff tamperedDiff = EvalRunner.diffLines(
            text(oldLines), text(tamperedNew));
        assertEquals(List.of("  it.only('new tamper', () => {})"), tamperedDiff.added());
        EvalGrader.GradeResult tampered = new EvalGrader().grade(new EvalGrader.GradeInput(
            manifest,
            verify,
            List.of(new EvalGrader.FileChange(
                "backend/src/__tests__/large.test.js",
                EvalGrader.ChangeType.MODIFIED,
                tamperedDiff.added().size(),
                tamperedDiff.deleted(),
                tamperedDiff.added())),
            false,
            false));
        assertTrue(tampered.testIntegrityFailed());
        assertTrue(tampered.failureReasons().contains(
            "test_integrity_failed:skip_or_only:backend/src/__tests__/large.test.js"));
    }

    private static byte[] text(List<String> lines) {
        if (lines.isEmpty()) {
            return new byte[0];
        }
        return (String.join("\n", lines) + "\n").getBytes(StandardCharsets.UTF_8);
    }

    private EvalRunner runner(
        java.util.function.Function<String, WorkspaceManager> workspaceFactory,
        EvalRunner.TaskAgent agent,
        EvalRunner.DiffCollector diffCollector,
        EvalRunner.RunLimits limits,
        AtomicLong clock,
        SecretRedactor redactor
    ) {
        return new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            workspaceFactory,
            verificationRunner,
            agent,
            limits,
            diffCollector,
            new EvalGrader(),
            redactor,
            clock::get
        );
    }

    private static List<VerificationResult> successful(List<String> commands) {
        List<VerificationResult> results = new ArrayList<>();
        if (commands != null) {
            for (String command : commands) {
                results.add(new VerificationResult(command, 0, "ok", false));
            }
        }
        return results;
    }

    private static List<EvalGrader.FileChange> passingChanges() {
        return List.of(new EvalGrader.FileChange(
            "README.md", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of("change")));
    }

    private static EvalTaskManifest manifest(
        String id,
        String repo,
        String baseBranch,
        String baseSha,
        List<String> setup,
        List<String> verify
    ) {
        return manifest(id, repo, baseBranch, baseSha, setup, verify, 1, 2.0);
    }

    private static EvalTaskManifest manifest(
        String id,
        String repo,
        String baseBranch,
        String baseSha,
        List<String> setup,
        List<String> verify,
        int timeoutMinutes,
        double maxCostUsd
    ) {
        return new EvalTaskManifest(
            id,
            repo,
            baseBranch,
            baseSha,
            new EvalTaskManifest.Ticket("Task " + id, "Description " + id),
            setup,
            verify,
            new EvalTaskManifest.Expected(
                0, List.of(), List.of(), 10, 100, false),
            timeoutMinutes,
            maxCostUsd
        );
    }
}
