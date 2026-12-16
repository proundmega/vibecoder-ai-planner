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
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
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
            (tempDir, bridge, config) -> harness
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
            (tempDir, bridge, config) -> harness
        );

        IOException error = assertThrows(IOException.class, () -> agent.run(
            new EvalRunner.TaskContext(
                manifest(), sandboxRunner, handle, workspace,
                Duration.ofSeconds(5), 1_000, 1.0, false)));

        assertTrue(error.getMessage().contains("reported an error"), error.getMessage());
        verify(harness).close();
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
