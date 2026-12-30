package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WorkTaskHarnessExecutorTest {

    @TempDir
    Path workspace;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    static class TaskConfig extends AgentConfig {
        private final List<String> scope;

        TaskConfig(String runtimeRole, String taskRole, List<String> scope) {
            this.runtimeRole = runtimeRole;
            this.taskRole = taskRole;
            this.scope = scope;
        }

        private final String runtimeRole;
        private final String taskRole;

        @Override public boolean isPoolLeaseMode() { return true; }
        @Override public boolean isWorkTaskMode() { return true; }
        @Override public String getPoolLeaseTicketId() { return "42"; }
        @Override public String getPoolLeaseId() { return "11111111-1111-4111-8111-111111111111"; }
        @Override public String getPoolLeaseToken() { return "pl_lease_test_token_12345678901234567890"; }
        @Override public String getWorkTaskId() { return "22222222-2222-4222-8222-222222222222"; }
        @Override public String getWorkTaskRole() { return taskRole; }
        @Override public String getWorkTaskBranch() { return "vibecode/ticket-42/1/t1"; }
        @Override public String getWorkTaskBaseBranch() { return "main"; }
        @Override public String getWorkTaskBaseSha() { return "abcdef1234567"; }
        @Override public List<String> getWorkTaskWriteScope() { return scope; }
        @Override public String getWorkTaskPlanId() { return "33333333-3333-4333-8333-333333333333"; }
        @Override public String getWorkTaskAttempt() { return "1"; }
        @Override public String getRole() { return runtimeRole; }
        @Override public String getProjectId() { return "10"; }
        @Override public String getRepoUrl() { return "https://example.test/repo.git"; }
    }

    static class FakeHarness implements HarnessClient {
        final Path expectedWorkspace;
        final String fileToWrite;
        final boolean failHealth;
        Consumer<HarnessEvent> listener;
        String prompt;
        boolean started;

        FakeHarness(Path expectedWorkspace, String fileToWrite, boolean failHealth) {
            this.expectedWorkspace = expectedWorkspace;
            this.fileToWrite = fileToWrite;
            this.failHealth = failHealth;
        }

        @Override
        public void start(Path workspace) throws IOException {
            started = true;
            if (!workspace.equals(expectedWorkspace)) {
                throw new IOException("unexpected workspace " + workspace);
            }
        }

        @Override
        public String createSession(String title) {
            return "ses_task";
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> value) {
            this.listener = value;
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) throws IOException {
            this.prompt = prompt;
            if (fileToWrite != null) {
                Files.writeString(expectedWorkspace.resolve(fileToWrite), "hello from model\n");
            }
            if (listener != null) {
                try {
                    listener.accept(new HarnessEvent(
                        "message.part.updated",
                        MAPPER.readTree(
                            "{\"properties\":{\"info\":{\"id\":\"m1\",\"role\":\"assistant\"},"
                                + "\"part\":{\"id\":\"p1\",\"messageID\":\"m1\","
                                + "\"type\":\"text\",\"text\":\"Implemented the task.\"}}}"),
                        System.currentTimeMillis()));
                    listener.accept(new HarnessEvent(
                        "session.idle",
                        MAPPER.readTree("{\"properties\":{\"sessionID\":\"ses_task\"}}"),
                        System.currentTimeMillis()));
                } catch (Exception error) {
                    throw new IOException(error);
                }
            }
        }

        @Override
        public DiffSummary getDiff(String sessionId) {
            return DiffSummary.empty();
        }

        @Override
        public boolean isHealthy() {
            return !failHealth;
        }

        @Override
        public void close() {
            // No process in the fake.
        }
    }

    static class FakeApi extends ApiService {
        final Map<String, Object> context;
        final List<String> calls = new ArrayList<>();

        FakeApi(AgentConfig config, Map<String, Object> context) {
            super(config);
            this.context = context;
        }

        @Override
        public Map<String, Object> getWorkTaskContext(long ticketId, String taskId) {
            calls.add(ticketId + ":" + taskId);
            return context;
        }
    }

    static class FakeVerificationRunner extends VerificationRunner {
        final Map<String, VerificationResult> results = new LinkedHashMap<>();
        final List<String> commands = new ArrayList<>();
        final List<String> resolved = new ArrayList<>();

        @Override
        public List<VerificationResult> run(Path workspace, List<String> commands, Duration timeout) {
            this.commands.addAll(commands);
            List<VerificationResult> out = new ArrayList<>();
            for (String command : commands) {
                out.add(results.getOrDefault(command,
                    new VerificationResult(command, 1, "unexpected command", false)));
            }
            return out;
        }

        @Override
        public List<String> resolveCommands(Path workspace) {
            return new ArrayList<>(resolved);
        }
    }

    private static WorkTaskProcessor.WorkTaskContext context(
        TaskConfig config, Path workspaceRoot, String runtimeRole, String taskRole
    ) {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setProjectId(10L);
        ticket.setTitle("Add feature");
        ticket.setDescription("Implement the feature safely");
        return new WorkTaskProcessor.WorkTaskContext(
            config, ticket, config.getWorkTaskId(), taskRole, runtimeRole,
            config.getWorkTaskBranch(), workspaceRoot);
    }

    private static ProviderSettings provider() {
        return new ProviderSettings("opencode-go", "test-key", null, "beam-free", 4096);
    }

    private static Map<String, Object> backendContext(
        String title, List<Map<String, Object>> checks
    ) {
        Map<String, Object> task = new LinkedHashMap<>();
        task.put("title", title);
        task.put("description", "Task description");
        task.put("acceptance_checks", checks);
        task.put("write_scope", List.of("backend/src/**"));
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("task", task);
        context.put("dependencyContext", List.of(Map.of("taskId", "dep-1", "status", "completed")));
        return context;
    }

    @Test
    void productionExecutorRunsOpenCodeAndVerifiesAcceptanceChecks() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        Map<String, Object> context = backendContext("Implement feature", List.of(
            Map.of("name", "hello check", "command", "check-hello")));
        FakeApi api = new FakeApi(config, context);
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        AtomicReference<String> prompt = new AtomicReference<>();
        AtomicBoolean readOnly = new AtomicBoolean(true);
        WorkTaskHarnessExecutor executor = new WorkTaskHarnessExecutor(
            api,
            provider(),
            new HarnessConfig("opencode", Duration.ofSeconds(10), Duration.ofMinutes(2),
                List.of("npm test"), List.of(".env*"), null, "restart"),
            (tempDir, harnessConfig, isReadOnly) -> {
                readOnly.set(isReadOnly);
                FakeHarness harness = new FakeHarness(workspace, "hello.txt", false);
                prompt.set(null);
                return new HarnessClient() {
                    @Override public void start(Path ws) throws IOException { harness.start(ws); }
                    @Override public String createSession(String title) { return harness.createSession(title); }
                    @Override public void subscribe(String id, Consumer<HarnessEvent> l) {
                        harness.subscribe(id, event -> {
                            prompt.set(harness.prompt);
                            l.accept(event);
                        });
                    }
                    @Override public void sendPrompt(String id, String text) throws IOException {
                        harness.sendPrompt(id, text);
                        prompt.set(harness.prompt);
                    }
                    @Override public DiffSummary getDiff(String id) { return DiffSummary.empty(); }
                    @Override public boolean isHealthy() { return harness.isHealthy(); }
                    @Override public void close() { harness.close(); }
                };
            },
            verifier);

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, "worker", "builder"));

        assertTrue(execution.isSucceeded());
        assertTrue(execution.verificationPassed());
        assertNull(execution.errorCode());
        assertEquals(1, execution.checks().size());
        assertEquals("hello check", execution.checks().get(0).get("name"));
        assertEquals("passed", execution.checks().get(0).get("status"));
        assertEquals(List.of("check-hello"), verifier.commands);
        assertEquals(List.of("42:" + config.getWorkTaskId()), api.calls);
        assertTrue(Files.exists(workspace.resolve("hello.txt")));
        assertFalse(readOnly.get());
        String sent = prompt.get();
        assertNotNull(sent);
        assertTrue(sent.contains("Implement feature"));
        assertTrue(sent.contains("backend/src/**"));
        assertTrue(sent.contains("check-hello"));
        assertTrue(execution.decisions().stream()
            .anyMatch(line -> line.contains("Implemented the task.")));
    }

    @Test
    void productionExecutorFailsWhenAcceptanceCheckFails() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        FakeApi api = new FakeApi(config, backendContext("Implement feature", List.of(
            Map.of("name", "hello check", "command", "check-hello"))));
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 2, "failed", false));
        WorkTaskHarnessExecutor executor = new WorkTaskHarnessExecutor(
            api, provider(), HarnessConfig.fromEnvironment(),
            (tempDir, harnessConfig, isReadOnly) -> new FakeHarness(workspace, "hello.txt", false),
            verifier);

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, "worker", "builder"));

        assertFalse(execution.isSucceeded());
        assertFalse(execution.verificationPassed());
        assertEquals("TASK_VERIFICATION_FAILED", execution.errorCode());
        assertEquals("failed", execution.checks().get(0).get("status"));
        assertEquals(2, execution.checks().get(0).get("exitCode"));
    }

    @Test
    void productionExecutorFailsClosedWhenNoExecutableCheckExists() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        FakeApi api = new FakeApi(config, backendContext("Implement feature", List.of(
            Map.of("name", "a description-only check"))));
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        WorkTaskHarnessExecutor executor = new WorkTaskHarnessExecutor(
            api, provider(),
            new HarnessConfig("opencode", Duration.ofSeconds(10), Duration.ofMinutes(2),
                List.of(), List.of(".env*"), null, "restart"),
            (tempDir, harnessConfig, isReadOnly) -> new FakeHarness(workspace, "hello.txt", false),
            verifier);

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, "worker", "builder"));

        assertFalse(execution.isSucceeded());
        assertFalse(execution.verificationPassed());
        assertEquals("TASK_VERIFICATION_FAILED", execution.errorCode());
        assertTrue(execution.checks().stream().anyMatch(
            check -> "acceptance-checks".equals(check.get("name"))
                && "failed".equals(check.get("status"))));
        assertTrue(execution.checks().stream().anyMatch(
            check -> "a description-only check".equals(check.get("name"))
                && "skipped".equals(check.get("status"))));
    }

    @Test
    void readOnlyTaskUsesReviewHarnessModeAndReadOnlyPrompt() throws Exception {
        TaskConfig config = new TaskConfig("reviewer", "reviewer", List.of());
        FakeApi api = new FakeApi(config, backendContext("Review feature", List.of(
            Map.of("name", "artifacts", "command", "check-review"))));
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-review", new VerificationResult("check-review", 0, "ok", false));
        AtomicBoolean readOnly = new AtomicBoolean(false);
        AtomicReference<String> prompt = new AtomicReference<>();
        WorkTaskHarnessExecutor executor = new WorkTaskHarnessExecutor(
            api, provider(), HarnessConfig.fromEnvironment(),
            (tempDir, harnessConfig, isReadOnly) -> {
                readOnly.set(isReadOnly);
                FakeHarness harness = new FakeHarness(workspace, null, false);
                return new HarnessClient() {
                    @Override public void start(Path ws) throws IOException { harness.start(ws); }
                    @Override public String createSession(String title) { return harness.createSession(title); }
                    @Override public void subscribe(String id, Consumer<HarnessEvent> l) {
                        harness.subscribe(id, l);
                    }
                    @Override public void sendPrompt(String id, String text) throws IOException {
                        harness.sendPrompt(id, text);
                        prompt.set(harness.prompt);
                    }
                    @Override public DiffSummary getDiff(String id) { return DiffSummary.empty(); }
                    @Override public boolean isHealthy() { return harness.isHealthy(); }
                    @Override public void close() { harness.close(); }
                };
            },
            verifier);

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, "reviewer", "reviewer"));

        assertTrue(readOnly.get());
        assertTrue(execution.verificationPassed());
        assertTrue(prompt.get().contains("READ-ONLY"));
        assertFalse(prompt.get().contains("## Write scope"));
    }

    @Test
    void productionExecutorFailsClosedWithoutBackendTaskContextOrProvider() {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        FakeApi emptyApi = new FakeApi(config, Map.of());
        WorkTaskHarnessExecutor noContext = new WorkTaskHarnessExecutor(
            emptyApi, provider(), HarnessConfig.fromEnvironment(),
            (tempDir, harnessConfig, isReadOnly) -> new FakeHarness(workspace, "hello.txt", false),
            new FakeVerificationRunner());
        assertThrows(IOException.class,
            () -> noContext.execute(context(config, workspace, "worker", "builder")));

        FakeApi api = new FakeApi(config, backendContext("Implement feature",
            List.of(Map.of("name", "check", "command", "check"))));
        WorkTaskHarnessExecutor noProvider = new WorkTaskHarnessExecutor(
            api, null, HarnessConfig.fromEnvironment(),
            (tempDir, harnessConfig, isReadOnly) -> new FakeHarness(workspace, "hello.txt", false),
            new FakeVerificationRunner());
        assertThrows(IOException.class,
            () -> noProvider.execute(context(config, workspace, "worker", "builder")));
    }

    @Test
    void processorWithoutExecutorFailsClosedAndNeverReportsSuccess() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkTaskModeTest.RecordingWorkspace workspace = new WorkTaskModeTest.RecordingWorkspace();
        workspace.paths = List.of("backend/src/a.js");
        WorkTaskModeTest.RecordingBackend backend = new WorkTaskModeTest.RecordingBackend();
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null, null, workspace, backend);
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setProjectId(10L);

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket);

        assertFalse(result.isSuccess());
        assertEquals("failed", result.getOutcome());
        assertEquals("TASK_EXECUTION_FAILED", result.getErrorCode());
        assertTrue(workspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
        assertEquals(List.of("failed:TASK_EXECUTION_FAILED"), backend.finished);
    }

    private static void assertNull(Object value) {
        org.junit.jupiter.api.Assertions.assertNull(value);
    }
}
