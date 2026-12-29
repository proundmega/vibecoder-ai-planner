package com.vibecode.agent.harness;

import java.util.Locale;
import java.util.function.Function;

/**
 * Opt-in evidence-based completion judge configuration (fg-161).
 */
public record GoalJudgeConfig(
    boolean enabled,
    int maxRounds,
    String modelOverride
) {
    public static final int DEFAULT_MAX_ROUNDS = 2;
    public static final int MIN_ROUNDS = 1;
    public static final int MAX_ROUNDS = 5;
    private static final int MAX_MODEL_CHARS = 200;

    public GoalJudgeConfig {
        modelOverride = modelOverride == null || modelOverride.isBlank()
            ? null
            : modelOverride.trim();
    }

    public static GoalJudgeConfig disabled() {
        return new GoalJudgeConfig(false, DEFAULT_MAX_ROUNDS, null);
    }

    public static GoalJudgeConfig from(Function<String, String> env) {
        GoalJudgeConfig config = new GoalJudgeConfig(
            strictBoolean(env, "HARNESS_GOAL_JUDGE", false),
            strictInt(env, "HARNESS_GOAL_JUDGE_MAX_ROUNDS", DEFAULT_MAX_ROUNDS),
            env.apply("HARNESS_GOAL_JUDGE_MODEL"));
        config.validate();
        return config;
    }

    public void validate() {
        if (maxRounds < MIN_ROUNDS || maxRounds > MAX_ROUNDS) {
            throw new IllegalStateException(
                "HARNESS_GOAL_JUDGE_MAX_ROUNDS must be between "
                    + MIN_ROUNDS + " and " + MAX_ROUNDS);
        }
        if (modelOverride != null) {
            if (modelOverride.length() > MAX_MODEL_CHARS) {
                throw new IllegalStateException(
                    "HARNESS_GOAL_JUDGE_MODEL must be at most "
                        + MAX_MODEL_CHARS + " characters");
            }
            for (int i = 0; i < modelOverride.length(); i++) {
                char character = modelOverride.charAt(i);
                if (character < 0x20 || character == 0x7f) {
                    throw new IllegalStateException(
                        "HARNESS_GOAL_JUDGE_MODEL must not contain control characters");
                }
            }
        }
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
        String normalized = raw.trim().toLowerCase(Locale.ROOT);
        return switch (normalized) {
            case "true", "1", "yes" -> true;
            case "false", "0", "no" -> false;
            default -> throw new IllegalStateException(name + " must be true or false");
        };
    }

    private static int strictInt(Function<String, String> env, String name, int fallback) {
        String raw = env.apply(name);
        if (raw == null || raw.isBlank()) {
            return fallback;
        }
        try {
            return Integer.parseInt(raw.trim());
        } catch (NumberFormatException error) {
            throw new IllegalStateException(
                name + " must be an integer between " + MIN_ROUNDS + " and " + MAX_ROUNDS);
        }
    }
}
