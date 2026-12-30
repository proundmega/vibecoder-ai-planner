package com.vibecode.agent.harness;

import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WorkHandoffTest {

    private WorkTaskHandoff.Builder base() {
        Map<String, Object> planRef = new LinkedHashMap<>();
        planRef.put("planId", "11111111-1111-4111-8111-111111111111");
        planRef.put("version", 1);
        return WorkTaskHandoff.builder()
            .taskId("22222222-2222-4222-8222-222222222222")
            .attempt(1)
            .role("builder")
            .status("succeeded")
            .planRef(planRef)
            .branch("vibecode/ticket-42/1/t1")
            .headSha("abcdef1234567")
            .diffPaths(List.of("backend/src/a.js"))
            .verification(true, List.of(Map.of("name", "unit", "status", "passed")));
    }

    @Test
    void FR4_buildsSchemaV1WithPlanRefFindingsAndChecks() {
        Map<String, Object> finding = new LinkedHashMap<>();
        finding.put("severity", "low");
        finding.put("path", "backend/src/a.js");
        finding.put("line", 12);
        finding.put("message", "Consider a helper");
        WorkTaskHandoff handoff = base()
            .findings(List.of(finding))
            .decisions(List.of("Keep scope minimal"))
            .residualRisks(List.of("No integration test yet"))
            .openQuestions(List.of("Follow-up ticket?"))
            .build();

        Map<String, Object> map = handoff.toMap();
        assertEquals(1, map.get("schemaVersion"));
        assertEquals("builder", map.get("role"));
        assertEquals("vibecode/ticket-42/1/t1", map.get("branch"));
        assertEquals("11111111-1111-4111-8111-111111111111",
            ((Map<?, ?>) map.get("planRef")).get("planId"));
        assertEquals(1, ((List<?>) map.get("findings")).size());
        assertTrue(handoff.toJson().contains("\"schemaVersion\":1"));
        assertTrue(handoff.toJson().contains("Keep scope minimal"));
    }

    @Test
    void FR4_rejectsOversizedOrMalformedHandoffs() {
        List<Map<String, Object>> findings = new ArrayList<>();
        for (int i = 0; i < 51; i++) {
            findings.add(Map.of("severity", "info", "message", "finding " + i));
        }
        assertThrows(IllegalArgumentException.class, () -> base().findings(findings).build());
        assertThrows(IllegalArgumentException.class, () -> base().role("merger").build());
        assertThrows(IllegalArgumentException.class, () -> base().headSha("not-a-sha").build());
        assertThrows(IllegalArgumentException.class, () -> base().diffPaths(List.of("../escape")).build());
        assertThrows(IllegalArgumentException.class, () -> base().diffPaths(List.of("/abs/path")).build());
        assertThrows(IllegalArgumentException.class, () -> base().planRef(Map.of()).build());
        assertThrows(IllegalArgumentException.class, () -> base().attempt(0).build());
        assertThrows(IllegalArgumentException.class, () -> base()
            .findings(List.of(Map.of("severity", "critical", "message", "x".repeat(2001)))).build());
    }

    @Test
    void FR4_NFR1_rejectsSecretSentinelsAnywhere() {
        assertThrows(IllegalArgumentException.class, () -> base()
            .decisions(List.of("used token ghp_abcdefghijklmnopqrstuvwxyz123456")).build());
        assertThrows(IllegalArgumentException.class, () -> base()
            .residualRisks(List.of("SECRET_SENTINEL do not leak")).build());
        assertThrows(IllegalArgumentException.class, () -> base()
            .findings(List.of(Map.of(
                "severity", "high",
                "message", "key is sk-abcdefghijklmnopqrstuvwxyz123456")))
            .build());
        assertThrows(IllegalArgumentException.class, () -> base()
            .openQuestions(List.of("-----BEGIN PRIVATE KEY----- material")).build());
    }
}
