package com.vibecode.agent;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.harness.AutoMergeClient;
import com.vibecode.agent.harness.ReviewMode;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import org.junit.jupiter.api.Test;

import java.io.IOException;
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
        int mergeFailuresRemaining = 0;
        boolean mergeReturnsMerged = false;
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
        public Map<String, Object> requestReviewMerge(long ticketId, String expectedHeadSha)
                throws IOException {
            calls.add("merge:" + ticketId + ":" + expectedHeadSha);
            if (mergeFailuresRemaining > 0) {
                mergeFailuresRemaining--;
                throw new IOException("Failed to request the review merge: FORBIDDEN: role denied");
            }
            return mergeReturnsMerged ? Map.of("merged", true) : Map.of("queued", true);
        }

        long mergeCalls() {
            return calls.stream().filter(call -> call.startsWith("merge:")).count();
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

    @Test
    void mergerCycleDoesNotRepeatQueuedRequestsUntilTheRetryInterval() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        api.reviewTickets = List.of(ticket(42L));
        long[] now = {1_000_000L};
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null),
            () -> now[0]);

        app.processMergerCycle();
        app.processMergerCycle();

        assertEquals(1, api.mergeCalls(),
            "a queued ticket must not re-run the merge gate on the next poll");

        now[0] += AgentApp.MERGER_RETRY_INTERVAL_MS;
        app.processMergerCycle();

        assertEquals(2, api.mergeCalls(),
            "the ticket is retried after the retry interval");
    }

    @Test
    void mergerCycleDoesNotRepeatBlockedRequestsUntilTheRetryInterval() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        api.reviewTickets = List.of(ticket(42L));
        api.mergeFailuresRemaining = 2;
        long[] now = {1_000_000L};
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null),
            () -> now[0]);

        app.processMergerCycle();
        app.processMergerCycle();

        assertEquals(1, api.mergeCalls(),
            "a blocked ticket must not re-run the merge gate on the next poll");

        now[0] += AgentApp.MERGER_RETRY_INTERVAL_MS;
        app.processMergerCycle();
        app.processMergerCycle();

        assertEquals(2, api.mergeCalls());
    }

    @Test
    void mergerCycleRetriesImmediatelyWhenTheReviewedShaChanges() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        api.reviewTickets = List.of(ticket(42L));
        long[] now = {1_000_000L};
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null),
            () -> now[0]);
        app.processMergerCycle();

        Ticket updated = ticket(42L);
        updated.setReviewedSha("0000000000000000000000000000000000000001");
        api.reviewTickets = List.of(updated);
        app.processMergerCycle();

        assertEquals(2, api.mergeCalls(),
            "a moved reviewed SHA is a new merge attempt");
        assertTrue(api.calls.contains(
            "merge:42:0000000000000000000000000000000000000001"), api.calls.toString());
    }

    @Test
    void mergerCyclePrunesStateForTicketsThatLeaveTheReviewList() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        api.reviewTickets = List.of(ticket(42L));
        long[] now = {1_000_000L};
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null),
            () -> now[0]);
        app.processMergerCycle();

        api.reviewTickets = List.of();
        app.processMergerCycle();
        api.reviewTickets = List.of(ticket(42L));
        app.processMergerCycle();

        assertEquals(2, api.mergeCalls(),
            "a re-listed ticket starts with fresh state after pruning");
    }

    @Test
    void mergerCycleDoesNotRetryAMergedTicketWhileItRemainsListed() throws Exception {
        MergerConfig config = new MergerConfig();
        config.setRuntimeId("9");
        config.setProjectId("5");
        MergerStubApi api = new MergerStubApi(config);
        api.reviewTickets = List.of(ticket(42L));
        api.mergeReturnsMerged = true;
        long[] now = {1_000_000L};
        AgentApp app = new AgentApp(config, null, api, ReviewMode.from(name -> null),
            () -> now[0]);
        app.processMergerCycle();

        now[0] += AgentApp.MERGER_RETRY_INTERVAL_MS * 10;
        app.processMergerCycle();

        assertEquals(1, api.mergeCalls());
    }
}
