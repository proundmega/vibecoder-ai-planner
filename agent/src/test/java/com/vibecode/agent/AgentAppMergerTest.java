package com.vibecode.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.AutoMergeClient;
import com.vibecode.agent.harness.ReviewMode;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-139 FR2/NFR4: a merger runtime gets only the merge-only client; no repo,
 * token, build, review, spec-review or fix worker is constructed, and its
 * cycle only calls the merger client.
 */
class AgentAppMergerTest {

    private static final String SHA = "abcdef1234567890abcdef1234567890abcdef12";

    static class MergerConfig extends AgentConfig {
        @Override public String getRole() { return "merger"; }
    }

    static class MergerStubApi extends ApiService {
        final List<String> calls = new ArrayList<>();
        List<Ticket> reviewTickets = List.of();
        Map<String, Object> state = Map.of(
            "policy", Map.of("mode", "auto_merge_low_risk"),
            "killSwitch", Map.of("active", false),
            "decisions", List.of(Map.of("decision", "allow", "reviewed_sha", SHA)));

        MergerStubApi(AgentConfig config) {
            super(config);
        }

        @Override
        public void sendHeartbeat(String runtimeId, String status, Object currentProjectId) {
            calls.add("heartbeat:" + status);
        }

        @Override
        public Map<String, Object> getRepoConfig(String projectId) {
            calls.add("repo");
            return Map.of();
        }

        @Override
        public Map<String, Object> getProviderConfig() {
            calls.add("provider");
            return Map.of();
        }

        @Override
        public Map<String, Object> requestGitHubToken(
                String projectId, String provider, boolean forceRefresh) {
            calls.add("token");
            return Map.of();
        }

        @Override
        public List<Ticket> listReviewTickets() {
            calls.add("listReview");
            return reviewTickets;
        }

        @Override
        public Map<String, Object> getAutonomyState(long ticketId) {
            calls.add("state:" + ticketId);
            return state;
        }

        @Override
        public Map<String, Object> requestReviewMerge(long ticketId, String expectedHeadSha) {
            calls.add("merge:" + ticketId + ":" + expectedHeadSha);
            return Map.of("queued", true);
        }
    }

    private static Object field(Object target, String name) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(target);
    }

    private static Ticket ticket(long id) {
        Ticket ticket = new Ticket();
        ticket.setId(id);
        ticket.setStatus("review");
        ticket.setPhase("human_approval");
        ticket.setPrUrl("https://github.com/org/repo/pull/1");
        ticket.setReviewedSha(SHA);
        return ticket;
    }

    @Test
    void mergerRuntimeWiresOnlyTheMergeOnlyClient() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);

        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null));

        assertNotNull(field(app, "autoMergeClient"));
        assertTrue(field(app, "autoMergeClient") instanceof AutoMergeClient);
        assertNull(field(app, "ticketWorker"));
        assertNull(field(app, "reviewProcessor"));
        assertNull(field(app, "reviewWorker"));
        assertNull(field(app, "specReviewWorker"));
        assertNull(field(app, "gitHubService"));
        assertNull(field(app, "fixWorker"));
        assertNull(field(app, "profileValidationProcessor"));
        assertNull(field(app, "mergeSmokeProcessor"));
        assertNull(field(app, "providerSettings"));
        assertFalse(api.calls.contains("repo"), api.calls.toString());
        assertFalse(api.calls.contains("provider"), api.calls.toString());
        assertFalse(api.calls.contains("token"), api.calls.toString());
    }

    @Test
    void mergerCycleConsumesABackendShapedReviewTicket() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        Ticket parsed = new ObjectMapper().readValue(
            "{\"id\":42,\"status\":\"review\",\"phase\":\"human_approval\","
                + "\"prUrl\":\"https://github.com/org/repo/pull/1\","
                + "\"reviewedSha\":\"" + SHA + "\"}", Ticket.class);
        api.reviewTickets = List.of(parsed);
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null));

        app.processMergerCycle();

        assertEquals(List.of("heartbeat:running", "listReview",
            "merge:42:" + SHA), api.calls);
        assertFalse(api.calls.contains("state:42"), api.calls.toString());
    }

    @Test
    void mergerCycleSkipsTicketsThatAreNotInHumanApproval() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        Ticket ticket = ticket(42L);
        ticket.setPhase("review");
        api.reviewTickets = List.of(ticket);
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null));

        app.processMergerCycle();

        assertEquals(List.of("heartbeat:running", "listReview"), api.calls);
    }

    @Test
    void mergerCycleSkipsReviewTicketsWithoutAReviewedSha() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        Ticket ticket = ticket(42L);
        ticket.setReviewedSha(null);
        api.reviewTickets = List.of(ticket);
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null));

        app.processMergerCycle();

        assertEquals(List.of("heartbeat:running", "listReview"), api.calls);
    }
}
