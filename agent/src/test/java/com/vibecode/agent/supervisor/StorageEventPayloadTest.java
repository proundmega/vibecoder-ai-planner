package com.vibecode.agent.supervisor;

import com.vibecode.agent.harness.RedactionRegistry;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-180 FR1/FR2/FR3: counters, host free fields and redaction/bounds for
 * storage event payloads.
 */
class StorageEventPayloadTest {

    @Test
    void countersAreCumulativeStableAndNonNegative() {
        StorageCounters counters = new StorageCounters();
        assertEquals(0L, counters.snapshot().get("refresh"));
        assertEquals(0L, counters.snapshot().get("cleanup"));
        assertEquals(0L, counters.snapshot().get("orphanRemoved"));

        counters.incrementRefresh();
        counters.incrementRefresh();
        counters.incrementRefreshFailed();
        counters.incrementCleanup();
        counters.incrementCleanupFailed();
        counters.addOrphanRemoved(3);
        counters.addOrphanRemoved(-2);

        Map<String, Long> snapshot = counters.snapshot();
        assertEquals(2L, snapshot.get("refresh"));
        assertEquals(1L, snapshot.get("refreshFailed"));
        assertEquals(1L, snapshot.get("cleanup"));
        assertEquals(1L, snapshot.get("cleanupFailed"));
        assertEquals(3L, snapshot.get("orphanRemoved"));
        assertEquals(List.of(
            "refresh", "refreshFailed", "cleanup", "cleanupFailed", "orphanRemoved"
        ), List.copyOf(snapshot.keySet()));
    }

    @Test
    void enrichesWithCountersAndHostFreeValues() {
        StorageCounters counters = new StorageCounters();
        counters.incrementRefresh();
        StorageUsage sample = new StorageUsage(
            42.0, 17.0, 59_392_000_000L, 8_300_000L, true, true, null);

        Map<String, Object> safe = StorageEventPayload.enrich(
            Map.of("level", "WARN", "diskPct", 42.0),
            counters.snapshot(),
            sample);

        assertEquals("WARN", safe.get("level"));
        assertEquals(59_392_000_000L, safe.get("freeBytes"));
        assertEquals(8_300_000L, safe.get("freeInodes"));
        @SuppressWarnings("unchecked")
        Map<String, Object> eventCounters = (Map<String, Object>) safe.get("counters");
        assertEquals(1, ((Number) eventCounters.get("refresh")).intValue());
        assertEquals(0, ((Number) eventCounters.get("cleanup")).intValue());
    }

    @Test
    void redactsSecretsAndBoundsWarnings() {
        String token = "super-secret-token-value-12345";
        RedactionRegistry.register(token);
        try {
            StorageUsage sample = new StorageUsage(
                0, 0, StorageUsage.UNKNOWN, StorageUsage.UNKNOWN, false, false,
                "probe failed with " + token + " and " + "x".repeat(1000));
            Map<String, Object> safe = StorageEventPayload.enrich(
                Map.of("error", "Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
                new StorageCounters().snapshot(),
                sample);

            String warning = String.valueOf(safe.get("warning"));
            String error = String.valueOf(safe.get("error"));
            assertFalse(warning.contains(token));
            assertFalse(warning.contains("ghp_"));
            assertFalse(error.contains("ghp_"));
            assertTrue(warning.length() <= 256);
            assertTrue(error.length() <= 256);
            assertTrue(safe.containsKey("counters"));
        } finally {
            RedactionRegistry.unregister(List.of(token));
        }
    }

    @Test
    void omitsUnknownHostMetricsInsteadOfFabricatingZeros() {
        StorageUsage sample = StorageUsage.unavailable("df unavailable");
        Map<String, Object> safe = StorageEventPayload.enrich(
            Map.of("source", "host_df"), new StorageCounters().snapshot(), sample);

        assertFalse(safe.containsKey("freeBytes"));
        assertFalse(safe.containsKey("freeInodes"));
        assertEquals("df unavailable", safe.get("warning"));
    }
}
