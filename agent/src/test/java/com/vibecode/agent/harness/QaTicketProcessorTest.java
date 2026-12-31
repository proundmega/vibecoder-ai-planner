// FR1 (fg-170)
package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.model.Ticket;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class QaTicketProcessorTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir
    Path tempDir;

    private SandboxRunner sandboxRunner;
    private SandboxHandle sandbox;
    private VerificationRunner verificationRunner;
    private Ticket ticket;
    private QaJob job;
    private RepoProfile profile;
    private AtomicReference<String> capturedPrompt;
    private AtomicReference<Boolean> harnessClosed;
    private String modelOutput;
    private IOException modelFailure;
    private String failSetupCommand;
    private String failExerciseCommand;
    private String failCleanupCommand;

    @BeforeEach
    void setUp() throws Exception {
        sandboxRunner = mock(SandboxRunner.class);
        sandbox = new SandboxHandle("qa-sandbox", tempDir, true, null);
        verificationRunner = mock(VerificationRunner.class);
        capturedPrompt = new AtomicReference<>();
        harnessClosed = new AtomicReference<>(false);
        modelOutput = "{\"verdict\":\"pass\",\"summary\":\"everything works\","
            + "\"covered_behavior\":[\"smoke flow\"],"
            + "\"evidence\":[{\"kind\":\"command\",\"description\":\"npm run smoke -> 0\"}],"
            + "\"edge_cases\":[\"empty input\"],\"limitations\":[]}";
        modelFailure = null;
        failSetupCommand = null;
        failExerciseCommand = null;
        failCleanupCommand = null;

        ticket = new Ticket();
        ticket.setId(42L);
        ticket.setTitle("Add filtering");
        ticket.setDescription("Users filter tickets by status");
        job = MAPPER.readValue("""
            {"id":"33333333-3333-4333-8333-333333333333","projectId":1,"ticketId":42,
             "prUrl":"https://github.com/acme/app/pull/9","baseRef":"main",
             "headRef":"feature/x","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
             "status":"claimed"}
            """, QaJob.class);
        profile = MAPPER.readValue("""
            {
              "schema_version":1,
              "verify":["npm test"],
              "setup":["npm ci"],
              "test_data":{"setup":["npm run seed"],"cleanup":["npm run seed:reset"]},
              "qa":{"enabled":true,"required":false,
                "exercise":["npm run smoke"],"timeout_minutes":20}
            }
            """, RepoProfile.class);
        profile.validate();

        when(verificationRunner.run(eq(sandboxRunner), eq(sandbox), anyList(), any(Duration.class)))
            .thenAnswer(invocation -> {
                List<String> commands = invocation.getArgument(2);
                List<VerificationResult> results = new ArrayList<>();
                for (String command : commands) {
                    boolean fail = command.equals(failSetupCommand)
                        || command.equals(failExerciseCommand)
                        || command.equals(failCleanupCommand);
                    results.add(new VerificationResult(
                        command,
                        fail ? 1 : 0,
                        fail ? "failed output ghp_abcdefghijklmnopqrstuvwxyz123456" : "ok",
                        false));
                }
                return results;
            });
    }

    private QaTicketProcessor processor(QaTicketProcessor.BaseReproducer reproducer) {
        return new QaTicketProcessor(
            verificationRunner,
            new QaPromptBuilder(SecretRedactor.patternsOnly(), () -> "testnonce"),
            new QaResultParser(),
            timeout -> new QaTicketProcessor.Harness() {
                @Override
                public String run(Path workspace, String title, String prompt) throws IOException {
                    capturedPrompt.set(prompt);
                    if (modelFailure != null) throw modelFailure;
                    return modelOutput;
                }

                @Override
                public void close() {
                    harnessClosed.set(true);
                }
            },
            SecretRedactor.patternsOnly()
        );
    }

    private QaTicketProcessor.Job job(QaTicketProcessor.BaseReproducer reproducer) {
        return new QaTicketProcessor.Job(
            ticket, job, profile, tempDir, sandbox, sandboxRunner, reproducer);
    }

    @Test
    void runsSetupExerciseAndModelThenReturnsStructuredReportWithEvidence() {
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));

        assertEquals(QaTicketProcessor.Outcome.Status.COMPLETED, outcome.status());
        assertEquals("pass", outcome.report().verdict());
        assertTrue(harnessClosed.get());
        assertTrue(capturedPrompt.get().contains("npm run smoke"));
        assertTrue(capturedPrompt.get().contains("Add filtering"));
        List<String> phases = outcome.commandOutcomes().stream()
            .map(row -> String.valueOf(row.get("phase"))).toList();
        assertEquals(List.of("setup", "test_data_setup", "exercise", "test_data_cleanup"), phases);
        assertTrue(outcome.commandOutcomes().stream().allMatch(row -> Boolean.TRUE.equals(row.get("passed"))));
        Map<String, Object> evidence = outcome.evidence();
        assertTrue(evidence.containsKey("report"));
        assertTrue(evidence.containsKey("command_outcomes"));
        assertTrue(evidence.containsKey("base_reproduction"));
    }

    @Test
    void setupFailureReturnsErrorReportWithoutStartingTheModel() {
        failSetupCommand = "npm ci";
        QaTicketProcessor processor = processor(null);
        QaTicketProcessor.Outcome outcome = processor.process(job(null));

        assertEquals(QaTicketProcessor.Outcome.Status.COMPLETED, outcome.status());
        assertEquals("error", outcome.report().verdict());
        assertTrue(outcome.report().summary().contains("QA setup failed"));
        assertTrue(capturedPrompt.get() == null);
        assertFalse(harnessClosed.get());
        assertFalse(outcome.report().limitations().isEmpty());
        assertTrue(outcome.commandOutcomes().stream()
            .anyMatch(row -> "setup".equals(row.get("phase"))
                && Boolean.FALSE.equals(row.get("passed"))));
        // Cleanup still runs even when setup fails early.
        assertTrue(outcome.commandOutcomes().stream()
            .anyMatch(row -> "test_data_cleanup".equals(row.get("phase"))));
        assertFalse(String.valueOf(outcome.commandOutcomes().get(0).get("output")).contains("ghp_"));
    }

    @Test
    void exerciseFailureIsAdvisoryAndDowngradesPassToPartial() {
        failExerciseCommand = "npm run smoke";
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));

        assertEquals("partial", outcome.report().verdict());
        assertTrue(outcome.report().summary().startsWith("Partial:"));
        assertTrue(outcome.report().limitations().stream()
            .anyMatch(item -> item.contains("configured exercise failed: npm run smoke")));
        assertTrue(capturedPrompt.get().contains("npm run smoke"));
    }

    @Test
    void redactsSecretsFromModelReportAndEvidence() {
        SecretRedactor redactor = new SecretRedactor(List.of("known-secret-value"));
        modelOutput = "{\"verdict\":\"pass\",\"summary\":\"used known-secret-value\","
            + "\"evidence\":[{\"kind\":\"http\",\"description\":\"GET /x token known-secret-value\"}],"
            + "\"limitations\":[\"none known-secret-value\"]}";
        QaTicketProcessor processor = new QaTicketProcessor(
            verificationRunner,
            new QaPromptBuilder(redactor, () -> "testnonce"),
            new QaResultParser(),
            timeout -> new QaTicketProcessor.Harness() {
                @Override
                public String run(Path workspace, String title, String prompt) {
                    return modelOutput;
                }

                @Override
                public void close() {
                }
            },
            redactor
        );

        QaTicketProcessor.Outcome outcome = processor.process(job(null));

        assertEquals("pass", outcome.report().verdict());
        assertFalse(outcome.report().summary().contains("known-secret-value"));
        assertFalse(outcome.report().evidence().toString().contains("known-secret-value"));
        assertFalse(outcome.report().limitations().toString().contains("known-secret-value"));
    }

    @Test
    void bugFixBaseReproductionIsIncludedWhenConfirmedOnBase() {
        ticket.setTitle("Fix login crash");
        QaTicketProcessor.BaseReproducer reproducer = (ticket, profile, baseRef, timeout) -> {
            assertEquals("main", baseRef);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("attempted", true);
            result.put("reproduced", true);
            result.put("base_ref", baseRef);
            result.put("reason", "login crash reproduced");
            return result;
        };

        QaTicketProcessor.Outcome outcome = processor(reproducer).process(job(reproducer));

        assertEquals("pass", outcome.report().verdict());
        assertTrue(capturedPrompt.get().contains("login crash reproduced"));
        assertEquals(true, outcome.report().baseReproduction().get("reproduced"));
        assertEquals("main", outcome.report().baseReproduction().get("base_ref"));
    }

    @Test
    void bugFixWithoutBaseEvidenceDowngradesPassToPartialWithReason() {
        ticket.setTitle("Fix login crash");
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));

        assertEquals("partial", outcome.report().verdict());
        assertTrue(outcome.report().limitations().stream()
            .anyMatch(item -> item.toLowerCase().contains("base")));
        assertTrue(capturedPrompt.get() == null || capturedPrompt.get().contains("base"));
        assertEquals(false, outcome.report().baseReproduction().get("attempted"));
    }

    @Test
    void bugFixBaseNotReproducedDowngradesPassToPartial() {
        ticket.setTitle("Fix login crash");
        QaTicketProcessor.BaseReproducer reproducer = (ticket, profile, baseRef, timeout) -> {
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("attempted", true);
            result.put("reproduced", false);
            result.put("base_ref", baseRef);
            result.put("reason", "did not reproduce");
            return result;
        };

        QaTicketProcessor.Outcome outcome = processor(reproducer).process(job(reproducer));

        assertEquals("partial", outcome.report().verdict());
        assertTrue(outcome.report().limitations().stream()
            .anyMatch(item -> item.contains("did not reproduce")));
    }

    @Test
    void explicitBugFixTrueRunsBaseReproductionEvenWithNeutralTitle() {
        ticket.setTitle("Add filtering");
        ticket.setDescription("No keywords here");
        ticket.setIsBugFix(true);
        AtomicReference<Boolean> called = new AtomicReference<>(false);
        QaTicketProcessor.BaseReproducer reproducer = (t, profile, baseRef, timeout) -> {
            called.set(true);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("attempted", true);
            result.put("reproduced", true);
            result.put("base_ref", baseRef);
            result.put("reason", "explicit bug-fix signal reproduced");
            return result;
        };

        QaTicketProcessor.Outcome outcome = processor(reproducer).process(job(reproducer));

        assertTrue(called.get());
        assertEquals("pass", outcome.report().verdict());
        assertEquals(true, outcome.report().baseReproduction().get("reproduced"));
    }

    @Test
    void explicitBugFixFalseOverridesKeywordHeuristic() {
        ticket.setTitle("Fix login crash regression bug");
        ticket.setDescription("broken failing login");
        ticket.setIsBugFix(false);
        AtomicReference<Boolean> called = new AtomicReference<>(false);
        QaTicketProcessor.BaseReproducer reproducer = (t, profile, baseRef, timeout) -> {
            called.set(true);
            throw new AssertionError("base reproducer must not run for explicit false");
        };

        QaTicketProcessor.Outcome outcome = processor(reproducer).process(job(reproducer));

        assertFalse(called.get());
        assertEquals("pass", outcome.report().verdict());
        assertEquals(false, outcome.report().baseReproduction().get("attempted"));
        assertEquals(null, outcome.report().baseReproduction().get("reproduced"));
    }

    @Test
    void absentBugFixSignalFallsBackToBoundedKeywordHeuristic() {
        ticket.setTitle("Add filtering");
        ticket.setDescription("Users filter tickets by status");
        ticket.setIsBugFix(null);
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));
        assertEquals("pass", outcome.report().verdict());

        ticket.setTitle("Fix login crash");
        QaTicketProcessor.Outcome bug = processor(null).process(job(null));
        assertEquals("partial", bug.report().verdict());
        assertTrue(bug.report().limitations().stream()
            .anyMatch(item -> item.toLowerCase().contains("base")));
    }

    @Test
    void malformedModelOutputFailsClosedToErrorReport() {
        modelOutput = "not json";
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));

        assertEquals(QaTicketProcessor.Outcome.Status.COMPLETED, outcome.status());
        assertEquals("error", outcome.report().verdict());
        assertTrue(outcome.report().summary().contains("Invalid QA report output"));
        assertTrue(outcome.report().limitations().stream()
            .anyMatch(item -> item.contains("invalid_qa_output")));
        assertTrue(outcome.commandOutcomes().stream()
            .anyMatch(row -> "test_data_cleanup".equals(row.get("phase"))));
    }

    @Test
    void modelSessionFailureFailsClosedToErrorReport() {
        modelFailure = new IOException("provider down token ghp_abcdefghijklmnopqrstuvwxyz123456");
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));

        assertEquals("error", outcome.report().verdict());
        assertFalse(outcome.report().summary().contains("ghp_"));
        assertTrue(outcome.report().limitations().stream()
            .anyMatch(item -> item.contains("qa_session_failed")));
    }

    @Test
    void cleanupFailureAddsLimitationWithoutHidingVerdict() {
        failCleanupCommand = "npm run seed:reset";
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));

        assertEquals("pass", outcome.report().verdict());
        assertTrue(outcome.report().limitations().stream()
            .anyMatch(item -> item.contains("test-data cleanup failed")));
    }

    @Test
    void disabledProfileFailsClosedWithoutRunningCommands() throws Exception {
        profile = MAPPER.readValue("""
            {"schema_version":1,"verify":["npm test"],"qa":{"enabled":false}}
            """, RepoProfile.class);
        profile.validate();
        QaTicketProcessor.Outcome outcome = processor(null).process(job(null));

        assertEquals(QaTicketProcessor.Outcome.Status.FAILED, outcome.status());
        assertEquals("qa_disabled", outcome.errorCode());
        verify(verificationRunner, never()).run(
            any(SandboxRunner.class), any(SandboxHandle.class), anyList(), any(Duration.class));
        assertNull(outcome.report());
    }
}
