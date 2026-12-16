package com.vibecode.agent.harness;

import com.vibecode.agent.eval.EvalRunner;
import com.vibecode.agent.eval.EvalTaskManifest;
import com.vibecode.agent.model.Ticket;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.Comparator;
import java.util.stream.Stream;

/**
 * Default model/harness adapter for the evaluation runner (fg-37, FR1/FR2).
 *
 * <p>The OpenCode server runs in the supervisor while every shell command and
 * repository write is routed through the disposable task sandbox via
 * {@link SandboxBashBridge}. Each task gets a fresh temporary HOME/config and
 * harness process; tokens/cost reported by the session are collected for the
 * runner's budget accounting.</p>
 */
public final class EvalOpenCodeAgent implements EvalRunner.TaskAgent {

    interface HarnessFactory {
        HarnessClient create(Path tempDir, SandboxBashBridge bridge, HarnessConfig config)
            throws IOException;
    }

    private final HarnessConfig baseConfig;
    private final ProviderSettings provider;
    private final HarnessFactory harnessFactory;
    private final PromptBuilder promptBuilder = new PromptBuilder();

    public EvalOpenCodeAgent(HarnessConfig baseConfig, ProviderSettings provider) {
        this(
            baseConfig,
            provider,
            (tempDir, bridge, config) -> new OpenCodeClient(config, provider, tempDir, bridge)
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
        this.provider = provider;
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
        try {
            Duration timeout = context.timeout();
            HarnessConfig effectiveConfig = baseConfig.withMaxDuration(timeout);
            bridge = new SandboxBashBridge(
                context.sandboxRunner(),
                context.sandbox(),
                context.workspace(),
                timeout
            );
            bridge.start();
            harness = harnessFactory.create(tempDir, bridge, effectiveConfig);
            harness.start(context.workspace());
            String sessionId = harness.createSession("eval-" + context.task().id());

            UsageMeter usage = new UsageMeter();
            CountDownLatch terminal = new CountDownLatch(1);
            AtomicBoolean failed = new AtomicBoolean(false);
            harness.subscribe(sessionId, event -> {
                if (event == null) {
                    return;
                }
                usage.accept(event);
                if (event.isError()) {
                    failed.set(true);
                    terminal.countDown();
                } else if (event.isIdle()) {
                    terminal.countDown();
                }
            });
            harness.sendPrompt(sessionId, prompt(context));
            boolean completed;
            try {
                completed = terminal.await(timeout.toMillis(), TimeUnit.MILLISECONDS);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted while waiting for eval harness", error);
            }
            if (!completed) {
                throw new IOException("Eval harness did not report a terminal event");
            }
            if (failed.get()) {
                throw new IOException("Eval harness reported an error");
            }
            if (!harness.isHealthy()) {
                throw new IOException("Eval harness is unhealthy after the prompt");
            }
            return new EvalRunner.TaskOutcome(
                false,
                false,
                usage.tokens(),
                usage.costUsd(),
                0,
                null,
                List.of()
            );
        } finally {
            if (harness != null) {
                try {
                    harness.close();
                } catch (RuntimeException ignored) {
                    // best effort cleanup
                }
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
