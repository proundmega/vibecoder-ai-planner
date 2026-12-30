package com.vibecode.agent.harness;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.GitHubService;
import com.vibecode.agent.service.GitHubTokenSource;
import com.vibecode.agent.service.WorkspaceManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

/**
 * fg-159: claims and runs behavioral QA verification jobs on reviewer runtimes.
 *
 * <p>Each job gets a disposable workspace pinned to the PR head SHA and a
 * disposable sandbox built from the active repo profile. The QA model session
 * is read-only (no edits, commits, pushes or approvals). The supervisor
 * publishes the bounded QA report on the PR and records the verdict.</p>
 */
public final class QaWorker {

    private static final Logger log = LoggerFactory.getLogger(QaWorker.class);
    private static final Duration CLONE_TIMEOUT = Duration.ofMinutes(5);
    private static final int LEASE_SECONDS = 900;
    private static final int HEARTBEAT_SECONDS = 30;
    private static final int MAX_BASE_OUTPUT_CHARS = 500;
    private static final int MAX_BASE_COMMANDS = 12;
    // Mirrors backend QaVerificationService.MAX_EVIDENCE_BYTES (64 KiB) so the
    // agent never sends a payload the complete route rejects after the run.
    static final int MAX_EVIDENCE_BYTES = 64 * 1024;
    private static final ObjectMapper EVIDENCE_MAPPER = new ObjectMapper();

    private final AgentConfig config;
    private final ApiService apiService;
    private final ProviderSettings provider;
    private final GitHubService gitHubService;
    private final GitHubTokenSource tokenSource;
    private final String githubToken;
    private final HarnessConfig harnessConfig;
    private final SandboxConfig sandboxConfig;
    private final SandboxRunner sandboxRunner;
    private final Function<String, WorkspaceManager> workspaceFactory;
    private final RepoProfileSource repoProfileSource;
    private final QaReportPublisher publisher;
    private final SecretRedactor redactor;
    private final VerificationRunner verificationRunner;
    private Path harnessHome;
    private boolean warnedNoSandbox;

    public QaWorker(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings provider,
        GitHubService gitHubService,
        GitHubTokenSource tokenSource,
        String githubToken,
        HarnessConfig harnessConfig,
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner
    ) {
        this(
            config,
            apiService,
            provider,
            gitHubService,
            tokenSource,
            githubToken,
            harnessConfig,
            sandboxConfig,
            sandboxRunner,
            repoName -> {
                WorkspaceManager manager = new WorkspaceManager(
                    config.getRepoCloneDir(), repoName, config.isDryRun(),
                    githubToken, tokenSource, null,
                    HarnessTicketProcessor.tokenOrigin(config));
                manager.setLocalRepoRoot(config.getLocalRepoRoot());
                manager.setSshCredentials(
                    config.getGitSshKeyPem(),
                    config.getGitSshKeyFile(),
                    config.getGitSshKnownHosts());
                return manager;
            },
            new RepoProfileFetcher(apiService, config),
            null,
            new VerificationRunner()
        );
    }

    QaWorker(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings provider,
        GitHubService gitHubService,
        GitHubTokenSource tokenSource,
        String githubToken,
        HarnessConfig harnessConfig,
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        Function<String, WorkspaceManager> workspaceFactory,
        RepoProfileSource repoProfileSource,
        QaReportPublisher publisher,
        VerificationRunner verificationRunner
    ) {
        this.config = config;
        this.apiService = apiService;
        this.provider = provider;
        this.gitHubService = gitHubService;
        this.tokenSource = tokenSource;
        this.githubToken = githubToken;
        this.harnessConfig = harnessConfig == null
            ? HarnessConfig.fromEnvironment()
            : harnessConfig;
        this.sandboxConfig = sandboxConfig == null
            ? SandboxConfig.defaults()
            : sandboxConfig;
        this.sandboxRunner = sandboxRunner;
        this.workspaceFactory = workspaceFactory;
        this.repoProfileSource = repoProfileSource == null
            ? new RepoProfileFetcher(apiService, config)
            : repoProfileSource;
        this.redactor = new SecretRedactor(knownSecrets(provider, githubToken, config));
        this.publisher = publisher != null
            ? publisher
            : (gitHubService != null
                ? new QaReportPublisher.GitHubPublisher(gitHubService, redactor)
                : new QaReportPublisher.BackendPublisher(apiService, redactor));
        this.verificationRunner = verificationRunner == null
            ? new VerificationRunner()
            : verificationRunner;
    }

    /** Claim and run at most one QA job per reviewer poll cycle. */
    public void pollOnce() {
        if (!config.isQaVerificationEnabled() || config.isDryRun()) return;
        String projectId = config.getProjectId();
        if (projectId == null || projectId.isBlank()) return;
        long project;
        try {
            project = Long.parseLong(projectId);
        } catch (NumberFormatException error) {
            return;
        }
        if (!sandboxConfig.isDocker() || sandboxRunner == null) {
            if (!warnedNoSandbox) {
                warnedNoSandbox = true;
                log.warn("Behavioral QA requires SANDBOX_MODE=docker and a sandbox runner; "
                    + "host mode is not a security boundary");
            }
            return;
        }
        QaJob job;
        try {
            job = apiService.claimQaVerification(project, LEASE_SECONDS);
        } catch (IOException error) {
            log.warn("Could not claim a behavioral QA job: {}", safe(error));
            return;
        }
        if (job == null) return;
        runJob(project, job);
    }

    private void runJob(long projectId, QaJob job) {
        ScheduledExecutorService heartbeat = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "qa-heartbeat");
            thread.setDaemon(true);
            return thread;
        });
        heartbeat.scheduleAtFixedRate(() -> {
            try {
                apiService.heartbeatQaVerification(job.id(), LEASE_SECONDS);
            } catch (IOException | RuntimeException error) {
                log.warn("QA heartbeat failed for job {}: {}", job.id(), safe(error));
            }
        }, HEARTBEAT_SECONDS, HEARTBEAT_SECONDS, TimeUnit.SECONDS);

        WorkspaceManager workspace = null;
        SandboxHandle sandbox = null;
        SandboxBashBridge bridge = null;
        try {
            if (job.ticketId() == null) {
                fail(job, "invalid_job", "QA job has no ticket id");
                return;
            }
            if (isBlank(job.headSha()) || isBlank(job.headRef())) {
                fail(job, "head_ref_missing", "QA job has no head ref or head SHA");
                return;
            }
            Ticket ticket = apiService.getTicket(job.ticketId());
            if (ticket == null) {
                fail(job, "ticket_not_found", "QA ticket not found");
                return;
            }
            RepoProfileSnapshot snapshot;
            try {
                snapshot = repoProfileSource.fetch();
            } catch (IOException error) {
                fail(job, "profile_unavailable", "Could not fetch repo profile: " + safe(error));
                return;
            } catch (IllegalArgumentException error) {
                fail(job, "invalid_profile", "Invalid repo profile: " + safe(error));
                return;
            }
            if (snapshot == null || snapshot.profile() == null) {
                fail(job, "profile_missing", "No active repo profile is configured");
                return;
            }
            RepoProfile profile = snapshot.profile();
            if (!profile.qaEnabled()) {
                fail(job, "qa_disabled", "Behavioral QA is disabled for the active profile");
                return;
            }
            String repoUrl = config.getRepoUrl();
            if (isBlank(repoUrl)) {
                fail(job, "repo_missing", "No repository URL is configured for this agent");
                return;
            }
            if (!profileRepoMatchesConfigured(profile, repoUrl)) {
                fail(job, "profile_repo_mismatch",
                    "The active repo profile points at a different repository");
                return;
            }
            int timeoutMinutes = Math.max(1, Math.min(60, profile.qa().timeoutMinutes()));
            Duration timeout = Duration.ofMinutes(timeoutMinutes);

            workspace = workspaceFactory.apply(repoName(repoUrl));
            workspace.setWorkspaceKey("qa-" + shortId(job.id()));
            workspace.cloneExistingBranch(
                repoUrl, job.headRef(), job.headSha(), CLONE_TIMEOUT);

            SandboxConfig effective = sandboxConfig.withRepoProfile(
                profile, config.getProjectId(), snapshot.version(),
                workspace.getRepoDir(), workspace.getCacheDir());
            if (profile.egress() != null && profile.egress().mtls() != null) {
                EgressMtlsMaterial material = apiService.getRepoProfileMtls(
                    config.getProjectId(), snapshot.id(), snapshot.version(),
                    profile.egress().mtls().credentialId());
                if (material == null) {
                    fail(job, "mtls_missing",
                        "The active profile requires client-certificate mTLS");
                    return;
                }
                if (!new java.util.HashSet<>(material.hosts())
                    .equals(new java.util.HashSet<>(profile.egress().mtls().hosts()))) {
                    fail(job, "mtls_mismatch",
                        "The active profile mTLS hosts do not match the credential scope");
                    return;
                }
                effective = effective.withEgressMtls(material);
            }
            sandbox = sandboxRunner.create(effective.specFor(workspace.getRepoDir()));
            if (sandbox == null) {
                fail(job, "sandbox_unavailable", "QA sandbox is unavailable");
                return;
            }
            bridge = new SandboxBashBridge(
                sandboxRunner, sandbox, workspace.getRepoDir(), timeout);
            bridge.start();

            final SandboxConfig baseSandboxConfig = effective;
            final String repoUrlForBase = repoUrl;
            final int profileVersion = snapshot.version();
            final Path headWorkspace = workspace.getRepoDir();
            QaTicketProcessor.BaseReproducer baseReproducer = (qaTicket, qaProfile, baseRef, budget) ->
                reproduceBase(
                    qaTicket, qaProfile, baseRef, budget, repoUrlForBase,
                    baseSandboxConfig, profileVersion, job);

            Path home = harnessHome();
            SandboxBashBridge activeBridge = bridge;
            HarnessBudgetPolicy budgetPolicy = HarnessBudgetPolicy.defaults(
                timeout, provider);
            HarnessBudgetTracker budgetTracker = new HarnessBudgetTracker(
                budgetPolicy.limits(),
                budgetPolicy.priceFor(provider == null ? null : provider.model()),
                java.time.Instant.now(),
                warning -> { },
                reason -> { });
            QaTicketProcessor processor = new QaTicketProcessor(
                new VerificationRunner(harnessConfig),
                new QaPromptBuilder(redactor),
                new QaResultParser(),
                sessionTimeout -> {
                    HarnessConfig qaConfig = harnessConfig
                        .withMaxDuration(sessionTimeout)
                        .withQuestionLoop(HarnessConfig.QuestionLoopConfig.disabled());
                    ReviewHarnessClient client = ReviewHarnessClient.openQa(
                        qaConfig, provider, home, activeBridge, sessionTimeout);
                    return new QaTicketProcessor.Harness() {
                        @Override
                        public String run(Path path, String title, String prompt) throws IOException {
                            String text = client.review(
                                path, title, prompt, budgetTracker::accept);
                            if (budgetTracker.breached()) {
                                throw new IOException(
                                    "QA model budget exceeded: "
                                        + budgetTracker.breachReason());
                            }
                            return text;
                        }

                        @Override
                        public void close() {
                            client.close();
                        }
                    };
                },
                redactor
            );
            QaTicketProcessor.Outcome outcome = processor.process(
                new QaTicketProcessor.Job(
                    ticket, job, profile, headWorkspace, sandbox, sandboxRunner,
                    baseReproducer));

            if (budgetTracker.breached()) {
                fail(job, "qa_budget_exceeded",
                    "QA model budget exceeded: " + budgetTracker.breachReason());
                return;
            }
            if (outcome.status() == QaTicketProcessor.Outcome.Status.FAILED) {
                fail(job, outcome.errorCode(), outcome.errorSummary());
                return;
            }
            QaResultParser.Report report = outcome.report();
            Map<String, Object> evidence = new LinkedHashMap<>(outcome.evidence());
            HarnessBudgetTracker.UsageSnapshot usageSnapshot = budgetTracker.snapshot();
            Map<String, Object> usage = new LinkedHashMap<>();
            usage.put("input_tokens", usageSnapshot.inputTokens());
            usage.put("output_tokens", usageSnapshot.outputTokens());
            usage.put("cached_tokens", usageSnapshot.cachedTokens());
            usage.put("cost_usd", usageSnapshot.costUsd());
            usage.put("duration_ms", usageSnapshot.durationMs());
            evidence.put("model_usage", usage);
            evidence = boundEvidence(evidence);
            if (shouldPublishReport(config, job)) {
                try {
                    QaReportPublisher.PublishResult published =
                        publisher.publish(job, report, evidence);
                    evidence.put("pr_report_review_id", published.reviewId());
                    evidence = boundEvidence(evidence);
                } catch (IOException | RuntimeException error) {
                    fail(job, "publish_failed", "Could not publish QA report: " + safe(error));
                    return;
                }
            } else {
                Map<String, Object> skipped = new LinkedHashMap<>();
                skipped.put("reason", "branch-only provider has no PR to publish on");
                evidence.put("pr_report_skipped", skipped);
                evidence = boundEvidence(evidence);
            }
            apiService.completeQaVerification(
                job.id(), report.verdict(), report.summary(), evidence);
            log.info("Completed QA job {} for ticket {} with verdict {}",
                job.id(), job.ticketId(), report.verdict());
        } catch (IOException | RuntimeException error) {
            log.warn("QA job {} failed: {}", job.id(), safe(error));
            fail(job, "qa_failed", "QA run failed: " + safe(error));
        } finally {
            heartbeat.shutdownNow();
            if (bridge != null) {
                try {
                    bridge.close();
                } catch (RuntimeException error) {
                    log.warn("Could not close QA sandbox bridge: {}", safe(error));
                }
            }
            if (sandbox != null) {
                try {
                    sandboxRunner.destroy(sandbox);
                } catch (IOException | RuntimeException error) {
                    log.warn("Could not destroy QA sandbox: {}", safe(error));
                }
            }
            if (workspace != null) {
                try {
                    workspace.cleanup();
                } catch (RuntimeException error) {
                    log.warn("Could not clean up QA workspace: {}", safe(error));
                }
            }
        }
    }

    private Map<String, Object> reproduceBase(
        Ticket ticket,
        RepoProfile profile,
        String baseRef,
        Duration timeout,
        String repoUrl,
        SandboxConfig baseConfig,
        int profileVersion,
        QaJob job
    ) throws IOException {
        long deadline = System.nanoTime() + timeout.toNanos();
        WorkspaceManager baseWorkspace = null;
        SandboxHandle baseSandbox = null;
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("attempted", true);
        result.put("reproduced", null);
        result.put("base_ref", baseRef);
        result.put("reason", null);
        try {
            baseWorkspace = workspaceFactory.apply(repoName(repoUrl));
            baseWorkspace.setWorkspaceKey("qa-base-" + shortId(job.id()));
            baseWorkspace.cloneRepo(
                repoUrl, "vibecode/qa-base-" + shortId(job.id()), baseRef,
                remaining(deadline));
            SandboxConfig effective = baseConfig.withRepoProfile(
                profile, config.getProjectId(), profileVersion,
                baseWorkspace.getRepoDir(), baseWorkspace.getCacheDir());
            baseSandbox = sandboxRunner.create(effective.specFor(baseWorkspace.getRepoDir()));
            if (baseSandbox == null) {
                result.put("reason", "base sandbox is unavailable");
                return result;
            }
            List<Map<String, Object>> commands = new ArrayList<>();
            List<VerificationResult> setup = verificationRunner.run(
                sandboxRunner, baseSandbox, profile.setup(), remaining(deadline));
            commands.addAll(rows("setup", setup));
            if (!allPassed(setup)) {
                result.put("reproduced", null);
                result.put("reason", "base setup failed");
                result.put("commands", commands);
                return result;
            }
            List<VerificationResult> exercise = verificationRunner.run(
                sandboxRunner, baseSandbox, profile.qa().exercise(), remaining(deadline));
            commands.addAll(rows("exercise", exercise));
            boolean anyFailed = exercise.stream().anyMatch(item -> !item.passed());
            result.put("reproduced", anyFailed);
            result.put("reason", anyFailed
                ? "configured exercise failed on the base ref"
                : "configured exercise passed on the base ref");
            result.put("commands", commands);
            return result;
        } finally {
            if (baseSandbox != null) {
                try {
                    sandboxRunner.destroy(baseSandbox);
                } catch (IOException | RuntimeException error) {
                    log.warn("Could not destroy QA base sandbox: {}", safe(error));
                }
            }
            if (baseWorkspace != null) {
                try {
                    baseWorkspace.cleanup();
                } catch (RuntimeException error) {
                    log.warn("Could not clean up QA base workspace: {}", safe(error));
                }
            }
        }
    }

    private List<Map<String, Object>> rows(String phase, List<VerificationResult> results) {
        List<Map<String, Object>> rows = new ArrayList<>();
        if (results == null) return rows;
        for (VerificationResult item : results) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("phase", phase);
            row.put("command", redactor.redact(item.command()));
            row.put("exit_code", item.exitCode());
            row.put("passed", item.passed());
            String output = redactor.redact(item.output() == null ? "" : item.output());
            if (output.length() > MAX_BASE_OUTPUT_CHARS) {
                output = output.substring(0, MAX_BASE_OUTPUT_CHARS) + " [truncated]";
            }
            row.put("output", output);
            if (rows.size() < MAX_BASE_COMMANDS) {
                rows.add(row);
            }
        }
        return rows;
    }

    private static boolean allPassed(List<VerificationResult> results) {
        for (VerificationResult result : results) {
            if (result == null || !result.passed()) return false;
        }
        return true;
    }

    /**
     * Branch-only local repositories have no PR/MR to comment on; the QA
     * result is still stored by the backend and reported in the UI, with an
     * explicit skipped-publication evidence marker instead of a failed job.
     */
    static boolean shouldPublishReport(AgentConfig config, QaJob job) {
        if (job == null || job.prUrl() == null || job.prUrl().isBlank()) {
            return false;
        }
        if (config == null || config.getRepoProvider() == null) return true;
        return !"local".equalsIgnoreCase(config.getRepoProvider().trim());
    }

    /**
     * Keep the completed QA evidence within the backend's 64 KiB cap even for
     * long command output or oversized model reports. Preserve the report and
     * usage first, then trim command/base details and finally drop optional
     * large sections with an explicit truncation marker.
     */
    static Map<String, Object> boundEvidence(Map<String, Object> input) {
        if (input == null) return new LinkedHashMap<>();
        Map<String, Object> evidence = new LinkedHashMap<>(input);
        try {
            if (EVIDENCE_MAPPER.writeValueAsBytes(evidence).length <= MAX_EVIDENCE_BYTES) {
                return evidence;
            }
            evidence.put("evidence_truncated", true);
            Object outcomes = evidence.get("command_outcomes");
            if (outcomes instanceof List<?> rows) {
                List<Object> trimmed = new ArrayList<>();
                for (Object item : rows) {
                    if (trimmed.size() >= 8) break;
                    if (item instanceof Map<?, ?> row) {
                        Map<String, Object> copy = new LinkedHashMap<>();
                        for (Map.Entry<?, ?> entry : row.entrySet()) {
                            Object value = entry.getValue();
                            if (value instanceof String text && text.length() > 200) {
                                value = text.substring(0, 200) + " [truncated]";
                            }
                            copy.put(String.valueOf(entry.getKey()), value);
                        }
                        trimmed.add(copy);
                    } else {
                        trimmed.add(item);
                    }
                }
                evidence.put("command_outcomes", trimmed);
            }
            if (EVIDENCE_MAPPER.writeValueAsBytes(evidence).length > MAX_EVIDENCE_BYTES) {
                Object base = evidence.get("base_reproduction");
                if (base instanceof Map<?, ?> baseMap) {
                    Map<String, Object> copy = new LinkedHashMap<>();
                    for (String key : List.of(
                        "attempted", "reproduced", "base_ref", "reason")) {
                        if (baseMap.containsKey(key)) copy.put(key, baseMap.get(key));
                    }
                    evidence.put("base_reproduction", copy);
                }
            }
            if (EVIDENCE_MAPPER.writeValueAsBytes(evidence).length > MAX_EVIDENCE_BYTES) {
                Map<String, Object> fallback = new LinkedHashMap<>();
                for (String key : List.of(
                    "report", "model_usage", "evidence_truncated",
                    "pr_report_review_id", "pr_report_skipped")) {
                    if (evidence.containsKey(key)) fallback.put(key, evidence.get(key));
                }
                evidence = fallback;
            }
            return evidence;
        } catch (JsonProcessingException error) {
            Map<String, Object> fallback = new LinkedHashMap<>();
            fallback.put("evidence_truncated", true);
            fallback.put("truncation_error", true);
            return fallback;
        }
    }

    private void fail(QaJob job, String errorCode, String summary) {
        try {
            apiService.failQaVerification(job.id(), errorCode, redactor.redact(
                summary == null ? "QA failed" : summary));
        } catch (IOException | RuntimeException error) {
            log.warn("Could not report failed QA job {}: {}", job.id(), safe(error));
        }
    }

    private Path harnessHome() throws IOException {
        if (harnessHome == null) {
            harnessHome = Files.createTempDirectory("opencode-qa-");
            harnessHome.toFile().deleteOnExit();
        }
        return harnessHome;
    }

    private Duration remaining(long deadlineNanos) {
        long left = deadlineNanos - System.nanoTime();
        return left <= 0 ? Duration.ZERO : Duration.ofNanos(left);
    }

    private String safe(Throwable error) {
        if (error == null) return "unknown error";
        String message = error.getMessage();
        return redactor.redact(message == null || message.isBlank()
            ? error.getClass().getSimpleName() : message);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private static String shortId(String id) {
        if (id == null || id.isBlank()) return "job";
        String clean = id.replace("-", "");
        return clean.substring(0, Math.min(8, clean.length()));
    }

    private static List<String> knownSecrets(
        ProviderSettings provider, String githubToken, AgentConfig config) {
        List<String> secrets = new ArrayList<>();
        if (provider != null) {
            secrets.add(provider.apiKey());
        }
        secrets.add(githubToken);
        if (config != null) {
            secrets.add(config.getEnrollmentToken());
            secrets.add(config.getAiApiKey());
        }
        return secrets;
    }

    private static boolean profileRepoMatchesConfigured(
        RepoProfile profile, String configuredUrl) {
        if (profile == null || profile.repoUrl() == null || profile.repoUrl().isBlank()) {
            return true;
        }
        if (configuredUrl == null || configuredUrl.isBlank()) return true;
        return normalizeRepoUrl(profile.repoUrl()).equals(normalizeRepoUrl(configuredUrl));
    }

    private static String normalizeRepoUrl(String value) {
        String normalized = String.valueOf(value).trim().toLowerCase(java.util.Locale.ROOT);
        normalized = normalized.replaceFirst("^git@([^:]+):", "https://$1/");
        normalized = normalized.replaceFirst("^ssh://git@([^/:]+)(?::\\d+)?/", "https://$1/");
        return normalized.replaceAll("\\.git$", "").replaceAll("/+$", "");
    }

    private static String repoName(String repoUrl) {
        String trimmed = repoUrl == null ? "" : repoUrl.replaceAll("/+$", "");
        int slash = trimmed.lastIndexOf('/');
        String last = slash >= 0 ? trimmed.substring(slash + 1) : trimmed;
        if (last.endsWith(".git")) last = last.substring(0, last.length() - 4);
        return last.isBlank() ? "repo" : last;
    }
}
