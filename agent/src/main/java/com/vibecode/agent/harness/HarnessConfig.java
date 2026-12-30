package com.vibecode.agent.harness;

import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.function.Function;

/**
 * Harness configuration derived from environment variables.
 *
 * <p>The OpenCode harness is the only build path; there is no legacy mode.</p>
 */
public record HarnessConfig(
    String binary,
    Duration startupTimeout,
    Duration maxDuration,
    List<String> verificationCommands,
    List<String> protectedPaths,
    String modelOverride,
    String resumeMode,
    QuestionLoopConfig questionLoop,
    StuckPatternConfig stuckPatterns,
    boolean specConvergence,
    GoalJudgeConfig goalJudge
) {

    public static final String DEFAULT_BINARY = "opencode";
    public static final String RESUME_MODE_RESTART = "restart";
    public static final String RESUME_MODE_RESUME = "resume";
    public static final String DEFAULT_PROTECTED_PATHS =
        ".env*;**/.env*;Jenkinsfile;**/Jenkinsfile;.github/**;**/.github/**;**/secrets/**";

    /**
     * Backwards-compatible constructor for callers written before fg-55. The
     * question loop defaults to off, which is the Phase 1 behavior.
     */
    public HarnessConfig(
        String binary,
        Duration startupTimeout,
        Duration maxDuration,
        List<String> verificationCommands,
        List<String> protectedPaths,
        String modelOverride,
        String resumeMode
    ) {
        this(binary, startupTimeout, maxDuration, verificationCommands,
            protectedPaths, modelOverride, resumeMode, QuestionLoopConfig.disabled(),
            StuckPatternConfig.defaults(), false, GoalJudgeConfig.disabled());
    }

    /**
     * Backwards-compatible constructor before fg-160. Uses the default stuck
     * pattern thresholds.
     */
    public HarnessConfig(
        String binary,
        Duration startupTimeout,
        Duration maxDuration,
        List<String> verificationCommands,
        List<String> protectedPaths,
        String modelOverride,
        String resumeMode,
        QuestionLoopConfig questionLoop
    ) {
        this(binary, startupTimeout, maxDuration, verificationCommands,
            protectedPaths, modelOverride, resumeMode, questionLoop,
            StuckPatternConfig.defaults(), false, GoalJudgeConfig.disabled());
    }

    /**
     * Backwards-compatible constructor before fg-158. Spec convergence is off
     * by default, preserving existing review prompts.
     */
    public HarnessConfig(
        String binary,
        Duration startupTimeout,
        Duration maxDuration,
        List<String> verificationCommands,
        List<String> protectedPaths,
        String modelOverride,
        String resumeMode,
        QuestionLoopConfig questionLoop,
        StuckPatternConfig stuckPatterns
    ) {
        this(binary, startupTimeout, maxDuration, verificationCommands,
            protectedPaths, modelOverride, resumeMode, questionLoop, stuckPatterns, false,
            GoalJudgeConfig.disabled());
    }

    /**
     * Backwards-compatible constructor before fg-161. The completion judge is
     * disabled by default.
     */
    public HarnessConfig(
        String binary,
        Duration startupTimeout,
        Duration maxDuration,
        List<String> verificationCommands,
        List<String> protectedPaths,
        String modelOverride,
        String resumeMode,
        QuestionLoopConfig questionLoop,
        StuckPatternConfig stuckPatterns,
        boolean specConvergence
    ) {
        this(binary, startupTimeout, maxDuration, verificationCommands,
            protectedPaths, modelOverride, resumeMode, questionLoop, stuckPatterns,
            specConvergence, GoalJudgeConfig.disabled());
    }

    /** Return a copy with a replaced question-loop config. */
    public HarnessConfig withQuestionLoop(QuestionLoopConfig loop) {
        return new HarnessConfig(binary, startupTimeout, maxDuration,
            verificationCommands, protectedPaths, modelOverride, resumeMode, loop,
            stuckPatterns, specConvergence, goalJudge);
    }

    /** Return a copy with a shorter overall budget for one profile round. */
    public HarnessConfig withMaxDuration(Duration budget) {
        if (budget == null || budget.isNegative() || budget.isZero()) {
            return this;
        }
        return new HarnessConfig(binary, startupTimeout, budget,
            verificationCommands, protectedPaths, modelOverride, resumeMode, questionLoop,
            stuckPatterns, specConvergence, goalJudge);
    }

    public static HarnessConfig fromEnvironment() {
        return from(System::getenv);
    }

    /**
     * Parses a configuration from an environment lookup. Kept package-visible so
     * tests do not need to mutate process environment variables.
     */
    public static HarnessConfig from(Function<String, String> env) {
        String binary = value(env, "HARNESS_BIN", DEFAULT_BINARY);
        long startupMs = longValue(env, "HARNESS_STARTUP_TIMEOUT_MS", 30_000L);
        long maxMinutes = longValue(env, "HARNESS_MAX_DURATION_MINUTES", 45L);

        String model = value(env, "HARNESS_MODEL", "");
        String resumeMode = value(env, "HARNESS_RESUME_MODE", RESUME_MODE_RESTART)
            .toLowerCase();

        return new HarnessConfig(
            binary,
            Duration.ofMillis(startupMs),
            Duration.ofMinutes(maxMinutes),
            split(value(env, "HARNESS_VERIFY_COMMANDS", "")),
            split(value(env, "HARNESS_PROTECTED_PATHS", DEFAULT_PROTECTED_PATHS)),
            model.isBlank() ? null : model,
            resumeMode,
            QuestionLoopConfig.from(env),
            StuckPatternConfig.from(env),
            strictBoolean(env, "HARNESS_SPEC_CONVERGENCE", false),
            GoalJudgeConfig.from(env)
        );
    }

    /** Apply a routed model without mutating the configured default. */
    public HarnessConfig withModel(String model) {
        return new HarnessConfig(
            binary, startupTimeout, maxDuration, verificationCommands,
            protectedPaths, model == null || model.isBlank() ? modelOverride : model.trim(),
            resumeMode, questionLoop, stuckPatterns, specConvergence, goalJudge);
    }

    public void validate() {
        if (binary == null || binary.isBlank()) {
            throw new IllegalStateException("HARNESS_BIN must not be blank");
        }
        if (!RESUME_MODE_RESTART.equals(resumeMode) && !RESUME_MODE_RESUME.equals(resumeMode)) {
            throw new IllegalStateException(
                "HARNESS_RESUME_MODE must be one of: restart, resume");
        }
        requirePositive(startupTimeout, "HARNESS_STARTUP_TIMEOUT_MS");
        requirePositive(maxDuration, "HARNESS_MAX_DURATION_MINUTES");
        if (questionLoop != null) {
            questionLoop.validate();
        }
        if (stuckPatterns == null) {
            throw new IllegalStateException("stuck pattern configuration is required");
        }
        stuckPatterns.validate();
        if (goalJudge == null) {
            throw new IllegalStateException("goal judge configuration is required");
        }
        goalJudge.validate();
    }

    private static void requirePositive(Duration duration, String name) {
        if (duration == null || duration.isNegative() || duration.isZero()) {
            throw new IllegalStateException(name + " must be positive");
        }
    }

    private static String value(Function<String, String> env, String name, String fallback) {
        String value = env.apply(name);
        return value == null || value.isBlank() ? fallback : value.trim();
    }

    private static boolean strictBoolean(
        Function<String, String> env,
        String name,
        boolean fallback
    ) {
        String raw = env.apply(name);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        String normalized = raw.trim().toLowerCase();
        return switch (normalized) {
            case "true", "1", "yes" -> true;
            case "false", "0", "no" -> false;
            default -> throw new IllegalStateException(name + " must be true or false");
        };
    }

    private static long longValue(Function<String, String> env, String name, long fallback) {
        String value = env.apply(name);
        if (value == null || value.isBlank()) {
            return fallback;
        }
        try {
            long parsed = Long.parseLong(value.trim());
            return parsed > 0 ? parsed : fallback;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static List<String> split(String value) {
        if (value == null || value.isBlank()) {
            return List.of();
        }
        return Arrays.stream(value.split(";"))
            .map(String::trim)
            .filter(part -> !part.isBlank())
            .toList();
    }

    /**
     * Deterministic stuck-pattern thresholds (fg-160). Every threshold may be
     * 0 to disable that pattern; nonzero values are bounded at 1000.
     */
    public record StuckPatternConfig(
        int errorRepeatMax,
        int pingPongCycles,
        int monologueMax,
        int contextErrorMax
    ) {
        public static final int DEFAULT_ERROR_REPEAT_MAX = 3;
        public static final int DEFAULT_PINGPONG_CYCLES = 6;
        public static final int DEFAULT_MONOLOGUE_MAX = 3;
        public static final int DEFAULT_CONTEXT_ERROR_MAX = 3;
        public static final int MAX_THRESHOLD = 1000;

        public static StuckPatternConfig defaults() {
            return new StuckPatternConfig(
                DEFAULT_ERROR_REPEAT_MAX,
                DEFAULT_PINGPONG_CYCLES,
                DEFAULT_MONOLOGUE_MAX,
                DEFAULT_CONTEXT_ERROR_MAX);
        }

        public static StuckPatternConfig from(Function<String, String> env) {
            return new StuckPatternConfig(
                strictInt(env, "HARNESS_STUCK_ERROR_REPEAT_MAX", DEFAULT_ERROR_REPEAT_MAX),
                strictInt(env, "HARNESS_STUCK_PINGPONG_CYCLES", DEFAULT_PINGPONG_CYCLES),
                strictInt(env, "HARNESS_STUCK_MONOLOGUE_MAX", DEFAULT_MONOLOGUE_MAX),
                strictInt(env, "HARNESS_STUCK_CONTEXT_ERROR_MAX", DEFAULT_CONTEXT_ERROR_MAX));
        }

        public void validate() {
            validateThreshold(errorRepeatMax, "HARNESS_STUCK_ERROR_REPEAT_MAX");
            validateThreshold(pingPongCycles, "HARNESS_STUCK_PINGPONG_CYCLES");
            validateThreshold(monologueMax, "HARNESS_STUCK_MONOLOGUE_MAX");
            validateThreshold(contextErrorMax, "HARNESS_STUCK_CONTEXT_ERROR_MAX");
        }

        private static void validateThreshold(int value, String name) {
            if (value < 0 || value > MAX_THRESHOLD) {
                throw new IllegalStateException(
                    name + " must be between 0 and " + MAX_THRESHOLD);
            }
        }

        private static int strictInt(Function<String, String> env, String name, int fallback) {
            String raw = env.apply(name);
            if (raw == null || raw.isBlank()) {
                return fallback;
            }
            int parsed;
            try {
                parsed = Integer.parseInt(raw.trim());
            } catch (NumberFormatException error) {
                throw new IllegalStateException(name + " must be an integer between 0 and "
                    + MAX_THRESHOLD);
            }
            validateThreshold(parsed, name);
            return parsed;
        }
    }

    /**
     * The Phase 2 question loop (fg-55). Disabled by default; when disabled the
     * generated config denies `question` and the processor ignores question
     * events, which is exactly Phase 1 behavior.
     */
    public record QuestionLoopConfig(
        boolean enabled,
        Duration timeout,
        Duration pollInterval,
        int doomLoopMax,
        int doomLoopContinues
    ) {
        public static final long DEFAULT_TIMEOUT_MINUTES = 60L;
        public static final long DEFAULT_POLL_SECONDS = 5L;
        public static final int DEFAULT_DOOM_LOOP_MAX = 3;
        public static final int DEFAULT_DOOM_LOOP_CONTINUES = 3;

        public static QuestionLoopConfig disabled() {
            return new QuestionLoopConfig(false,
                Duration.ofMinutes(DEFAULT_TIMEOUT_MINUTES),
                Duration.ofSeconds(DEFAULT_POLL_SECONDS),
                DEFAULT_DOOM_LOOP_MAX,
                DEFAULT_DOOM_LOOP_CONTINUES);
        }

        public static QuestionLoopConfig from(Function<String, String> env) {
            boolean enabled = boolValue(env, "HARNESS_QUESTION_LOOP", false);
            long timeoutMinutes = longValue(
                env, "HARNESS_QUESTION_TIMEOUT_MINUTES", DEFAULT_TIMEOUT_MINUTES);
            long pollSeconds = longValue(
                env, "HARNESS_QUESTION_POLL_SECONDS", DEFAULT_POLL_SECONDS);
            int max = intValue(env, "HARNESS_DOOM_LOOP_MAX", DEFAULT_DOOM_LOOP_MAX);
            int continues = intValue(
                env, "HARNESS_DOOM_LOOP_CONTINUES", DEFAULT_DOOM_LOOP_CONTINUES);
            return new QuestionLoopConfig(
                enabled,
                Duration.ofMinutes(timeoutMinutes),
                Duration.ofSeconds(pollSeconds),
                max,
                continues);
        }

        public void validate() {
            requirePositive(timeout, "HARNESS_QUESTION_TIMEOUT_MINUTES");
            requirePositive(pollInterval, "HARNESS_QUESTION_POLL_SECONDS");
            if (pollInterval.compareTo(timeout) > 0) {
                throw new IllegalStateException(
                    "HARNESS_QUESTION_POLL_SECONDS must not exceed the timeout");
            }
            if (doomLoopMax < 1) {
                throw new IllegalStateException("HARNESS_DOOM_LOOP_MAX must be at least 1");
            }
            if (doomLoopContinues < 1) {
                throw new IllegalStateException(
                    "HARNESS_DOOM_LOOP_CONTINUES must be at least 1");
            }
        }

        private static boolean boolValue(Function<String, String> env, String name, boolean fallback) {
            String value = env.apply(name);
            if (value == null || value.isBlank()) {
                return fallback;
            }
            return "true".equalsIgnoreCase(value.trim())
                || "1".equals(value.trim())
                || "yes".equalsIgnoreCase(value.trim());
        }

        private static int intValue(Function<String, String> env, String name, int fallback) {
            long parsed = longValue(env, name, fallback);
            return parsed > Integer.MAX_VALUE ? fallback : (int) parsed;
        }
    }
}
