package com.vibecode.agent.eval;

import com.vibecode.agent.harness.ExecRequest;
import com.vibecode.agent.harness.ExecResult;
import com.vibecode.agent.harness.SandboxHandle;
import com.vibecode.agent.harness.SandboxRunner;
import com.vibecode.agent.harness.SecretRedactor;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;

/**
 * Grading-time executor for per-task hidden test suites (fg-37 D4 / fg-178,
 * FR2/NFR1).
 *
 * <p>Hidden files are read from the trusted corpus at grading time, staged in
 * a private host temp directory and uploaded to an isolated path outside the
 * candidate workspace ({@code /tmp/vibecode-eval-hidden/...}) in a fresh
 * grading sandbox. Nothing is written into the candidate workspace and the
 * candidate agent has already finished (and its sandbox was destroyed) before
 * this runner is called. Setup and verification commands are bounded by the
 * remaining task deadline and output cap; failures fail closed.</p>
 */
public final class EvalHiddenTestRunner {

    public static final String REMOTE_ROOT = "/tmp/vibecode-eval-hidden";
    public static final int MAX_OUTPUT_BYTES = 32_768;
    public static final int MAX_FILES = EvalTaskManifest.MAX_HIDDEN_FILES;
    public static final int MAX_FILE_BYTES = EvalTaskManifest.MAX_HIDDEN_FILE_BYTES;
    public static final int MAX_TOTAL_BYTES = EvalTaskManifest.MAX_HIDDEN_TOTAL_BYTES;

    private final SandboxRunner sandboxRunner;
    private final SecretRedactor redactor;

    public EvalHiddenTestRunner(SandboxRunner sandboxRunner, SecretRedactor redactor) {
        this.sandboxRunner = sandboxRunner;
        this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
    }

    public record HiddenCommandOutput(
        String phase,
        String command,
        int exitCode,
        boolean timedOut,
        boolean truncated,
        String output
    ) {
    }

    public record HiddenTestResult(
        boolean configured,
        boolean passed,
        boolean setupPassed,
        boolean verifyPassed,
        boolean timedOut,
        int filesCount,
        long durationMs,
        List<String> failureReasons,
        List<HiddenCommandOutput> commands,
        boolean notRun
    ) {
        public HiddenTestResult {
            failureReasons = failureReasons == null ? List.of() : List.copyOf(failureReasons);
            commands = commands == null ? List.of() : List.copyOf(commands);
        }

        public HiddenTestResult(
            boolean configured,
            boolean passed,
            boolean setupPassed,
            boolean verifyPassed,
            boolean timedOut,
            int filesCount,
            long durationMs,
            List<String> failureReasons,
            List<HiddenCommandOutput> commands
        ) {
            this(configured, passed, setupPassed, verifyPassed, timedOut, filesCount,
                durationMs, failureReasons, commands, false);
        }

        public static HiddenTestResult notConfigured() {
            return new HiddenTestResult(
                false, true, true, true, false, 0, 0, List.of(), List.of(), false);
        }

        public static HiddenTestResult notRun(int filesCount) {
            return new HiddenTestResult(
                true, false, false, false, false, Math.max(0, filesCount), 0,
                List.of("hidden_tests_not_run"), List.of(), true);
        }

        public static HiddenTestResult failed(String reason) {
            return new HiddenTestResult(
                true, false, false, false, false, 0, 0,
                List.of(reason == null || reason.isBlank() ? "hidden_tests_failed" : reason),
                List.of(),
                false
            );
        }
    }

    public HiddenTestResult run(
        SandboxHandle sandbox,
        EvalTaskManifest task,
        Duration timeout
    ) {
        if (task == null) {
            throw new IllegalArgumentException("Eval task is required for hidden tests");
        }
        EvalTaskManifest.HiddenTests hidden = task.hiddenTests();
        if (!hidden.configured()) {
            return HiddenTestResult.notConfigured();
        }
        long started = System.nanoTime();
        List<String> failures = new ArrayList<>();
        List<HiddenCommandOutput> commands = new ArrayList<>();
        int filesCount = hidden.files().size();
        if (sandbox == null) {
            return failedResult(failures, commands, filesCount, started,
                "hidden_tests_malformed");
        }
        if (sandboxRunner == null) {
            return failedResult(failures, commands, filesCount, started,
                "hidden_tests_execution_failed");
        }
        if (!validShape(hidden)) {
            return failedResult(failures, commands, filesCount, started,
                "hidden_tests_malformed");
        }

        Path hostTemp = null;
        long timeoutNanos = timeout == null ? 0L : Math.max(1L, timeout.toNanos());
        long deadline = saturatingAdd(System.nanoTime(), timeoutNanos);
        String nonce = UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        String remoteRoot = REMOTE_ROOT + "/" + safeSegment(task.id()) + "-" + nonce;
        Map<String, String> env = Map.of(
            "EVAL_HIDDEN_DIR", remoteRoot,
            "EVAL_WORKSPACE", "/workspace",
            "EVAL_TASK_ID", safeSegment(task.id())
        );
        boolean setupPassed = true;
        boolean verifyPassed = true;
        boolean timedOut = false;

        try {
            hostTemp = Files.createTempDirectory("vibecode-eval-hidden-");
            restrictPermissions(hostTemp);
            List<Path> localFiles = new ArrayList<>();
            for (EvalTaskManifest.HiddenFile file : hidden.files()) {
                Path local = resolveInside(hostTemp, file.target());
                if (local.getParent() != null) {
                    Files.createDirectories(local.getParent());
                }
                Files.write(local, file.content());
                restrictPermissions(local);
                localFiles.add(local);
            }
            for (int index = 0; index < hidden.files().size(); index++) {
                EvalTaskManifest.HiddenFile file = hidden.files().get(index);
                String remote = remoteRoot + "/" + file.target();
                try {
                    sandboxRunner.putIsolatedFile(sandbox, localFiles.get(index), remote);
                } catch (Exception error) {
                    failures.add("hidden_tests_injection_failed:"
                        + redact(error.getMessage()));
                    return failedResult(failures, commands, filesCount, started, null);
                }
            }

            setupPassed = runPhase(
                sandbox, "hidden_setup", hidden.setup(), env, deadline,
                commands, failures
            );
            if (!setupPassed) {
                failures.add("hidden_tests_setup_failed");
                verifyPassed = false;
            } else if (expiredOrFailed(deadline, failures)) {
                timedOut = hasTimeout(failures);
                verifyPassed = false;
            } else {
                verifyPassed = runPhase(
                    sandbox, "hidden_verify", hidden.verify(), env, deadline,
                    commands, failures
                );
                if (!verifyPassed) {
                    failures.add("hidden_tests_verify_failed");
                }
            }
            timedOut = timedOut || hasTimeout(failures);
            boolean passed = setupPassed && verifyPassed && !timedOut && failures.isEmpty();
            return new HiddenTestResult(
                true,
                passed,
                setupPassed,
                verifyPassed,
                timedOut,
                filesCount,
                elapsedMs(started),
                List.copyOf(failures),
                List.copyOf(commands),
                false
            );
        } catch (Exception error) {
            failures.add("hidden_tests_failed:" + redact(error.getMessage()));
            return failedResult(failures, commands, filesCount, started, null);
        } finally {
            deleteTree(hostTemp);
        }
    }

    private boolean runPhase(
        SandboxHandle sandbox,
        String phase,
        List<String> commands,
        Map<String, String> env,
        long deadline,
        List<HiddenCommandOutput> outputs,
        List<String> failures
    ) {
        for (String command : commands) {
            if (commands.size() > EvalTaskManifest.MAX_COMMANDS) {
                failures.add("hidden_tests_malformed");
                return false;
            }
            if (System.nanoTime() >= deadline) {
                failures.add("hidden_tests_timeout");
                return false;
            }
            long remainingNanos = deadline - System.nanoTime();
            Duration remaining = Duration.ofNanos(Math.max(1L, remainingNanos));
            ExecResult result;
            try {
                result = sandboxRunner.exec(sandbox, new ExecRequest(
                    command,
                    null,
                    remaining,
                    MAX_OUTPUT_BYTES,
                    env
                ));
            } catch (Exception error) {
                failures.add("hidden_tests_execution_failed:"
                    + redact(error.getMessage()));
                return false;
            }
            if (result == null) {
                failures.add("hidden_tests_execution_failed");
                return false;
            }
            outputs.add(new HiddenCommandOutput(
                phase,
                redact(command),
                result.timedOut() ? -1 : result.exitCode(),
                result.timedOut(),
                result.truncated(),
                redact(result.output())
            ));
            if (result.timedOut()) {
                failures.add("hidden_tests_timeout");
                return false;
            }
            if (result.exitCode() != 0) {
                return false;
            }
        }
        return true;
    }

    private static boolean expiredOrFailed(long deadline, List<String> failures) {
        if (System.nanoTime() >= deadline) {
            failures.add("hidden_tests_timeout");
            return true;
        }
        return !failures.isEmpty();
    }

    private static boolean hasTimeout(List<String> failures) {
        return failures.contains("hidden_tests_timeout");
    }

    private static boolean validShape(EvalTaskManifest.HiddenTests hidden) {
        if (hidden.files().isEmpty() || hidden.verify().isEmpty()) {
            return false;
        }
        if (hidden.files().size() > MAX_FILES
            || hidden.setup().size() > EvalTaskManifest.MAX_COMMANDS
            || hidden.verify().size() > EvalTaskManifest.MAX_COMMANDS) {
            return false;
        }
        long total = 0;
        Set<String> targets = new java.util.HashSet<>();
        for (EvalTaskManifest.HiddenFile file : hidden.files()) {
            if (file == null || file.target() == null || file.target().isBlank()
                || !targets.add(file.target())) {
                return false;
            }
            try {
                EvalTaskManifest.validateRelativePath(file.target(), "hidden target", false);
            } catch (IllegalArgumentException error) {
                return false;
            }
            byte[] content = file.content();
            if (content.length > MAX_FILE_BYTES) {
                return false;
            }
            total += content.length;
            if (total > MAX_TOTAL_BYTES) {
                return false;
            }
        }
        return true;
    }

    private HiddenTestResult failedResult(
        List<String> failures,
        List<HiddenCommandOutput> commands,
        int filesCount,
        long started,
        String extraReason
    ) {
        if (extraReason != null && !extraReason.isBlank()) {
            failures.add(extraReason);
        }
        return new HiddenTestResult(
            true,
            false,
            false,
            false,
            hasTimeout(failures),
            filesCount,
            elapsedMs(started),
            List.copyOf(failures),
            List.copyOf(commands),
            false
        );
    }

    private static Path resolveInside(Path root, String target) throws IOException {
        Path resolved = root.resolve(target).normalize();
        if (!resolved.startsWith(root)) {
            throw new IOException("Hidden test target escapes temporary directory: " + target);
        }
        return resolved;
    }

    private static void restrictPermissions(Path path) {
        try {
            if (Files.getFileStore(path).supportsFileAttributeView("posix")) {
                Set<PosixFilePermission> permissions = Files.isDirectory(path)
                    ? PosixFilePermissions.fromString("rwx------")
                    : PosixFilePermissions.fromString("rw-------");
                Files.setPosixFilePermissions(path, permissions);
            }
        } catch (IOException | UnsupportedOperationException ignored) {
            // best effort; temporary directory is already private to the supervisor user
        }
    }

    private static void deleteTree(Path root) {
        if (root == null || !Files.exists(root)) {
            return;
        }
        try (Stream<Path> paths = Files.walk(root)) {
            paths.sorted(Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                    // best effort
                }
            });
        } catch (IOException ignored) {
            // best effort
        }
    }

    private String redact(String value) {
        return redactor.redact(value == null ? "" : value);
    }

    private static String safeSegment(String value) {
        String raw = value == null ? "task" : value.toLowerCase(Locale.ROOT);
        String safe = raw.replaceAll("[^a-z0-9_.-]", "_");
        if (safe.length() > 64) {
            safe = safe.substring(0, 64);
        }
        return safe.isEmpty() ? "task" : safe;
    }

    private static long elapsedMs(long startedNanos) {
        return Math.max(0L, (System.nanoTime() - startedNanos) / 1_000_000L);
    }

    private static long saturatingAdd(long value, long delta) {
        if (delta > 0 && value > Long.MAX_VALUE - delta) {
            return Long.MAX_VALUE;
        }
        return value + delta;
    }
}
