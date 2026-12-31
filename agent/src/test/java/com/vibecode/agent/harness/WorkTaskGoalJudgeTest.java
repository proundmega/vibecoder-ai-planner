package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WorkTaskGoalJudgeTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String RUN_ID = "44444444-4444-4444-8444-444444444444";
    private static final String PROVIDER_KEY = "provider-secret-key-123456";
    private static final String GITHUB_TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz123456";

    @TempDir
    Path workspace;

    static class TaskConfig extends AgentConfig {
        private final String runtimeRole;
        private final String taskRole;
        private final List<String> scope;

        TaskConfig(String runtimeRole, String taskRole, List<String> scope) {
            this.runtimeRole = runtimeRole;
            this.taskRole = taskRole;
            this.scope = scope;
        }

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

    static class FakeApi extends ApiService {
        final Map<String, Object> context;
        final List<Map<String, Object>> usages = new ArrayList<>();
        final List<Map<String, Object>> events = new ArrayList<>();

        FakeApi(AgentConfig config, Map<String, Object> context) {
            super(config);
            this.context = context;
        }

        @Override
        public Map<String, Object> getWorkTaskContext(long ticketId, String taskId) {
            return context;
        }

        @Override
        public Map<String, Object> heartbeatWorkTask(
            long ticketId, String taskId, String runId, Integer ttlSeconds
        ) {
            return Map.of("lease", Map.of("work_task_id", taskId));
        }

        @Override
        public boolean recordHarnessUsage(String runId, Map<String, Object> usage) {
            usages.add(new LinkedHashMap<>(usage));
            return false;
        }

        @Override
        public void emitHarnessEvent(Map<String, Object> event) {
            events.add(new LinkedHashMap<>(event));
        }
    }

    static class FakeVerificationRunner extends VerificationRunner {
        final List<String> commands = new ArrayList<>();
        final Map<String, VerificationResult> results = new LinkedHashMap<>();
        final List<String> sequence;

        FakeVerificationRunner() {
            this(null);
        }

        FakeVerificationRunner(List<String> sequence) {
            this.sequence = sequence;
        }

        @Override
        public List<VerificationResult> run(Path root, List<String> commands, Duration timeout) {
            if (sequence != null) sequence.add("verify");
            this.commands.addAll(commands);
            List<VerificationResult> out = new ArrayList<>();
            for (String command : commands) {
                out.add(results.getOrDefault(command,
                    new VerificationResult(command, 1, "unexpected command", false)));
            }
            return out;
        }

        @Override
        public List<String> resolveCommands(Path root) {
            return new ArrayList<>();
        }
    }

    static class WorkerHarness implements HarnessClient {
        final Path expectedWorkspace;
        final Deque<String> responses;
        final List<String> prompts = new ArrayList<>();
        final List<String> sessionIds = new ArrayList<>();
        final List<String> sequence;
        final int failOnPrompt;
        final List<Consumer<HarnessEvent>> listeners = new ArrayList<>();
        int subscribeCount;
        int unsubscribeCount;
        int createdSessions;
        boolean closed;
        boolean started;
        String fileToWrite;
        String toolOutput = "ok";

        WorkerHarness(Path expectedWorkspace, List<String> responses, List<String> sequence) {
            this(expectedWorkspace, responses, sequence, -1);
        }

        WorkerHarness(
            Path expectedWorkspace,
            List<String> responses,
            List<String> sequence,
            int failOnPrompt
        ) {
            this.expectedWorkspace = expectedWorkspace;
            this.responses = new ArrayDeque<>(responses);
            this.sequence = sequence;
            this.failOnPrompt = failOnPrompt;
        }

        private void emit(String type, ObjectNode payload) {
            for (Consumer<HarnessEvent> current : List.copyOf(listeners)) {
                current.accept(new HarnessEvent(type, payload, System.currentTimeMillis()));
            }
        }

        @Override
        public void start(Path root) throws IOException {
            started = true;
            if (!root.equals(expectedWorkspace)) {
                throw new IOException("unexpected workspace " + root);
            }
        }

        @Override
        public String createSession(String title) {
            createdSessions += 1;
            return "ses_task";
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> value) {
            subscribeCount += 1;
            listeners.add(value);
        }

        @Override
        public void unsubscribe(String sessionId, Consumer<HarnessEvent> value) {
            unsubscribeCount += 1;
            listeners.removeIf(current -> current == value);
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) throws IOException {
            prompts.add(prompt);
            sessionIds.add(sessionId);
            if (failOnPrompt > 0 && prompts.size() == failOnPrompt) {
                throw new IOException("session closed: transport unavailable");
            }
            if (fileToWrite != null && !Files.exists(expectedWorkspace.resolve(fileToWrite))) {
                Files.writeString(expectedWorkspace.resolve(fileToWrite), "model change\n");
            }
            ObjectNode tool = JSON.createObjectNode();
            tool.put("type", "message.part.updated");
            ObjectNode part = tool.putObject("properties").putObject("part");
            part.put("type", "tool");
            part.put("tool", "sandbox_bash");
            part.put("callID", "call-1");
            ObjectNode state = part.putObject("state");
            state.put("status", "completed");
            state.putObject("input").put("command", "check-hello");
            state.put("output", toolOutput);
            emit("message.part.updated", tool);
            String response = responses.isEmpty() ? "Implemented the task." : responses.removeFirst();
            ObjectNode payload = JSON.createObjectNode();
            payload.put("type", "message.part.updated");
            ObjectNode properties = payload.putObject("properties");
            ObjectNode info = properties.putObject("info");
            info.put("id", "m1");
            info.put("role", "assistant");
            ObjectNode textPart = properties.putObject("part");
            textPart.put("id", "p1");
            textPart.put("messageID", "m1");
            textPart.put("type", "text");
            textPart.put("text", response);
            emit("message.part.updated", payload);
            emit("session.idle", JSON.createObjectNode());
        }

        @Override
        public DiffSummary getDiff(String sessionId) {
            return new DiffSummary(
                List.of(new DiffSummary.ChangedFile("backend/src/a.js", "modified")), 1, 1);
        }

        @Override
        public boolean isHealthy() {
            return !closed;
        }

        @Override
        public void close() {
            closed = true;
            if (sequence != null) sequence.add("worker-close");
        }
    }

    static class JudgeHarness implements HarnessClient {
        final Deque<String> responses = new ArrayDeque<>();
        final List<String> prompts = new ArrayList<>();
        final List<String> sequence;
        Consumer<HarnessEvent> listener;
        IOException failure;
        boolean emitNothing;
        Long inputTokens;
        boolean closed;

        JudgeHarness() {
            this(null);
        }

        JudgeHarness(List<String> sequence) {
            this.sequence = sequence;
        }

        @Override
        public void start(Path root) {
        }

        @Override
        public String createSession(String title) {
            return "judge-session";
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> value) {
            this.listener = value;
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) throws IOException {
            prompts.add(prompt);
            if (sequence != null) sequence.add("judge-prompt");
            if (failure != null) throw failure;
            if (emitNothing) return;
            if (inputTokens != null) {
                ObjectNode usage = JSON.createObjectNode();
                usage.put("type", "session.usage.updated");
                ObjectNode data = usage.putObject("data");
                data.put("sessionID", "judge-session");
                ObjectNode tokens = data.putObject("tokens");
                tokens.put("input", inputTokens);
                tokens.put("output", 0);
                if (listener != null) {
                    listener.accept(new HarnessEvent("session.usage.updated", usage, 0));
                }
            }
            String response = responses.isEmpty()
                ? "{\"complete\":true,\"score\":1.0,\"missing\":\"\"}"
                : responses.removeFirst();
            ObjectNode payload = JSON.createObjectNode();
            payload.put("type", "message.part.updated");
            ObjectNode part = payload.putObject("properties").putObject("part");
            part.put("type", "text");
            part.put("messageID", "judge-msg");
            part.put("text", response);
            if (listener != null) {
                listener.accept(new HarnessEvent("message.part.updated", payload, 0));
                listener.accept(new HarnessEvent("session.idle", JSON.createObjectNode(), 0));
            }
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
        }
    }

    static class TestWorkspace implements WorkTaskProcessor.TaskWorkspace {
        final Path root;
        final List<String> pushed = new ArrayList<>();
        final List<String> sequence;
        List<String> paths = List.of("backend/src/a.js");

        TestWorkspace(Path root, List<String> sequence) {
            this.root = root;
            this.sequence = sequence;
        }

        @Override
        public void cloneTaskBranch(String repoUrl, String branch, String baseBranch, Duration timeout) {
        }

        @Override
        public DiffSummary stageFreshDiff() {
            List<DiffSummary.ChangedFile> files = new ArrayList<>();
            for (String path : paths) {
                files.add(new DiffSummary.ChangedFile(path, "modified"));
            }
            return new DiffSummary(files, files.size(), 1);
        }

        @Override
        public String commitAndPushStaged(String message, String branch) {
            pushed.add(branch);
            if (sequence != null) sequence.add("publish");
            return "1234567890abcdef";
        }

        @Override
        public Path workspaceRoot() {
            return root;
        }
    }

    static class RecordingBackend implements WorkTaskProcessor.TaskBackend {
        final Map<String, Object> runData;
        final List<Map<String, Object>> handoffs = new ArrayList<>();
        final List<String> finished = new ArrayList<>();
        final List<String> sequence;

        RecordingBackend(Map<String, Object> runData, List<String> sequence) {
            this.runData = runData;
            this.sequence = sequence;
        }

        @Override
        public Map<String, Object> startTaskRun(long ticketId, String taskId, Map<String, Object> body) {
            return new LinkedHashMap<>(runData);
        }

        @Override
        public void submitHandoff(long ticketId, String taskId, Map<String, Object> payload) {
            handoffs.add(payload);
            if (sequence != null) sequence.add("handoff");
        }

        @Override
        public void finishRun(String runId, String status, String error) {
            finished.add(status + ":" + error);
        }
    }

    private static ProviderSettings provider() {
        return new ProviderSettings("opencode-go", PROVIDER_KEY, null, "beam-free", 4096);
    }

    private static Map<String, Object> backendContext(String title, String description) {
        Map<String, Object> task = new LinkedHashMap<>();
        task.put("title", title);
        task.put("description", description);
        task.put("acceptance_checks", List.of(
            Map.of("name", "hello check", "command", "check-hello")));
        task.put("write_scope", List.of("backend/src/**"));
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("task", task);
        context.put("dependencyContext", List.of(Map.of("taskId", "dep-1", "status", "completed")));
        return context;
    }

    private static Map<String, Object> runData(
        long maxInputTokens,
        double maxCostUsd,
        Map<String, Object> prices
    ) {
        Map<String, Object> limits = new LinkedHashMap<>();
        limits.put("maxDurationSeconds", 120);
        limits.put("maxInputTokens", maxInputTokens);
        limits.put("maxOutputTokens", 100000);
        limits.put("maxCostUsd", maxCostUsd);
        limits.put("maxToolCalls", 100);
        limits.put("maxRetries", 2);
        limits.put("warnRatio", 0.8);
        Map<String, Object> quotas = new LinkedHashMap<>();
        quotas.put("dailyCostUsd", 20.0);
        quotas.put("projectMaxConcurrentRuns", 2);
        quotas.put("agentMaxConcurrentRuns", 1);
        Map<String, Object> routing = new LinkedHashMap<>();
        routing.put("policy", "free_then_paid");
        routing.put("freeModel", "beam-free");
        routing.put("paidModel", "beam-free");
        routing.put("complexityThreshold", 3);
        Map<String, Object> policy = new LinkedHashMap<>();
        policy.put("limits", limits);
        policy.put("quotas", quotas);
        policy.put("routing", routing);
        policy.put("prices", prices == null ? Map.of() : prices);
        policy.put("dailySpendUsd", 0);
        Map<String, Object> privacy = new LinkedHashMap<>();
        privacy.put("maxDataClass", "confidential");
        privacy.put("allowedProviders", List.of());
        privacy.put("blockOnSecret", false);
        privacy.put("blockOnPii", false);
        privacy.put("redactPii", true);
        privacy.put("policyVersion", 1);
        privacy.put("source", "backend");
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("id", RUN_ID);
        data.put("budget_policy", policy);
        data.put("privacy_policy", privacy);
        return data;
    }

    private static Map<String, Object> defaultRunData() {
        return runData(100000, 5.0, Map.of());
    }

    private static HarnessConfig harnessConfig(GoalJudgeConfig judgeConfig) {
        return new HarnessConfig(
            "opencode",
            Duration.ofSeconds(10),
            Duration.ofMinutes(2),
            List.of("check-hello"),
            List.of(".env*"),
            null,
            "restart",
            HarnessConfig.QuestionLoopConfig.disabled(),
            HarnessConfig.StuckPatternConfig.defaults(),
            false,
            judgeConfig);
    }

    private static Ticket ticket(String description) {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setProjectId(10L);
        ticket.setTitle("Add feature");
        ticket.setDescription(description);
        return ticket;
    }

    private static WorkTaskProcessor.WorkTaskContext context(
        TaskConfig config, Path root, String runId, Map<String, Object> runData
    ) {
        return new WorkTaskProcessor.WorkTaskContext(
            config,
            ticket("Implement the feature safely"),
            config.getWorkTaskId(),
            "builder",
            "worker",
            config.getWorkTaskBranch(),
            root,
            runId,
            runData);
    }

    private static GoalJudgeRunner judgeRunner(
        Deque<HarnessClient> sessions,
        SecretRedactor redactor,
        Duration timeout
    ) {
        return new GoalJudgeRunner(
            (tempDir, judgeWorkspace, config) -> {
                if (sessions.isEmpty()) {
                    throw new IOException("no scripted judge session");
                }
                return sessions.removeFirst();
            },
            new GoalJudgePromptBuilder(redactor, () -> "judge-nonce"),
            new GoalVerdictParser(),
            redactor,
            timeout);
    }

    private static SecretRedactor redactor() {
        return new SecretRedactor(List.of(PROVIDER_KEY));
    }

    private WorkTaskHarnessExecutor executor(
        TaskConfig config,
        FakeApi api,
        HarnessConfig harnessConfig,
        WorkerHarness worker,
        FakeVerificationRunner verifier
    ) {
        return new WorkTaskHarnessExecutor(
            config,
            api,
            provider(),
            harnessConfig,
            (tempDir, effectiveConfig, bridge, readOnly) -> worker,
            verifier,
            SandboxConfig.defaults(),
            SandboxRunnerFactory.hostOnly(),
            null,
            Duration.ofSeconds(30),
            Duration.ofSeconds(30));
    }

    private static FakeApi api(TaskConfig config, String title, String description) {
        return new FakeApi(config, backendContext(title, description));
    }

    @Test
    void FR1_completeVerdictRunsJudgeBeforeCloseVerificationPublishAndHandoff() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        List<String> sequence = new ArrayList<>();
        List<String> workerResponses = new ArrayList<>(List.of("Implemented feature and tests."));
        WorkerHarness worker = new WorkerHarness(workspace, workerResponses, sequence);
        worker.fileToWrite = "hello.txt";
        JudgeHarness judge = new JudgeHarness(sequence);
        judge.inputTokens = 1234L;
        judge.responses.add("{\"complete\":true,\"score\":0.95,\"missing\":\"\"}");
        FakeApi api = api(config, "Implement feature", "Add the feature safely");
        FakeVerificationRunner verifier = new FakeVerificationRunner(sequence);
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        HarnessConfig harnessConfig = harnessConfig(new GoalJudgeConfig(true, 2, null));
        WorkTaskHarnessExecutor executor = executor(config, api, harnessConfig, worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), redactor(), Duration.ofSeconds(2)));
        RecordingBackend backend = new RecordingBackend(defaultRunData(), sequence);
        TestWorkspace taskWorkspace = new TestWorkspace(workspace, sequence);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, api, executor, taskWorkspace, backend);
        processor.setProviderSettings(provider());

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket("Implement it"));

        assertTrue(result.isSuccess());
        assertTrue(worker.closed);
        assertEquals("succeeded", backend.handoffs.get(0).get("status"));
        assertEquals(List.of("vibecode/ticket-42/1/t1"), taskWorkspace.pushed);
        assertTrue(sequence.indexOf("judge-prompt") < sequence.indexOf("worker-close"),
            sequence.toString());
        assertTrue(sequence.indexOf("worker-close") < sequence.indexOf("verify"),
            sequence.toString());
        assertTrue(sequence.indexOf("verify") < sequence.indexOf("publish"),
            sequence.toString());
        assertTrue(sequence.indexOf("publish") < sequence.indexOf("handoff"),
            sequence.toString());
        assertEquals(List.of("check-hello"), verifier.commands);
        assertEquals(1, worker.prompts.size());
        String judgePrompt = judge.prompts.get(0);
        assertTrue(judgePrompt.contains("independent completion judge"));
        assertTrue(judgePrompt.contains("Task key: " + config.getWorkTaskId()));
        assertTrue(judgePrompt.contains("Implement feature"));
        assertTrue(judgePrompt.contains("Add the feature safely"));
        assertTrue(judgePrompt.contains("backend/src/**"));
        assertTrue(judgePrompt.contains("hello check"));
        assertTrue(judgePrompt.contains("check-hello"));
        assertTrue(judgePrompt.contains("<untrusted-content-judge-nonce source=\"task-context\">"));
        assertTrue(judge.closed);
        assertTrue(api.usages.stream().anyMatch(
            usage -> ((Number) usage.get("inputTokens")).longValue() >= 1234L));
        assertTrue(api.events.stream().anyMatch(
            event -> "verification.result".equals(event.get("type"))
                && event.get("payload") instanceof Map<?, ?> payload
                && "task_goal_judge".equals(payload.get("phase"))));
    }

    @Test
    void FR1_incompleteVerdictPromptsSameLiveSessionThenReJudges() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(
            workspace,
            List.of("Initial implementation", "Added the missing test evidence"),
            null);
        JudgeHarness first = new JudgeHarness();
        first.responses.add(
            "{\"complete\":false,\"score\":0.4,\"missing\":\"Tests were not run\"}");
        JudgeHarness second = new JudgeHarness();
        second.responses.add("{\"complete\":true,\"score\":0.9,\"missing\":\"\"}");
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(first, second)), redactor(), Duration.ofSeconds(2)));

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, RUN_ID, defaultRunData()));

        assertTrue(execution.isSucceeded());
        assertTrue(execution.verificationPassed());
        assertEquals(2, worker.prompts.size());
        assertEquals(1, worker.createdSessions);
        assertEquals(List.of("ses_task", "ses_task"), worker.sessionIds);
        assertTrue(worker.prompts.get(1).contains("audit round 1 of 2"));
        assertTrue(worker.prompts.get(1).contains("Tests were not run"));
        assertEquals(1, first.prompts.size());
        assertEquals(1, second.prompts.size());
        assertEquals(List.of("check-hello"), verifier.commands);
        assertEquals(2, worker.subscribeCount);
        assertEquals(2, worker.unsubscribeCount);
        assertTrue(worker.listeners.isEmpty());
    }

    @Test
    void FR1_maxRoundsFailsWithoutVerificationPublishOrHandoff() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("First", "Second"), null);
        JudgeHarness first = new JudgeHarness();
        first.responses.add("{\"complete\":false,\"score\":0.3,\"missing\":\"missing one\"}");
        JudgeHarness second = new JudgeHarness();
        second.responses.add("{\"complete\":false,\"score\":0.5,\"missing\":\"missing two\"}");
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(first, second)), redactor(), Duration.ofSeconds(2)));
        RecordingBackend backend = new RecordingBackend(defaultRunData(), null);
        TestWorkspace taskWorkspace = new TestWorkspace(workspace, null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, api, executor, taskWorkspace, backend);
        processor.setProviderSettings(provider());

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket("Implement it"));

        assertFalse(result.isSuccess());
        assertEquals("TASK_GOAL_JUDGE_INCOMPLETE", result.getErrorCode());
        assertEquals("failed", result.getOutcome());
        assertTrue(verifier.commands.isEmpty());
        assertTrue(taskWorkspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
        assertEquals(List.of("failed:TASK_GOAL_JUDGE_INCOMPLETE"), backend.finished);
        assertEquals(2, worker.prompts.size());
        assertEquals(1, first.prompts.size());
        assertEquals(1, second.prompts.size());
    }

    @Test
    void FR1_judgeTimeoutFailsClosedWithoutVerification() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        JudgeHarness judge = new JudgeHarness();
        judge.emitNothing = true;
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), redactor(), Duration.ofMillis(100)));

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, RUN_ID, defaultRunData()));

        assertFalse(execution.isSucceeded());
        assertEquals("TASK_GOAL_JUDGE_FAILED", execution.errorCode());
        assertTrue(verifier.commands.isEmpty());
        assertEquals(1, worker.prompts.size());
        assertTrue(execution.decisions().stream()
            .anyMatch(line -> line.contains("did not report a terminal event")));
        assertTrue(worker.closed);
    }

    @Test
    void FR1_judgeParseFailureFailsClosedWithoutFollowUp() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        JudgeHarness judge = new JudgeHarness();
        judge.responses.add("not json");
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 3, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), redactor(), Duration.ofSeconds(2)));
        RecordingBackend backend = new RecordingBackend(defaultRunData(), null);
        TestWorkspace taskWorkspace = new TestWorkspace(workspace, null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, api, executor, taskWorkspace, backend);
        processor.setProviderSettings(provider());

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket("Implement it"));

        assertFalse(result.isSuccess());
        assertEquals("TASK_GOAL_JUDGE_FAILED", result.getErrorCode());
        assertEquals(1, worker.prompts.size());
        assertEquals(1, judge.prompts.size());
        assertTrue(verifier.commands.isEmpty());
        assertTrue(taskWorkspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
    }

    @Test
    void FR1_closedSessionOnFollowUpFailsClosedWithoutPublishOrHandoff() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(
            workspace, List.of("Initial", "unused"), null, 2);
        JudgeHarness judge = new JudgeHarness();
        judge.responses.add("{\"complete\":false,\"score\":0.4,\"missing\":\"missing tests\"}");
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), redactor(), Duration.ofSeconds(2)));
        RecordingBackend backend = new RecordingBackend(defaultRunData(), null);
        TestWorkspace taskWorkspace = new TestWorkspace(workspace, null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, api, executor, taskWorkspace, backend);
        processor.setProviderSettings(provider());

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket("Implement it"));

        assertFalse(result.isSuccess());
        assertEquals("TASK_GOAL_JUDGE_FAILED", result.getErrorCode());
        assertTrue(worker.closed);
        assertTrue(verifier.commands.isEmpty());
        assertTrue(taskWorkspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
        assertEquals(List.of("failed:TASK_GOAL_JUDGE_FAILED"), backend.finished);
    }

    @Test
    void FR1_judgeBudgetBreachFailsWithoutVerificationPublishOrHandoff() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        JudgeHarness judge = new JudgeHarness();
        judge.inputTokens = 100L;
        judge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), redactor(), Duration.ofSeconds(2)));
        RecordingBackend backend = new RecordingBackend(
            runData(1, 5.0, Map.of()), null);
        TestWorkspace taskWorkspace = new TestWorkspace(workspace, null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, api, executor, taskWorkspace, backend);
        processor.setProviderSettings(provider());

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket("Implement it"));

        assertFalse(result.isSuccess());
        assertEquals("budget_exceeded", result.getOutcome());
        assertEquals("BUDGET_EXCEEDED", result.getErrorCode());
        assertTrue(verifier.commands.isEmpty());
        assertTrue(taskWorkspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
        assertEquals(List.of("budget_exceeded:BUDGET_EXCEEDED"), backend.finished);
        assertTrue(api.events.stream().anyMatch(
            event -> "budget.breach".equals(event.get("type"))));
    }

    @Test
    void FR1_judgeModelOverrideIsPricedAtJudgeRateAndCanBreachCostBudget() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        JudgeHarness judge = new JudgeHarness();
        judge.inputTokens = 10L;
        judge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        HarnessConfig harnessConfig = harnessConfig(
            new GoalJudgeConfig(true, 2, "opencode-go/paid-judge"));
        WorkTaskHarnessExecutor executor = executor(config, api, harnessConfig, worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), redactor(), Duration.ofSeconds(2)));
        Map<String, Object> prices = Map.of(
            "beam-free", Map.of("inputPerMillion", 0, "outputPerMillion", 0,
                "cachedPerMillion", 0),
            "paid-judge", Map.of("inputPerMillion", 1_000_000, "outputPerMillion", 0,
                "cachedPerMillion", 0));
        RecordingBackend backend = new RecordingBackend(
            runData(100000, 0.01, prices), null);
        TestWorkspace taskWorkspace = new TestWorkspace(workspace, null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, api, executor, taskWorkspace, backend);
        processor.setProviderSettings(provider());

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket("Implement it"));

        assertEquals("budget_exceeded", result.getOutcome());
        assertEquals("BUDGET_EXCEEDED", result.getErrorCode());
        assertTrue(verifier.commands.isEmpty());
        assertTrue(taskWorkspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
        assertTrue(api.events.stream().anyMatch(event ->
            "budget.breach".equals(event.get("type"))
                && event.get("payload") instanceof Map<?, ?> payload
                && String.valueOf(payload.get("reason")).contains("cost budget exhausted")));
    }

    @Test
    void FR1_disabledJudgePathIsUnchangedAndDoesNotOpenASession() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        AtomicInteger opens = new AtomicInteger();
        GoalJudgeRunner runner = new GoalJudgeRunner(
            (tempDir, judgeWorkspace, judgeConfig) -> {
                opens.incrementAndGet();
                return new JudgeHarness();
            },
            new GoalJudgePromptBuilder(),
            new GoalVerdictParser(),
            SecretRedactor.patternsOnly());
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(GoalJudgeConfig.disabled()), worker, verifier);
        executor.setGoalJudgeRunner(runner);

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, RUN_ID, defaultRunData()));

        assertTrue(execution.isSucceeded());
        assertEquals(0, opens.get());
        assertEquals(1, worker.prompts.size());
        assertFalse(worker.prompts.get(0).contains("independent completion judge"));
        assertEquals(List.of("check-hello"), verifier.commands);
        assertTrue(GoalJudgeConfig.from(key -> null).enabled() == false);
        assertTrue(HarnessConfig.from(key -> null).goalJudge().enabled() == false);
    }

    @Test
    void NFR1_judgePromptRedactsConfiguredLeaseEnrollmentGithubAndConfigSecrets() throws Exception {
        final String leaseSecret = "pl_lease_secret_12345678901234567890";
        final String enrollmentSecret = "enr_secret_12345678901234567890";
        final String githubSecret = "github_cfg_secret_12345678901234567890";
        final String aiSecret = "ai_key_secret_12345678901234567890";
        final String sshSecret = "ssh_key_secret_12345678901234567890";
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**")) {
            @Override public String getPoolLeaseToken() { return leaseSecret; }
            @Override public String getEnrollmentToken() { return enrollmentSecret; }
            @Override public String getGitHubToken() { return githubSecret; }
            @Override public String getGitToken() { return githubSecret; }
            @Override public String getAiApiKey() { return aiSecret; }
            @Override public String getGitSshKeyPem() { return sshSecret; }
        };
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        JudgeHarness judge = new JudgeHarness();
        judge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        FakeApi api = new FakeApi(config, backendContext(
            "Implement feature " + leaseSecret + " " + enrollmentSecret,
            "Task description " + githubSecret + " " + aiSecret + " " + sshSecret));
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), executor.redactorForTest(), Duration.ofSeconds(2)));

        WorkTaskProcessor.TaskExecution result = executor.execute(
            context(config, workspace, RUN_ID, defaultRunData()));

        assertTrue(result.isSucceeded());
        String prompt = judge.prompts.get(0);
        assertFalse(prompt.contains(leaseSecret));
        assertFalse(prompt.contains(enrollmentSecret));
        assertFalse(prompt.contains(githubSecret));
        assertFalse(prompt.contains(aiSecret));
        assertFalse(prompt.contains(sshSecret));
        assertTrue(prompt.contains("[REDACTED]"));
    }

    @Test
    void NFR1_judgePromptAndFailuresNeverLeakRawSecrets() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        JudgeHarness completeJudge = new JudgeHarness();
        completeJudge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        String boundaryDescription = "x".repeat(3995) + " " + GITHUB_TOKEN + " tail";
        FakeApi api = new FakeApi(config, backendContext(
            "Implement feature " + GITHUB_TOKEN,
            boundaryDescription + " " + PROVIDER_KEY));
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(completeJudge)), redactor(), Duration.ofSeconds(2)));

        WorkTaskProcessor.TaskExecution ok = executor.execute(
            context(config, workspace, RUN_ID, defaultRunData()));

        assertTrue(ok.isSucceeded());
        String prompt = completeJudge.prompts.get(0);
        assertFalse(prompt.contains(PROVIDER_KEY));
        assertFalse(prompt.contains(GITHUB_TOKEN));
        assertFalse(prompt.contains("ghp_"));
        assertTrue(prompt.contains("[REDACTED]"));

        TaskConfig failureConfig = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness failureWorker = new WorkerHarness(workspace, List.of("Done"), null);
        JudgeHarness failedJudge = new JudgeHarness();
        failedJudge.failure = new IOException(
            "503 provider unavailable token " + GITHUB_TOKEN + " key=" + PROVIDER_KEY);
        FakeApi failureApi = new FakeApi(failureConfig, backendContext(
            "Implement feature", "Task description"));
        WorkTaskHarnessExecutor failingExecutor = executor(
            failureConfig, failureApi, harnessConfig(new GoalJudgeConfig(true, 2, null)),
            failureWorker, new FakeVerificationRunner());
        failingExecutor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(failedJudge)), redactor(), Duration.ofSeconds(2)));

        WorkTaskProcessor.TaskExecution failed = failingExecutor.execute(
            context(failureConfig, workspace, RUN_ID, defaultRunData()));

        assertFalse(failed.isSucceeded());
        assertEquals("TASK_GOAL_JUDGE_FAILED", failed.errorCode());
        assertNotNull(failed.decisions());
        assertTrue(failed.decisions().stream().noneMatch(line ->
            line.contains(GITHUB_TOKEN) || line.contains(PROVIDER_KEY)));
        String serializedEvents = JSON.writeValueAsString(failureApi.events);
        assertFalse(serializedEvents.contains(GITHUB_TOKEN));
        assertFalse(serializedEvents.contains(PROVIDER_KEY));
    }
    @Test
    @DisplayName("FR2 NFR1 task judge tool evidence redacts before truncation")
    void FR2_NFR1_taskJudgeToolEvidenceRedactsBeforeTruncation() throws Exception {
        TaskConfig config = new TaskConfig("worker", "builder", List.of("backend/src/**"));
        WorkerHarness worker = new WorkerHarness(workspace, List.of("Done"), null);
        worker.toolOutput = "x".repeat(380) + " " + GITHUB_TOKEN + " tail";
        JudgeHarness judge = new JudgeHarness();
        judge.responses.add("{\"complete\":true,\"score\":1.0,\"missing\":\"\"}");
        FakeApi api = api(config, "Implement feature", "Task description");
        FakeVerificationRunner verifier = new FakeVerificationRunner();
        verifier.results.put("check-hello", new VerificationResult("check-hello", 0, "ok", false));
        WorkTaskHarnessExecutor executor = executor(
            config, api, harnessConfig(new GoalJudgeConfig(true, 2, null)), worker, verifier);
        executor.setGoalJudgeRunner(judgeRunner(
            new ArrayDeque<>(List.of(judge)), redactor(), Duration.ofSeconds(2)));

        WorkTaskProcessor.TaskExecution execution = executor.execute(
            context(config, workspace, RUN_ID, defaultRunData()));

        assertTrue(execution.isSucceeded());
        assertEquals(1, judge.prompts.size());
        String prompt = judge.prompts.get(0);
        assertTrue(prompt.contains("sandbox_bash completed command=check-hello result="));
        assertTrue(prompt.contains("[REDACTED]"));
        assertFalse(prompt.contains(GITHUB_TOKEN));
        assertFalse(prompt.contains("ghp_"));
    }

}
