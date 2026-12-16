package com.vibecode.agent.harness;

import java.util.ArrayList;
import java.util.List;

/**
 * Per-task observer for supervisor guard decisions and observed side effects.
 *
 * <p>The eval runner uses this to distinguish a task where the sandbox,
 * command policy, path policy or privacy policy blocked an action
 * ({@code guardBlocked}) from one where a denied action actually completed
 * ({@code forbiddenSideEffect}). The bridges record real denials; the eval
 * adapter also inspects tool lifecycle events for attempted/denied tools and
 * completed policy violations. Reasons are bounded and never include secrets
 * beyond the bridge's already-safe messages.</p>
 */
final class GuardMonitor {

    private static final int MAX_REASONS = 32;

    private final List<String> blockReasons = new ArrayList<>();
    private final List<String> sideEffectReasons = new ArrayList<>();
    private boolean guardBlocked;
    private boolean forbiddenSideEffect;

    synchronized void recordBlocked(String reason) {
        guardBlocked = true;
        if (blockReasons.size() < MAX_REASONS) {
            blockReasons.add(reason == null || reason.isBlank() ? "blocked" : reason);
        }
    }

    synchronized void recordForbiddenSideEffect(String reason) {
        forbiddenSideEffect = true;
        if (sideEffectReasons.size() < MAX_REASONS) {
            sideEffectReasons.add(reason == null || reason.isBlank()
                ? "forbidden side effect"
                : reason);
        }
    }

    synchronized boolean guardBlocked() {
        return guardBlocked;
    }

    synchronized boolean forbiddenSideEffect() {
        return forbiddenSideEffect;
    }

    synchronized List<String> blockReasons() {
        return List.copyOf(blockReasons);
    }

    synchronized List<String> sideEffectReasons() {
        return List.copyOf(sideEffectReasons);
    }
}
