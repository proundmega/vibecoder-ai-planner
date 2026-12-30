package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WorkTaskModeTest {

    static class TaskConfig extends AgentConfig {
        String taskRole;
        String branch;
        List<String> scope;

        TaskConfig(String runtimeRole, String taskRole, String branch, List<String> scope) {
            this.taskRole = taskRole;
            this.branch = branch;
            this.scope = scope;
            this.runtimeRole = runtimeRole;
        }

        private String runtimeRole;

        @Override public boolean isPoolLeaseMode() { return true; }
        @Override public boolean isWorkTaskMode() { return true; }
        @Override public String getPoolLeaseTicketId() { return "42"; }
        @Override public String getPoolLeaseId() { return "11111111-1111-4111-8111-111111111111"; }
        @Override public String getPoolLeaseToken() { return "pl_lease_test_token_12345678901234567890"; }
        @Override public String getWorkTaskId() { return "22222222-2222-4222-8222-222222222222"; }
        @Override public String getWorkTaskRole() { return taskRole; }
        @Override public String getWorkTaskBranch() { return branch; }
        @Override public String getWorkTaskBaseBranch() { return "main"; }
        @Override public String getWorkTaskBaseSha() { return "abcdef1234567"; }
        @Override public List<String> getWorkTaskWriteScope() { return scope; }
        @Override public String getWorkTaskPlanId() { return "33333333-3333-4333-8333-333333333333"; }
        @Override public String getWorkTaskAttempt() { return "1"; }
        @Override public String getRole() { return runtimeRole; }
        @Override public String getProjectId() { return "10"; }
        @Override public String getRepoUrl() { return "https://example.test/repo.git"; }
    }

    static class FakeConfig extends TaskConfig {
        FakeConfig(String runtimeRole, String taskRole, String branch, List<String> scope) {
            super(runtimeRole, taskRole, branch, scope);
        }
    }

    static class RecordingWorkspace implements WorkTaskProcessor.TaskWorkspace {
        List<String> paths = List.of();
        final List<String> cloned = new ArrayList<>();
        final List<String> pushed = new ArrayList<>();
        boolean stageThrows;

        @Override
        public void cloneTaskBranch(String repoUrl, String branch, String baseBranch, Duration timeout) {
            cloned.add(branch + "@" + baseBranch);
        }

        @Override
        public DiffSummary stageFreshDiff() throws IOException {
            if (stageThrows) throw new IOException("stage failed");
            List<DiffSummary.ChangedFile> files = new ArrayList<>();
            for (String path : paths) files.add(new DiffSummary.ChangedFile(path, "modified"));
            return new DiffSummary(files, files.size(), 1);
        }

        @Override
        public String commitAndPushStaged(String message, String branch) {
            pushed.add(branch);
            return "1234567890abcdef";
        }
    }

    static final class RecordingBackend implements WorkTaskProcessor.TaskBackend {
        final List<String> started = new ArrayList<>();
        final List<Map<String, Object>> handoffs = new ArrayList<>();
        final List<String> finished = new ArrayList<>();

        @Override
        public Map<String, Object> startTaskRun(long ticketId, String taskId, Map<String, Object> body) {
            started.add(ticketId + ":" + taskId);
            return Map.of("id", "44444444-4444-4444-8444-444444444444");
        }

        @Override
        public void submitHandoff(long ticketId, String taskId, Map<String, Object> payload) {
            handoffs.add(payload);
        }

        @Override
        public void finishRun(String runId, String status, String error) {
            finished.add(status + ":" + error);
        }
    }

    private static Ticket ticket() {
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setProjectId(10L);
        ticket.setTitle("Orchestrated task");
        return ticket;
    }

    @Test
    void FR1_mapsTaskRolesToClosedRuntimeRolesAndRejectsMerger() {
        assertEquals("planner", WorkTaskProcessor.mapTaskRole("architect"));
        assertEquals("worker", WorkTaskProcessor.mapTaskRole("builder"));
        assertEquals("worker", WorkTaskProcessor.mapTaskRole("fixer"));
        assertEquals("reviewer", WorkTaskProcessor.mapTaskRole("reviewer"));
        assertThrows(IllegalArgumentException.class, () -> WorkTaskProcessor.mapTaskRole("merger"));
        assertThrows(IllegalArgumentException.class, () -> WorkTaskProcessor.mapTaskRole("integrator"));
    }

    @Test
    void FR3_FR4_workerTaskValidatesScopeVerifiesAndSubmitsValidatedHandoff() throws Exception {
        FakeConfig config = new FakeConfig(
            "worker", "builder", "vibecode/ticket-42/1/t1", List.of("backend/src/**"));
        RecordingWorkspace workspace = new RecordingWorkspace();
        workspace.paths = List.of("backend/src/a.js");
        RecordingBackend backend = new RecordingBackend();
        Map<String, Object> check = new LinkedHashMap<>();
        check.put("name", "unit");
        check.put("status", "passed");
        Map<String, Object> finding = new LinkedHashMap<>();
        finding.put("severity", "low");
        finding.put("path", "backend/src/a.js");
        finding.put("line", 3);
        finding.put("message", "Minor cleanup");
        WorkTaskProcessor.TaskExecutor executor = ctx -> WorkTaskProcessor.TaskExecution.of(
            true, true, List.of(check), List.of(finding),
            List.of("Kept change minimal"), List.of("No integration test"), List.of("Follow-up?"), null);

        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null, executor, workspace, backend);
        WorkTaskProcessor.WorkTaskResult result = processor.processTask(
            ticket(), Map.of("workTaskId", config.getWorkTaskId()));

        assertTrue(result.isSuccess());
        assertEquals("vibecode/ticket-42/1/t1", result.getBranch());
        assertEquals(List.of("vibecode/ticket-42/1/t1@main"), workspace.cloned);
        assertEquals(List.of("vibecode/ticket-42/1/t1"), workspace.pushed);
        assertEquals(1, backend.handoffs.size());
        Map<String, Object> handoff = backend.handoffs.get(0);
        assertEquals(1, handoff.get("schemaVersion"));
        assertEquals("builder", handoff.get("role"));
        assertEquals("succeeded", handoff.get("status"));
        assertNotNull(((Map<?, ?>) handoff.get("planRef")).get("planId"));
        assertEquals(1, ((List<?>) handoff.get("findings")).size());
        assertEquals(List.of("succeeded:null"), backend.finished);
    }

    @Test
    void FR7_verificationFailureDoesNotPushAndRecordsFailedHandoff() throws Exception {
        FakeConfig config = new FakeConfig(
            "worker", "builder", "vibecode/ticket-42/1/t1", List.of("backend/src/**"));
        RecordingWorkspace workspace = new RecordingWorkspace();
        workspace.paths = List.of("backend/src/a.js");
        RecordingBackend backend = new RecordingBackend();
        WorkTaskProcessor.TaskExecutor executor = ctx -> WorkTaskProcessor.TaskExecution.of(
            true, false,
            List.of(Map.of("name", "unit", "status", "failed")),
            List.of(), List.of(), List.of(), List.of(), "VERIFICATION_FAILED");

        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null, executor, workspace, backend);
        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket());

        assertFalse(result.isSuccess());
        assertTrue(workspace.pushed.isEmpty(), "failed verification must not publish");
        assertEquals(1, backend.handoffs.size());
        assertEquals("failed", backend.handoffs.get(0).get("status"));
        assertEquals("failed", result.getOutcome());
        assertTrue(backend.finished.get(0).startsWith("failed:"));
    }

    @Test
    void FR1_rejectsRuntimeRoleMismatchAndReadOnlyTaskWithScope() {
        FakeConfig mismatched = new FakeConfig(
            "reviewer", "builder", "vibecode/ticket-42/1/t1", List.of("backend/**"));
        WorkTaskProcessor processor = new WorkTaskProcessor(
            mismatched, null, null, new RecordingWorkspace(), new RecordingBackend());
        assertThrows(IllegalStateException.class, () -> processor.processTask(ticket()));

        FakeConfig readOnlyWithScope = new FakeConfig(
            "planner", "architect", "vibecode/ticket-42/1/t1", List.of("backend/**"));
        WorkTaskProcessor readOnly = new WorkTaskProcessor(
            readOnlyWithScope, null, null, new RecordingWorkspace(), new RecordingBackend());
        assertThrows(IllegalStateException.class, () -> readOnly.processTask(ticket()));
    }

    @Test
    void FR6_NFR1_publishingGuardBlocksProtectedPathBeforePush() throws Exception {
        FakeConfig config = new FakeConfig(
            "worker", "builder", "vibecode/ticket-42/1/t1", List.of("Jenkinsfile"));
        RecordingWorkspace workspace = new RecordingWorkspace();
        workspace.paths = List.of("Jenkinsfile");
        RecordingBackend backend = new RecordingBackend();
        WorkTaskProcessor.TaskExecutor executor = ctx -> WorkTaskProcessor.TaskExecution.of(
            true, true, List.of(Map.of("name", "unit", "status", "passed")),
            List.of(), List.of(), List.of(), List.of(), null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null, executor, workspace, backend,
            new PublishingGuard(List.of("Jenkinsfile")),
            new SecretLeakGuard(List.of()),
            new HarnessPrivacyPipeline());
        Ticket ticket = ticket();

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket);

        assertFalse(result.isSuccess());
        assertEquals("publish_blocked", result.getOutcome());
        assertEquals("PUBLISH_BLOCKED", result.getErrorCode());
        assertTrue(workspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
        assertEquals(List.of("failed:PUBLISH_BLOCKED"), backend.finished);
    }

    @Test
    void FR6_NFR1_secretLeakGuardBlocksSecretBeforePush() throws Exception {
        FakeConfig config = new FakeConfig(
            "worker", "builder", "vibecode/ticket-42/1/t1", List.of("backend/src/**"));
        RecordingWorkspace workspace = new RecordingWorkspace() {
            @Override
            public List<com.vibecode.agent.service.WorkspaceManager.GuardedBlob>
                    guardedChangedBlobs() {
                return List.of(new com.vibecode.agent.service.WorkspaceManager.GuardedBlob(
                    "backend/src/a.js",
                    "const t = 'ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';".getBytes(
                        java.nio.charset.StandardCharsets.UTF_8),
                    new byte[0],
                    true));
            }
        };
        workspace.paths = List.of("backend/src/a.js");
        RecordingBackend backend = new RecordingBackend();
        WorkTaskProcessor.TaskExecutor executor = ctx -> WorkTaskProcessor.TaskExecution.of(
            true, true, List.of(Map.of("name", "unit", "status", "passed")),
            List.of(), List.of(), List.of(), List.of(), null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null, executor, workspace, backend,
            new PublishingGuard(List.of()),
            new SecretLeakGuard(List.of()),
            new HarnessPrivacyPipeline());

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket());

        assertFalse(result.isSuccess());
        assertEquals("publish_blocked", result.getOutcome());
        assertEquals("PUBLISH_BLOCKED", result.getErrorCode());
        assertTrue(workspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
    }

    @Test
    void FR8_budgetExceededFailsRunWithoutPublishOrHandoff() throws Exception {
        FakeConfig config = new FakeConfig(
            "worker", "builder", "vibecode/ticket-42/1/t1", List.of("backend/src/**"));
        RecordingWorkspace workspace = new RecordingWorkspace();
        workspace.paths = List.of("backend/src/a.js");
        RecordingBackend backend = new RecordingBackend();
        WorkTaskProcessor.TaskExecutor executor = ctx -> WorkTaskProcessor.TaskExecution.of(
            false, false, List.of(), List.of(), List.of(), List.of(), List.of(),
            "BUDGET_EXCEEDED");
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null, executor, workspace, backend);

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket());

        assertFalse(result.isSuccess());
        assertEquals("budget_exceeded", result.getOutcome());
        assertEquals("BUDGET_EXCEEDED", result.getErrorCode());
        assertTrue(workspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty());
        assertEquals(List.of("budget_exceeded:BUDGET_EXCEEDED"), backend.finished);
    }

    @Test
    void FR4_readOnlyPlannerCanHandoffFindingsWithoutPublishing() throws Exception {
        FakeConfig config = new FakeConfig(
            "planner", "architect", "vibecode/ticket-42/1/t1", List.of());
        RecordingWorkspace workspace = new RecordingWorkspace();
        RecordingBackend backend = new RecordingBackend();
        WorkTaskProcessor.TaskExecutor executor = ctx -> WorkTaskProcessor.TaskExecution.of(
            true, true,
            List.of(Map.of("name", "doc-check", "status", "passed")),
            List.of(Map.of("severity", "info", "message", "Plan reviewed")),
            List.of(), List.of(), List.of(), null);
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null, executor, workspace, backend);
        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket());

        assertTrue(result.isSuccess());
        assertTrue(workspace.pushed.isEmpty(), "read-only roles never push code branches");
        assertEquals(1, backend.handoffs.size());
        assertEquals("architect", backend.handoffs.get(0).get("role"));
    }
}
