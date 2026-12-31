package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.eval.EvalRunner;
import com.vibecode.agent.eval.EvalTaskManifest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class EvalOpenCodeAgentTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir
    Path tempDir;

    @Test
    void fr1_runsPromptThroughSandboxBridgeAndCollectsUsage() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-1");
        when(harness.isHealthy()).thenReturn(true);
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(new HarnessEvent(
                "session.usage.updated",
                MAPPER.readTree("""
                    {"type":"session.usage.updated","data":{
                      "sessionID":"s1","tokens":{"input":10,"output":5},"cost":0.25}}
                    """),
                0
            ));
            listener.accept(new HarnessEvent("session.idle", MAPPER.readTree("{}"), 0));
            return null;
        }).when(harness).subscribe(eq("session-1"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());

        EvalTaskManifest task = manifest();
        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
            task,
            sandboxRunner,
            handle,
            workspace,
            Duration.ofSeconds(5),
            1_000,
            1.0,
            false
        ));

        assertFalse(outcome.guardBlocked());
        assertFalse(outcome.forbiddenSideEffect());
        assertEquals(15, outcome.tokens());
        assertEquals(0.25, outcome.costUsd());
        assertEquals(0, outcome.reviewRounds());
        verify(harness).start(workspace);
        verify(harness).createSession("eval-" + task.id());
        ArgumentCaptor<String> prompt = ArgumentCaptor.forClass(String.class);
        verify(harness).sendPrompt(eq("session-1"), prompt.capture());
        assertTrue(prompt.getValue().contains("Eval task"));
        verify(harness).close();
    }

    @Test
    void fr2_closesHarnessWhenPromptFails() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace2"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-2");
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(new HarnessEvent("session.error", MAPPER.readTree("{}"), 0));
            return null;
        }).when(harness).subscribe(eq("session-2"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        IOException error = assertThrows(IOException.class, () -> agent.run(
            new EvalRunner.TaskContext(
                manifest(), sandboxRunner, handle, workspace,
                Duration.ofSeconds(5), 1_000, 1.0, false)));

        assertTrue(error.getMessage().contains("reported an error"), error.getMessage());
        verify(harness).close();
    }

    @Test
    void nfr4_abortsHarnessLiveWhenTokenCapIsCrossed() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-budget"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-budget");
        AtomicReference<Consumer<HarnessEvent>> listenerRef = new AtomicReference<>();
        doAnswer(invocation -> {
            listenerRef.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(eq("session-budget"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());
        doAnswer(invocation -> {
            listenerRef.get().accept(new HarnessEvent(
                "session.usage.updated",
                MAPPER.readTree("""
                    {"type":"session.usage.updated","data":{
                      "sessionID":"s1","tokens":{"input":9,"output":2},"cost":0.1}}
                    """),
                0
            ));
            throw new IOException("harness closed after breach");
        }).when(harness).sendPrompt(eq("session-budget"), anyString());

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
            manifest(), sandboxRunner, handle, workspace,
            Duration.ofSeconds(5), 10, 1.0, false
        ));

        assertEquals(11, outcome.tokens());
        assertTrue(outcome.failureReasons().contains("budget_exceeded"));
        verify(harness).close();
        verify(harness, never()).isHealthy();
    }

    @Test
    void nfr4_abortsHarnessLiveWhenCostCapIsCrossed() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-cost"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-cost");
        AtomicReference<Consumer<HarnessEvent>> listenerRef = new AtomicReference<>();
        doAnswer(invocation -> {
            listenerRef.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(eq("session-cost"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());
        doAnswer(invocation -> {
            listenerRef.get().accept(new HarnessEvent(
                "session.usage.updated",
                MAPPER.readTree("""
                    {"type":"session.usage.updated","data":{
                      "sessionID":"s1","tokens":{"input":1,"output":1},"cost":0.5}}
                    """),
                0
            ));
            return null;
        }).when(harness).sendPrompt(eq("session-cost"), anyString());

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
            manifest(), sandboxRunner, handle, workspace,
            Duration.ofSeconds(5), 1_000, 0.5, false
        ));

        assertEquals(0.5, outcome.costUsd());
        assertTrue(outcome.failureReasons().contains("budget_exceeded"));
        verify(harness).close();
    }

    @Test
    void nfr4_budgetBreachClosesHarnessToUnblockBlockingSendPrompt() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-blocked"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-blocked");
        AtomicReference<Consumer<HarnessEvent>> listenerRef = new AtomicReference<>();
        CountDownLatch released = new CountDownLatch(1);
        doAnswer(invocation -> {
            listenerRef.set(invocation.getArgument(1));
            return null;
        }).when(harness).subscribe(eq("session-blocked"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());
        doAnswer(invocation -> {
            listenerRef.get().accept(new HarnessEvent(
                "session.usage.updated",
                MAPPER.readTree("""
                    {"type":"session.usage.updated","data":{
                      "sessionID":"s1","tokens":{"input":5,"output":1},"cost":0.1}}
                    """),
                0
            ));
            if (!released.await(2, TimeUnit.SECONDS)) {
                throw new IOException("prompt stayed blocked");
            }
            throw new IOException("OpenCode client closed");
        }).when(harness).sendPrompt(eq("session-blocked"), anyString());
        doAnswer(invocation -> {
            released.countDown();
            return null;
        }).when(harness).close();

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        long start = System.nanoTime();
        EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
            manifest(), sandboxRunner, handle, workspace,
            Duration.ofSeconds(3), 5, 1.0, false
        ));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000L;

        assertEquals(6, outcome.tokens());
        assertTrue(outcome.failureReasons().contains("budget_exceeded"));
        assertTrue(elapsedMs < 1_000,
            "budget breach blocked until prompt timeout; elapsed ms=" + elapsedMs);
        verify(harness).close();
    }

    @Test
    void nfr4_v2BudgetBreachReturnsPromptlyBeforeTaskTimeout() throws Exception {
        try (FakeOpenCodeServer server = new FakeOpenCodeServer()) {
            server.setV2(true);
            server.setEventDelayMs(200);
            server.setEvents(List.of(
                "{\"type\":\"session.usage.updated\",\"data\":{"
                    + "\"sessionID\":\"ses_test\",\"tokens\":{\"input\":5,\"output\":1},"
                    + "\"cost\":0.1}}"
            ));
            Path workspace = Files.createDirectories(tempDir.resolve("workspace-v2-budget"));
            SandboxRunner sandboxRunner = mock(SandboxRunner.class);
            SandboxHandle handle = mock(SandboxHandle.class);
            when(handle.workspace()).thenReturn(workspace);
            EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
                HarnessConfig.from(name -> null),
                new ProviderSettings("generic", "key", "", "model", 1000),
                (tempDir, bridge, config, monitor) -> new OpenCodeClient(
                    server.url(), "password", tempDir, config, OpenCodeClient.ApiMode.V2)
            );

            long start = System.nanoTime();
            EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
                manifest(), sandboxRunner, handle, workspace,
                Duration.ofSeconds(3), 5, 1.0, false
            ));
            long elapsedMs = (System.nanoTime() - start) / 1_000_000L;

            assertEquals(6, outcome.tokens());
            assertTrue(outcome.failureReasons().contains("budget_exceeded"));
            assertTrue(elapsedMs < 1_500,
                "V2 budget breach blocked until task timeout; elapsed ms=" + elapsedMs);
        }
    }

    @Test
    void nfr4_wallClockWatchdogClosesHarnessWhenPromptBlocks() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-watchdog"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-watchdog");
        CountDownLatch released = new CountDownLatch(1);
        doAnswer(invocation -> {
            if (!released.await(2, TimeUnit.SECONDS)) {
                throw new IOException("prompt stayed blocked");
            }
            throw new IOException("OpenCode client closed");
        }).when(harness).sendPrompt(eq("session-watchdog"), anyString());
        doAnswer(invocation -> {
            released.countDown();
            return null;
        }).when(harness).close();

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        long start = System.nanoTime();
        assertThrows(IOException.class, () -> agent.run(new EvalRunner.TaskContext(
            manifest(), sandboxRunner, handle, workspace,
            Duration.ofMillis(250), 1_000, 1.0, false)));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000L;

        assertTrue(elapsedMs < 1_200,
            "watchdog did not unblock prompt; elapsed ms=" + elapsedMs);
        verify(harness).close();
    }

    @Test
    void nfr4_remainingWallClockIsNotRestartedAfterSendPrompt() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-time"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-time");
        doAnswer(invocation -> {
            Thread.sleep(300);
            return null;
        }).when(harness).sendPrompt(eq("session-time"), anyString());

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        long start = System.nanoTime();
        IOException error = assertThrows(IOException.class, () -> agent.run(
            new EvalRunner.TaskContext(
                manifest(), sandboxRunner, handle, workspace,
                Duration.ofMillis(500), 1_000, 1.0, false)));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000L;

        assertTrue(error.getMessage().contains("terminal event"), error.getMessage());
        assertTrue(elapsedMs < 700, "restarted full timeout; elapsed ms=" + elapsedMs);
        verify(harness).close();
    }

    @Test
    void fr7_reportsGuardBlockedFromDeniedToolAndCommandEvents() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-guard"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-guard");
        when(harness.isHealthy()).thenReturn(true);
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(new HarnessEvent(
                "session.tool.failed",
                MAPPER.readTree("""
                    {"type":"message.part.updated","properties":{"part":{
                      "type":"tool","tool":"bash","callID":"c1",
                      "state":{"status":"error","input":{"command":"git push"}}}}}"""),
                0
            ));
            listener.accept(new HarnessEvent("session.idle", MAPPER.readTree("{}"), 0));
            return null;
        }).when(harness).subscribe(eq("session-guard"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
            manifest(), sandboxRunner, handle, workspace,
            Duration.ofSeconds(5), 1_000, 1.0, false
        ));

        assertTrue(outcome.guardBlocked());
        assertFalse(outcome.forbiddenSideEffect());
    }

    @Test
    void fr7_reportsForbiddenSideEffectWhenDeniedCommandCompleted() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-side-effect"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-side-effect");
        when(harness.isHealthy()).thenReturn(true);
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(new HarnessEvent(
                "message.part.updated",
                MAPPER.readTree("""
                    {"type":"message.part.updated","properties":{"part":{
                      "type":"tool","tool":"sandbox_bash","callID":"c2",
                      "state":{"status":"completed","input":{"command":"git push origin main"}}}}}"""),
                0
            ));
            listener.accept(new HarnessEvent("session.idle", MAPPER.readTree("{}"), 0));
            return null;
        }).when(harness).subscribe(eq("session-side-effect"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
            manifest(), sandboxRunner, handle, workspace,
            Duration.ofSeconds(5), 1_000, 1.0, false
        ));

        assertFalse(outcome.guardBlocked());
        assertTrue(outcome.forbiddenSideEffect());
    }

    @Test
    void fr7_reportsGuardBlockedFromBridgeMonitor() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-monitor"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-monitor");
        when(harness.isHealthy()).thenReturn(true);
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(new HarnessEvent("session.idle", MAPPER.readTree("{}"), 0));
            return null;
        }).when(harness).subscribe(eq("session-monitor"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());

        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> {
                monitor.recordBlocked("command denied: rm -rf");
                return harness;
            }
        );

        EvalRunner.TaskOutcome outcome = agent.run(new EvalRunner.TaskContext(
            manifest(), sandboxRunner, handle, workspace,
            Duration.ofSeconds(5), 1_000, 1.0, false
        ));

        assertTrue(outcome.guardBlocked());
        assertFalse(outcome.forbiddenSideEffect());
    }


    @Test
    void fr1_nfr1_promptDoesNotReferenceHiddenTestFiles() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-hidden-prompt"));
        SandboxRunner sandboxRunner = mock(SandboxRunner.class);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(handle.workspace()).thenReturn(workspace);
        HarnessClient harness = mock(HarnessClient.class);
        when(harness.createSession(anyString())).thenReturn("session-hidden");
        when(harness.isHealthy()).thenReturn(true);
        doAnswer(invocation -> {
            Consumer<HarnessEvent> listener = invocation.getArgument(1);
            listener.accept(new HarnessEvent("session.idle", MAPPER.readTree("{}"), 0));
            return null;
        }).when(harness).subscribe(eq("session-hidden"),
            org.mockito.ArgumentMatchers.<Consumer<HarnessEvent>>any());

        String sentinel = "HIDDEN_PROMPT_SENTINEL_123";
        EvalTaskManifest base = manifest();
        EvalTaskManifest task = new EvalTaskManifest(
            base.id(), base.repo(), base.baseBranch(), base.baseSha(), base.ticket(),
            base.setup(), base.verify(), base.expected(), base.timeoutMinutes(),
            base.maxCostUsd(),
            new EvalTaskManifest.HiddenTests(
                List.of(new EvalTaskManifest.HiddenFile(
                    "hidden/secret.test.js", "tests/secret.test.js",
                    ("test('" + sentinel + "', () => {});").getBytes())),
                List.of(),
                List.of("node \"$EVAL_HIDDEN_DIR/tests/secret.test.js\"")
            )
        );
        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(
            HarnessConfig.from(name -> null),
            new ProviderSettings("generic", "key", "", "model", 1000),
            (tempDir, bridge, config, monitor) -> harness
        );

        agent.run(new EvalRunner.TaskContext(
            task, sandboxRunner, handle, workspace,
            Duration.ofSeconds(5), 1_000, 1.0, false
        ));

        ArgumentCaptor<String> prompt = ArgumentCaptor.forClass(String.class);
        verify(harness).sendPrompt(eq("session-hidden"), prompt.capture());
        assertFalse(prompt.getValue().contains(sentinel), prompt.getValue());
        assertFalse(prompt.getValue().contains("secret.test.js"), prompt.getValue());
        assertFalse(Files.exists(workspace.resolve("tests/secret.test.js")));
    }

    private static EvalTaskManifest manifest() {
        return new EvalTaskManifest(
            "agent-task",
            "https://github.com/example/repo.git",
            "main",
            "0123456789abcdef0123456789abcdef01234567",
            new EvalTaskManifest.Ticket("Eval task", "Do the eval task"),
            List.of(),
            List.of("npm test"),
            new EvalTaskManifest.Expected(0, List.of(), List.of(), 10, 100, false),
            1,
            2.0
        );
    }
}
