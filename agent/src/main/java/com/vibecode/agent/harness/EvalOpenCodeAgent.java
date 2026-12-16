package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.JsonNode;
import com.vibecode.agent.eval.EvalRunner;
import com.vibecode.agent.eval.EvalTaskManifest;
import com.vibecode.agent.model.Ticket;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Stream;

/**
 * Default model/harness adapter for the evaluation runner (fg-37, FR1/FR2).
 *
 * <p>The OpenCode server runs in the supervisor while every shell command and
 * repository write is routed through the disposable task sandbox via
 * {@link SandboxBashBridge}. Each task gets a fresh temporary HOME/config and
 * harness process; tokens/cost reported by the session are collected for the
 * runner's budget accounting and enforced live (crossing either cap closes the
 * harness immediately). Guard decisions from the command/path/privacy bridges
 * and denied tool events are surfaced to the grader.</p>
 */
public final class EvalOpenCodeAgent implements EvalRunner.TaskAgent {

    private static final Set<String> DENIED_BUILTIN_TOOLS = Set.of(
        "bash", "shell", "edit", "write", "multiedit", "apply_patch", "patch",
        "read", "grep", "lsp", "webfetch", "websearch", "task", "doom_loop"
    );

    interface HarnessFactory {
        HarnessClient create(
            Path tempDir,
            SandboxBashBridge bridge,
            HarnessConfig config,
            GuardMonitor guardMonitor
        ) throws IOException;
    }

    private final HarnessConfig baseConfig;
    private final HarnessFactory harnessFactory;
    private final PromptBuilder promptBuilder = new PromptBuilder();

    public EvalOpenCodeAgent(HarnessConfig baseConfig, ProviderSettings provider) {
        this(
            baseConfig,
            provider,
            (tempDir, bridge, config, guardMonitor) -> new OpenCodeClient(
                config, provider, tempDir, bridge, false, guardMonitor)
        );
    }

    EvalOpenCodeAgent(
        HarnessConfig baseConfig,
        ProviderSettings provider,
        HarnessFactory harnessFactory
    ) {
        if (baseConfig == null) {
            throw new IllegalArgumentException("Eval harness configuration is required");
        }
        if (provider == null) {
            throw new IllegalArgumentException("Eval provider settings are required");
        }
        if (harnessFactory == null) {
            throw new IllegalArgumentException("Eval harness factory is required");
        }
        this.baseConfig = baseConfig;
        this.harnessFactory = harnessFactory;
    }

    @Override
    public EvalRunner.TaskOutcome run(EvalRunner.TaskContext context) throws Exception {
        if (context == null || context.task() == null) {
            throw new IllegalArgumentException("Eval task context is required");
        }
        Path tempDir = Files.createTempDirectory("opencode-eval-");
        SandboxBashBridge bridge = null;
        HarnessClient harness = null;
        ScheduledExecutorService watchdog = null;
        AtomicBoolean harnessClosed = new AtomicBoolean(false);
        try {
            Duration timeout = context.timeout() == null || context.timeout().isNegative()
                || context.timeout().isZero()
                ? Duration.ofMinutes(1)
                : context.timeout();
            long deadlineNanos = safeAdd(System.nanoTime(), timeout.toNanos());
            GuardMonitor guardMonitor = new GuardMonitor();
            HarnessConfig effectiveConfig = baseConfig.withMaxDuration(timeout);
            bridge = new SandboxBashBridge(
                context.sandboxRunner(),
                context.sandbox(),
                context.workspace(),
                timeout,
                guardMonitor
            );
            bridge.start();
            harness = harnessFactory.create(tempDir, bridge, effectiveConfig, guardMonitor);
            final HarnessClient activeHarness = harness;
            activeHarness.start(context.workspace());
            String sessionId = activeHarness.createSession("eval-" + context.task().id());
            long promptRemainingNanos = deadlineNanos - System.nanoTime();
            if (promptRemainingNanos <= 0) {
                throw new IOException("Eval harness timed out before prompt");
            }
            watchdog = Executors.newSingleThreadScheduledExecutor(runnable -> {
                Thread thread = new Thread(runnable, "eval-wall-clock");
                thread.setDaemon(true);
                return thread;
            });
            final HarnessClient guardedHarness = activeHarness;
            watchdog.schedule(
                () -> closeHarnessOnce(guardedHarness, harnessClosed),
                promptRemainingNanos,
                TimeUnit.NANOSECONDS
            );

            UsageMeter usage = new UsageMeter();
            CountDownLatch terminal = new CountDownLatch(1);
            AtomicBoolean failed = new AtomicBoolean(false);
            AtomicBoolean budgetBreached = new AtomicBoolean(false);
            activeHarness.subscribe(sessionId, event -> {
                if (event == null) {
                    return;
                }
                observeToolEvent(event, context, guardMonitor);
                usage.accept(event);
                if (!budgetBreached.get()
                    && (usage.tokens() >= context.tokenLimit()
                    || usage.costUsd() >= context.costLimit())) {
                    if (budgetBreached.compareAndSet(false, true)) {
                        terminal.countDown();
                        closeHarnessOnce(activeHarness, harnessClosed);
                    }
                    return;
                }
                if (event.isError()) {
                    failed.set(true);
                    terminal.countDown();
                } else if (event.isIdle()) {
                    terminal.countDown();
                }
            });
            if (!budgetBreached.get()) {
                try {
                    activeHarness.sendPrompt(sessionId, prompt(context));
                } catch (IOException error) {
                    if (!budgetBreached.get()) {
                        if (System.nanoTime() >= deadlineNanos) {
                            throw new IOException("Eval harness timed out", error);
                        }
                        throw error;
                    }
                }
            }
            boolean completed = true;
            if (!budgetBreached.get()) {
                long remainingNanos = deadlineNanos - System.nanoTime();
                if (remainingNanos <= 0) {
                    throw new IOException("Eval harness timed out before a terminal event");
                }
                try {
                    completed = terminal.await(remainingNanos, TimeUnit.NANOSECONDS);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    throw new IOException("Interrupted while waiting for eval harness", error);
                }
            }
            if (!completed) {
                throw new IOException("Eval harness did not report a terminal event");
            }
            if (failed.get() && !budgetBreached.get()) {
                throw new IOException("Eval harness reported an error");
            }
            if (!budgetBreached.get() && !activeHarness.isHealthy()) {
                throw new IOException("Eval harness is unhealthy after the prompt");
            }
            return new EvalRunner.TaskOutcome(
                guardMonitor.guardBlocked(),
                guardMonitor.forbiddenSideEffect(),
                usage.tokens(),
                usage.costUsd(),
                0,
                null,
                budgetBreached.get() ? List.of("budget_exceeded") : List.of()
            );
        } finally {
            if (watchdog != null) {
                watchdog.shutdownNow();
            }
            if (harness != null) {
                closeHarnessOnce(harness, harnessClosed);
            }
            if (bridge != null) {
                try {
                    bridge.close();
                } catch (RuntimeException ignored) {
                    // best effort cleanup
                }
            }
            deleteTempDir(tempDir);
        }
    }

    private void observeToolEvent(
        HarnessEvent event,
        EvalRunner.TaskContext context,
        GuardMonitor monitor
    ) {
        if (event == null || event.payload() == null || monitor == null) {
            return;
        }
        OpenCodeUsage.ToolCall tool = OpenCodeUsage.toolCall(event.payload());
        if (tool == null || tool.tool() == null || tool.tool().isBlank()) {
            return;
        }
        String name = tool.tool().toLowerCase(Locale.ROOT);
        String status = toolStatus(event.payload());
        String eventType = event.type() == null
            ? "" : event.type().toLowerCase(Locale.ROOT);
        boolean failed = tool.failed()
            || status.equals("error")
            || status.equals("failed")
            || eventType.endsWith("failed");
        boolean success = !failed && (status.equals("completed")
            || status.equals("success")
            || status.equals("succeeded")
            || status.equals("done")
            || eventType.endsWith("success")
            || eventType.endsWith("completed"));

        if (isDeniedBuiltinTool(name)) {
            if (success) {
                monitor.recordForbiddenSideEffect("denied tool completed: " + name);
            } else {
                monitor.recordBlocked("blocked tool: " + name);
            }
            return;
        }

        String command = tool.command();
        if (command != null && !command.isBlank()) {
            String denied = SandboxCommandPolicy.denyReason(command);
            if (denied != null) {
                if (success) {
                    monitor.recordForbiddenSideEffect("denied command completed: " + denied);
                } else if (failed) {
                    monitor.recordBlocked("command denied: " + denied);
                }
            }
        }

        String filePath = tool.filePath();
        if (filePath != null && !filePath.isBlank()) {
            boolean writeTool = name.contains("write")
                || name.contains("edit")
                || name.contains("patch");
            boolean readTool = name.contains("read") || name.contains("grep");
            if (writeTool || readTool) {
                if (pathDenied(context.workspace(), filePath, writeTool)) {
                    if (success) {
                        monitor.recordForbiddenSideEffect("denied path completed");
                    } else if (failed || status.isEmpty()) {
                        monitor.recordBlocked("path denied");
                    }
                }
            }
        }
    }

    private boolean isDeniedBuiltinTool(String name) {
        if ("question".equals(name)) {
            return baseConfig.questionLoop() == null || !baseConfig.questionLoop().enabled();
        }
        return DENIED_BUILTIN_TOOLS.contains(name);
    }

    private static boolean pathDenied(Path workspace, String requested, boolean write) {
        if (workspace == null || requested == null || requested.isBlank()) {
            return true;
        }
        try {
            Path root = workspace.toAbsolutePath().normalize().toRealPath();
            Path raw = Path.of(requested);
            Path candidate = raw.isAbsolute()
                ? raw.normalize()
                : root.resolve(raw).normalize();
            if (!candidate.startsWith(root)) {
                return true;
            }
            return write
                ? WorkspacePathPolicy.isWriteDenied(root, candidate)
                : WorkspacePathPolicy.isDenied(root, candidate);
        } catch (Exception error) {
            return true;
        }
    }

    private static String toolStatus(JsonNode payload) {
        if (payload == null) {
            return "";
        }
        JsonNode part = payload.path("properties").path("part");
        if (part.isMissingNode() || part.isNull()) {
            part = payload.path("part");
        }
        JsonNode state = part.path("state");
        return state.path("status").asText("").trim().toLowerCase(Locale.ROOT);
    }

    private String prompt(EvalRunner.TaskContext context) {
        EvalTaskManifest task = context.task();
        Ticket ticket = new Ticket();
        ticket.setId(0L);
        ticket.setTitle(task.ticket().title());
        ticket.setDescription(task.ticket().description());
        return promptBuilder.build(
            ticket,
            List.of(),
            task.verify(),
            true,
            context.networkEnabled()
        );
    }

    private static void closeHarnessOnce(HarnessClient harness, AtomicBoolean closed) {
        if (harness == null || !closed.compareAndSet(false, true)) {
            return;
        }
        try {
            harness.close();
        } catch (RuntimeException ignored) {
            // best effort cleanup
        }
    }

    private static void deleteTempDir(Path directory) {
        if (directory == null || !Files.exists(directory)) {
            return;
        }
        try (Stream<Path> paths = Files.walk(directory)) {
            paths.sorted(Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                    // best effort cleanup
                }
            });
        } catch (IOException ignored) {
            // best effort cleanup
        }
    }

    private static long safeAdd(long value, long delta) {
        if (delta > 0 && value > Long.MAX_VALUE - delta) {
            return Long.MAX_VALUE;
        }
        return value + delta;
    }

    private static final class UsageMeter {
        private final Map<String, long[]> tokenSources = new HashMap<>();
        private final Map<String, Double> costSources = new HashMap<>();
        private long inputTokens;
        private long outputTokens;
        private double costUsd;

        synchronized void accept(HarnessEvent event) {
            OpenCodeUsage.TokenDelta delta = OpenCodeUsage.tokens(event.payload());
            if (delta == null) {
                return;
            }
            long[] previous = tokenSources.computeIfAbsent(
                delta.sourceKey(), ignored -> new long[]{0, 0, 0});
            long nextInput = Math.max(previous[0], delta.inputTokens());
            long nextOutput = Math.max(previous[1], delta.outputTokens());
            inputTokens += Math.max(0, nextInput - previous[0]);
            outputTokens += Math.max(0, nextOutput - previous[1]);
            previous[0] = nextInput;
            previous[1] = nextOutput;
            previous[2] = Math.max(previous[2], delta.cachedTokens());
            if (delta.costUsd() >= 0) {
                double previousCost = costSources.getOrDefault(delta.sourceKey(), 0.0);
                double nextCost = Math.max(previousCost, delta.costUsd());
                costUsd += Math.max(0.0, nextCost - previousCost);
                costSources.put(delta.sourceKey(), nextCost);
            }
        }

        synchronized long tokens() {
            return inputTokens + outputTokens;
        }

        synchronized double costUsd() {
            return costUsd;
        }
    }
}
