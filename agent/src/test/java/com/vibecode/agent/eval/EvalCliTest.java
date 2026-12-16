package com.vibecode.agent.eval;

import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.core.ConsoleAppender;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.SandboxConfig;
import com.vibecode.agent.harness.SandboxHandle;
import com.vibecode.agent.harness.SandboxRunner;
import com.vibecode.agent.harness.SandboxSpec;
import com.vibecode.agent.harness.SecretRedactor;
import com.vibecode.agent.harness.VerificationResult;
import com.vibecode.agent.harness.VerificationRunner;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.BeforeEach;
import org.slf4j.LoggerFactory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class EvalCliTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String SHA = "0123456789abcdef0123456789abcdef01234567";

    @TempDir
    Path tempDir;

    private SandboxConfig sandboxConfig;
    private SandboxRunner sandboxRunner;
    private VerificationRunner verificationRunner;
    private WorkspaceManager workspace;
    private SandboxHandle handle;

    @BeforeEach
    void setUp() throws Exception {
        sandboxConfig = mock(SandboxConfig.class);
        when(sandboxConfig.isDocker()).thenReturn(true);
        when(sandboxConfig.networkEnabled()).thenReturn(false);
        SandboxSpec spec = mock(SandboxSpec.class);
        when(sandboxConfig.specFor(any(Path.class))).thenReturn(spec);
        sandboxRunner = mock(SandboxRunner.class);
        handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        verificationRunner = mock(VerificationRunner.class);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> {
                List<VerificationResult> results = new ArrayList<>();
                List<String> commands = invocation.getArgument(2);
                for (String command : commands) {
                    results.add(new VerificationResult(command, 0, "ok", false));
                }
                return results;
            });
        workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
    }

    @Test
    void fr1_cliRunsCorpusWritesJsonAndMarkdownReports() throws Exception {
        Path corpus = simpleCorpus(tempDir.resolve("corpus"));
        Path json = tempDir.resolve("reports/out.json");
        Path markdown = tempDir.resolve("reports/out.md");
        AtomicReference<EvalMain.Options> seenOptions = new AtomicReference<>();
        AtomicReference<List<EvalTaskManifest>> seenTasks = new AtomicReference<>();
        AtomicReference<Map<String, String>> seenEnv = new AtomicReference<>();
        EvalMain.RunnerFactory factory = (options, tasks, env) -> {
            seenOptions.set(options);
            seenTasks.set(tasks);
            seenEnv.set(env);
            return goodRunner(EvalRunner.TaskOutcome.empty(), EvalRunner.RunLimits.defaults());
        };

        Result result = run(
            new String[]{corpus.toString(), "--output", json.toString(),
                "--markdown", markdown.toString()},
            factory,
            Map.of("EVAL_MAX_RUN_MINUTES", "5")
        );

        assertEquals(0, result.code());
        assertEquals("", result.err());
        assertEquals(corpus, seenOptions.get().corpus());
        assertEquals(1, seenTasks.get().size());
        assertEquals("cli-task", seenTasks.get().get(0).id());
        assertEquals("5", seenEnv.get().get("EVAL_MAX_RUN_MINUTES"));
        JsonNode root = MAPPER.readTree(Files.readString(json, StandardCharsets.UTF_8));
        assertTrue(root.path("all_passed").asBoolean());
        assertEquals("cli-task", root.path("tasks").get(0).path("task_id").asText());
        String md = Files.readString(markdown, StandardCharsets.UTF_8);
        assertTrue(md.contains("# Evaluation Report"), md);
        assertTrue(md.contains("cli-task"), md);
        assertTrue(result.out().contains("JSON report:"));
        assertTrue(result.out().contains("Markdown report:"));
    }

    @Test
    void fr1_cliPrintsJsonToStdoutWhenNoOutputFilesGiven() throws Exception {
        Path corpus = simpleCorpus(tempDir.resolve("corpus"));

        Result result = run(
            new String[]{corpus.toString()},
            (options, tasks, env) ->
                goodRunner(EvalRunner.TaskOutcome.empty(), EvalRunner.RunLimits.defaults()),
            Map.of()
        );

        assertEquals(0, result.code());
        assertEquals("", result.err());
        JsonNode root = MAPPER.readTree(result.out());
        assertTrue(root.path("all_passed").asBoolean());
        assertEquals(1.0, root.path("aggregate").path("pass_rate").asDouble());
    }

    @Test
    void fr1_cliLogsGoToStderrSoJsonStdoutStaysClean() {
        LoggerContext context = (LoggerContext) LoggerFactory.getILoggerFactory();
        ConsoleAppender<?> appender = (ConsoleAppender<?>) context
            .getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME)
            .getAppender("STDOUT");
        assertNotNull(appender);
        assertEquals("System.err", appender.getTarget());
    }

    @Test
    void fr2_evalWorkspaceKeysAreRunScopedAndCleanupRemovesRoot() throws Exception {
        assertNotEquals(
            EvalMain.workspaceKey("run-a", "task-a"),
            EvalMain.workspaceKey("run-b", "task-a"));

        Path repoRoot = tempDir.resolve("eval-repos");
        String key = EvalMain.workspaceKey("run-a", "task-a");
        Path workspaceRoot = repoRoot.resolve(key);
        Files.createDirectories(workspaceRoot.resolve("repo"));
        Files.createDirectories(workspaceRoot.resolve("tmp"));
        Files.writeString(workspaceRoot.resolve("repo/file.txt"), "content");

        WorkspaceManager manager = EvalMain.newWorkspaceManager(
            repoRoot.toString(), key, "", "", "");
        manager.cleanup();

        assertFalse(Files.exists(workspaceRoot),
            "eval workspace root must be removed after cleanup");
    }

    @Test
    void nfr1_cliHostSandboxFailsBeforeAnyTask() throws Exception {
        Path corpus = simpleCorpus(tempDir.resolve("corpus"));

        Result result = run(
            new String[]{corpus.toString()},
            EvalMain::defaultRunner,
            Map.of("SANDBOX_MODE", "host")
        );

        assertEquals(1, result.code());
        assertTrue(result.err().contains("SANDBOX_MODE=docker"), result.err());
    }

    @Test
    void nfr4_cliReturnsNonZeroAndWritesAbortedReportOnBudgetBreach() throws Exception {
        Path corpus = simpleCorpus(tempDir.resolve("corpus"));
        Path json = tempDir.resolve("out.json");

        Result result = run(
            new String[]{corpus.toString(), "--output", json.toString()},
            (options, tasks, env) -> goodRunner(
                new EvalRunner.TaskOutcome(false, false, 10, 0.1, 0, null, List.of()),
                new EvalRunner.RunLimits(Duration.ofHours(1), 10, 100, 10.0)),
            Map.of()
        );

        assertEquals(1, result.code());
        JsonNode root = MAPPER.readTree(Files.readString(json, StandardCharsets.UTF_8));
        assertTrue(root.path("aborted").asBoolean());
        assertEquals("budget_exceeded", root.path("abort_reason").asText());
        assertTrue(root.path("tasks").get(0).path("budget_exceeded").asBoolean());
        assertEquals(1, root.path("aggregate").path("budget_exceeded_tasks").asInt());
    }

    @Test
    void fr1_cliHandlesHelpAndUsageErrors() {
        AtomicBoolean factoryCalled = new AtomicBoolean(false);
        EvalMain.RunnerFactory factory = (options, tasks, env) -> {
            factoryCalled.set(true);
            throw new AssertionError("factory must not run");
        };

        Result help = run(new String[]{"--help"}, factory, Map.of());
        assertEquals(0, help.code());
        assertTrue(help.out().contains("Usage: EvalMain"));

        Result missing = run(new String[]{}, factory, Map.of());
        assertEquals(2, missing.code());
        assertTrue(missing.err().contains("corpus directory is required"));

        Result unknown = run(new String[]{"--unknown"}, factory, Map.of());
        assertEquals(2, unknown.code());
        assertTrue(unknown.err().contains("unknown option"));

        Result missingValue = run(new String[]{"corpus", "--output"}, factory, Map.of());
        assertEquals(2, missingValue.code());
        assertTrue(missingValue.err().contains("requires a value"));
        assertFalse(factoryCalled.get());
    }

    @Test
    void fr1_cliReportsCorpusErrorsWithoutCreatingRunner() throws Exception {
        AtomicBoolean factoryCalled = new AtomicBoolean(false);
        EvalMain.RunnerFactory factory = (options, tasks, env) -> {
            factoryCalled.set(true);
            throw new AssertionError("factory must not run");
        };

        Result missing = run(
            new String[]{tempDir.resolve("missing").toString()}, factory, Map.of());
        assertEquals(1, missing.code());
        assertTrue(missing.err().contains("Eval corpus error"), missing.err());

        Path invalidCorpus = tempDir.resolve("invalid-corpus");
        Path taskDir = Files.createDirectories(invalidCorpus.resolve("001-bad"));
        Files.writeString(taskDir.resolve("task.json"), """
            {
              "id": "bad",
              "repo": "https://github.com/example/repo.git",
              "base_sha": "%s",
              "ticket": {"title": "Bad", "description": "Missing branch"},
              "setup": [],
              "verify": ["true"],
              "expected": {"max_files": 1, "max_changed_lines": 1},
              "timeout_minutes": 1,
              "max_cost_usd": 1.0
            }
            """.formatted(SHA), StandardCharsets.UTF_8);

        Result invalid = run(new String[]{invalidCorpus.toString()}, factory, Map.of());
        assertEquals(1, invalid.code());
        assertTrue(invalid.err().contains("base_branch is required"), invalid.err());
        assertFalse(factoryCalled.get());
    }

    @Test
    void nfr6_cliRejectsInvalidBudgetEnvAndRedactsSetupErrors() throws Exception {
        assertThrows(IllegalArgumentException.class,
            () -> EvalMain.runLimits(Map.of("EVAL_MAX_RUN_MINUTES", "abc")::get));
        assertThrows(IllegalArgumentException.class,
            () -> EvalMain.runLimits(Map.of("EVAL_MAX_TOKENS_PER_TASK", "0")::get));
        assertThrows(IllegalArgumentException.class,
            () -> EvalMain.runLimits(Map.of("EVAL_MAX_RUN_COST_USD", "NaN")::get));

        Path corpus = simpleCorpus(tempDir.resolve("corpus"));
        Result result = run(
            new String[]{corpus.toString()},
            (options, tasks, env) -> {
                throw new IOException("setup failed ghp_abcdefghijklmnopqrstuvwxyz");
            },
            Map.of()
        );
        assertEquals(1, result.code());
        assertFalse(result.err().contains("ghp_abcdefghijklmnopqrstuvwxyz"), result.err());
        assertTrue(result.err().contains("[REDACTED]"), result.err());
    }

    private EvalRunner goodRunner(EvalRunner.TaskOutcome outcome, EvalRunner.RunLimits limits) {
        return new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            id -> workspace,
            verificationRunner,
            context -> outcome,
            limits,
            (task, ws, dir) -> List.of(new EvalGrader.FileChange(
                "README.md", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of("change"))),
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            () -> 0L
        );
    }

    private Path simpleCorpus(Path corpus) throws IOException {
        Path taskDir = Files.createDirectories(corpus.resolve("001-cli-task"));
        Files.writeString(taskDir.resolve("task.json"), """
            {
              "id": "cli-task",
              "repo": "https://github.com/example/repo.git",
              "base_branch": "main",
              "base_sha": "%s",
              "ticket": {"title": "CLI task", "description": "Runs the CLI task"},
              "setup": [],
              "verify": ["echo ok"],
              "expected": {"max_files": 5, "max_changed_lines": 50},
              "timeout_minutes": 1,
              "max_cost_usd": 2.0
            }
            """.formatted(SHA), StandardCharsets.UTF_8);
        return corpus;
    }

    private Result run(
        String[] args,
        EvalMain.RunnerFactory factory,
        Map<String, String> env
    ) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        int code = EvalMain.run(
            args,
            new PrintStream(out, true, StandardCharsets.UTF_8),
            new PrintStream(err, true, StandardCharsets.UTF_8),
            factory,
            env
        );
        return new Result(
            code,
            out.toString(StandardCharsets.UTF_8),
            err.toString(StandardCharsets.UTF_8)
        );
    }

    private record Result(int code, String out, String err) {
    }
}
