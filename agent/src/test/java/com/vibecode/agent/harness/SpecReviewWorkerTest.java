package com.vibecode.agent.harness;

import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SpecReviewWorkerTest {

    private static final long TICKET_ID = 42L;
    private static final String REVISION = "abcdef1234567890";
    private static final String SECRET = "supersecretvalue!";

    private final ApiService api = mock(ApiService.class);
    private final AtomicInteger runs = new AtomicInteger();

    private Ticket ticket() {
        return ticket(TICKET_ID);
    }

    private Ticket ticket(long id) {
        Ticket ticket = new Ticket();
        ticket.setId(id);
        ticket.setTitle("Add filtering");
        ticket.setDescription("Filter tickets by status");
        ticket.setStatus("backlog");
        return ticket;
    }

    private Map<String, Object> policy(String mode, boolean killSwitch) {
        Map<String, Object> policy = new HashMap<>();
        policy.put("mode", mode);
        policy.put("killSwitch", killSwitch);
        return policy;
    }

    private Map<String, Object> state(
        String mode,
        Map<String, Object> review,
        Map<String, Object> assessment
    ) {
        return state(mode, review, assessment, false);
    }

    private Map<String, Object> state(
        String mode,
        Map<String, Object> review,
        Map<String, Object> assessment,
        boolean killSwitchActive
    ) {
        Map<String, Object> state = new HashMap<>();
        state.put("specRevision", REVISION);
        state.put("policy", policy(mode, false));
        state.put("review", review);
        state.put("assessment", assessment);
        state.put("killSwitch", Map.of(
            "active", killSwitchActive, "env", false, "global", killSwitchActive,
            "project", false));
        return state;
    }

    private SpecReviewWorker worker(String reviewerOutput, String estimatorOutput) {
        return worker(reviewerOutput, estimatorOutput, List.of("=== 00_ARCHITECT_CHECKLIST.md ===\nscope"));
    }

    private SpecReviewWorker worker(
        String reviewerOutput,
        String estimatorOutput,
        List<String> documents
    ) {
        return new SpecReviewWorker(
            api,
            ticketId -> documents,
            (ticket, title, prompt) -> {
                runs.incrementAndGet();
                return title.startsWith("spec-assessment") ? estimatorOutput : reviewerOutput;
            },
            new SecretRedactor(List.of(SECRET)),
            "runtime-9",
            "review/model"
        );
    }

    private static String approvedReview() {
        return """
            {"verdict":"approve","findings":[
              {"severity":"warning","section":"Test plan","message":"Name the command"}
            ]}
            """;
    }

    private static String assessmentOutput() {
        return """
            {"effort":12,"risk":8,"confidence":0.9,
             "signals":{"files":1,"auth":false},
             "missingInfo":["Which test command runs in CI"],
             "rationale":"One backend file and no migration; secret token %s"}
            """.formatted(SECRET);
    }

    @Test
    void offPolicySkipsWithoutRunningTheModel() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("off", null, null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
    }

    @Test
    void killSwitchSkips() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        Map<String, Object> state = state("shadow", null, null);
        state.put("policy", policy("shadow", true));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state);

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void aMissingRevisionSkips() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        Map<String, Object> state = state("shadow", null, null);
        state.put("specRevision", null);
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state);

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void requestChangesPostsTheReviewAndDoesNotEstimate() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));

        worker("""
            {"verdict":"request_changes","findings":[
              {"severity":"blocking","section":"Acceptance criteria","message":"Not testable"}
            ]}
            """, assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        ArgumentCaptor<Map<String, Object>> body = mapCaptor();
        verify(api).recordSpecReview(org.mockito.ArgumentMatchers.eq(TICKET_ID), body.capture());
        assertEquals("request_changes", body.getValue().get("verdict"));
        assertEquals(REVISION, body.getValue().get("specRevision"));
        assertEquals("runtime-9", body.getValue().get("reviewerAgent"));
        assertEquals("review/model", body.getValue().get("reviewerModel"));
        verify(api, never()).recordAutonomyAssessment(anyLong(), anyMap());
    }

    @Test
    void approvePostsTheReviewAndDefersTheAssessment() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        ArgumentCaptor<Map<String, Object>> review = mapCaptor();
        verify(api).recordSpecReview(org.mockito.ArgumentMatchers.eq(TICKET_ID), review.capture());
        assertEquals("approve", review.getValue().get("verdict"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> findings =
            (List<Map<String, Object>>) review.getValue().get("findings");
        assertEquals("Test plan", findings.get(0).get("section"));
        verify(api, never()).recordAutonomyAssessment(anyLong(), anyMap());
    }

    @Test
    void anApprovedReviewWithoutAssessmentRunsTheRedactedEstimatorOnTheNextPoll() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
        ArgumentCaptor<Map<String, Object>> assessment = mapCaptor();
        verify(api).recordAutonomyAssessment(
            org.mockito.ArgumentMatchers.eq(TICKET_ID), assessment.capture());
        assertEquals(12, assessment.getValue().get("effort"));
        assertEquals(8, assessment.getValue().get("risk"));
        assertEquals(0.9, assessment.getValue().get("confidence"));
        assertEquals("runtime-9", assessment.getValue().get("estimatorAgent"));
        assertEquals("review/model", assessment.getValue().get("estimatorModel"));
        assertFalse(String.valueOf(assessment.getValue().get("rationale")).contains(SECRET));
        assertTrue(String.valueOf(assessment.getValue().get("rationale"))
            .contains(SecretRedactor.REDACTED));
        assertEquals(1, ((List<?>) assessment.getValue().get("missingInfo")).size());
    }

    @Test
    void completedWorkSkips() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), Map.of("effort", 12)));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void aRequestChangesReviewWaitsForASpecRevision() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "request_changes"), null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void invalidOutputPersistsNothing() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));

        worker("not json", assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
        verify(api, never()).recordAutonomyAssessment(anyLong(), anyMap());
    }

    @Test
    void oneModelCallPerCycle() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L), ticket(44L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state("shadow", null, null));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(org.mockito.ArgumentMatchers.eq(43L), anyMap());
    }

    @Test
    void aMalformedReviewStillConsumesTheCycleBudget() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L), ticket(44L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state("shadow", null, null));

        worker("not json", assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
    }

    @Test
    void aFailedPersistenceStillConsumesTheCycleBudget() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L), ticket(44L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state("shadow", null, null));
        when(api.recordSpecReview(anyLong(), anyMap()))
            .thenThrow(new IOException("review rejected"));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
    }

    @Test
    void aListFailureDoesNotEscape() throws Exception {
        when(api.listPhasePlanningTickets()).thenThrow(new IOException("backend down"));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void anAssessmentFailureIsCountedAndDoesNotEscape() throws Exception {
        when(api.listPhasePlanningTickets())
            .thenReturn(List.of(ticket(), ticket(43L)));
        when(api.getAutonomyState(anyLong())).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));
        when(api.recordAutonomyAssessment(anyLong(), anyMap()))
            .thenThrow(new IOException("assessment rejected"));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(1, runs.get());
        verify(api, never()).recordSpecReview(anyLong(), anyMap());
    }

    @Test
    void aGlobalKillSwitchStopsThePasses() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", null, null, true));

        worker(approvedReview(), assessmentOutput()).pollOnce();

        assertEquals(0, runs.get());
    }

    @Test
    void deeplyNestedSignalSecretsAreRedacted() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));
        String nested = "\"a\":{\"b\":{\"c\":{\"d\":{\"e\":\"" + SECRET + "\"}}}}";
        String output = assessmentOutput().replace(
            "\"signals\":{\"files\":1,\"auth\":false}", "\"signals\":{" + nested + "}");

        worker(approvedReview(), output).pollOnce();

        ArgumentCaptor<Map<String, Object>> body = mapCaptor();
        verify(api).recordAutonomyAssessment(
            org.mockito.ArgumentMatchers.eq(TICKET_ID), body.capture());
        assertFalse(String.valueOf(body.getValue().get("signals")).contains(SECRET),
            String.valueOf(body.getValue().get("signals")));
    }

    @Test
    void overDeepSignalsFailClosedInsteadOfLeaking() throws Exception {
        when(api.listPhasePlanningTickets()).thenReturn(List.of(ticket()));
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state(
            "shadow", Map.of("verdict", "approve"), null));
        StringBuilder nested = new StringBuilder();
        int depth = SpecReviewWorker.MAX_REDACTION_DEPTH + 3;
        for (int i = 0; i < depth; i++) {
            nested.append("{\"n\":");
        }
        nested.append("\"").append(SECRET).append("\"");
        for (int i = 0; i < depth; i++) {
            nested.append("}");
        }
        String output = assessmentOutput().replace(
            "\"signals\":{\"files\":1,\"auth\":false}",
            "\"signals\":" + nested);

        worker(approvedReview(), output).pollOnce();

        ArgumentCaptor<Map<String, Object>> body = mapCaptor();
        verify(api).recordAutonomyAssessment(
            org.mockito.ArgumentMatchers.eq(TICKET_ID), body.capture());
        assertFalse(String.valueOf(body.getValue().get("signals")).contains(SECRET),
            String.valueOf(body.getValue().get("signals")));
        assertTrue(String.valueOf(body.getValue().get("signals")).contains("[REDACTED]"));
    }

    @SuppressWarnings("unchecked")
    private static ArgumentCaptor<Map<String, Object>> mapCaptor() {
        return ArgumentCaptor.forClass((Class<Map<String, Object>>) (Class<?>) Map.class);
    }

    @Test
    void thePassTitleCarriesTheRevisionPrefix() throws Exception {
        when(api.getAutonomyState(TICKET_ID)).thenReturn(state("shadow", null, null));
        List<String> titles = new ArrayList<>();
        SpecReviewWorker worker = new SpecReviewWorker(
            api,
            ticketId -> List.of("spec"),
            (ticket, title, prompt) -> {
                titles.add(title);
                return "{\"verdict\":\"request_changes\",\"findings\":[]}";
            },
            SecretRedactor.patternsOnly(),
            "runtime-9",
            "review/model"
        );

        assertTrue(worker.processTicket(ticket()));
        assertTrue(titles.contains("spec-review-42-abcdef1"));
    }
}
