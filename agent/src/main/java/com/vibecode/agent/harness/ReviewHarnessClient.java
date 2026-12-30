package com.vibecode.agent.harness;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;

/**
 * Runs one read-only review session (fg-31c, FR1/FR3).
 *
 * <p>The client owns the OpenCode lifecycle and prompt/event handling; the
 * caller owns the disposable workspace and supervisor verification. The
 * OpenCode config denies the write/edit bridge tools and the shell, and the
 * returned text is the assistant's final message for
 * {@link ReviewResultParser}.</p>
 */
public final class ReviewHarnessClient implements AutoCloseable {

    static final Duration DEFAULT_TERMINAL_TIMEOUT = Duration.ofSeconds(15);

    private final HarnessClient harness;
    private final ReviewPromptBuilder promptBuilder;
    private final Duration terminalTimeout;
    private final HarnessPromptRunner runner;
    private volatile Usage lastUsage = Usage.none();

    public ReviewHarnessClient(HarnessClient harness) {
        this(harness, new ReviewPromptBuilder(), DEFAULT_TERMINAL_TIMEOUT);
    }

    ReviewHarnessClient(
        HarnessClient harness,
        ReviewPromptBuilder promptBuilder,
        Duration terminalTimeout
    ) {
        if (harness == null) {
            throw new IllegalArgumentException("harness is required");
        }
        this.harness = harness;
        this.promptBuilder = promptBuilder == null ? new ReviewPromptBuilder() : promptBuilder;
        this.terminalTimeout = terminalTimeout == null || terminalTimeout.isNegative()
            ? DEFAULT_TERMINAL_TIMEOUT
            : terminalTimeout;
        this.runner = new HarnessPromptRunner(
            "review", "reviewer returned no review text", this.terminalTimeout);
    }

    /**
     * Production factory. {@code reviewMode} denies the guarded write/edit
     * tools and the shell while leaving the workspace writable for the
     * supervisor's verification.
     */
    public static ReviewHarnessClient open(
        HarnessConfig config,
        ProviderSettings provider,
        Path tempDir
    ) {
        return new ReviewHarnessClient(
            new OpenCodeClient(config, provider, tempDir, null, true));
    }

    /**
     * Read-only QA session (fg-159): sandbox read/grep/bash allowed, edits and
     * publishing denied. The caller owns the sandbox bridge lifecycle.
     */
    public static ReviewHarnessClient openQa(
        HarnessConfig config,
        ProviderSettings provider,
        Path tempDir,
        SandboxBashBridge bridge,
        Duration terminalTimeout
    ) {
        return new ReviewHarnessClient(
            new OpenCodeClient(config, provider, tempDir, bridge,
                OpenCodeConfigWriter.Mode.QA),
            new ReviewPromptBuilder(),
            terminalTimeout
        );
    }

    /**
     * Start the harness in the workspace, send the review prompt and return the
     * assistant's final text. OpenCode event delivery is asynchronous, so a
     * blank transcript waits for a terminal (idle/error) event. An empty or
     * unhealthy result is an IOException so the processor fails closed.
     */
    public String review(Path workspace, String title, ReviewPromptBuilder.Request request)
        throws IOException {
        if (request == null) {
            throw new IOException("review prompt request is required");
        }
        return review(workspace, title, promptBuilder.build(request));
    }

    public String review(Path workspace, String title, String prompt) throws IOException {
        if (workspace == null) {
            throw new IOException("review workspace is required");
        }
        if (prompt == null || prompt.isBlank()) {
            throw new IOException("review prompt is required");
        }
        lastUsage = Usage.none();
        TokenCollector collector = new TokenCollector();
        String text = runner.run(harness, workspace, title, prompt, collector::accept);
        lastUsage = collector.usage();
        return text;
    }

    /**
     * Token usage reported by the provider during the last review turn.
     * Providers that do not report usage leave both counters null instead of
     * pretending the pass was free (fg-162 D7).
     */
    public Usage usage() {
        return lastUsage;
    }

    /** Same as {@link #review(Path, String, String)} with a raw event observer. */
    public String review(
        Path workspace,
        String title,
        String prompt,
        java.util.function.Consumer<HarnessEvent> observer
    ) throws IOException {
        if (workspace == null) {
            throw new IOException("review workspace is required");
        }
        if (prompt == null || prompt.isBlank()) {
            throw new IOException("review prompt is required");
        }
        return runner.run(harness, workspace, title, prompt, observer);
    }

    public boolean isHealthy() {
        return harness.isHealthy();
    }

    @Override
    public void close() {
        harness.close();
    }

    /** Token usage for one review turn; null when the provider did not report it. */
    public record Usage(Long tokensIn, Long tokensOut) {
        public Usage {
            tokensIn = tokensIn == null || tokensIn < 0 ? null : tokensIn;
            tokensOut = tokensOut == null || tokensOut < 0 ? null : tokensOut;
        }

        public static Usage none() {
            return new Usage(null, null);
        }

        public boolean reported() {
            return tokensIn != null || tokensOut != null;
        }

        public long totalTokens() {
            return (tokensIn == null ? 0 : tokensIn) + (tokensOut == null ? 0 : tokensOut);
        }
    }

    /**
     * Accumulates cumulative token snapshots per source message/session. The
     * same max-delta rule as HarnessBudgetTracker avoids double-counting a
     * message that is emitted repeatedly as it grows.
     */
    private static final class TokenCollector {
        private final Map<String, long[]> sources = new HashMap<>();
        private long input;
        private long output;
        private boolean reported;

        synchronized void accept(HarnessEvent event) {
            OpenCodeUsage.TokenDelta delta = event == null
                ? null
                : OpenCodeUsage.tokens(event.payload());
            if (delta == null) {
                return;
            }
            reported = true;
            long[] previous = sources.computeIfAbsent(
                delta.sourceKey() == null ? "anon" : delta.sourceKey(),
                ignored -> new long[]{0, 0});
            long nextInput = Math.max(previous[0], delta.inputTokens());
            long nextOutput = Math.max(previous[1], delta.outputTokens());
            input += Math.max(0, nextInput - previous[0]);
            output += Math.max(0, nextOutput - previous[1]);
            previous[0] = nextInput;
            previous[1] = nextOutput;
        }

        synchronized Usage usage() {
            if (!reported) {
                return Usage.none();
            }
            return new Usage(input, output);
        }
    }
}
