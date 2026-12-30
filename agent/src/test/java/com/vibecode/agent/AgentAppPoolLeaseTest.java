package com.vibecode.agent;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.TicketWorker;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-155: lease-mode worker is bound to one project/ticket, never polls the
 * backlog, heartbeats through the lease endpoint path and reports/exits after
 * the assigned ticket.
 */
class AgentAppPoolLeaseTest {

    private static final String LEASE_ID = "11111111-1111-4111-8111-111111111111";
    private static final String LEASE_TOKEN = "pl_lease_test_token_12345678901234567890";

    static class LeaseConfig extends AgentConfig {
        @Override public boolean isPoolLeaseMode() { return true; }
        @Override public String getPoolLeaseToken() { return LEASE_TOKEN; }
        @Override public String getPoolLeaseId() { return LEASE_ID; }
        @Override public String getPoolLeaseTicketId() { return "42"; }
        @Override public String getProjectId() { return "10"; }
        @Override public String getRuntimeId() { return "71"; }
        @Override public String getRole() { return "worker"; }
    }

    static class LeaseApi extends ApiService {
        volatile Map<String, Object> context;
        volatile Ticket ticket;
        final List<Long> fetchedTickets = new ArrayList<>();
        final List<String> results = new ArrayList<>();
        final List<String> heartbeats = new ArrayList<>();
        int backlogCalls;

        LeaseApi(AgentConfig config) {
            super(config);
        }

        @Override
        public Map<String, Object> getPoolLeaseContext() {
            return context;
        }

        @Override
        public Ticket getTicket(Long ticketId) {
            fetchedTickets.add(ticketId);
            return ticket;
        }

        @Override
        public void reportPoolLeaseResult(String state, String errorCode) {
            results.add(state + ":" + errorCode);
        }

        @Override
        public void sendHeartbeat(String runtimeId, String status, Object currentProjectId) {
            heartbeats.add(runtimeId + ":" + status + ":" + currentProjectId);
        }

        @Override
        public Map<String, Object> getProviderConfig() {
            return Map.of(
                "provider_type", "claude",
                "api_key", "test-provider-key",
                "model", "test-model");
        }

        @Override
        public Map<String, Object> getRepoConfig(String projectId) {
            return Map.of("repoUrl", "https://github.com/test-owner/test-repo.git");
        }

        @Override
        public Map<String, Object> requestGitHubToken(
                String projectId, String provider, boolean forceRefresh) {
            return Map.of("token", "ghs_pool_lease_test", "mode", "app");
        }

        @Override
        public List<Ticket> listBacklogTickets() throws IOException {
            backlogCalls += 1;
            throw new IOException("lease mode must not poll the backlog");
        }
    }

    private static Map<String, Object> context(long projectId, long ticketId) {
        Map<String, Object> context = new HashMap<>();
        context.put("leaseId", LEASE_ID);
        context.put("projectId", projectId);
        context.put("ticketId", ticketId);
        context.put("role", "worker");
        context.put("runtimeId", 71);
        return context;
    }

    private static Ticket ticket(long id, Long projectId) {
        Ticket ticket = new Ticket();
        ticket.setId(id);
        ticket.setProjectId(projectId);
        ticket.setTitle("Assigned work");
        ticket.setStatus("backlog");
        return ticket;
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }

    private static AgentApp app(LeaseConfig config, LeaseApi api, TicketWorker worker)
            throws Exception {
        AgentApp app = new AgentApp(config, null, api);
        setField(app, "ticketWorker", worker);
        return app;
    }

    static class WorkTaskLeaseConfig extends LeaseConfig {
        @Override public boolean isWorkTaskMode() { return true; }
        @Override public String getWorkTaskId() {
            return "22222222-2222-4222-8222-222222222222";
        }
        @Override public String getWorkTaskRole() { return "builder"; }
        @Override public String getWorkTaskBranch() { return "vibecode/ticket-42/1/t1"; }
        @Override public String getWorkTaskBaseBranch() { return "main"; }
        @Override public String getWorkTaskBaseSha() { return "abcdef1234567"; }
        @Override public List<String> getWorkTaskWriteScope() { return List.of("backend/src/**"); }
        @Override public String getWorkTaskPlanId() {
            return "33333333-3333-4333-8333-333333333333";
        }
        @Override public String getWorkTaskAttempt() { return "1"; }
    }

    @Test
    void fg40ProductionWorkTaskProcessorWiresTheRealHarnessExecutor() throws Exception {
        WorkTaskLeaseConfig config = new WorkTaskLeaseConfig();
        LeaseApi api = new LeaseApi(config);
        AgentApp app = new AgentApp(config, null, api);

        com.vibecode.agent.harness.WorkTaskProcessor processor = app.workTaskProcessor();
        assertTrue(processor != null);
        Field executorField = processor.getClass().getDeclaredField("executor");
        executorField.setAccessible(true);
        Object executor = executorField.get(processor);
        assertTrue(executor instanceof com.vibecode.agent.harness.WorkTaskHarnessExecutor,
            "production task processor must use the real harness executor");
    }

    @Test
    void defaultConfigKeepsFixedRuntimeBehaviorWhenPoolModeIsOff() {
        AgentConfig config = new AgentConfig();
        assertFalse(config.isPoolLeaseMode());
        assertTrue(config.usesEnrollment());
        assertNull(config.getPoolLeaseToken());
    }

    @Test
    void FR3_leaseWorkerProcessesExactlyTheAssignedTicketWithoutBacklogPolling() throws Exception {
        LeaseConfig config = new LeaseConfig();
        LeaseApi api = new LeaseApi(config);
        api.context = context(10, 42);
        api.ticket = ticket(42, 10L);
        AtomicReference<Long> processed = new AtomicReference<>();
        TicketWorker worker = new TicketWorker() {
            @Override public void processTicket(Ticket ticket) { processed.set(ticket.getId()); }
            @Override public String getCurrentTicketId() { return "42"; }
            @Override public String getCurrentStep() { return "processing"; }
            @Override public String getLastOutcome() { return "succeeded"; }
        };

        AgentApp app = app(config, api, worker);
        assertTrue(app.processPoolLeaseTicket(api.context));
        assertEquals(42L, processed.get());
        assertEquals(0, api.backlogCalls);
        assertEquals(List.of(42L), api.fetchedTickets);
        assertEquals("10", config.getProjectId());
    }

    @Test
    void FR3_leaseWorkerRejectsOtherTicketProjectLeaseOrRoleIds() throws Exception {
        LeaseConfig config = new LeaseConfig();
        LeaseApi api = new LeaseApi(config);
        AtomicReference<Long> processed = new AtomicReference<>();
        TicketWorker worker = new TicketWorker() {
            @Override public void processTicket(Ticket ticket) { processed.set(ticket.getId()); }
            @Override public String getCurrentTicketId() { return null; }
            @Override public String getCurrentStep() { return null; }
            @Override public String getLastOutcome() { return null; }
        };
        AgentApp app = app(config, api, worker);

        api.ticket = ticket(42, 10L);
        assertFalse(app.processPoolLeaseTicket(context(10, 43)),
            "a different ticket id must be rejected");
        assertFalse(app.processPoolLeaseTicket(context(99, 42)),
            "a different project id must be rejected");

        Map<String, Object> wrongLease = context(10, 42);
        wrongLease.put("leaseId", "22222222-2222-4222-8222-222222222222");
        assertFalse(app.processPoolLeaseTicket(wrongLease));

        Map<String, Object> wrongRole = context(10, 42);
        wrongRole.put("role", "reviewer");
        assertFalse(app.processPoolLeaseTicket(wrongRole));

        api.ticket = ticket(42, 99L);
        assertFalse(app.processPoolLeaseTicket(context(10, 42)),
            "ticket payload from another project must be rejected");
        assertNull(processed.get());
        assertEquals(0, api.backlogCalls);
    }

    @Test
    void FR3_leaseModeHeartbeatUsesLeasePathAndResultExitsAfterSuccess() throws Exception {
        LeaseConfig config = new LeaseConfig();
        LeaseApi api = new LeaseApi(config);
        api.context = context(10, 42);
        api.ticket = ticket(42, 10L);
        AtomicReference<Long> processed = new AtomicReference<>();
        TicketWorker worker = new TicketWorker() {
            @Override public void processTicket(Ticket ticket) { processed.set(ticket.getId()); }
            @Override public String getCurrentTicketId() { return "42"; }
            @Override public String getCurrentStep() { return "processing"; }
            @Override public String getLastOutcome() { return "succeeded"; }
        };
        AgentApp app = app(config, api, worker);

        app.heartbeatTick();
        assertTrue(api.heartbeats.contains("71:null:10"),
            "lease heartbeat must use the runtime/project identity without a backlog poll");

        assertTrue(app.runPoolLeaseOnce());
        assertEquals(42L, processed.get());
        assertEquals(List.of("succeeded:null"), api.results);
        assertFalse(api.heartbeats.isEmpty());
        assertEquals(0, api.backlogCalls);
    }

    @Test
    void FR3_failedLeaseRunReportsFailureAndDoesNotPoll() throws Exception {
        LeaseConfig config = new LeaseConfig();
        LeaseApi api = new LeaseApi(config);
        api.context = context(10, 43);
        api.ticket = ticket(43, 10L);
        AtomicReference<Long> processed = new AtomicReference<>();
        TicketWorker worker = new TicketWorker() {
            @Override public void processTicket(Ticket ticket) { processed.set(ticket.getId()); }
            @Override public String getCurrentTicketId() { return null; }
            @Override public String getCurrentStep() { return null; }
            @Override public String getLastOutcome() { return null; }
        };
        AgentApp app = app(config, api, worker);

        assertFalse(app.runPoolLeaseOnce());
        assertNull(processed.get());
        assertEquals(List.of("failed:LEASE_SCOPE_DENIED"), api.results);
        assertEquals(0, api.backlogCalls);
    }
    @Test
    void FR2_workerFailureOutcomeIsReportedAsFailedWithSpecificCode() throws Exception {
        LeaseConfig config = new LeaseConfig();
        LeaseApi api = new LeaseApi(config);
        api.context = context(10, 42);
        api.ticket = ticket(42, 10L);
        for (String outcome : List.of(
                "readiness_blocked", "pickup_failed", "backoff_skipped", "budget_exceeded")) {
            api.results.clear();
            LeaseApi outcomeApi = new LeaseApi(config);
            outcomeApi.context = context(10, 42);
            outcomeApi.ticket = ticket(42, 10L);
            TicketWorker worker = new TicketWorker() {
                @Override public void processTicket(Ticket ticket) { }
                @Override public String getCurrentTicketId() { return null; }
                @Override public String getCurrentStep() { return null; }
                @Override public String getLastOutcome() { return outcome; }
            };
            AgentApp outcomeApp = app(config, outcomeApi, worker);
            assertFalse(outcomeApp.runPoolLeaseOnce());
            String expectedCode = switch (outcome) {
                case "readiness_blocked" -> "READINESS_BLOCKED";
                case "pickup_failed" -> "PICKUP_FAILED";
                case "backoff_skipped" -> "FAILURE_BACKOFF";
                case "budget_exceeded" -> "BUDGET_EXCEEDED";
                default -> "WORKER_FAILED";
            };
            assertEquals(List.of("failed:" + expectedCode), outcomeApi.results);
        }
    }
}
