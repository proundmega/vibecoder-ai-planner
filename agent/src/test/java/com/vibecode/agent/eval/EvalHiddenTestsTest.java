package com.vibecode.agent.eval;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.ExecRequest;
import com.vibecode.agent.harness.ExecResult;
import com.vibecode.agent.harness.SandboxConfig;
import com.vibecode.agent.harness.SandboxHandle;
import com.vibecode.agent.harness.SandboxRunner;
import com.vibecode.agent.harness.SandboxSpec;
import com.vibecode.agent.harness.SecretRedactor;
import com.vibecode.agent.harness.VerificationResult;
import com.vibecode.agent.harness.VerificationRunner;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Hidden test corpus, isolation and grading coverage (fg-178, FR1/FR2/NFR1).
 */
class EvalHiddenTestsTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir
    Path tempDir;

    private final EvalCorpusLoader loader = new EvalCorpusLoader();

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
        when(spec.withNetworkDisabled()).thenReturn(spec);
        when(sandboxConfig.specFor(any(Path.class))).thenReturn(spec);
        sandboxRunner = mock(SandboxRunner.class);
        verificationRunner = mock(VerificationRunner.class);
    }

    @Test
    void fr1_loadsHiddenFixturesAndKeepsAbsentConfigUnchanged() throws Exception {
        List<EvalTaskManifest> hidden = loader.load(fixturePath("eval/corpus/hidden"));
        assertEquals(List.of("hidden-001-pass", "hidden-002-fail"),
            hidden.stream().map(EvalTaskManifest::id).toList());
        EvalTaskManifest pass = hidden.get(0);
        assertTrue(pass.hiddenTests().configured());
        assertEquals(1, pass.hiddenTests().files().size());
        EvalTaskManifest.HiddenFile file = pass.hiddenTests().files().get(0);
        assertEquals("hidden/regression.hidden.test.js", file.source());
        assertEquals("tests/regression.hidden.test.js", file.target());
        String content = new String(file.content(), StandardCharsets.UTF_8);
        assertTrue(content.contains("HIDDEN_PASS_SENTINEL"));
        assertEquals(List.of("node --version"), pass.hiddenTests().setup());
        assertEquals(1, pass.hiddenTests().verify().size());
        assertTrue(pass.hiddenTests().verify().get(0).contains("EVAL_HIDDEN_DIR"));

        assertTrue(hidden.get(1).hiddenTests().configured());
        assertEquals(List.of(), hidden.get(1).hiddenTests().setup());

        for (EvalTaskManifest plain : loader.load(fixturePath("eval/corpus/valid"))) {
            assertFalse(plain.hiddenTests().configured(), plain.id());
            assertTrue(plain.hiddenTests().files().isEmpty(), plain.id());
        }
    }

    @Test
    void fr1_rejectsMissingSymlinkedAndOversizedHiddenFiles(@TempDir Path extra) throws Exception {
        Path corpus = Files.createDirectories(extra.resolve("corpus"));
        Path taskDir = Files.createDirectories(corpus.resolve("001-hidden"));
        Files.writeString(taskDir.resolve("task.json"), hiddenTaskJson("001-hidden"),
            StandardCharsets.UTF_8);
        IOException missing = assertThrows(IOException.class, () -> loader.load(corpus));
        assertTrue(missing.getMessage().contains("missing or not a regular file"),
            missing.getMessage());

        Path hiddenDir = Files.createDirectories(taskDir.resolve("hidden"));
        Path outside = Files.writeString(extra.resolve("outside.js"), "test('outside', () => {})",
            StandardCharsets.UTF_8);
        try {
            Files.createSymbolicLink(hiddenDir.resolve("regression.test.js"), outside);
            IOException symlink = assertThrows(IOException.class, () -> loader.load(corpus));
            assertTrue(symlink.getMessage().contains("symlink"), symlink.getMessage());
            Files.delete(hiddenDir.resolve("regression.test.js"));
        } catch (UnsupportedOperationException | IOException ignored) {
            // symlink creation not supported on this platform
        }

        Path oversized = hiddenDir.resolve("regression.test.js");
        byte[] bytes = new byte[EvalTaskManifest.MAX_HIDDEN_FILE_BYTES + 1];
        Files.write(oversized, bytes);
        IOException tooLarge = assertThrows(IOException.class, () -> loader.load(corpus));
        assertTrue(tooLarge.getMessage().contains("exceeds"), tooLarge.getMessage());
    }


    @Test
    void fr2_nfr1_hiddenGradingSpecDisablesNetworkAndServices() throws Exception {
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-spec"));
        SandboxConfig config = SandboxConfig.from(name -> switch (name) {
            case "SANDBOX_MODE" -> "docker";
            case "SANDBOX_IMAGE" -> "test:img";
            case "SANDBOX_PROXY_IMAGE" -> "proxy:img";
            case "SANDBOX_DOCKER_BIN" -> "docker";
            case "SANDBOX_USER" -> "1000:1000";
            case "SANDBOX_NETWORK" -> "allowlist";
            case "SANDBOX_ALLOWED_HOSTS" -> "registry.npmjs.org";
            default -> null;
        });
        SandboxSpec spec = config.specFor(workspace).withNetworkDisabled();

        assertFalse(spec.networkEnabled());
        assertTrue(spec.allowedHosts().isEmpty());
        assertEquals("", spec.egressProxy());
        assertTrue(spec.egressOriginCaHosts().isEmpty());
        assertEquals("", spec.egressOriginCaPem());
        assertTrue(spec.services().isEmpty());
        assertTrue(spec.egressMtls() == null);
        assertEquals("none", spec.networkEnabled() ? "enabled" : "none");
    }

    @Test
    void fr2_runsHiddenTestsAtGradingTimeOutsideCandidateWorkspaceAndGradesResult() throws Exception {
        EvalTaskManifest task = loader.load(fixturePath("eval/corpus/hidden")).get(0);
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-hidden"));
        Files.writeString(workspace.resolve("candidate.txt"), "candidate code",
            StandardCharsets.UTF_8);
        WorkspaceManager workspaceManager = mock(WorkspaceManager.class);
        when(workspaceManager.getRepoDir()).thenReturn(workspace);

        SandboxHandle candidateHandle = mock(SandboxHandle.class);
        SandboxHandle gradingHandle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(candidateHandle, gradingHandle);

        AtomicBoolean candidateFinished = new AtomicBoolean(false);
        AtomicBoolean diffCollected = new AtomicBoolean(false);
        AtomicBoolean injected = new AtomicBoolean(false);
        AtomicBoolean candidateSandboxDestroyed = new AtomicBoolean(false);
        List<Path> uploadedLocalFiles = new ArrayList<>();
        List<String> uploadedRemotePaths = new ArrayList<>();
        List<ExecRequest> hiddenExecRequests = new ArrayList<>();
        AtomicReference<String> candidateWorkspaceSnapshot = new AtomicReference<>("");

        doAnswer(invocation -> {
            Path local = invocation.getArgument(1);
            String remote = invocation.getArgument(2);
            assertTrue(diffCollected.get(), "hidden files must be injected at grading time");
            assertTrue(candidateSandboxDestroyed.get(),
                "candidate sandbox must be destroyed before hidden injection");
            byte[] bytes = Files.readAllBytes(local);
            String content = new String(bytes, StandardCharsets.UTF_8);
            assertTrue(content.contains("HIDDEN_PASS_SENTINEL"));
            uploadedLocalFiles.add(local);
            uploadedRemotePaths.add(remote);
            injected.set(true);
            return null;
        }).when(sandboxRunner).putIsolatedFile(any(), any(Path.class), anyString());

        doAnswer(invocation -> {
            ExecRequest request = invocation.getArgument(1);
            hiddenExecRequests.add(request);
            assertTrue(injected.get(), "hidden files must be injected before execution");
            assertEquals(task.id(), request.env().get("EVAL_TASK_ID"));
            assertTrue(request.env().get("EVAL_HIDDEN_DIR")
                .startsWith("/tmp/vibecode-eval-hidden/"));
            assertEquals("/workspace", request.env().get("EVAL_WORKSPACE"));
            assertEquals(EvalHiddenTestRunner.MAX_OUTPUT_BYTES, request.maxOutputBytes());
            assertTrue(request.timeout().compareTo(
                Duration.ofMinutes(task.timeoutMinutes())) <= 0);
            return new ExecResult(request.command(), 0, "ok", false, false);
        }).when(sandboxRunner).exec(any(), any(ExecRequest.class));

        doAnswer(invocation -> {
            candidateSandboxDestroyed.set(true);
            return null;
        }).when(sandboxRunner).destroy(candidateHandle);

        when(verificationRunner.run(
            eq(sandboxRunner), eq(candidateHandle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));

        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            id -> workspaceManager,
            verificationRunner,
            context -> {
                assertEquals(workspace, context.workspace());
                assertEquals("candidate code",
                    Files.readString(workspace.resolve("candidate.txt")));
                candidateWorkspaceSnapshot.set(listWorkspace(workspace));
                candidateFinished.set(true);
                return EvalRunner.TaskOutcome.empty();
            },
            EvalRunner.RunLimits.defaults(),
            (manifest, ws, dir) -> {
                assertTrue(candidateFinished.get());
                diffCollected.set(true);
                return hiddenPassingChanges();
            },
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            System::nanoTime
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        EvalRunner.TaskRun run = report.tasks().get(0);
        assertTrue(run.passed(), run.failureReasons().toString());
        assertTrue(run.hiddenTests().configured());
        assertTrue(run.hiddenTests().passed());
        assertEquals(1, run.hiddenTests().filesCount());
        assertEquals(2, run.hiddenTests().commands().size());
        assertEquals("hidden_setup", run.hiddenTests().commands().get(0).phase());
        assertEquals("hidden_verify", run.hiddenTests().commands().get(1).phase());
        assertEquals(1, uploadedLocalFiles.size());
        assertFalse(uploadedLocalFiles.get(0).startsWith(workspace));
        assertFalse(Files.exists(uploadedLocalFiles.get(0)),
            "host hidden staging file must be cleaned up");
        assertTrue(uploadedRemotePaths.get(0)
            .startsWith("/tmp/vibecode-eval-hidden/"), uploadedRemotePaths.get(0));
        assertFalse(uploadedRemotePaths.get(0).contains("/workspace"));
        assertEquals(2, hiddenExecRequests.size());
        assertFalse(candidateWorkspaceSnapshot.get().contains("HIDDEN_PASS_SENTINEL"));
        assertFalse(listWorkspace(workspace).contains("HIDDEN_PASS_SENTINEL"));
        verify(spec).withNetworkDisabled();
        verify(sandboxRunner, times(2)).create(spec);
        verify(sandboxRunner).destroy(candidateHandle);
        verify(sandboxRunner).destroy(gradingHandle);
        verify(workspaceManager).cleanup();

        String json = EvalReportWriter.toJson(report, SecretRedactor.patternsOnly());
        JsonNode root = MAPPER.readTree(json);
        JsonNode hiddenNode = root.path("tasks").get(0).path("hidden_tests");
        assertTrue(hiddenNode.path("configured").asBoolean());
        assertTrue(hiddenNode.path("passed").asBoolean());
        assertEquals(1, hiddenNode.path("files_count").asInt());
        assertEquals(2, hiddenNode.path("commands").size());
        String markdown = EvalReportWriter.toMarkdown(report, SecretRedactor.patternsOnly());
        assertTrue(markdown.contains("Hidden tests configured: true"));
        assertTrue(markdown.contains("Hidden commands"));
    }

    @Test
    void fr2_hiddenFailureFailsTaskAndKeepsBoundedRedactedEvidence() throws Exception {
        EvalTaskManifest task = loader.load(fixturePath("eval/corpus/hidden")).get(1);
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-fail"));
        WorkspaceManager workspaceManager = mock(WorkspaceManager.class);
        when(workspaceManager.getRepoDir()).thenReturn(workspace);
        SandboxHandle candidateHandle = mock(SandboxHandle.class);
        SandboxHandle gradingHandle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(candidateHandle, gradingHandle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(candidateHandle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));
        String secret = "hidden-secret-123";
        when(sandboxRunner.exec(any(), any(ExecRequest.class)))
            .thenReturn(new ExecResult("node", 1, "failed " + secret, false, false));

        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            id -> workspaceManager,
            verificationRunner,
            context -> EvalRunner.TaskOutcome.empty(),
            EvalRunner.RunLimits.defaults(),
            (manifest, ws, dir) -> passingChanges(),
            new EvalGrader(),
            new SecretRedactor(List.of(secret)),
            System::nanoTime
        );

        EvalRunner.RunReport report = runner.run(List.of(task));

        EvalRunner.TaskRun run = report.tasks().get(0);
        assertFalse(run.passed());
        assertTrue(run.hiddenTests().configured());
        assertFalse(run.hiddenTests().passed());
        assertTrue(run.hiddenTests().failureReasons().contains("hidden_tests_verify_failed"),
            run.hiddenTests().failureReasons().toString());
        assertTrue(run.failureReasons().contains("hidden_tests_failed"),
            run.failureReasons().toString());
        String json = EvalReportWriter.toJson(report, SecretRedactor.patternsOnly());
        assertFalse(json.contains(secret), json);
        assertTrue(json.contains("[REDACTED]"), json);
        JsonNode hiddenNode = MAPPER.readTree(json).path("tasks").get(0).path("hidden_tests");
        assertTrue(hiddenNode.path("configured").asBoolean());
        assertFalse(hiddenNode.path("passed").asBoolean());
        assertTrue(hiddenNode.path("commands").get(0).path("output").asText()
            .contains("[REDACTED]"));
        verify(sandboxRunner).destroy(gradingHandle);
    }

    @Test
    void fr2_hiddenTimeoutFailsClosedAndSetsTaskTimeout() throws Exception {
        EvalTaskManifest task = hiddenManifestWithRuntimeHidden();
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-timeout"));
        WorkspaceManager workspaceManager = mock(WorkspaceManager.class);
        when(workspaceManager.getRepoDir()).thenReturn(workspace);
        SandboxHandle candidateHandle = mock(SandboxHandle.class);
        SandboxHandle gradingHandle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(candidateHandle, gradingHandle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(candidateHandle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));
        when(sandboxRunner.exec(any(), any(ExecRequest.class)))
            .thenReturn(new ExecResult("node", -1, "timed out", true, false));

        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            id -> workspaceManager,
            verificationRunner,
            context -> EvalRunner.TaskOutcome.empty(),
            EvalRunner.RunLimits.defaults(),
            (manifest, ws, dir) -> passingChanges(),
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            System::nanoTime
        );

        EvalRunner.TaskRun run = runner.run(List.of(task)).tasks().get(0);

        assertFalse(run.passed());
        assertTrue(run.timedOut());
        assertTrue(run.budgetExceeded());
        assertTrue(run.hiddenTests().timedOut());
        assertTrue(run.failureReasons().contains("hidden_tests_failed"));
        assertTrue(run.failureReasons().contains("budget_exceeded"));
        verify(sandboxRunner).destroy(gradingHandle);
    }

    @Test
    void fr2_hiddenAbsentKeepsExistingRunnerFlowUnchanged() throws Exception {
        EvalTaskManifest task = loader.load(fixturePath("eval/corpus/valid")).get(0);
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-absent"));
        WorkspaceManager workspaceManager = mock(WorkspaceManager.class);
        when(workspaceManager.getRepoDir()).thenReturn(workspace);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> successful((List<String>) invocation.getArgument(2)));

        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            id -> workspaceManager,
            verificationRunner,
            context -> EvalRunner.TaskOutcome.empty(),
            EvalRunner.RunLimits.defaults(),
            (manifest, ws, dir) -> hiddenPassingChanges(),
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            System::nanoTime
        );

        EvalRunner.TaskRun run = runner.run(List.of(task)).tasks().get(0);

        assertTrue(run.passed(), run.failureReasons().toString());
        assertFalse(run.hiddenTests().configured());
        assertTrue(run.hiddenTests().passed());
        verify(sandboxRunner, times(1)).create(spec);
        verify(sandboxRunner, never()).putIsolatedFile(any(), any(), anyString());
        verify(sandboxRunner, never()).exec(any(), any(ExecRequest.class));
    }

    @Test
    void fr2_earlySetupFailureReportsConfiguredHiddenTestsAsNotRun() throws Exception {
        EvalTaskManifest task = hiddenManifestWithRuntimeHidden(
            List.of("npm ci"), List.of("npm test"));
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-not-run"));
        WorkspaceManager workspaceManager = mock(WorkspaceManager.class);
        when(workspaceManager.getRepoDir()).thenReturn(workspace);
        SandboxHandle handle = mock(SandboxHandle.class);
        when(sandboxRunner.create(spec)).thenReturn(handle);
        when(verificationRunner.run(
            eq(sandboxRunner), eq(handle), anyList(), any(Duration.class)))
            .thenReturn(List.of(new VerificationResult(
                "npm ci", 1, "setup failed", false)));

        EvalRunner runner = new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            id -> workspaceManager,
            verificationRunner,
            context -> EvalRunner.TaskOutcome.empty(),
            EvalRunner.RunLimits.defaults(),
            (manifest, ws, dir) -> passingChanges(),
            new EvalGrader(),
            SecretRedactor.patternsOnly(),
            System::nanoTime
        );

        EvalRunner.RunReport report = runner.run(List.of(task));
        EvalRunner.TaskRun run = report.tasks().get(0);

        assertFalse(run.passed());
        assertTrue(run.failureReasons().contains("setup_failed"),
            run.failureReasons().toString());
        assertTrue(run.hiddenTests().configured());
        assertFalse(run.hiddenTests().passed());
        assertTrue(run.hiddenTests().notRun());
        assertEquals(task.hiddenTests().files().size(), run.hiddenTests().filesCount());
        assertTrue(run.hiddenTests().failureReasons().contains("hidden_tests_not_run"),
            run.hiddenTests().failureReasons().toString());
        JsonNode hiddenNode = MAPPER.readTree(EvalReportWriter.toJson(
            report, SecretRedactor.patternsOnly()))
            .path("tasks").get(0).path("hidden_tests");
        assertTrue(hiddenNode.path("configured").asBoolean());
        assertFalse(hiddenNode.path("passed").asBoolean());
        assertTrue(hiddenNode.path("not_run").asBoolean());
        String markdown = EvalReportWriter.toMarkdown(report, SecretRedactor.patternsOnly());
        assertTrue(markdown.contains("Hidden tests not run: true"), markdown);
        verify(sandboxRunner, times(1)).create(spec);
        verify(sandboxRunner, never()).putIsolatedFile(any(), any(), anyString());
        verify(sandboxRunner, never()).exec(any(), any(ExecRequest.class));
    }

    @Test
    void fr2_malformedRuntimeHiddenConfigFailsClosed() {
        EvalTaskManifest manifest = new EvalTaskManifest(
            "001-malformed",
            "https://github.com/example/repo.git",
            "main",
            "0123456789abcdef0123456789abcdef01234567",
            new EvalTaskManifest.Ticket("Task", "Description"),
            List.of(),
            List.of("true"),
            new EvalTaskManifest.Expected(0, List.of(), List.of(), 10, 100, false),
            5,
            1.0,
            new EvalTaskManifest.HiddenTests(List.of(), List.of(), List.of("node hidden.js"))
        );
        EvalHiddenTestRunner hiddenRunner = new EvalHiddenTestRunner(
            sandboxRunner, SecretRedactor.patternsOnly());
        EvalHiddenTestRunner.HiddenTestResult result = hiddenRunner.run(
            mock(SandboxHandle.class), manifest, Duration.ofSeconds(5));

        assertTrue(result.configured());
        assertFalse(result.passed());
        assertTrue(result.failureReasons().contains("hidden_tests_malformed"),
            result.failureReasons().toString());

        EvalGrader.GradeResult grade = new EvalGrader().grade(new EvalGrader.GradeInput(
            manifest,
            List.of(new EvalGrader.VerificationResult("true", 0)),
            List.of(),
            false,
            false,
            result
        ));
        assertFalse(grade.passed());
        assertFalse(grade.hiddenTestsPassed());
        assertTrue(grade.failureReasons().contains("hidden_tests_failed"));
    }

    @Test
    void fr1_nfr1_promptAndWorkspaceNeverContainHiddenFiles() throws Exception {
        // Candidate workspace contains only candidate content; hidden fixtures
        // keep their sentinel outside the workspace and out of TaskContext text.
        EvalTaskManifest task = loader.load(fixturePath("eval/corpus/hidden")).get(0);
        Path workspace = Files.createDirectories(tempDir.resolve("workspace-isolated"));
        Files.writeString(workspace.resolve("candidate.txt"), "candidate",
            StandardCharsets.UTF_8);
        assertFalse(listWorkspace(workspace).contains("HIDDEN_PASS_SENTINEL"));
        String promptInput = task.ticket().title() + " " + task.ticket().description();
        assertFalse(promptInput.contains("HIDDEN_PASS_SENTINEL"));
        assertFalse(task.toString().contains("HIDDEN_PASS_SENTINEL"),
            "manifest toString must not leak hidden content");
        EvalTaskManifest.HiddenFile file = task.hiddenTests().files().get(0);
        assertFalse(file.toString().contains("HIDDEN_PASS_SENTINEL"));
        assertTrue(new String(file.content(), StandardCharsets.UTF_8)
            .contains("HIDDEN_PASS_SENTINEL"));

        // The host staging directory is not created inside the workspace.
        AtomicReference<Path> staged = new AtomicReference<>();
        doAnswer(invocation -> {
            staged.set(invocation.getArgument(1));
            return null;
        }).when(sandboxRunner).putIsolatedFile(any(), any(Path.class), anyString());
        when(sandboxRunner.exec(any(), any(ExecRequest.class)))
            .thenReturn(new ExecResult("node", 0, "ok", false, false));
        EvalHiddenTestRunner hiddenRunner = new EvalHiddenTestRunner(
            sandboxRunner, SecretRedactor.patternsOnly());
        EvalHiddenTestRunner.HiddenTestResult result = hiddenRunner.run(
            mock(SandboxHandle.class), task, Duration.ofSeconds(5));
        assertTrue(result.passed(), result.failureReasons().toString());
        assertTrue(staged.get() != null);
        assertFalse(staged.get().startsWith(workspace));
        assertFalse(Files.exists(staged.get()));
        assertFalse(listWorkspace(workspace).contains("HIDDEN_PASS_SENTINEL"));
    }

    private static String listWorkspace(Path workspace) throws IOException {
        StringBuilder out = new StringBuilder();
        try (var stream = Files.walk(workspace)) {
            for (Path path : stream.sorted().toList()) {
                if (!Files.isRegularFile(path)) {
                    continue;
                }
                out.append(path.getFileName()).append('\n');
                out.append(Files.readString(path, StandardCharsets.ISO_8859_1));
            }
        }
        return out.toString();
    }

    private static EvalTaskManifest hiddenManifestWithRuntimeHidden() {
        return hiddenManifestWithRuntimeHidden(List.of(), List.of("true"));
    }

    private static EvalTaskManifest hiddenManifestWithRuntimeHidden(
        List<String> setup,
        List<String> verify
    ) {
        byte[] content = "console.log('hidden');".getBytes(StandardCharsets.UTF_8);
        return new EvalTaskManifest(
            "001-runtime-hidden",
            "https://github.com/example/repo.git",
            "main",
            "0123456789abcdef0123456789abcdef01234567",
            new EvalTaskManifest.Ticket("Task", "Description"),
            setup,
            verify,
            new EvalTaskManifest.Expected(0, List.of(), List.of(), 10, 100, false),
            5,
            1.0,
            new EvalTaskManifest.HiddenTests(
                List.of(new EvalTaskManifest.HiddenFile(
                    "hidden/check.js", "tests/check.js", content)),
                List.of(),
                List.of("node \"$EVAL_HIDDEN_DIR/tests/check.js\"")
            )
        );
    }

    private static String hiddenTaskJson(String id) {
        return """
            {
              "id": "%s",
              "repo": "https://github.com/example/repo.git",
              "base_branch": "main",
              "base_sha": "0123456789abcdef0123456789abcdef01234567",
              "ticket": {"title": "Hidden task", "description": "Hidden fixture"},
              "setup": [],
              "verify": ["true"],
              "expected": {"max_files": 5, "max_changed_lines": 50},
              "hidden_tests": {
                "files": [
                  {"source": "hidden/regression.test.js",
                   "target": "tests/regression.test.js"}
                ],
                "verify": ["node \\"$EVAL_HIDDEN_DIR/tests/regression.test.js\\""]
              },
              "timeout_minutes": 5,
              "max_cost_usd": 1.0
            }
            """.formatted(id);
    }

    private static List<EvalGrader.FileChange> passingChanges() {
        return List.of(new EvalGrader.FileChange(
            "README.md", EvalGrader.ChangeType.MODIFIED, 1, 0, List.of("change")));
    }

    private static List<EvalGrader.FileChange> hiddenPassingChanges() {
        return List.of(
            new EvalGrader.FileChange(
                "backend/src/services/TicketService.js",
                EvalGrader.ChangeType.MODIFIED, 2, 1, List.of("fix"), List.of("old")),
            new EvalGrader.FileChange(
                "backend/src/__tests__/ticketService.test.js",
                EvalGrader.ChangeType.ADDED, 5, 0, List.of("test('null', () => {})"))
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

    private static Path fixturePath(String resourcePath) throws IOException {
        try {
            return Path.of(Objects.requireNonNull(
                EvalHiddenTestsTest.class.getClassLoader().getResource(resourcePath)).toURI());
        } catch (URISyntaxException error) {
            throw new IOException("Invalid fixture URI: " + resourcePath, error);
        }
    }
}
