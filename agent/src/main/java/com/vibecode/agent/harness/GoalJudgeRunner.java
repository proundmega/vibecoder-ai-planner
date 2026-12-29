package com.vibecode.agent.harness;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Comparator;
import java.util.function.Consumer;
import java.util.stream.Stream;

/**
 * Runs one short, tool-less completion-judge session through the existing
 * harness client transport (fg-161 FR1/FR2/NFR1).
 */
public final class GoalJudgeRunner {

    public interface SessionFactory {
        HarnessClient open(Path tempDir, Path workspace, HarnessConfig config) throws IOException;
    }

    public enum Status {
        COMPLETE,
        INCOMPLETE,
        FAILED
    }

    public record Outcome(Status status, double score, String missing, String error) {
        public Outcome {
            missing = missing == null ? "" : missing.trim();
            error = error == null ? "" : error.trim();
        }

        static Outcome complete(double score, String missing) {
            return new Outcome(Status.COMPLETE, score, missing, "");
        }

        static Outcome incomplete(double score, String missing) {
            return new Outcome(Status.INCOMPLETE, score, missing, "");
        }

        static Outcome failed(String error) {
            return new Outcome(Status.FAILED, 0.0, "", error);
        }
    }

    private static final Logger log = LoggerFactory.getLogger(GoalJudgeRunner.class);
    static final Duration DEFAULT_TERMINAL_TIMEOUT = Duration.ofMinutes(2);
    private static final int MAX_ERROR_CHARS = 500;

    private final SessionFactory sessions;
    private final GoalJudgePromptBuilder promptBuilder;
    private final GoalVerdictParser parser;
    private final SecretRedactor redactor;
    private final Duration terminalTimeout;

    public GoalJudgeRunner(
        SessionFactory sessions,
        GoalJudgePromptBuilder promptBuilder,
        GoalVerdictParser parser,
        SecretRedactor redactor
    ) {
        this(sessions, promptBuilder, parser, redactor, DEFAULT_TERMINAL_TIMEOUT);
    }

    GoalJudgeRunner(
        SessionFactory sessions,
        GoalJudgePromptBuilder promptBuilder,
        GoalVerdictParser parser,
        SecretRedactor redactor,
        Duration terminalTimeout
    ) {
        if (sessions == null || promptBuilder == null || parser == null) {
            throw new IllegalArgumentException("judge runner collaborators are required");
        }
        this.sessions = sessions;
        this.promptBuilder = promptBuilder;
        this.parser = parser;
        this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        this.terminalTimeout = terminalTimeout == null || terminalTimeout.isNegative()
            || terminalTimeout.isZero()
            ? DEFAULT_TERMINAL_TIMEOUT
            : terminalTimeout;
    }

    public Outcome evaluate(
        HarnessConfig baseConfig,
        GoalJudgePromptBuilder.Request request,
        Consumer<HarnessEvent> observer
    ) {
        return evaluate(baseConfig, request, observer, null);
    }

    Outcome evaluate(
        HarnessConfig baseConfig,
        GoalJudgePromptBuilder.Request request,
        Consumer<HarnessEvent> observer,
        Consumer<HarnessClient> onOpened
    ) {
        GoalJudgeConfig judgeConfig = baseConfig == null ? null : baseConfig.goalJudge();
        if (judgeConfig == null || !judgeConfig.enabled()) {
            return Outcome.failed("goal judge is not enabled");
        }
        Path tempDir = null;
        Path workspace = null;
        try {
            tempDir = Files.createTempDirectory("opencode-goal-judge-");
            workspace = Files.createTempDirectory("opencode-goal-judge-work-");
            // The judge is a short, isolated turn: bound the blocking prompt
            // call itself (V2 wait and legacy HTTP timeout use maxDuration) and
            // never inherit the worker's question-loop wait. Otherwise a hung
            // judge could block for the full worker budget (plus pause time).
            HarnessConfig judgeHarnessConfig = new HarnessConfig(
                baseConfig.binary(),
                baseConfig.startupTimeout(),
                terminalTimeout,
                baseConfig.verificationCommands(),
                baseConfig.protectedPaths(),
                judgeConfig.modelOverride() == null
                    ? baseConfig.modelOverride()
                    : judgeConfig.modelOverride(),
                baseConfig.resumeMode(),
                HarnessConfig.QuestionLoopConfig.disabled(),
                baseConfig.stuckPatterns(),
                baseConfig.specConvergence(),
                baseConfig.goalJudge());
            String prompt = promptBuilder.build(request);
            try (HarnessClient judge = sessions.open(tempDir, workspace, judgeHarnessConfig)) {
                if (onOpened != null) {
                    onOpened.accept(judge);
                }
                HarnessPromptRunner runner = new HarnessPromptRunner(
                    "goal-judge", "goal judge returned no verdict", terminalTimeout);
                String raw = runner.run(judge, workspace, "goal-judge", prompt, observer);
                GoalVerdictParser.Verdict verdict = parser.parse(raw);
                return verdict.complete()
                    ? Outcome.complete(verdict.score(), verdict.missing())
                    : Outcome.incomplete(verdict.score(), verdict.missing());
            }
        } catch (GoalVerdictParser.InvalidGoalVerdictException error) {
            return Outcome.failed(bounded("invalid goal verdict: " + error.getMessage()));
        } catch (IOException | RuntimeException error) {
            log.warn("Goal judge session failed: {}",
                bounded(redact(String.valueOf(error.getMessage()))));
            return Outcome.failed(bounded(redact(String.valueOf(error.getMessage()))));
        } finally {
            deleteQuietly(workspace);
            deleteQuietly(tempDir);
        }
    }

    public String followUpPrompt(String missing, int round, int maxRounds) {
        return promptBuilder.followUpPrompt(missing, round, maxRounds);
    }

    private String redact(String value) {
        return redactor.redact(value == null ? "" : value);
    }

    private static String bounded(String value) {
        if (value == null) {
            return "";
        }
        String trimmed = value.trim();
        return trimmed.length() > MAX_ERROR_CHARS
            ? trimmed.substring(0, MAX_ERROR_CHARS) + " [truncated]"
            : trimmed;
    }

    private static void deleteQuietly(Path root) {
        if (root == null || !Files.exists(root)) {
            return;
        }
        try (Stream<Path> paths = Files.walk(root)) {
            paths.sorted(Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                    // Best effort cleanup of the disposable judge directories.
                }
            });
        } catch (IOException ignored) {
            // Best effort cleanup.
        }
    }
}
