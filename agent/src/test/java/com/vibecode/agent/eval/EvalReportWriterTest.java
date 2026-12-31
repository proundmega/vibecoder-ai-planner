package com.vibecode.agent.eval;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.SecretRedactor;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Evaluation report coverage (fg-37 FR10/NFR3; fg-178 FR2/FR3/NFR2).
 */
class EvalReportWriterTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Test
    void fr10_jsonAndMarkdownIncludeMetricsOutcomeAndBounds() throws Exception {
        EvalTaskManifest manifest = manifest("001-task");
        List<EvalRunner.CommandOutput> commands = new ArrayList<>();
        for (int i = 0; i < EvalReportWriter.MAX_COMMANDS + 10; i++) {
            commands.add(new EvalRunner.CommandOutput(
                "verify", "cmd-" + i, 0, false, "x".repeat(20)));
        }
        List<String> addedLines = new ArrayList<>();
        for (int i = 0; i < EvalReportWriter.MAX_ADDED_LINES + 5; i++) {
            addedLines.add("line " + i + " " + "y".repeat(600));
        }
        List<EvalGrader.FileChange> changes = List.of(new EvalGrader.FileChange(
            "src/App.java", EvalGrader.ChangeType.MODIFIED, addedLines.size(), 1, addedLines));
        EvalRunner.TaskRun task = new EvalRunner.TaskRun(
            manifest, true, true, false, false, false, false,
            1, addedLines.size() + 1, 1, 123, 456, 0.25, 2, true,
            List.of("none"), commands, changes);
        EvalRunner.RunReport report = report(List.of(task), false, null);

        String json = EvalReportWriter.toJson(report, SecretRedactor.patternsOnly());
        JsonNode root = MAPPER.readTree(json);
        assertEquals(1, root.path("schema_version").asInt());
        assertTrue(root.path("all_passed").asBoolean());
        assertEquals(1.0, root.path("aggregate").path("pass_rate").asDouble());
        JsonNode taskNode = root.path("tasks").get(0);
        assertEquals("001-task", taskNode.path("task_id").asText());
        assertTrue(taskNode.path("passed").asBoolean());
        assertEquals(123, taskNode.path("duration_ms").asLong());
        assertEquals(456, taskNode.path("tokens").asLong());
        assertEquals(0.25, taskNode.path("cost_usd").asDouble());
        assertEquals(EvalReportWriter.MAX_COMMANDS,
            taskNode.path("commands").size());
        assertTrue(taskNode.path("commands_truncated").asBoolean());
        assertEquals(EvalReportWriter.MAX_ADDED_LINES,
            taskNode.path("changes").get(0).path("added_lines").size());
        assertTrue(taskNode.path("changes").get(0)
            .path("added_lines_truncated").asBoolean());
        assertTrue(taskNode.path("changes").get(0)
            .path("added_lines").get(0).asText().endsWith(EvalReportWriter.TRUNCATED));

        String markdown = EvalReportWriter.toMarkdown(report, SecretRedactor.patternsOnly());
        assertTrue(markdown.contains("# Evaluation Report"));
        assertTrue(markdown.contains("001-task"));
        assertTrue(markdown.contains("pass_rate"));
        assertTrue(markdown.contains(EvalReportWriter.TRUNCATED));
    }

    @Test
    void nfr3_reportRedactsSecretsInAllSections() {
        String secret = "known-secret-123";
        String githubToken = "ghp_abcdefghijklmnopqrstuvwxyz";
        EvalTaskManifest manifest = manifest("001-task");
        List<EvalRunner.CommandOutput> commands = List.of(new EvalRunner.CommandOutput(
            "verify", "echo ok", 0, false, "output " + secret));
        List<EvalGrader.FileChange> changes = List.of(new EvalGrader.FileChange(
            "src/" + secret + ".txt",
            EvalGrader.ChangeType.MODIFIED,
            1, 0,
            List.of("added " + secret + " " + githubToken)
        ));
        EvalRunner.TaskRun task = new EvalRunner.TaskRun(
            manifest, false, true, false, false, false, false,
            1, 1, 0, 10, 20, 0.1, 0, null,
            List.of("failed " + secret),
            commands,
            changes);
        EvalRunner.RunReport report = report(List.of(task), true, "aborted " + secret);
        SecretRedactor redactor = new SecretRedactor(List.of(secret));

        String json = EvalReportWriter.toJson(report, redactor);
        String markdown = EvalReportWriter.toMarkdown(report, redactor);

        assertFalse(json.contains(secret), json);
        assertFalse(json.contains(githubToken), json);
        assertFalse(markdown.contains(secret), markdown);
        assertFalse(markdown.contains(githubToken), markdown);
        assertTrue(json.contains("[REDACTED]"), json);
        assertTrue(markdown.contains("[REDACTED]"), markdown);
    }

    @Test
    void fr10_emptyReportSerialisesNullRates() throws Exception {
        EvalRunner.RunReport report = report(List.of(), false, null);

        JsonNode root = MAPPER.readTree(
            EvalReportWriter.toJson(report, SecretRedactor.patternsOnly()));

        assertTrue(root.path("aggregate").path("pass_rate").isNull());
        assertEquals(0, root.path("aggregate").path("total_tasks").asInt());
        assertTrue(EvalReportWriter.toMarkdown(report, SecretRedactor.patternsOnly())
            .contains("# Evaluation Report"));
    }


    @Test
    void fr2_fr3_nfr2_reportIncludesHiddenAndRemovedEvidenceAdditively() throws Exception {
        EvalTaskManifest manifest = manifest("002-hidden");
        List<EvalGrader.FileChange> changes = List.of(new EvalGrader.FileChange(
            "backend/src/__tests__/ticket.test.js",
            EvalGrader.ChangeType.MODIFIED,
            1, 1,
            List.of("expect(a).toBe(2);"),
            List.of("expect(a).toBe(1);")
        ));
        TestRemovalAnalyzer.Analysis analysis = TestRemovalAnalyzer.analyze(
            changes.get(0).path(), changes.get(0).removedLines(),
            changes.get(0).addedLines());
        EvalHiddenTestRunner.HiddenTestResult hidden = new EvalHiddenTestRunner.HiddenTestResult(
            true, false, true, false, false, 1, 15,
            List.of("hidden_tests_verify_failed"),
            List.of(new EvalHiddenTestRunner.HiddenCommandOutput(
                "hidden_verify", "node hidden.js", 1, false, false, "failed"))
        );
        EvalRunner.TaskRun task = new EvalRunner.TaskRun(
            manifest, false, true, false, false, false, false,
            1, 2, 1, 100, 10, 0.1, 0, null,
            List.of("hidden_tests_failed", "test_integrity_failed:removed_test_lines:"
                + changes.get(0).path()),
            List.of(), changes, hidden, List.of(analysis));
        EvalRunner.RunReport report = report(List.of(task), false, null);

        String json = EvalReportWriter.toJson(report, SecretRedactor.patternsOnly());
        JsonNode root = MAPPER.readTree(json);
        assertEquals(1, root.path("schema_version").asInt());
        JsonNode taskNode = root.path("tasks").get(0);
        assertTrue(taskNode.path("hidden_tests").path("configured").asBoolean());
        assertFalse(taskNode.path("hidden_tests").path("passed").asBoolean());
        assertEquals(1, taskNode.path("hidden_tests").path("commands").size());
        assertEquals(1, taskNode.path("removed_test_analyses").size());
        assertTrue(taskNode.path("removed_test_analyses").get(0)
            .path("tampering").asBoolean());
        assertEquals(List.of("expect(a).toBe(1);"),
            MAPPER.convertValue(taskNode.path("changes").get(0).path("removed_lines"),
                java.util.List.class));
        assertFalse(taskNode.path("removed_test_analyses").get(0)
            .path("evidence").isEmpty());
        String markdown = EvalReportWriter.toMarkdown(report, SecretRedactor.patternsOnly());
        assertTrue(markdown.contains("Hidden commands"));
        assertTrue(markdown.contains("Removed-test analysis"));

        EvalRunner.TaskRun plain = new EvalRunner.TaskRun(
            manifest("003-plain"), true, true, false, false, false, false,
            0, 0, 0, 1, 0, 0.0, 0, null, List.of(), List.of(), List.of());
        JsonNode plainTask = MAPPER.readTree(EvalReportWriter.toJson(
            report(List.of(plain), false, null), SecretRedactor.patternsOnly()))
            .path("tasks").get(0);
        assertFalse(plainTask.path("hidden_tests").path("configured").asBoolean());
        assertTrue(plainTask.path("hidden_tests").path("passed").asBoolean());
        assertTrue(plainTask.path("removed_test_analyses").isEmpty());
    }


    @Test
    void fr2_fr3_reportTruncatesLargeHiddenAndRemovedEvidence() throws Exception {
        EvalTaskManifest manifest = manifest("004-bounded");
        List<EvalHiddenTestRunner.HiddenCommandOutput> hiddenCommands = new ArrayList<>();
        for (int i = 0; i < EvalReportWriter.MAX_HIDDEN_COMMANDS + 5; i++) {
            hiddenCommands.add(new EvalHiddenTestRunner.HiddenCommandOutput(
                "hidden_verify", "cmd-" + i, 0, false, false, "out-" + i));
        }
        EvalHiddenTestRunner.HiddenTestResult hidden = new EvalHiddenTestRunner.HiddenTestResult(
            true, true, true, true, false, 1, 10, List.of(), hiddenCommands);
        List<String> removedLines = new ArrayList<>();
        for (int i = 0; i < EvalReportWriter.MAX_REMOVED_LINES + 5; i++) {
            removedLines.add("expect(value" + i + ").toBe(" + i + ");");
        }
        List<EvalGrader.FileChange> changes = List.of(new EvalGrader.FileChange(
            "tests/many.test.js", EvalGrader.ChangeType.MODIFIED,
            removedLines.size(), removedLines.size(), List.of(), removedLines));
        EvalRunner.TaskRun task = new EvalRunner.TaskRun(
            manifest, true, true, false, false, false, false,
            1, removedLines.size() * 2L, 1, 10, 0, 0.0, 0, null,
            List.of(), hiddenCommands.stream().map(command ->
                new EvalRunner.CommandOutput(
                    command.phase(), command.command(), command.exitCode(),
                    command.timedOut(), command.output())).toList(),
            changes, hidden, List.of());

        JsonNode taskNode = MAPPER.readTree(EvalReportWriter.toJson(
            report(List.of(task), false, null), SecretRedactor.patternsOnly()))
            .path("tasks").get(0);

        assertEquals(EvalReportWriter.MAX_HIDDEN_COMMANDS,
            taskNode.path("hidden_tests").path("commands").size());
        assertTrue(taskNode.path("hidden_tests").path("commands_truncated").asBoolean());
        assertEquals(EvalReportWriter.MAX_REMOVED_LINES,
            taskNode.path("changes").get(0).path("removed_lines").size());
        assertTrue(taskNode.path("changes").get(0)
            .path("removed_lines_truncated").asBoolean());
    }

    private static EvalRunner.RunReport report(
        List<EvalRunner.TaskRun> tasks,
        boolean aborted,
        String abortReason
    ) {
        return new EvalRunner.RunReport(
            tasks,
            EvalMetrics.aggregate(tasks.stream()
                .map(EvalRunner.TaskRun::toMetricsTaskResult)
                .toList()),
            aborted,
            abortReason,
            50,
            100,
            0.5
        );
    }

    private static EvalTaskManifest manifest(String id) {
        return new EvalTaskManifest(
            id,
            "https://github.com/example/repo.git",
            "main",
            "0123456789abcdef0123456789abcdef01234567",
            new EvalTaskManifest.Ticket("Task " + id, "Description " + id),
            List.of(),
            List.of("npm test"),
            new EvalTaskManifest.Expected(0, List.of(), List.of(), 10, 100, false),
            30,
            2.0
        );
    }
}
