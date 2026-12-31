package com.vibecode.agent.harness;

import com.vibecode.agent.model.Ticket;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Runs one behavioral QA pass in a disposable workspace/sandbox (fg-159 FR3).
 *
 * <p>The supervisor runs profile setup, test-data hooks and configured exercise
 * commands in the sandbox, optionally compares against a base ref for bug
 * fixes, asks the read-only QA session for a structured report, and bounds and
 * redacts every stored value. It never commits, pushes or approves.</p>
 */
public final class QaTicketProcessor {

    private static final Pattern BUG_FIX = Pattern.compile(
        "(?i)\\b(?:bug|fix|fixes|fixed|regression|broken|crash|defect|fails?|failing)\\b");
    private static final int MAX_COMMAND_OUTCOMES = 16;
    private static final int MAX_OUTPUT_CHARS = 1_000;

    private final VerificationRunner verificationRunner;
    private final QaPromptBuilder promptBuilder;
    private final QaResultParser parser;
    private final HarnessFactory harnessFactory;
    private final SecretRedactor redactor;

    public QaTicketProcessor(
        VerificationRunner verificationRunner,
        QaPromptBuilder promptBuilder,
        QaResultParser parser,
        HarnessFactory harnessFactory,
        SecretRedactor redactor
    ) {
        this.verificationRunner = verificationRunner == null
            ? new VerificationRunner()
            : verificationRunner;
        this.promptBuilder = promptBuilder == null ? new QaPromptBuilder() : promptBuilder;
        this.parser = parser == null ? new QaResultParser() : parser;
        if (harnessFactory == null) {
            throw new IllegalArgumentException("QA harness factory is required");
        }
        this.harnessFactory = harnessFactory;
        this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
    }

    public Outcome process(Job job) {
        if (job == null || job.ticket() == null || job.qaJob() == null) {
            return Outcome.failed("qa_failed", "QA job is required");
        }
        if (job.profile() == null || !job.profile().qaEnabled()) {
            return Outcome.failed("qa_disabled", "Behavioral QA is not enabled for this profile");
        }
        if (job.workspace() == null || job.sandbox() == null || job.sandboxRunner() == null) {
            return Outcome.failed("sandbox_unavailable", "QA sandbox is unavailable");
        }
        int timeoutMinutes = Math.max(1, Math.min(60, job.profile().qa().timeoutMinutes()));
        long deadlineNanos = System.nanoTime() + Duration.ofMinutes(timeoutMinutes).toNanos();
        List<Map<String, Object>> outcomes = new ArrayList<>();
        Map<String, Object> baseReproduction = new LinkedHashMap<>();
        baseReproduction.put("attempted", false);
        baseReproduction.put("reproduced", null);
        baseReproduction.put("base_ref", null);
        baseReproduction.put("reason", null);

        List<Map<String, Object>> setup = runPhase(job, "setup",
            job.profile().setup(), outcomes, deadlineNanos);
        if (!allPassed(setup)) {
            QaResultParser.Report failed = errorReport(
                "QA setup failed: " + failedCommand(setup, "setup"),
                "setup_failed", outcomes, baseReproduction);
            return Outcome.completed(
                finishCleanup(job, outcomes, deadlineNanos, failed),
                outcomes, baseReproduction);
        }
        List<Map<String, Object>> testSetup = runPhase(job, "test_data_setup",
            job.profile().testData().setup(), outcomes, deadlineNanos);
        if (!allPassed(testSetup)) {
            QaResultParser.Report failed = errorReport(
                "QA test-data setup failed: " + failedCommand(testSetup, "test_data_setup"),
                "setup_failed", outcomes, baseReproduction);
            return Outcome.completed(
                finishCleanup(job, outcomes, deadlineNanos, failed),
                outcomes, baseReproduction);
        }
        List<Map<String, Object>> exercise = runPhase(
            job, "exercise", job.profile().qa().exercise(), outcomes, deadlineNanos);
        List<String> failedExercise = new ArrayList<>();
        for (Map<String, Object> result : exercise) {
            if (!Boolean.TRUE.equals(result.get("passed"))) {
                failedExercise.add(String.valueOf(result.getOrDefault("command", "exercise")));
            }
        }

        boolean bugFix = isBugFix(job.ticket());
        boolean baseUnconfirmed = false;
        String baseReason = null;
        if (bugFix) {
            String baseRef = job.qaJob().baseRef();
            if (baseRef == null || baseRef.isBlank()) {
                baseUnconfirmed = true;
                baseReason = "base ref is unavailable for bug-fix reproduction";
            } else if (job.baseReproducer() == null) {
                baseUnconfirmed = true;
                baseReason = "base ref reproducer is unavailable";
            } else {
                try {
                    Map<String, Object> reproduced = job.baseReproducer().reproduce(
                        job.ticket(), job.profile(), baseRef, remaining(deadlineNanos));
                    if (reproduced != null && !reproduced.isEmpty()) {
                        baseReproduction = new LinkedHashMap<>(reproduced);
                        baseReproduction.putIfAbsent("base_ref", baseRef);
                        Object flag = baseReproduction.get("reproduced");
                        if (!(flag instanceof Boolean)) {
                            baseUnconfirmed = true;
                            baseReason = "base reproduction did not return a confirmed result";
                        } else if (!((Boolean) flag)) {
                            baseUnconfirmed = true;
                            baseReason = "bug did not reproduce on the base ref";
                        }
                    } else {
                        baseUnconfirmed = true;
                        baseReason = "base reproduction returned no evidence";
                    }
                } catch (IOException | RuntimeException error) {
                    baseUnconfirmed = true;
                    baseReason = "base reproduction failed: " + safe(error);
                }
            }
            if (baseUnconfirmed) {
                baseReproduction.put("attempted", baseReproduction.getOrDefault("attempted", true));
                baseReproduction.put("reproduced", baseReproduction.getOrDefault("reproduced", null));
                baseReproduction.put("base_ref", baseReproduction.getOrDefault("base_ref", baseRef));
                baseReproduction.put("reason", baseReason);
            }
        }

        ReportResult reportResult;
        try {
            if (remaining(deadlineNanos).isZero()) {
                reportResult = new ReportResult(errorReport(
                    "QA timeout exhausted before the model pass",
                    "timeout", outcomes, baseReproduction), outcomes, baseReproduction);
            } else {
                String prompt;
                try {
                    prompt = promptBuilder.build(new QaPromptBuilder.Request(
                        job.ticket(),
                        job.qaJob(),
                        job.profile().qa().exercise(),
                        outcomes,
                        baseReproduction
                    ));
                } catch (RuntimeException error) {
                    reportResult = new ReportResult(errorReport(
                        "QA prompt could not be built: " + safe(error),
                        "prompt_failed", outcomes, baseReproduction), outcomes, baseReproduction);
                    return Outcome.completed(
                        finishCleanup(job, outcomes, deadlineNanos, reportResult.report()),
                        outcomes, baseReproduction);
                }
                String raw;
                try (Harness harness = harnessFactory.open(remaining(deadlineNanos))) {
                    raw = harness.run(job.workspace(),
                        "qa-" + job.ticket().getId() + "-" + shortId(job.qaJob().id()), prompt);
                } catch (IOException | RuntimeException error) {
                    reportResult = new ReportResult(errorReport(
                        "QA model session failed: " + safe(error),
                        "qa_session_failed", outcomes, baseReproduction),
                        outcomes, baseReproduction);
                    return Outcome.completed(
                        finishCleanup(job, outcomes, deadlineNanos, reportResult.report()),
                        outcomes, baseReproduction);
                }
                QaResultParser.Report parsed;
                try {
                    parsed = redact(parser.parse(raw));
                } catch (QaResultParser.InvalidQaResultException error) {
                    reportResult = new ReportResult(errorReport(
                        "Invalid QA report output: " + safe(error),
                        "invalid_qa_output", outcomes, baseReproduction),
                        outcomes, baseReproduction);
                    return Outcome.completed(
                        finishCleanup(job, outcomes, deadlineNanos, reportResult.report()),
                        outcomes, baseReproduction);
                }
                parsed = withSupervisorEvidence(parsed, baseReproduction);
                if (bugFix && baseUnconfirmed && "pass".equals(parsed.verdict())) {
                    List<String> extra = new ArrayList<>();
                    extra.add(baseReason == null
                        ? "base ref reproduction was not confirmed"
                        : baseReason);
                    parsed = parsed.withVerdict(
                        "partial",
                        "Partial: " + parsed.summary(),
                        extra
                    );
                }
                if (!failedExercise.isEmpty()) {
                    List<String> extra = new ArrayList<>();
                    for (String command : failedExercise) {
                        String safe = redactor.redact(command);
                        if (safe.length() > 200) safe = safe.substring(0, 200) + " [truncated]";
                        extra.add("configured exercise failed: " + safe);
                    }
                    // Exercise failures are advisory to the model verdict, but
                    // they may not be ignored into a reported PASS.
                    if ("pass".equals(parsed.verdict())) {
                        parsed = parsed.withVerdict(
                            "partial",
                            "Partial: " + parsed.summary(),
                            extra
                        );
                    } else {
                        parsed = parsed.withVerdict(
                            parsed.verdict(), parsed.summary(), extra);
                    }
                }
                reportResult = new ReportResult(parsed, outcomes, baseReproduction);
            }
        } finally {
            // Cleanup runs at the end of the successful/error paths above; the
            // explicit call here covers unexpected runtime exceptions.
        }
        return Outcome.completed(
            finishCleanup(job, outcomes, deadlineNanos, reportResult.report()),
            outcomes, baseReproduction);
    }

    private QaResultParser.Report finishCleanup(
        Job job,
        List<Map<String, Object>> outcomes,
        long deadlineNanos,
        QaResultParser.Report report
    ) {
        List<Map<String, Object>> cleanup = runPhase(job, "test_data_cleanup",
            job.profile().testData().cleanup(), outcomes, deadlineNanos);
        if (allPassed(cleanup)) {
            return report;
        }
        List<String> limitations = new ArrayList<>(report.limitations());
        limitations.add("test-data cleanup failed: " + failedCommand(cleanup, "test_data_cleanup"));
        return new QaResultParser.Report(
            report.verdict(), report.summary(), report.coveredBehavior(), report.evidence(),
            report.edgeCases(), limitations, report.baseReproduction());
    }

    private List<Map<String, Object>> runPhase(
        Job job,
        String phase,
        List<String> commands,
        List<Map<String, Object>> outcomes,
        long deadlineNanos
    ) {
        if (commands == null || commands.isEmpty()) return List.of();
        Duration remaining = remaining(deadlineNanos);
        List<VerificationResult> results = remaining.isZero()
            ? commands.stream()
                .map(command -> new VerificationResult(command, -1,
                    "QA timeout exhausted before " + phase, true))
                .toList()
            : verificationRunner.run(
                job.sandboxRunner(), job.sandbox(), commands, remaining);
        List<Map<String, Object>> phaseResults = new ArrayList<>();
        for (VerificationResult result : results) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("phase", phase);
            row.put("command", redactor.redact(result.command() == null ? "" : result.command()));
            row.put("exit_code", result.exitCode());
            row.put("passed", result.passed());
            row.put("timed_out", result.timedOut());
            String output = result.output() == null ? "" : redactor.redact(result.output());
            if (output.length() > MAX_OUTPUT_CHARS) {
                output = output.substring(0, MAX_OUTPUT_CHARS) + " [truncated]";
            }
            row.put("output", output);
            if (outcomes.size() < MAX_COMMAND_OUTCOMES) {
                outcomes.add(row);
            }
            phaseResults.add(row);
        }
        return phaseResults;
    }

    private QaResultParser.Report redact(QaResultParser.Report report) {
        List<String> covered = report.coveredBehavior().stream()
            .map(redactor::redact).toList();
        List<Map<String, Object>> evidence = new ArrayList<>();
        for (Map<String, Object> item : report.evidence()) {
            Map<String, Object> copy = new LinkedHashMap<>();
            for (Map.Entry<String, Object> entry : item.entrySet()) {
                copy.put(entry.getKey(), entry.getValue() instanceof String text
                    ? redactor.redact(text) : entry.getValue());
            }
            evidence.add(copy);
        }
        List<String> edgeCases = report.edgeCases().stream().map(redactor::redact).toList();
        List<String> limitations = report.limitations().stream().map(redactor::redact).toList();
        Map<String, Object> base = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : report.baseReproduction().entrySet()) {
            base.put(entry.getKey(), entry.getValue() instanceof String text
                ? redactor.redact(text) : entry.getValue());
        }
        return new QaResultParser.Report(
            report.verdict(), redactor.redact(report.summary()), covered, evidence,
            edgeCases, limitations, base);
    }

    private static QaResultParser.Report withSupervisorEvidence(
        QaResultParser.Report report,
        Map<String, Object> baseReproduction
    ) {
        Map<String, Object> base = new LinkedHashMap<>();
        for (String key : List.of("attempted", "reproduced", "base_ref", "reason")) {
            Object value = baseReproduction == null ? null : baseReproduction.get(key);
            if (value == null && "attempted".equals(key)) value = false;
            if (value == null && "base_ref".equals(key)) value = "";
            if (value == null && "reason".equals(key)) value = "";
            if (value != null && !(value instanceof Boolean)
                && !(value instanceof String)) {
                value = String.valueOf(value);
            }
            base.put(key, value);
        }
        return new QaResultParser.Report(
            report.verdict(), report.summary(), report.coveredBehavior(), report.evidence(),
            report.edgeCases(), report.limitations(), base);
    }

    private QaResultParser.Report errorReport(
        String summary,
        String errorCode,
        List<Map<String, Object>> outcomes,
        Map<String, Object> baseReproduction
    ) {
        Map<String, Object> base = new LinkedHashMap<>();
        base.put("attempted", Boolean.TRUE.equals(baseReproduction.get("attempted")));
        Object reproduced = baseReproduction.get("reproduced");
        base.put("reproduced", reproduced instanceof Boolean ? reproduced : null);
        base.put("base_ref", baseReproduction.get("base_ref") == null
            ? "" : redactor.redact(String.valueOf(baseReproduction.get("base_ref"))));
        String reason = baseReproduction.get("reason") == null
            ? errorCode
            : redactor.redact(String.valueOf(baseReproduction.get("reason")));
        base.put("reason", reason);
        return new QaResultParser.Report(
            "error",
            redactor.redact(summary),
            List.of(),
            List.of(),
            List.of(),
            List.of("QA could not complete: " + errorCode),
            base
        );
    }

    private static boolean allPassed(List<Map<String, Object>> results) {
        for (Map<String, Object> result : results) {
            if (!Boolean.TRUE.equals(result.get("passed"))) return false;
        }
        return true;
    }

    private static String failedCommand(List<Map<String, Object>> results, String fallback) {
        for (Map<String, Object> result : results) {
            if (!Boolean.TRUE.equals(result.get("passed"))) {
                return String.valueOf(result.getOrDefault("command", fallback));
            }
        }
        return fallback;
    }

    static boolean isBugFix(Ticket ticket) {
        if (ticket != null && ticket.getIsBugFix() != null) {
            // fg-170 D4: an explicit true/false wins; explicit false must not
            // match title/description keywords.
            return ticket.getIsBugFix();
        }
        String text = (ticket.getTitle() == null ? "" : ticket.getTitle()) + " "
            + (ticket.getDescription() == null ? "" : ticket.getDescription());
        return BUG_FIX.matcher(text).find();
    }

    private static Duration remaining(long deadlineNanos) {
        long left = deadlineNanos - System.nanoTime();
        return left <= 0 ? Duration.ZERO : Duration.ofNanos(left);
    }

    private static String shortId(String id) {
        if (id == null || id.isBlank()) return "job";
        String clean = id.replace("-", "");
        return clean.substring(0, Math.min(8, clean.length()));
    }

    private String safe(Throwable error) {
        if (error == null) return "unknown error";
        String message = error.getMessage();
        return redactor.redact(message == null || message.isBlank()
            ? error.getClass().getSimpleName() : message);
    }

    public interface Harness extends AutoCloseable {
        String run(Path workspace, String title, String prompt) throws IOException;

        @Override
        void close();
    }

    @FunctionalInterface
    public interface HarnessFactory {
        Harness open(Duration timeout) throws IOException;
    }

    @FunctionalInterface
    public interface BaseReproducer {
        Map<String, Object> reproduce(
            Ticket ticket, RepoProfile profile, String baseRef, Duration timeout)
            throws IOException;
    }

    public record Job(
        Ticket ticket,
        QaJob qaJob,
        RepoProfile profile,
        Path workspace,
        SandboxHandle sandbox,
        SandboxRunner sandboxRunner,
        BaseReproducer baseReproducer
    ) {
    }

    public record Outcome(
        Status status,
        QaResultParser.Report report,
        List<Map<String, Object>> commandOutcomes,
        Map<String, Object> baseReproduction,
        String errorCode,
        String errorSummary
    ) {
        public Outcome {
            commandOutcomes = commandOutcomes == null ? List.of() : List.copyOf(commandOutcomes);
            baseReproduction = baseReproduction == null
                ? Map.of()
                : java.util.Collections.unmodifiableMap(
                    new LinkedHashMap<>(baseReproduction));
        }

        public enum Status { COMPLETED, FAILED }

        public static Outcome completed(QaResultParser.Report report) {
            return new Outcome(Status.COMPLETED, report, List.of(), Map.of(), null, null);
        }

        public static Outcome completed(QaResultParser.Report report,
                                        List<Map<String, Object>> outcomes,
                                        Map<String, Object> baseReproduction) {
            return new Outcome(Status.COMPLETED, report, outcomes, baseReproduction, null, null);
        }

        public static Outcome failed(String errorCode, String errorSummary) {
            return new Outcome(Status.FAILED, null, List.of(), Map.of(),
                errorCode, errorSummary);
        }

        public Map<String, Object> evidence() {
            Map<String, Object> evidence = new LinkedHashMap<>();
            if (report != null) evidence.put("report", report.toMap());
            evidence.put("command_outcomes", commandOutcomes);
            evidence.put("base_reproduction", baseReproduction);
            return evidence;
        }
    }

    private record ReportResult(
        QaResultParser.Report report,
        List<Map<String, Object>> outcomes,
        Map<String, Object> baseReproduction
    ) {
    }
}
