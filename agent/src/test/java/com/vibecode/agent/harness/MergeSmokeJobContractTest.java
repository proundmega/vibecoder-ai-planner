package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * Contract test for the backend -> agent smoke job payload (fg-115).
 *
 * <p>{@code MergeSmokeService.mapRow} serializes camelCase. If these keys drift
 * back to snake_case, the processor sees a null base branch/commit and fails
 * every job before running it.</p>
 */
class MergeSmokeJobContractTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Test
    void parsesTheBackendCamelCasePayload() throws Exception {
        // Exact shape returned by POST /projects/:projectId/merge-smoke/claim.
        String payload = """
            {
              "id": "22222222-2222-4222-8222-222222222222",
              "verificationId": "11111111-1111-4111-8111-111111111111",
              "projectId": 1,
              "ticketId": 42,
              "provider": "github",
              "mergeCommitSha": "cccccccccccccccccccccccccccccccccccccccc",
              "baseBranch": "main",
              "command": "npm run smoke",
              "timeoutSeconds": 1200,
              "status": "claimed",
              "runtimeId": "3",
              "leaseUntil": "2026-12-06T10:15:00Z",
              "exitCode": null,
              "output": null,
              "error": null,
              "createdAt": "2026-12-06T10:00:00Z",
              "updatedAt": "2026-12-06T10:00:00Z",
              "startedAt": "2026-12-06T10:00:01Z",
              "finishedAt": null
            }
            """;

        MergeSmokeJob job = MAPPER.readValue(payload, MergeSmokeJob.class);

        assertEquals("22222222-2222-4222-8222-222222222222", job.id());
        assertEquals("c".repeat(40), job.mergeCommitSha());
        assertEquals("main", job.baseBranch());
        assertEquals("npm run smoke", job.command());
        assertEquals(1200, job.timeoutSeconds());
        assertEquals("claimed", job.status());
    }
}
