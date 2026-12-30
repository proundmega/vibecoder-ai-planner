package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WorkTaskIsolationTest {

    static class TaskConfig extends AgentConfig {
        private final String role;
        private final String branch;

        TaskConfig(String role, String branch) {
            this.role = role;
            this.branch = branch;
        }

        @Override public boolean isPoolLeaseMode() { return true; }
        @Override public boolean isWorkTaskMode() { return true; }
        @Override public String getPoolLeaseTicketId() { return "42"; }
        @Override public String getPoolLeaseId() { return "11111111-1111-4111-8111-111111111111"; }
        @Override public String getPoolLeaseToken() { return "pl_lease_test_token_12345678901234567890"; }
        @Override public String getWorkTaskId() { return "22222222-2222-4222-8222-222222222222"; }
        @Override public String getWorkTaskRole() { return "builder"; }
        @Override public String getWorkTaskBranch() { return branch; }
        @Override public String getWorkTaskBaseBranch() { return "main"; }
        @Override public String getWorkTaskBaseSha() { return "abcdef1234567"; }
        @Override public List<String> getWorkTaskWriteScope() { return List.of("backend/src/**"); }
        @Override public String getWorkTaskPlanId() { return "33333333-3333-4333-8333-333333333333"; }
        @Override public String getRole() { return role; }
        @Override public String getProjectId() { return "10"; }
        @Override public String getRepoUrl() { return "https://example.test/repo.git"; }
    }

    static class OutOfScopeWorkspace extends WorkTaskModeTest.RecordingWorkspace {
        OutOfScopeWorkspace() {
            this.paths = List.of("backend/src/a.js", "frontend/src/secret.js");
        }
    }

    @Test
    void FR6_NFR1_workerTaskRejectsChangesOutsideDeclaredScopeAndDoesNotPublish() throws Exception {
        TaskConfig config = new TaskConfig("worker", "vibecode/ticket-42/1/t1");
        OutOfScopeWorkspace workspace = new OutOfScopeWorkspace();
        WorkTaskModeTest.RecordingBackend backend = new WorkTaskModeTest.RecordingBackend();
        WorkTaskProcessor processor = new WorkTaskProcessor(
            config, null,
            ctx -> WorkTaskProcessor.TaskExecution.of(
                true, true,
                List.of(Map.of("name", "unit", "status", "passed")),
                List.of(), List.of(), List.of(), List.of(), null),
            workspace, backend);
        Ticket ticket = new Ticket();
        ticket.setId(42L);
        ticket.setProjectId(10L);

        WorkTaskProcessor.WorkTaskResult result = processor.processTask(ticket);

        assertFalse(result.isSuccess());
        assertEquals("scope_denied", result.getOutcome());
        assertEquals("SCOPE_DENIED", result.getErrorCode());
        assertTrue(workspace.pushed.isEmpty());
        assertTrue(backend.handoffs.isEmpty(), "out-of-scope work must not submit a handoff");
    }

    @Test
    void FR1_NFR1_pathMatchingAndReadOnlyRulesAreStrict() throws Exception {
        assertThrows(IOException.class, () -> WorkTaskProcessor.validateChangedPaths(
            List.of("backend/src/a.js"), "planner", List.of()));
        assertThrows(IOException.class, () -> WorkTaskProcessor.validateChangedPaths(
            List.of("backend/src/a.js"), "reviewer", List.of()));
        assertThrows(IOException.class, () -> WorkTaskProcessor.validateChangedPaths(
            List.of("backend/src/a.js"), "worker", List.of()));
        assertThrows(IOException.class, () -> WorkTaskProcessor.validateChangedPaths(
            List.of("backend/src/a.js"), "worker", List.of("frontend/**")));
        WorkTaskProcessor.validateChangedPaths(
            List.of("backend/src/a.js", "backend/src/nested/b.js"),
            "worker",
            List.of("backend/src/**"));
        WorkTaskProcessor.validateChangedPaths(
            List.of("backend/src/nested/b.js"), "worker", List.of("backend/src"));
    }

    @Test
    void FR6_NFR1_scopeTraversalAndSymlinkStyleEscapesAreRejected() {
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.normalizeScopePath("../outside"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.normalizeScopePath("/etc/passwd"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.normalizeScopePath("backend/../../secret"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.normalizeScopePath(".git/config"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.normalizeScopePath("~/ssh"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.validateChangedPaths(
                List.of("../escape.txt"), "worker", List.of("backend/**")));
        assertFalse(WorkTaskProcessor.matchesScope("backend/src/**", "../backend/src/a.js"));
    }

    @Test
    void FR3_taskBranchMustBeOwnBranchAndNeverIntegrationBranch() {
        assertEquals("vibecode/ticket-42/1/t1",
            WorkTaskProcessor.validateTaskBranch(42L, "vibecode/ticket-42/1/t1"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.validateTaskBranch(42L, "vibecode/ticket-42/integration"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.validateTaskBranch(42L, "vibecode/ticket-99/1/t1"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.validateTaskBranch(42L, "main"));
        assertThrows(IllegalArgumentException.class,
            () -> WorkTaskProcessor.validateTaskBranch(42L, "vibecode/ticket-42/1/t1;rm"));
    }

    @Test
    void FR3_workspaceTaskPublishPolicyBlocksTicketAndIntegrationBranches() throws Exception {
        Path root = Files.createTempDirectory("fg40-workspace-");
        WorkspaceManager manager = new WorkspaceManager(
            root.toString(), "repo", true, null);
        manager.configureTaskPublish("vibecode/ticket-42/1/t1");

        assertTrue(manager.isTaskPublishMode());
        assertEquals("dry-run-sha",
            manager.commitAndPushStaged("task commit", "vibecode/ticket-42/1/t1"));
        assertThrows(IOException.class,
            () -> manager.commitAndPushStaged("bad", "vibecode/ticket-42/integration"));
        assertThrows(IOException.class,
            () -> manager.commitAndPushStaged("bad", "vibecode/ticket-42/1/other"));
        assertThrows(IllegalArgumentException.class,
            () -> manager.configureTaskPublish("vibecode/ticket-42/integration"));
    }

    @Test
    void FR3_tasklessConfigRemainsDefault() {
        AgentConfig config = new AgentConfig();
        assertFalse(config.isWorkTaskMode());
        assertTrue(config.usesEnrollment());
        assertEquals(null, config.getWorkTaskId());
    }
}
