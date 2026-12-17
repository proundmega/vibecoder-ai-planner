package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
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
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.function.LongSupplier;
import java.util.stream.Stream;

/**
 * Runs the fg-52 independent spec-review and estimator passes.
 *
 * <p>One cycle lists project tickets in the planning phase and, for a project
 * whose autonomy policy is {@code shadow}, runs a read-only review pass over
 * the ticket's planning documents and, after an approval, a separate
 * estimation pass. The reviewer and estimator never implement the ticket and
 * never decide mergeability: the backend owns the revision binding, the
 * bounded rounds and the deterministic gates.</p>
 *
 * <p>Only one model pass runs per poll so a planning backlog cannot starve the
 * runtime or produce an unbounded cost spike; completed work is skipped on the
 * next poll using the backend state.</p>
 */
public final class SpecReviewWorker {

    private static final Logger log = LoggerFactory.getLogger(SpecReviewWorker.class);
    static final int MAX_PASSES_PER_CYCLE = 1;
    static final int MAX_REDACTION_DEPTH = 64;
    static final String BACKOFF_EVENT = "spec_pass.backoff";
    static final long BASE_BACKOFF_MS = 60_000L;
    static final long MAX_BACKOFF_MS = 60 * 60_000L;
    private static final int MAX_FAILURE_COUNT = 30;
    private static final Duration REPO_CLONE_TIMEOUT = Duration.ofMinutes(5);
    private static final String SPEC_WORKSPACE_BRANCH = "vibecode/spec-review";

    private final ApiService apiService;
    private final Function<Long, List<String>> planningDocs;
    private final PassRunner runner;
    private final AutonomySpecReviewPromptBuilder promptBuilder;
    private final AutonomyResultParser parser;
    private final SecretRedactor redactor;
    private final String agentId;
    private final String model;
    private final LongSupplier clockMillis;
    private final Map<Long, TicketBackoff> backoffs = new ConcurrentHashMap<>();

    /** Production wiring; the runner owns the OpenCode lifecycle. */
    public SpecReviewWorker(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings provider,
        HarnessConfig harnessConfig,
        GitHubTokenSource tokenSource,
        String githubToken
    ) {
        this(
            apiService,
            new PlanningDocFetcher(apiService, config)::fetch,
            openCodeRunner(harnessConfig, provider, config, apiService, tokenSource, githubToken),
            new SecretRedactor(knownSecrets(config, provider, githubToken)),
            config.getRuntimeId(),
            provider == null ? null : provider.model(),
            System::currentTimeMillis
        );
    }

    /** Backwards-compatible production overload with a static token. */
    public SpecReviewWorker(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings provider,
        HarnessConfig harnessConfig,
        String githubToken
    ) {
        this(config, apiService, provider, harnessConfig, null, githubToken);
    }

    /** Test seam: every collaborator is injected; no model or network is used. */
    SpecReviewWorker(
        ApiService apiService,
        Function<Long, List<String>> planningDocs,
        PassRunner runner,
        SecretRedactor redactor,
        String agentId,
        String model
    ) {
        this(apiService, planningDocs, runner, redactor, agentId, model,
            System::currentTimeMillis);
    }

    /**
     * Test seam with an injected clock for the per-ticket failure backoff
     * (fg-139 FR7). Production always uses the system clock.
     */
    SpecReviewWorker(
        ApiService apiService,
        Function<Long, List<String>> planningDocs,
        PassRunner runner,
        SecretRedactor redactor,
        String agentId,
        String model,
        LongSupplier clockMillis
    ) {
        if (apiService == null) {
            throw new IllegalArgumentException("ApiService is required");
        }
        if (runner == null) {
            throw new IllegalArgumentException("spec review runner is required");
        }
        this.apiService = apiService;
        this.planningDocs = planningDocs == null ? ticketId -> List.of() : planningDocs;
        this.runner = runner;
        this.promptBuilder = new AutonomySpecReviewPromptBuilder();
        this.parser = new AutonomyResultParser();
        this.redactor = redactor == null ? SecretRedactor.patternsOnly() : redactor;
        this.agentId = agentId;
        this.model = model;
        this.clockMillis = clockMillis == null ? System::currentTimeMillis : clockMillis;
    }

    /**
     * One spec-review cycle. A failure on one ticket never stops the next and
     * never escapes into the runtime poll loop.
     */
    public void pollOnce() {
        List<Ticket> tickets;
        try {
            tickets = apiService.listPhasePlanningTickets();
        } catch (IOException | RuntimeException error) {
            log.warn("Could not list planning tickets: {}", safe(error));
            return;
        }
        log.info("Found {} ticket(s) in the planning phase", tickets.size());
        int attempts = 0;
        for (Ticket ticket : tickets) {
            if (attempts >= MAX_PASSES_PER_CYCLE) {
                break;
            }
            Long ticketId = ticket == null ? null : ticket.getId();
            if (ticketId != null && isBackedOff(ticketId)) {
                // A backed-off ticket does not consume the single-call budget,
                // so later planning tickets still get this poll.
                log.debug("Ticket {} is in spec-pass backoff; skipping this poll",
                    ticketId);
                continue;
            }
            try {
                if (processTicket(ticket)) {
                    attempts++;
                }
                // A benign skip (not shadow, no docs yet, waiting for a new
                // revision) clears stale failure state. Backed-off tickets were
                // handled above and never reach this branch.
                clearBackoff(ticketId);
            } catch (PassFailedException error) {
                // The model ran (or its result was being persisted) before the
                // failure. Count the attempt so repeated malformed output
                // cannot bypass the per-cycle cost guard.
                attempts++;
                recordFailure(ticketId, error);
                log.warn("Spec pass failed for ticket {}: {}",
                    ticketId, safe(error));
            } catch (IOException | RuntimeException error) {
                recordFailure(ticketId, error);
                log.warn("Spec review skipped for ticket {}: {}",
                    ticketId, safe(error));
            }
        }
    }

    /** fg-139 FR7: a failed ticket is skipped until its bounded backoff expires. */
    boolean isBackedOff(long ticketId) {
        TicketBackoff state = backoffs.get(ticketId);
        return state != null && clockMillis.getAsLong() < state.retryAtMs();
    }

    private void recordFailure(Long ticketId, Throwable error) {
        if (ticketId == null) {
            return;
        }
        long now = clockMillis.getAsLong();
        TicketBackoff previous = backoffs.get(ticketId);
        int failures = Math.min(MAX_FAILURE_COUNT,
            (previous == null ? 0 : previous.failures()) + 1);
        long delayMs = backoffDelayMs(failures);
        long retryAtMs = now + delayMs;
        backoffs.put(ticketId, new TicketBackoff(failures, retryAtMs));
        log.warn("{} ticket={} failures={} retryInMs={} error={}",
            BACKOFF_EVENT, ticketId, failures, delayMs, safe(error));
    }

    private void clearBackoff(Long ticketId) {
        if (ticketId != null) {
            backoffs.remove(ticketId);
        }
    }

    /** Bounded exponential backoff: 60s, 2m, 4m … capped at one hour. */
    static long backoffDelayMs(int failures) {
        if (failures <= 1) {
            return BASE_BACKOFF_MS;
        }
        int shift = Math.min(failures - 1, 6);
        return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS << shift);
    }

    /** Per-ticket failure counter and retry deadline. */
    record TicketBackoff(int failures, long retryAtMs) {
    }

    /**
     * @return true when a model pass ran (review or assessment), false when the
     *     ticket was skipped.
     */
    boolean processTicket(Ticket ticket) throws IOException {
        if (ticket == null || ticket.getId() == null) {
            return false;
        }
        long ticketId = ticket.getId();
        Map<String, Object> state = apiService.getAutonomyState(ticketId);
        Map<String, Object> policy = map(state.get("policy"));
        String mode = text(policy.get("mode"));
        if (!"shadow".equals(mode)) {
            log.debug("Ticket {} is not in shadow autonomy (mode={})", ticketId, mode);
            return false;
        }
        Map<String, Object> killSwitch = map(state.get("killSwitch"));
        boolean stopped = Boolean.TRUE.equals(policy.get("killSwitch"))
            || (killSwitch != null && Boolean.TRUE.equals(killSwitch.get("active")));
        if (stopped) {
            log.info("Spec review skipped for ticket {}: autonomy kill switch is on", ticketId);
            return false;
        }
        String revision = text(state.get("specRevision"));
        if (isBlank(revision)) {
            log.debug("Ticket {} has no planning spec to review", ticketId);
            return false;
        }
        List<String> documents = planningDocs.apply(ticketId);
        if (documents == null || documents.isEmpty()) {
            log.debug("Ticket {} has no planning documents to review", ticketId);
            return false;
        }

        Map<String, Object> review = map(state.get("review"));
        Map<String, Object> assessment = map(state.get("assessment"));
        if (review != null) {
            String verdict = text(review.get("verdict"));
            if (!"approve".equals(verdict)) {
                log.info("Spec review for ticket {} is {}; waiting for a spec revision",
                    ticketId, verdict == null ? "not approved" : verdict);
                return false;
            }
            if (assessment != null) {
                log.debug("Ticket {} already has an approved review and assessment", ticketId);
                return false;
            }
            runAssessment(ticket, documents, revision);
            return true;
        }

        // One model call per poll: the assessment for an approved review runs
        // on the next poll. This keeps MAX_PASSES_PER_CYCLE a hard per-call
        // bound even when a review approves and would otherwise chain.
        runReview(ticket, documents, revision);
        return true;
    }

    private AutonomyResultParser.Review runReview(
        Ticket ticket,
        List<String> documents,
        String revision
    ) throws PassFailedException {
        try {
            String prompt = promptBuilder.buildReview(
                new AutonomySpecReviewPromptBuilder.Request(ticket, documents));
            String output = runner.run(
                ticket, passTitle("spec-review", ticket.getId(), revision), prompt);
            AutonomyResultParser.Review parsed = parser.parseReview(output);

            List<Map<String, Object>> findings = new ArrayList<>();
            for (AutonomyResultParser.Finding finding : parsed.findings()) {
                findings.add(findingBody(finding));
            }
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("specRevision", revision);
            body.put("verdict", parsed.verdict());
            body.put("findings", findings);
            putIdentity(body, "reviewer", agentId, model);
            apiService.recordSpecReview(ticket.getId(), body);
            log.info("Recorded spec review for ticket {}: {} ({} finding(s))",
                ticket.getId(), parsed.verdict(), findings.size());
            return parsed;
        } catch (IOException | RuntimeException error) {
            throw new PassFailedException("spec review pass failed", error);
        }
    }

    private void runAssessment(
        Ticket ticket,
        List<String> documents,
        String revision
    ) throws PassFailedException {
        try {
            String prompt = promptBuilder.buildAssessment(
                new AutonomySpecReviewPromptBuilder.Request(ticket, documents));
            String output = runner.run(
                ticket, passTitle("spec-assessment", ticket.getId(), revision), prompt);
            AutonomyResultParser.Assessment parsed = parser.parseAssessment(output);

            Map<String, Object> body = new LinkedHashMap<>();
            body.put("specRevision", revision);
            body.put("effort", parsed.effort());
            body.put("risk", parsed.risk());
            body.put("confidence", parsed.confidence());
            body.put("signals", redactSignals(parsed.signals()));
            body.put("missingInfo", parsed.missingInfo().stream().map(redactor::redact).toList());
            body.put("rationale", redactor.redact(parsed.rationale()));
            putIdentity(body, "estimator", agentId, model);
            apiService.recordAutonomyAssessment(ticket.getId(), body);
            log.info("Recorded assessment for ticket {}: effort={} risk={} confidence={} "
                    + "missingInfo={}",
                ticket.getId(), parsed.effort(), parsed.risk(), parsed.confidence(),
                parsed.missingInfo().size());
        } catch (IOException | RuntimeException error) {
            throw new PassFailedException("assessment pass failed", error);
        }
    }

    private Map<String, Object> findingBody(AutonomyResultParser.Finding finding) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("severity", finding.severity());
        if (finding.section() != null) {
            body.put("section", redactor.redact(finding.section()));
        }
        body.put("message", redactor.redact(finding.message()));
        if (finding.suggestion() != null) {
            body.put("suggestion", redactor.redact(finding.suggestion()));
        }
        return body;
    }

    private Map<String, Object> redactSignals(Map<String, Object> signals) {
        Map<String, Object> redacted = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : signals.entrySet()) {
            redacted.put(entry.getKey(), redactValue(entry.getValue(), 0));
        }
        return redacted;
    }

    private Object redactValue(Object value, int depth) {
        if (value == null) {
            return null;
        }
        if (depth > MAX_REDACTION_DEPTH) {
            // Fail closed instead of persisting an unredacted deep subtree.
            return "[REDACTED]";
        }
        if (value instanceof String text) {
            return redactor.redact(text);
        }
        if (value instanceof Map<?, ?> nested) {
            Map<String, Object> copy = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : nested.entrySet()) {
                copy.put(String.valueOf(entry.getKey()),
                    redactValue(entry.getValue(), depth + 1));
            }
            return copy;
        }
        if (value instanceof List<?> list) {
            List<Object> copy = new ArrayList<>();
            for (Object item : list) {
                copy.add(redactValue(item, depth + 1));
            }
            return copy;
        }
        return value;
    }

    private static void putIdentity(
        Map<String, Object> body,
        String prefix,
        String agentId,
        String model
    ) {
        if (!isBlank(agentId)) {
            body.put(prefix + "Agent", agentId);
        }
        if (!isBlank(model)) {
            body.put(prefix + "Model", model);
        }
    }

    private static String passTitle(String prefix, Long ticketId, String revision) {
        String suffix = revision.length() <= 7 ? revision : revision.substring(0, 7);
        return prefix + "-" + ticketId + "-" + suffix;
    }

    private String safe(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        return redactor.redact(message == null || message.isBlank()
            ? error.getClass().getSimpleName()
            : message);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(Object value) {
        if (value instanceof Map<?, ?> map && !map.isEmpty()) {
            return (Map<String, Object>) map;
        }
        return null;
    }

    private static String text(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    private static PassRunner openCodeRunner(
        HarnessConfig harnessConfig,
        ProviderSettings provider,
        AgentConfig config,
        ApiService apiService,
        GitHubTokenSource tokenSource,
        String githubToken
    ) {
        Path[] home = new Path[1];
        return (ticket, title, prompt) -> {
            if (home[0] == null) {
                home[0] = Files.createTempDirectory("opencode-autonomy-");
                home[0].toFile().deleteOnExit();
            }
            String label = title != null && title.startsWith("spec-assessment")
                ? "assessment"
                : "review";
            try (WorkspaceLease lease = openWorkspace(
                config, apiService, tokenSource, githubToken,
                ticket.getId(), label);
                 ReviewHarnessClient client =
                     ReviewHarnessClient.open(harnessConfig, provider, home[0])) {
                return client.review(lease.path(), title, prompt);
            }
        };
    }

    /**
     * Clone the configured repository at the project base branch for a
     * read-only spec/estimator pass, so the model has repository context rather
     * than only the planning documents. Falls back to an empty disposable
     * workspace when the runtime has no repository configured.
     */
    static WorkspaceLease openWorkspace(
        AgentConfig config,
        ApiService apiService,
        GitHubTokenSource tokenSource,
        String githubToken,
        long ticketId,
        String label
    ) throws IOException {
        String repoUrl = config.getRepoUrl();
        if (repoUrl == null || repoUrl.isBlank()) {
            return new WorkspaceLease(Files.createTempDirectory("autonomy-workspace-"),
                null, null);
        }
        String key = "spec-" + ticketId + "-" + (isBlank(label) ? "pass" : label);
        WorkspaceManager manager = new WorkspaceManager(
            config.getRepoCloneDir(), repoName(config), config.isDryRun(),
            githubToken, tokenSource, null,
            HarnessTicketProcessor.tokenOrigin(config));
        manager.setLocalRepoRoot(config.getLocalRepoRoot());
        manager.setSshCredentials(
            config.getGitSshKeyPem(),
            config.getGitSshKeyFile(),
            config.getGitSshKnownHosts());
        manager.setWorkspaceKey(key);
        try {
            manager.cloneRepo(repoUrl, SPEC_WORKSPACE_BRANCH,
                resolveBaseBranch(apiService, config), REPO_CLONE_TIMEOUT);
        } catch (IOException | RuntimeException error) {
            cleanupQuietly(manager, key);
            throw error;
        }
        return new WorkspaceLease(manager.getRepoDir(), manager, key);
    }

    private static String resolveBaseBranch(ApiService apiService, AgentConfig config) {
        String projectId = config.getProjectId();
        if (apiService == null || projectId == null || projectId.isBlank()) {
            return null;
        }
        try {
            return apiService.getBaseBranch(projectId);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not resolve the base branch for spec review; cloning the default branch: {}",
                error.getMessage());
            return null;
        }
    }

    private static String repoName(AgentConfig config) {
        String name = config.getRepoName();
        if (name != null && !name.isBlank()) {
            return name;
        }
        String url = config.getRepoUrl();
        if (url == null || url.isBlank()) {
            return "repo";
        }
        String trimmed = url.replaceAll("/+$", "");
        int slash = trimmed.lastIndexOf('/');
        String last = slash >= 0 ? trimmed.substring(slash + 1) : trimmed;
        if (last.endsWith(".git")) {
            last = last.substring(0, last.length() - 4);
        }
        return last.isBlank() ? "repo" : last;
    }

    private static void cleanupQuietly(WorkspaceManager manager, String key) {
        try {
            manager.cleanup(key);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not clean up spec review workspace {}: {}", key, error.getMessage());
        }
    }

    /** Owns one read-only workspace and cleans it up after the pass. */
    static final class WorkspaceLease implements AutoCloseable {
        private final Path path;
        private final WorkspaceManager manager;
        private final String key;

        WorkspaceLease(Path path, WorkspaceManager manager, String key) {
            this.path = path;
            this.manager = manager;
            this.key = key;
        }

        Path path() {
            return path;
        }

        @Override
        public void close() {
            if (manager != null) {
                cleanupQuietly(manager, key);
            } else {
                deleteRecursively(path);
            }
        }
    }

    private static void deleteRecursively(Path root) {
        if (root == null) {
            return;
        }
        try (Stream<Path> paths = Files.walk(root)) {
            paths.sorted((left, right) -> right.getNameCount() - left.getNameCount())
                .forEach(path -> {
                    try {
                        Files.deleteIfExists(path);
                    } catch (IOException ignored) {
                        // Best effort: the workspace root is already disposable.
                    }
                });
        } catch (IOException ignored) {
            // Best effort cleanup only.
        }
    }

    private static List<String> knownSecrets(
        AgentConfig config,
        ProviderSettings provider,
        String githubToken
    ) {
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

    /** Runs one read-only pass; the supervisor owns the harness lifecycle. */
    @FunctionalInterface
    interface PassRunner {
        String run(Ticket ticket, String title, String prompt) throws IOException;
    }

    /** A model pass was attempted; the per-cycle budget must count it. */
    static final class PassFailedException extends IOException {
        PassFailedException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
