package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.LinkedHashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** fg-44/fg-180: storage event payloads and correlation; FR1 FR2 FR3 FR4. */
class HarnessEventStorageTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void recognisesStorageEventTypes() {
        HarnessEvent event = HarnessEvent.of("storage.cleanup", mapper.createObjectNode());
        assertTrue(event.isStorageEvent());
        assertFalse(HarnessEvent.of("tool.called", mapper.createObjectNode()).isStorageEvent());
    }

    @Test
    void recognisesEveryStorageEventType() {
        for (String type : java.util.List.of(
                "storage.workspace", "storage.refresh", "storage.refresh_failed",
                "storage.watermark", "storage.orphan", "storage.image_prune",
                "storage.log_bytes", "storage.cleanup", "storage.cleanup_failed",
                "storage.budget_exceeded", "storage.inventory",
                "storage.sample_failed")) {
            assertTrue(HarnessEvent.of(type, mapper.createObjectNode()).isStorageEvent(), type);
        }
    }

    @Test
    void carriesWorkspaceAndWatermarkFields() {
        Map<String, Object> workspace = new LinkedHashMap<>();
        workspace.put("runtimeId", 12);
        workspace.put("ticketId", 34);
        workspace.put("bytes", 1024);
        workspace.put("inodes", 9);
        HarnessEvent event = HarnessEvent.of("storage.workspace",
            mapper.valueToTree(workspace));

        assertTrue(event.isStorageEvent());
        assertEquals(12, event.payload().path("runtimeId").asInt());
        assertEquals(34, event.payload().path("ticketId").asInt());
        assertEquals(1024, event.payload().path("bytes").asInt());
        assertEquals(9, event.payload().path("inodes").asInt());
    }

    /** FR1 FR2 FR4: inventory/counters/host field schema. */
    @Test
    void storageInventorySchemaKeepsCountersAndHostFields() {
        Map<String, Object> inventory = new LinkedHashMap<>();
        inventory.put("dockerAvailable", true);
        inventory.put("imageCount", 2);
        inventory.put("imageBytes", 2048);
        inventory.put("containerCount", 1);
        inventory.put("containerBytes", 512);
        inventory.put("logBytes", 99);
        inventory.put("logsAvailable", true);
        inventory.put("truncated", false);
        Map<String, Object> counters = new LinkedHashMap<>();
        counters.put("refresh", 1);
        counters.put("refreshFailed", 0);
        counters.put("cleanup", 2);
        counters.put("cleanupFailed", 0);
        counters.put("orphanRemoved", 3);
        inventory.put("counters", counters);
        inventory.put("freeBytes", 1000);
        inventory.put("freeInodes", 200);

        HarnessEvent event = HarnessEvent.of("storage.inventory",
            mapper.valueToTree(inventory));

        assertTrue(event.isStorageEvent());
        assertEquals(2, event.payload().path("imageCount").asInt());
        assertEquals(2048, event.payload().path("imageBytes").asInt());
        assertEquals(99, event.payload().path("logBytes").asInt());
        assertEquals(2, event.payload().path("counters").path("cleanup").asInt());
        assertEquals(3, event.payload().path("counters").path("orphanRemoved").asInt());
        assertEquals(1000, event.payload().path("freeBytes").asInt());
        assertEquals(200, event.payload().path("freeInodes").asInt());
    }

    @Test
    void storageEventRedactionRemovesTokensAndBoundsStrings() {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("dockerAvailable", false);
        payload.put("warning", "failed with ghp_abcdefghijklmnopqrstuvwxyz0123456789 "
            + "x".repeat(200));
        Map<String, Object> counters = new LinkedHashMap<>();
        counters.put("cleanup", 4);
        payload.put("counters", counters);

        Map<String, Object> safe = HarnessPayloadRedactor.redact(payload);
        String warning = String.valueOf(safe.get("warning"));

        assertFalse(warning.contains("ghp_"));
        assertTrue(warning.length() <= 4096);
        @SuppressWarnings("unchecked")
        Map<String, Object> safeCounters = (Map<String, Object>) safe.get("counters");
        assertEquals(4, ((Number) safeCounters.get("cleanup")).intValue());
    }
}
