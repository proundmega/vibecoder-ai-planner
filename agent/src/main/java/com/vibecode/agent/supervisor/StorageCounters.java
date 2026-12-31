package com.vibecode.agent.supervisor;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/**
 * fg-180 (fg-44 D12): cumulative storage lifecycle counters included in
 * {@code storage.*} event payloads. Counters are per emitter process and are
 * monotonic/non-negative; existing per-event fields remain unchanged.
 */
public final class StorageCounters {

    private final AtomicLong refresh = new AtomicLong();
    private final AtomicLong refreshFailed = new AtomicLong();
    private final AtomicLong cleanup = new AtomicLong();
    private final AtomicLong cleanupFailed = new AtomicLong();
    private final AtomicLong orphanRemoved = new AtomicLong();

    public void incrementRefresh() {
        refresh.incrementAndGet();
    }

    public void incrementRefreshFailed() {
        refreshFailed.incrementAndGet();
    }

    public void incrementCleanup() {
        cleanup.incrementAndGet();
    }

    public void incrementCleanupFailed() {
        cleanupFailed.incrementAndGet();
    }

    public void addOrphanRemoved(long count) {
        if (count > 0) {
            orphanRemoved.addAndGet(count);
        }
    }

    public long refreshCount() {
        return refresh.get();
    }

    public long refreshFailedCount() {
        return refreshFailed.get();
    }

    public long cleanupCount() {
        return cleanup.get();
    }

    public long cleanupFailedCount() {
        return cleanupFailed.get();
    }

    public long orphanRemovedCount() {
        return orphanRemoved.get();
    }

    /** Stable, bounded, non-negative snapshot for event payloads. */
    public Map<String, Long> snapshot() {
        Map<String, Long> values = new LinkedHashMap<>();
        values.put("refresh", Math.max(0, refresh.get()));
        values.put("refreshFailed", Math.max(0, refreshFailed.get()));
        values.put("cleanup", Math.max(0, cleanup.get()));
        values.put("cleanupFailed", Math.max(0, cleanupFailed.get()));
        values.put("orphanRemoved", Math.max(0, orphanRemoved.get()));
        return Collections.unmodifiableMap(values);
    }
}
