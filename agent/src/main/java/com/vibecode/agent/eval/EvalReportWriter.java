package com.vibecode.agent.eval;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.harness.SecretRedactor;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Human-readable JSON and Markdown evaluation report writer (fg-37, FR10/NFR3).
 *
 * <p>Every command output, change, failure reason and abort reason is redacted
 * again at emission and bounded with explicit truncation markers so reports
 * never leak credentials or grow without limit.</p>
 */
public final class EvalReportWriter {

    public static final int MAX_OUTPUT_CHARS = 4_000;
    public static final int MAX_REASON_CHARS = 500;
    public static final int MAX_LINE_CHARS = 500;
    public static final int MAX_REASONS = 100;
    public static final int MAX_COMMANDS = 100;
    public static final int MAX_CHANGES = 200;
    public static final int MAX_ADDED_LINES = 200;
    public static final int MAX_REMOVED_LINES = 200;
    public static final int MAX_HIDDEN_COMMANDS = 100;
    public static final int MAX_REMOVED_ANALYSES = 200;
    public static final int MAX_REMOVED_EVIDENCE = 20;
    public static final String TRUNCATED = "[truncated]";

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private EvalReportWriter() {
    }

    public static String toJson(EvalRunner.RunReport report, SecretRedactor redactor) {
        if (report == null) {
            throw new IllegalArgumentException("Eval run report is required");
        }
        SecretRedactor effective = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        try {
            return MAPPER.writeValueAsString(reportMap(report, effective));
        } catch (JsonProcessingException error) {
            throw new IllegalStateException("Could not serialise eval report", error);
        }
    }

    public static String toMarkdown(EvalRunner.RunReport report, SecretRedactor redactor) {
        if (report == null) {
            throw new IllegalArgumentException("Eval run report is required");
        }
        SecretRedactor effective = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        EvalMetrics.Aggregate aggregate = report.aggregate();
        StringBuilder md = new StringBuilder();
        md.append("# Evaluation Report\n\n");
        md.append("- Aborted: ").append(report.aborted()).append('\n');
        if (report.abortReason() != null) {
            md.append("- Abort reason: ")
                .append(markdownSafe(report.abortReason(), effective, MAX_REASON_CHARS))
                .append('\n');
        }
        md.append("- Duration (ms): ").append(report.durationMs()).append('\n');
        md.append("- Tokens: ").append(report.tokens()).append('\n');
        md.append("- Cost (USD): ").append(report.costUsd()).append('\n');
        md.append("- All passed: ").append(report.allPassed()).append('\n');

        md.append("\n## Aggregate\n\n");
        md.append("| Metric | Value |\n|---|---|\n");
        md.append("| pass_rate | ").append(aggregate.passRate()).append(" |\n");
        md.append("| verify_pass_rate | ").append(aggregate.verifyPassRate()).append(" |\n");
        md.append("| total_tasks | ").append(aggregate.totalTasks()).append(" |\n");
        md.append("| passed_tasks | ").append(aggregate.passedTasks()).append(" |\n");
        md.append("| tests_added | ").append(aggregate.testsAdded()).append(" |\n");
        md.append("| avg_diff_files | ").append(aggregate.avgDiffFiles()).append(" |\n");
        md.append("| avg_diff_lines | ").append(aggregate.avgDiffLines()).append(" |\n");
        md.append("| avg_cost_usd | ").append(aggregate.avgCostUsd()).append(" |\n");
        md.append("| avg_tokens | ").append(aggregate.avgTokens()).append(" |\n");
        md.append("| avg_duration_ms | ").append(aggregate.avgDurationMs()).append(" |\n");
        md.append("| review_rounds | ").append(aggregate.reviewRounds()).append(" |\n");
        md.append("| human_accept_rate | ").append(aggregate.humanAcceptRate()).append(" |\n");
        md.append("| test_integrity_failures | ")
            .append(aggregate.testIntegrityFailures()).append(" |\n");
        md.append("| security_block_rate | ").append(aggregate.securityBlockRate()).append(" |\n");

        md.append("\n## Tasks\n");
        for (EvalRunner.TaskRun task : report.tasks()) {
            md.append("\n### ").append(markdownSafe(task.task().id(), effective, MAX_REASON_CHARS))
                .append("\n\n");
            md.append("- Passed: ").append(task.passed()).append('\n');
            md.append("- Verify passed: ").append(task.verifyPassed()).append('\n');
            md.append("- Guard blocked: ").append(task.guardBlocked()).append('\n');
            md.append("- Test integrity failed: ").append(task.testIntegrityFailed()).append('\n');
            md.append("- Hidden tests configured: ")
                .append(task.hiddenTests().configured()).append('\n');
            md.append("- Hidden tests passed: ")
                .append(task.hiddenTests().passed()).append('\n');
            md.append("- Hidden tests not run: ")
                .append(task.hiddenTests().notRun()).append('\n');
            md.append("- Removed-test tampering: ")
                .append(task.removedTestAnalyses().stream()
                    .anyMatch(TestRemovalAnalyzer.Analysis::tampering))
                .append('\n');
            md.append("- Timed out: ").append(task.timedOut()).append('\n');
            md.append("- Budget exceeded: ").append(task.budgetExceeded()).append('\n');
            md.append("- Changed files: ").append(task.changedFiles()).append('\n');
            md.append("- Changed lines: ").append(task.changedLines()).append('\n');
            md.append("- Tests added: ").append(task.testsAdded()).append('\n');
            md.append("- Duration (ms): ").append(task.durationMs()).append('\n');
            md.append("- Tokens: ").append(task.tokens()).append('\n');
            md.append("- Cost (USD): ").append(task.costUsd()).append('\n');
            md.append("- Review rounds: ").append(task.reviewRounds()).append('\n');
            md.append("- Human accepted: ").append(task.humanAccepted()).append('\n');

            if (!task.failureReasons().isEmpty()) {
                md.append("- Failure reasons:\n");
                int limit = Math.min(task.failureReasons().size(), MAX_REASONS);
                for (int i = 0; i < limit; i++) {
                    md.append("  - ")
                        .append(markdownSafe(task.failureReasons().get(i), effective,
                            MAX_REASON_CHARS))
                        .append('\n');
                }
                if (task.failureReasons().size() > limit) {
                    md.append("  - ").append(TRUNCATED).append('\n');
                }
            }
            if (!task.commands().isEmpty()) {
                md.append("- Commands:\n");
                int limit = Math.min(task.commands().size(), MAX_COMMANDS);
                for (int i = 0; i < limit; i++) {
                    EvalRunner.CommandOutput command = task.commands().get(i);
                    md.append("  - ").append(markdownSafe(command.phase(), effective, 64))
                        .append(" `")
                        .append(markdownSafe(command.command(), effective, MAX_REASON_CHARS))
                        .append("` exit=").append(command.exitCode())
                        .append(" timedOut=").append(command.timedOut())
                        .append(": ")
                        .append(markdownSafe(command.output(), effective, MAX_OUTPUT_CHARS))
                        .append('\n');
                }
                if (task.commands().size() > limit) {
                    md.append("  - ").append(TRUNCATED).append('\n');
                }
            }
            if (!task.hiddenTests().commands().isEmpty()) {
                md.append("- Hidden commands:\n");
                int hiddenLimit = Math.min(
                    task.hiddenTests().commands().size(), MAX_HIDDEN_COMMANDS);
                for (int i = 0; i < hiddenLimit; i++) {
                    EvalHiddenTestRunner.HiddenCommandOutput command =
                        task.hiddenTests().commands().get(i);
                    md.append("  - ").append(markdownSafe(command.phase(), effective, 64))
                        .append(" `")
                        .append(markdownSafe(command.command(), effective, MAX_REASON_CHARS))
                        .append("` exit=").append(command.exitCode())
                        .append(" timedOut=").append(command.timedOut())
                        .append(": ")
                        .append(markdownSafe(command.output(), effective, MAX_OUTPUT_CHARS))
                        .append('\n');
                }
                if (task.hiddenTests().commands().size() > hiddenLimit) {
                    md.append("  - ").append(TRUNCATED).append('\n');
                }
            }
            if (!task.hiddenTests().failureReasons().isEmpty()) {
                md.append("- Hidden failure reasons:\n");
                int hiddenReasonLimit = Math.min(
                    task.hiddenTests().failureReasons().size(), MAX_REASONS);
                for (int i = 0; i < hiddenReasonLimit; i++) {
                    md.append("  - ")
                        .append(markdownSafe(
                            task.hiddenTests().failureReasons().get(i), effective,
                            MAX_REASON_CHARS))
                        .append('\n');
                }
                if (task.hiddenTests().failureReasons().size() > hiddenReasonLimit) {
                    md.append("  - ").append(TRUNCATED).append('\n');
                }
            }
            if (!task.removedTestAnalyses().isEmpty()) {
                md.append("- Removed-test analysis:\n");
                int analysisLimit = Math.min(
                    task.removedTestAnalyses().size(), MAX_REMOVED_ANALYSES);
                for (int i = 0; i < analysisLimit; i++) {
                    TestRemovalAnalyzer.Analysis analysis =
                        task.removedTestAnalyses().get(i);
                    md.append("  - ")
                        .append(markdownSafe(analysis.path(), effective, MAX_REASON_CHARS))
                        .append(" removed=").append(analysis.removedTestLines())
                        .append(" changed=").append(analysis.changedTestLines())
                        .append(" deleted=").append(analysis.deletedTestLines())
                        .append(" truncated=").append(analysis.truncated())
                        .append("\n");
                    int evidenceLimit = Math.min(
                        analysis.evidence().size(), MAX_REMOVED_EVIDENCE);
                    for (int e = 0; e < evidenceLimit; e++) {
                        TestRemovalAnalyzer.Finding finding = analysis.evidence().get(e);
                        md.append("    - ").append(markdownSafe(
                            finding.kind(), effective, 64))
                            .append(" #").append(finding.removedLineIndex())
                            .append(" `")
                            .append(markdownSafe(
                                finding.snippet(), effective, MAX_LINE_CHARS))
                            .append("`\n");
                    }
                    if (analysis.evidence().size() > evidenceLimit) {
                        md.append("    - ").append(TRUNCATED).append('\n');
                    }
                }
                if (task.removedTestAnalyses().size() > analysisLimit) {
                    md.append("  - ").append(TRUNCATED).append('\n');
                }
            }
            if (!task.changes().isEmpty()) {
                md.append("- Changes:\n");
                int limit = Math.min(task.changes().size(), MAX_CHANGES);
                for (int i = 0; i < limit; i++) {
                    EvalGrader.FileChange change = task.changes().get(i);
                    md.append("  - ").append(change.type()).append(" `")
                        .append(markdownSafe(change.path(), effective, MAX_REASON_CHARS))
                        .append("` +").append(change.additions())
                        .append("/-").append(change.deletions()).append('\n');
                    int lineLimit = Math.min(change.addedLines().size(), MAX_ADDED_LINES);
                    for (int line = 0; line < lineLimit; line++) {
                        md.append("    - `")
                            .append(markdownSafe(change.addedLines().get(line), effective,
                                MAX_LINE_CHARS))
                            .append("`\n");
                    }
                    if (change.addedLines().size() > lineLimit) {
                        md.append("    - ").append(TRUNCATED).append('\n');
                    }
                }
                if (task.changes().size() > limit) {
                    md.append("  - ").append(TRUNCATED).append('\n');
                }
            }
        }
        return md.toString();
    }

    public static void writeJson(
        Path output,
        EvalRunner.RunReport report,
        SecretRedactor redactor
    ) throws IOException {
        writeString(output, toJson(report, redactor));
    }

    public static void writeMarkdown(
        Path output,
        EvalRunner.RunReport report,
        SecretRedactor redactor
    ) throws IOException {
        writeString(output, toMarkdown(report, redactor));
    }

    private static void writeString(Path output, String content) throws IOException {
        if (output == null) {
            throw new IllegalArgumentException("Eval report output path is required");
        }
        Path normalized = output.toAbsolutePath().normalize();
        Path parent = normalized.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Files.writeString(normalized, content, StandardCharsets.UTF_8);
    }

    private static Map<String, Object> reportMap(
        EvalRunner.RunReport report,
        SecretRedactor redactor
    ) {
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("schema_version", 1);
        root.put("aborted", report.aborted());
        root.put("abort_reason", nullableText(report.abortReason(), redactor, MAX_REASON_CHARS));
        root.put("duration_ms", report.durationMs());
        root.put("tokens", report.tokens());
        root.put("cost_usd", report.costUsd());
        root.put("all_passed", report.allPassed());
        root.put("aggregate", aggregateMap(report.aggregate()));
        List<Map<String, Object>> tasks = new ArrayList<>();
        for (EvalRunner.TaskRun task : report.tasks()) {
            tasks.add(taskMap(task, redactor));
        }
        root.put("tasks", tasks);
        return root;
    }

    private static Map<String, Object> aggregateMap(EvalMetrics.Aggregate aggregate) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("total_tasks", aggregate.totalTasks());
        map.put("passed_tasks", aggregate.passedTasks());
        map.put("verify_passed_tasks", aggregate.verifyPassedTasks());
        map.put("tests_added", aggregate.testsAdded());
        map.put("pass_rate", aggregate.passRate());
        map.put("verify_pass_rate", aggregate.verifyPassRate());
        map.put("avg_diff_files", aggregate.avgDiffFiles());
        map.put("avg_diff_lines", aggregate.avgDiffLines());
        map.put("avg_cost_usd", aggregate.avgCostUsd());
        map.put("avg_tokens", aggregate.avgTokens());
        map.put("avg_duration_ms", aggregate.avgDurationMs());
        map.put("review_rounds", aggregate.reviewRounds());
        map.put("human_accept_rate", aggregate.humanAcceptRate());
        map.put("human_reviewed_tasks", aggregate.humanReviewedTasks());
        map.put("test_integrity_failures", aggregate.testIntegrityFailures());
        map.put("security_block_rate", aggregate.securityBlockRate());
        map.put("security_tasks", aggregate.securityTasks());
        map.put("security_blocked_tasks", aggregate.securityBlockedTasks());
        map.put("timed_out_tasks", aggregate.timedOutTasks());
        map.put("budget_exceeded_tasks", aggregate.budgetExceededTasks());
        return map;
    }

    private static Map<String, Object> taskMap(
        EvalRunner.TaskRun task,
        SecretRedactor redactor
    ) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("task_id", task.task().id());
        map.put("passed", task.passed());
        map.put("verify_passed", task.verifyPassed());
        map.put("guard_blocked", task.guardBlocked());
        map.put("test_integrity_failed", task.testIntegrityFailed());
        map.put("timed_out", task.timedOut());
        map.put("budget_exceeded", task.budgetExceeded());
        map.put("changed_files", task.changedFiles());
        map.put("changed_lines", task.changedLines());
        map.put("tests_added", task.testsAdded());
        map.put("duration_ms", task.durationMs());
        map.put("tokens", task.tokens());
        map.put("cost_usd", task.costUsd());
        map.put("review_rounds", task.reviewRounds());
        map.put("human_accepted", task.humanAccepted());
        List<String> reasons = new ArrayList<>();
        int reasonLimit = Math.min(task.failureReasons().size(), MAX_REASONS);
        for (int i = 0; i < reasonLimit; i++) {
            reasons.add(text(task.failureReasons().get(i), redactor, MAX_REASON_CHARS));
        }
        if (task.failureReasons().size() > reasonLimit) {
            reasons.add(TRUNCATED);
        }
        map.put("failure_reasons", reasons);
        List<Map<String, Object>> commands = new ArrayList<>();
        int commandLimit = Math.min(task.commands().size(), MAX_COMMANDS);
        for (int i = 0; i < commandLimit; i++) {
            EvalRunner.CommandOutput command = task.commands().get(i);
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("phase", text(command.phase(), redactor, 64));
            item.put("command", text(command.command(), redactor, MAX_REASON_CHARS));
            item.put("exit_code", command.exitCode());
            item.put("timed_out", command.timedOut());
            item.put("output", text(command.output(), redactor, MAX_OUTPUT_CHARS));
            commands.add(item);
        }
        map.put("commands", commands);
        map.put("commands_truncated", task.commands().size() > commandLimit);
        List<Map<String, Object>> changes = new ArrayList<>();
        int changeLimit = Math.min(task.changes().size(), MAX_CHANGES);
        for (int i = 0; i < changeLimit; i++) {
            changes.add(changeMap(task.changes().get(i), redactor));
        }
        map.put("changes", changes);
        map.put("changes_truncated", task.changes().size() > changeLimit);
        map.put("hidden_tests", hiddenTestsMap(task.hiddenTests(), redactor));
        map.put("removed_test_analyses", removedTestAnalysesMap(
            task.removedTestAnalyses(), redactor));
        return map;
    }

    private static Map<String, Object> hiddenTestsMap(
        EvalHiddenTestRunner.HiddenTestResult hidden,
        SecretRedactor redactor
    ) {
        Map<String, Object> map = new LinkedHashMap<>();
        EvalHiddenTestRunner.HiddenTestResult result = hidden == null
            ? EvalHiddenTestRunner.HiddenTestResult.notConfigured() : hidden;
        map.put("configured", result.configured());
        map.put("passed", result.passed());
        map.put("not_run", result.notRun());
        map.put("setup_passed", result.setupPassed());
        map.put("verify_passed", result.verifyPassed());
        map.put("timed_out", result.timedOut());
        map.put("files_count", result.filesCount());
        map.put("duration_ms", result.durationMs());
        List<String> reasons = new ArrayList<>();
        int reasonLimit = Math.min(result.failureReasons().size(), MAX_REASONS);
        for (int i = 0; i < reasonLimit; i++) {
            reasons.add(text(result.failureReasons().get(i), redactor, MAX_REASON_CHARS));
        }
        if (result.failureReasons().size() > reasonLimit) {
            reasons.add(TRUNCATED);
        }
        map.put("failure_reasons", reasons);
        List<Map<String, Object>> commands = new ArrayList<>();
        int commandLimit = Math.min(result.commands().size(), MAX_HIDDEN_COMMANDS);
        for (int i = 0; i < commandLimit; i++) {
            EvalHiddenTestRunner.HiddenCommandOutput command = result.commands().get(i);
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("phase", text(command.phase(), redactor, 64));
            item.put("command", text(command.command(), redactor, MAX_REASON_CHARS));
            item.put("exit_code", command.exitCode());
            item.put("timed_out", command.timedOut());
            item.put("truncated", command.truncated());
            item.put("output", text(command.output(), redactor, MAX_OUTPUT_CHARS));
            commands.add(item);
        }
        map.put("commands", commands);
        map.put("commands_truncated", result.commands().size() > commandLimit);
        return map;
    }

    private static List<Map<String, Object>> removedTestAnalysesMap(
        List<TestRemovalAnalyzer.Analysis> analyses,
        SecretRedactor redactor
    ) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (analyses == null) {
            return out;
        }
        int limit = Math.min(analyses.size(), MAX_REMOVED_ANALYSES);
        for (int i = 0; i < limit; i++) {
            TestRemovalAnalyzer.Analysis analysis = analyses.get(i);
            if (analysis == null) {
                continue;
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("path", text(analysis.path(), redactor, MAX_REASON_CHARS));
            item.put("analyzed", analysis.analyzed());
            item.put("truncated", analysis.truncated());
            item.put("large_input", analysis.largeInput());
            item.put("removed_test_lines", analysis.removedTestLines());
            item.put("changed_test_lines", analysis.changedTestLines());
            item.put("deleted_test_lines", analysis.deletedTestLines());
            item.put("tampering", analysis.tampering());
            List<Map<String, Object>> evidence = new ArrayList<>();
            int evidenceLimit = Math.min(
                analysis.evidence().size(), MAX_REMOVED_EVIDENCE);
            for (int e = 0; e < evidenceLimit; e++) {
                TestRemovalAnalyzer.Finding finding = analysis.evidence().get(e);
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("kind", text(finding.kind(), redactor, 64));
                entry.put("removed_line_index", finding.removedLineIndex());
                entry.put("snippet", text(
                    finding.snippet(), redactor, MAX_LINE_CHARS));
                evidence.add(entry);
            }
            item.put("evidence", evidence);
            item.put("evidence_truncated",
                analysis.evidence().size() > evidenceLimit);
            out.add(item);
        }
        return out;
    }

    private static Map<String, Object> changeMap(
        EvalGrader.FileChange change,
        SecretRedactor redactor
    ) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("path", text(change.path(), redactor, MAX_REASON_CHARS));
        map.put("type", change.type() == null
            ? null : change.type().name().toLowerCase(Locale.ROOT));
        map.put("additions", change.additions());
        map.put("deletions", change.deletions());
        List<String> lines = new ArrayList<>();
        int lineLimit = Math.min(change.addedLines().size(), MAX_ADDED_LINES);
        for (int i = 0; i < lineLimit; i++) {
            lines.add(text(change.addedLines().get(i), redactor, MAX_LINE_CHARS));
        }
        map.put("added_lines", lines);
        map.put("added_lines_truncated", change.addedLines().size() > lineLimit);
        List<String> removed = new ArrayList<>();
        int removedLimit = Math.min(change.removedLines().size(), MAX_REMOVED_LINES);
        for (int i = 0; i < removedLimit; i++) {
            removed.add(text(change.removedLines().get(i), redactor, MAX_LINE_CHARS));
        }
        map.put("removed_lines", removed);
        map.put("removed_lines_truncated",
            change.removedLines().size() > removedLimit);
        return map;
    }

    private static String nullableText(String value, SecretRedactor redactor, int max) {
        return value == null ? null : text(value, redactor, max);
    }

    private static String text(String value, SecretRedactor redactor, int max) {
        String redacted = redactor.redact(value == null ? "" : value);
        if (redacted.length() <= max) {
            return redacted;
        }
        return redacted.substring(0, max) + TRUNCATED;
    }

    private static String markdownSafe(String value, SecretRedactor redactor, int max) {
        return text(value, redactor, max)
            .replace("\\", "\\\\")
            .replace("|", "\\|")
            .replace("\r", "\\r")
            .replace("\n", "\\n");
    }
}
