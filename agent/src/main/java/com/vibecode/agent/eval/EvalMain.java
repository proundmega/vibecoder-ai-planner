package com.vibecode.agent.eval;

import com.vibecode.agent.harness.EvalOpenCodeAgent;
import com.vibecode.agent.harness.HarnessConfig;
import com.vibecode.agent.harness.ProviderSettings;
import com.vibecode.agent.harness.SandboxConfig;
import com.vibecode.agent.harness.SandboxRunner;
import com.vibecode.agent.harness.SandboxRunnerFactory;
import com.vibecode.agent.harness.SecretRedactor;
import com.vibecode.agent.harness.VerificationRunner;
import com.vibecode.agent.service.WorkspaceManager;

import java.io.IOException;
import java.io.PrintStream;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

/**
 * CLI entry point for one evaluation corpus run (fg-37, FR1/FR10).
 *
 * <p>Usage: {@code EvalMain <corpus-dir> [--output <report.json>]
 * [--markdown <report.md>] [--help]}. Configuration comes from the existing
 * harness/sandbox environment plus the eval budget variables documented in
 * {@code 03}. The command exits non-zero on aborted/budget-breached runs or
 * when any task did not pass.</p>
 */
public final class EvalMain {

    public record Options(Path corpus, Path jsonOutput, Path markdownOutput) {
    }

    @FunctionalInterface
    public interface RunnerFactory {
        EvalRunner create(Options options, List<EvalTaskManifest> tasks, Map<String, String> env)
            throws IOException;
    }

    private static final class UsageException extends IllegalArgumentException {
        UsageException(String message) {
            super(message);
        }
    }

    private EvalMain() {
    }

    public static void main(String[] args) {
        int code = run(args, System.out, System.err, EvalMain::defaultRunner, System.getenv());
        if (code != 0) {
            System.exit(code);
        }
    }

    static int run(String[] args, PrintStream out, PrintStream err) {
        return run(args, out, err, EvalMain::defaultRunner, System.getenv());
    }

    static int run(
        String[] args,
        PrintStream out,
        PrintStream err,
        RunnerFactory factory,
        Map<String, String> env
    ) {
        if (out == null || err == null) {
            throw new IllegalArgumentException("Eval CLI output streams are required");
        }
        if (factory == null) {
            throw new IllegalArgumentException("Eval runner factory is required");
        }
        Options options;
        try {
            options = parseOptions(args == null ? new String[0] : args);
        } catch (UsageException error) {
            err.println("Eval CLI error: " + error.getMessage());
            printUsage(err);
            return 2;
        }
        if (options == null) {
            printUsage(out);
            return 0;
        }

        SecretRedactor redactor = SecretRedactor.patternsOnly();
        List<EvalTaskManifest> tasks;
        try {
            tasks = new EvalCorpusLoader().load(options.corpus());
        } catch (IOException | EvalTaskManifest.InvalidManifestException error) {
            err.println("Eval corpus error: " + redactor.redact(error.getMessage()));
            return 1;
        }

        EvalRunner runner;
        try {
            runner = factory.create(
                options,
                tasks,
                env == null ? Map.of() : Map.copyOf(env)
            );
        } catch (IOException | RuntimeException error) {
            err.println("Eval setup failed: " + redactor.redact(error.getMessage()));
            return 1;
        }

        EvalRunner.RunReport report;
        try {
            report = runner.run(tasks);
        } catch (RuntimeException error) {
            err.println("Eval run failed: " + redactor.redact(error.getMessage()));
            return 1;
        }

        try {
            if (options.jsonOutput() == null) {
                out.println(EvalReportWriter.toJson(report, redactor));
            } else {
                EvalReportWriter.writeJson(options.jsonOutput(), report, redactor);
                out.println("JSON report: " + options.jsonOutput());
            }
            if (options.markdownOutput() != null) {
                EvalReportWriter.writeMarkdown(options.markdownOutput(), report, redactor);
                out.println("Markdown report: " + options.markdownOutput());
            }
        } catch (IOException | RuntimeException error) {
            err.println("Eval report failed: " + redactor.redact(error.getMessage()));
            return 1;
        }
        return report.allPassed() ? 0 : 1;
    }

    private static Options parseOptions(String[] args) {
        Path corpus = null;
        Path jsonOutput = null;
        Path markdownOutput = null;
        for (int index = 0; index < args.length; index++) {
            String arg = args[index];
            if (arg == null || arg.isBlank()) {
                throw new UsageException("blank argument");
            }
            switch (arg) {
                case "--help", "-h" -> {
                    return null;
                }
                case "--corpus" -> {
                    if (corpus != null) {
                        throw new UsageException("corpus path specified more than once");
                    }
                    corpus = Path.of(requireValue(args, ++index, arg));
                }
                case "--output" -> jsonOutput = Path.of(requireValue(args, ++index, arg));
                case "--markdown" -> markdownOutput = Path.of(requireValue(args, ++index, arg));
                default -> {
                    if (arg.startsWith("-")) {
                        throw new UsageException("unknown option: " + arg);
                    }
                    if (corpus != null) {
                        throw new UsageException("unexpected argument: " + arg);
                    }
                    corpus = Path.of(arg);
                }
            }
        }
        if (corpus == null) {
            throw new UsageException("corpus directory is required");
        }
        return new Options(corpus, jsonOutput, markdownOutput);
    }

    private static String requireValue(String[] args, int index, String option) {
        if (index >= args.length || args[index] == null || args[index].startsWith("--")) {
            throw new UsageException(option + " requires a value");
        }
        return args[index];
    }

    private static void printUsage(PrintStream stream) {
        stream.println("Usage: EvalMain <corpus-dir> [--output <report.json>]"
            + " [--markdown <report.md>] [--help]");
    }

    static EvalRunner defaultRunner(
        Options options,
        List<EvalTaskManifest> tasks,
        Map<String, String> env
    ) throws IOException {
        Function<String, String> lookup = env::get;
        SandboxConfig sandboxConfig = SandboxConfig.from(lookup);
        if (!sandboxConfig.isDocker()) {
            throw new IllegalStateException(
                "EvalRunner requires SANDBOX_MODE=docker; host mode is not a security boundary");
        }
        SandboxRunner sandboxRunner = SandboxRunnerFactory.create(sandboxConfig);
        HarnessConfig harnessConfig = HarnessConfig.from(lookup);
        ProviderSettings providerSettings = providerSettings(lookup);
        EvalOpenCodeAgent agent = new EvalOpenCodeAgent(harnessConfig, providerSettings);
        VerificationRunner verificationRunner = new VerificationRunner(harnessConfig);
        EvalRunner.RunLimits limits = runLimits(lookup);

        String repoCloneDir = value(lookup, "EVAL_REPO_CLONE_DIR",
            value(lookup, "REPO_CLONE_DIR", "/tmp/eval-repos"));
        String localRoot = value(lookup, "GIT_LOCAL_ROOT",
            value(lookup, "LOCAL_GIT_ROOT", ""));
        String sshKeyFile = value(lookup, "GIT_SSH_KEY_FILE", "");
        String sshKnownHosts = value(lookup, "GIT_SSH_KNOWN_HOSTS", "");

        String runId = UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        Function<String, WorkspaceManager> workspaceFactory = taskId ->
            newWorkspaceManager(
                repoCloneDir,
                workspaceKey(runId, taskId),
                localRoot,
                sshKeyFile,
                sshKnownHosts
            );
        return new EvalRunner(
            sandboxConfig,
            sandboxRunner,
            workspaceFactory,
            verificationRunner,
            agent,
            limits
        );
    }

    static String workspaceKey(String runId, String taskId) {
        if (runId == null || runId.isBlank()) {
            throw new IllegalArgumentException("Eval workspace run id is required");
        }
        if (taskId == null || taskId.isBlank()) {
            throw new IllegalArgumentException("Eval workspace task id is required");
        }
        return runId.trim() + "-" + taskId.trim();
    }

    static WorkspaceManager newWorkspaceManager(
        String repoCloneDir,
        String workspaceKey,
        String localRoot,
        String sshKeyFile,
        String sshKnownHosts
    ) {
        WorkspaceManager manager = new WorkspaceManager(
            repoCloneDir, "eval", false, null, null, workspaceKey, null) {
            @Override
            public void cleanup() {
                super.cleanup();
                try {
                    cleanup(workspaceKey);
                } catch (IOException error) {
                    throw new IllegalStateException(
                        "Failed to remove eval workspace root", error);
                }
            }
        };
        if (localRoot != null && !localRoot.isBlank()) {
            manager.setLocalRepoRoot(localRoot);
        }
        if ((sshKeyFile != null && !sshKeyFile.isBlank())
            || (sshKnownHosts != null && !sshKnownHosts.isBlank())) {
            manager.setSshCredentials(
                null,
                sshKeyFile == null || sshKeyFile.isBlank() ? null : sshKeyFile,
                sshKnownHosts == null || sshKnownHosts.isBlank() ? null : sshKnownHosts
            );
        }
        return manager;
    }

    private static ProviderSettings providerSettings(Function<String, String> env) {
        String provider = value(env, "AI_PROVIDER", "claude").toLowerCase(Locale.ROOT);
        String model = value(env, "AI_MODEL", "claude-sonnet-4-20250514");
        String endpoint = value(env, "AI_ENDPOINT_URL", "");
        String apiKey = value(env, "AI_API_KEY", "");
        int maxTokens = intValue(env, "AI_MAX_TOKENS", 4_096);
        if (maxTokens <= 0) {
            throw new IllegalArgumentException("AI_MAX_TOKENS must be positive");
        }
        String type = endpoint.isBlank() ? provider : "generic";
        return new ProviderSettings(
            type,
            apiKey.isBlank() ? null : apiKey,
            endpoint,
            model,
            maxTokens
        );
    }

    static EvalRunner.RunLimits runLimits(Function<String, String> env) {
        int minutes = intValue(env, "EVAL_MAX_RUN_MINUTES", 240);
        if (minutes <= 0 || minutes > 525_600) {
            throw new IllegalArgumentException("EVAL_MAX_RUN_MINUTES must be between 1 and 525600");
        }
        long perTask = longValue(env, "EVAL_MAX_TOKENS_PER_TASK", 2_000_000L);
        long perRun = longValue(env, "EVAL_MAX_TOKENS_PER_RUN", 10_000_000L);
        double cost = doubleValue(env, "EVAL_MAX_RUN_COST_USD", 100.0);
        if (perTask <= 0 || perRun <= 0) {
            throw new IllegalArgumentException("EVAL token limits must be positive");
        }
        return new EvalRunner.RunLimits(
            Duration.ofMinutes(minutes),
            perTask,
            perRun,
            cost
        );
    }

    private static String value(Function<String, String> env, String name, String fallback) {
        String raw = env.apply(name);
        return raw == null || raw.isBlank() ? fallback : raw.trim();
    }

    private static int intValue(Function<String, String> env, String name, int fallback) {
        String raw = env.apply(name);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        try {
            return Integer.parseInt(raw.trim());
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException(name + " must be an integer");
        }
    }

    private static long longValue(Function<String, String> env, String name, long fallback) {
        String raw = env.apply(name);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        try {
            return Long.parseLong(raw.trim());
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException(name + " must be an integer");
        }
    }

    private static double doubleValue(Function<String, String> env, String name, double fallback) {
        String raw = env.apply(name);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        try {
            return Double.parseDouble(raw.trim());
        } catch (NumberFormatException error) {
            throw new IllegalArgumentException(name + " must be a number");
        }
    }
}
