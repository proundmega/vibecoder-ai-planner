package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.CiClient;
import com.vibecode.agent.service.GitHubTokenSource;
import com.vibecode.agent.service.WorkspaceManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Production wiring for the fix loop (fg-32c2c3b3b).
 *
 * <p>One poll cycle: list the due fix queue for this runtime's project, claim
 * the first request, build the {@link FixTicketProcessor.FixClaim} from the
 * queue row plus the ticket's acceptance criteria and planning documents, run
 * the processor with production adapters, and release the workspace. The
 * processor owns the run lifecycle (see fg-32c2c3b3a); this class only owns
 * the environment around it.</p>
 *
 * <p>Failure isolation is explicit: the build loop calls {@link #pollOnce()} and
 * must never lose a cycle because a fix attempt failed. Every error is caught
 * and logged here.</p>
 *
 * <p>The fix session needs a sandbox bridge to edit files (the built-in edit
 * tools are denied); with {@code SANDBOX_MODE=host} the worker refuses to run
 * rather than prompting a model that cannot change anything.</p>
 */
public final class FixWorker {

    private static final Logger log = LoggerFactory.getLogger(FixWorker.class);

    private static final Duration DEFAULT_CLONE_TIMEOUT = Duration.ofMinutes(10);
    private static final Duration INSTALL_TIMEOUT = Duration.ofMinutes(10);
    private static final Duration TERMINAL_TIMEOUT = Duration.ofMinutes(30);

    interface WorkspaceFactory {
        WorkspaceManager create();
    }

    interface EnvironmentFactory {
        Environment create(Path repoDir) throws IOException;

        default Environment create(Path repoDir, Path cacheRoot, RepoProfileSnapshot profile)
            throws IOException {
            return create(repoDir);
        }

        default Environment create(Path repoDir, Path cacheRoot, ResolvedProfile profile)
            throws IOException {
            // Compatibility path for factories that only implement the
            // snapshot overload. Fail closed rather than silently dropping
            // mTLS material.
            if (profile != null && profile.mtls() != null) {
                throw new IOException("environment factory does not support repo-profile mTLS");
            }
            return create(repoDir, cacheRoot, profile == null ? null : profile.snapshot());
        }
    }

    record ResolvedProfile(RepoProfileSnapshot snapshot, EgressMtlsMaterial mtls) {
        RepoProfile profile() {
            return snapshot == null ? null : snapshot.profile();
        }
    }

    interface HarnessFactory {
        HarnessClient create(Path tempDir, SandboxBashBridge bridge) throws IOException;
    }

    /** Sandbox + bash bridge for one fix attempt, plus its verification runner. */
    interface Environment extends AutoCloseable {
        SandboxBashBridge bridge();

        List<VerificationResult> run(List<String> commands, Duration timeout);

        @Override
        void close();
    }

    private final AgentConfig config;
    private final ApiService api;
    private final ProviderSettings provider;
    private final HarnessConfig harnessConfig;
    private final String repoName;
    private final String repoUrl;
    private final String githubToken;
    private final GitHubTokenSource tokenSource;
    private final PlanningDocFetcher planningDocs;
    private final RepoProfileSource repoProfileSource;
    private final VerificationRunner verification;
    private final PublishingGuard publishingGuard;
    private final SecretLeakGuard secretLeakGuard;
    private final WorkspaceFactory workspaces;
    private final EnvironmentFactory environments;
    private final HarnessFactory harnesses;
    private final Clock clock;
    /**
     * Published fixes whose completion call has not succeeded yet. Completion
     * is idempotent by request id, so retrying here is always safe; it is also
     * what keeps a DONE run with a bookkeeping warning (D9) from being lost.
     */
    private final Map<String, PendingCompletion> pendingCompletions = new ConcurrentHashMap<>();
    /**
     * Failed attempts whose `fix/fail` call did not reach the backend. The
     * lease is not enough: the queue only lists due queued (or lease-expired)
     * rows, so a lost failure would otherwise sit claimed forever.
     */
    private final Map<String, PendingFailure> pendingFailures = new ConcurrentHashMap<>();
    private volatile String warnedAbout;
    /** fg-140: optional CI broker client; null in package test seams. */
    private CiClient ciClient;

    public FixWorker(
        AgentConfig config,
        ApiService api,
        ProviderSettings provider,
        GitHubTokenSource tokenSource,
        String githubToken,
        HarnessConfig harnessConfig,
        String repoName
    ) {
        this(
            config,
            api,
            provider,
            harnessConfig,
            repoName,
            githubToken,
            tokenSource,
            new PlanningDocFetcher(api, config),
            new VerificationRunner(harnessConfig),
            new PublishingGuard(harnessConfig.protectedPaths()),
            new SecretLeakGuard(knownSecrets(provider, githubToken)),
            defaultWorkspaces(config, tokenSource, githubToken, repoName),
            defaultEnvironments(config, harnessConfig),
            (tempDir, bridge) -> new OpenCodeClient(harnessConfig, provider, tempDir, bridge),
            new RepoProfileFetcher(api, config),
            Clock.systemUTC()
        );
        this.ciClient = new CiClient(api, config);
    }

    FixWorker(
        AgentConfig config,
        ApiService api,
        ProviderSettings provider,
        HarnessConfig harnessConfig,
        String repoName,
        String githubToken,
        GitHubTokenSource tokenSource,
        PlanningDocFetcher planningDocs,
        VerificationRunner verification,
        PublishingGuard publishingGuard,
        SecretLeakGuard secretLeakGuard,
        WorkspaceFactory workspaces,
        EnvironmentFactory environments,
        HarnessFactory harnesses,
        Clock clock
    ) {
        this(config, api, provider, harnessConfig, repoName, githubToken, tokenSource,
            planningDocs, verification, publishingGuard, secretLeakGuard, workspaces,
            environments, harnesses, () -> null, clock);
    }

    FixWorker(
        AgentConfig config,
        ApiService api,
        ProviderSettings provider,
        HarnessConfig harnessConfig,
        String repoName,
        String githubToken,
        GitHubTokenSource tokenSource,
        PlanningDocFetcher planningDocs,
        VerificationRunner verification,
        PublishingGuard publishingGuard,
        SecretLeakGuard secretLeakGuard,
        WorkspaceFactory workspaces,
        EnvironmentFactory environments,
        HarnessFactory harnesses,
        RepoProfileSource repoProfileSource,
        Clock clock
    ) {
        if (config == null || api == null || harnessConfig == null) {
            throw new IllegalArgumentException("config, api and harness config are required");
        }
        this.config = config;
        this.api = api;
        this.provider = provider;
        this.harnessConfig = harnessConfig;
        this.repoName = repoName;
        this.repoUrl = config.getRepoUrl();
        this.githubToken = githubToken;
        this.tokenSource = tokenSource;
        this.planningDocs = planningDocs == null ? new PlanningDocFetcher(api, config) : planningDocs;
        this.repoProfileSource = repoProfileSource == null ? () -> null : repoProfileSource;
        this.verification = verification == null ? new VerificationRunner(harnessConfig) : verification;
        this.publishingGuard = publishingGuard == null
            ? new PublishingGuard(harnessConfig.protectedPaths())
            : publishingGuard;
        this.secretLeakGuard = secretLeakGuard == null
            ? new SecretLeakGuard(List.of())
            : secretLeakGuard;
        this.workspaces = workspaces;
        this.environments = environments;
        this.harnesses = harnesses;
        this.clock = clock == null ? Clock.systemUTC() : clock;
        this.ciClient = null;
    }

    /**
     * Run at most one fix attempt.
     *
     * @return 1 when an attempt was started, 0 when the queue was empty, the
     *     configuration is unusable or the claim was skipped
     */
    public int pollOnce() {
        if (!config.isFixWorkerEnabled()) {
            return 0;
        }
        if (config.isDryRun()) {
            // A dry run must not call the model or claim a lease it will not
            // use; the build path skips harness execution for the same reason.
            warnOnce("dry-run", "FIX_WORKER_ENABLED is ignored in dry-run mode");
            return 0;
        }
        Long projectId = parseProjectId(config.getProjectId());
        if (projectId == null) {
            warnOnce("project", "FIX_WORKER_ENABLED is set but the runtime has no project id; "
                + "fix requests cannot be listed");
            return 0;
        }
        SandboxConfig sandboxConfig = sandboxConfig();
        if (!sandboxConfig.isDocker()) {
            warnOnce("sandbox", "FIX_WORKER_ENABLED requires SANDBOX_MODE=docker: the fix "
                + "session edits files through the sandbox bridge and host mode denies it");
            return 0;
        }
        if (repoUrl == null || repoUrl.isBlank()) {
            warnOnce("repo", "FIX_WORKER_ENABLED is set but no repository URL is configured");
            return 0;
        }
        retryPendingFailures();
        retryPendingCompletions();
        try {
            List<Map<String, Object>> queue = api.listFixQueue(projectId, 1);
            if (queue == null || queue.isEmpty()) {
                return 0;
            }
            Map<String, Object> entry = queue.get(0);
            long ticketId = longValue(entry.get("ticket_id"));
            if (ticketId <= 0) {
                log.warn("Fix queue row has no ticket id: {}", entry);
                return 0;
            }
            // Fetch before claiming so an invalid profile cannot strand a
            // claimed request. A transient failure keeps autodetection.
            RepoProfileSnapshot profile;
            try {
                profile = repoProfileSource.fetch();
            } catch (IOException error) {
                log.warn("Could not fetch the repo profile for the fix; "
                    + "using autodetection: {}", error.getMessage());
                profile = null;
            } catch (IllegalArgumentException error) {
                log.warn("Active repo profile is invalid; skipping this fix cycle: {}",
                    error.getMessage());
                return 0;
            }
            ResolvedProfile resolved = null;
            if (profile != null) {
                RepoProfile body = profile.profile();
                if (body == null) {
                    log.warn("Active repo profile has no body; skipping this fix cycle");
                    return 0;
                }
                if (!profileRepoMatchesConfigured(body)) {
                    log.warn("Active repo profile points at a different repository; "
                        + "skipping this fix cycle");
                    return 0;
                }
                EgressMtlsMaterial mtls = null;
                if (usesMtls(body)) {
                    try {
                        mtls = api.getRepoProfileMtls(
                            config.getProjectId(), profile.id(), profile.version(),
                            body.egress().mtls().credentialId());
                    } catch (IOException | RuntimeException error) {
                        log.warn("Could not fetch repo profile mTLS material; "
                            + "skipping this fix cycle: {}", safe(error));
                        return 0;
                    }
                    if (mtls == null) {
                        log.warn("Repo profile mTLS material is missing; "
                            + "skipping this fix cycle");
                        return 0;
                    }
                    if (!mtlsHostsMatch(body, mtls)) {
                        log.warn("Repo profile mTLS material hosts do not match the "
                            + "profile; skipping this fix cycle");
                        return 0;
                    }
                }
                resolved = new ResolvedProfile(profile, mtls);
                try {
                    validateProfile(resolved, ticketId);
                } catch (IOException | RuntimeException error) {
                    log.warn("Active repo profile cannot be applied to the fix; "
                        + "skipping this cycle: {}", safe(error));
                    return 0;
                }
            }
            Map<String, Object> claimData = api.claimFix(ticketId, config.getFixLeaseSeconds());
            if (claimData == null) {
                log.info("Fix request for ticket {} is already leased by another runtime", ticketId);
                return 0;
            }
            Map<String, Object> request = mapValue(claimData.get("request"));
            if (request == null) {
                log.warn("Fix claim for ticket {} returned no request", ticketId);
                return 0;
            }
            String requestId = string(request.get("id"));
            if (requestId == null || requestId.isBlank()) {
                log.warn("Fix claim for ticket {} has no request id", ticketId);
                return 0;
            }
            if (!Boolean.TRUE.equals(claimData.get("claimed"))) {
                // A live lease owned by this runtime means our previous attempt
                // is still running, or it published and its completion is
                // being retried. A successful completion moves the ticket back
                // to review, so the request leaves the queue; re-running here
                // would burn a model run on a branch that no longer matches
                // reviewed_sha.
                log.info("Fix request {} for ticket {} is already held by this runtime; "
                    + "waiting for completion", requestId, ticketId);
                return 0;
            }
            return attempt(entry, request, resolved) ? 1 : 0;
        } catch (IOException | RuntimeException error) {
            log.warn("Fix queue cycle failed: {}", safe(error));
            return 0;
        }
    }

    private boolean attempt(
        Map<String, Object> entry,
        Map<String, Object> request,
        ResolvedProfile resolved
    ) {
        long ticketId = longValue(request.get("ticket_id"));
        RepoProfileSnapshot profileSnapshot = resolved == null ? null : resolved.snapshot();
        RepoProfile profile = resolved == null ? null : resolved.profile();
        String requestId = string(request.get("id"));
        String branch = string(request.get("branch"));
        String reviewedSha = string(request.get("reviewed_sha"));
        if (branch == null || branch.isBlank() || reviewedSha == null || reviewedSha.isBlank()) {
            log.warn("Fix request {} has no branch or reviewed SHA", requestId);
            return false;
        }
        int attempt = Math.max(0, intValue(request.get("attempts"))) + 1;
        // A new attempt supersedes an unacknowledged completion or failure for
        // the same request: the older head/outcome belongs to the previous
        // attempt and must not land after this one starts.
        pendingCompletions.remove(requestId);
        pendingFailures.remove(requestId);
        Duration budget = fixBudget(config.getFixMaxDurationMinutes(), profile);
        Instant deadline = clock.instant().plus(budget);
        Ticket ticket = ticket(entry, ticketId);
        String ciContext = null;
        if (ciClient != null) {
            try {
                ciContext = ciClient.buildContext(ticketId, reviewedSha);
            } catch (RuntimeException ignored) {
                ciContext = null;
            }
        }
        FixTicketProcessor.FixClaim claim = claim(entry, request, ticketId, requestId,
            branch, reviewedSha, ciContext);

        WorkspaceManager workspace = workspaces.create();
        Environment[] environment = new Environment[1];
        SandboxConfig sandboxConfig = sandboxConfig();
        try {
            workspace.setWorkspaceKey(String.valueOf(ticketId));
            workspace.setPublishOwner(config.getRuntimeId(), attempt);
            FixTicketProcessor processor = new FixTicketProcessor(
                workspace(workspace, deadline, resolveFixBaseBranch(profile)),
                new PromptBuilder(),
                harness(workspace, environment, deadline, resolved, profile),
                verify(workspace, environment, profile),
                publish(workspace),
                journal(workspace, ticketId, requestId, attempt, profileSnapshot),
                clock,
                remaining(deadline),
                true,
                sandboxConfig.networkEnabled()
            );
            FixTicketProcessor.Outcome outcome = processor.process(ticket, claim);
            switch (outcome.status()) {
                case DONE -> {
                    if (outcome.reason() == null || outcome.reason().isBlank()) {
                        log.info("Fix attempt for ticket {} published {} ({} ms)",
                            ticketId, outcome.headSha(), outcome.durationMs());
                    } else {
                        // D9: the commit is live, but finishRun/succeeded needs
                        // the reason retained for reconciliation and operators.
                        log.warn("Fix attempt for ticket {} published {} ({} ms) with warning: {}",
                            ticketId, outcome.headSha(), outcome.durationMs(), outcome.reason());
                    }
                    // D9: completing the request is independent of that
                    // warning; a failed completion is retried next cycle.
                    complete(ticketId, requestId, outcome.headSha());
                    if (ciClient != null && outcome.headSha() != null) {
                        try {
                            ciClient.triggerRetry(ticketId, null, outcome.headSha());
                        } catch (RuntimeException ignored) {
                            // CI is optional; never lose a published fix here.
                        }
                    }
                }
                case SKIPPED -> log.info("Fix attempt for ticket {} skipped: {}",
                    ticketId, outcome.reason());
                case FAILED -> {
                    log.warn("Fix attempt for ticket {} failed: {}",
                        ticketId, outcome.reason());
                    fail(ticketId, requestId, outcome.reason(), attempt);
                }
                default -> log.warn("Fix attempt for ticket {} ended as {}: {}",
                    ticketId, outcome.status(), outcome.reason());
            }
            return true;
        } catch (RuntimeException error) {
            log.warn("Fix attempt for ticket {} could not run: {}", ticketId, safe(error));
            // The claim is already ours. A failure before the processor runs
            // (workspace setup, sandbox preparation) must return the request to
            // the queue instead of holding it until the lease expires
            // (fg-32-d16). fail() is idempotent via the attempt (fg-32-d17).
            fail(ticketId, requestId,
                "fix attempt could not start: " + safe(error), attempt);
            return false;
        } finally {
            closeEnvironment(environment[0]);
            workspace.cleanup();
        }
    }

    private void complete(long ticketId, String requestId, String headSha) {
        if (headSha == null || headSha.isBlank()) {
            log.warn("Fix for ticket {} reported DONE without a head SHA; "
                + "completion is left to the operator", ticketId);
            return;
        }
        try {
            api.completeFix(ticketId, requestId, headSha);
            pendingCompletions.remove(requestId);
            log.info("Fix request {} for ticket {} completed; ticket is back in review",
                requestId, ticketId);
        } catch (ApiService.NonRetryableApiException error) {
            // 4xx: the backend will reject this request id the same way until
            // something else changes. Keeping it in the retry map would only
            // produce a warning every cycle, so drop it for an operator.
            pendingCompletions.remove(requestId);
            log.error("Fix for ticket {} published {} but the backend rejected "
                    + "completion ({}); not retrying",
                ticketId, headSha, safe(error));
        } catch (IOException | RuntimeException error) {
            pendingCompletions.put(requestId, new PendingCompletion(ticketId, requestId, headSha));
            log.warn("Fix for ticket {} published {} but completion failed; "
                + "will retry next cycle: {}", ticketId, headSha, safe(error));
        }
    }

    /**
     * Best effort: the backend requeues with backoff or escalates at the
     * attempt limit. A rejection is terminal (the claim moved or the request
     * changed), and the claim lease remains the durable fallback either way.
     */
    private void fail(long ticketId, String requestId, String reason, int attempt) {
        try {
            Map<String, Object> result = api.failFix(ticketId, requestId, reason, attempt);
            pendingFailures.remove(requestId);
            if (result != null && Boolean.TRUE.equals(result.get("alreadyRecorded"))) {
                log.info("Fix failure for ticket {} (attempt {}) was already recorded",
                    ticketId, attempt);
                return;
            }
            if (result != null && Boolean.TRUE.equals(result.get("failed"))) {
                // The ticket left in_progress while the fix ran: the request
                // was terminated, not requeued, and no phase changed.
                log.warn("Fix request {} for ticket {} terminated ({})",
                    requestId, ticketId, string(result.get("reason")));
                return;
            }
            log.info("Fix request {} for ticket {} recorded as failed; "
                + "the backend will requeue or escalate", requestId, ticketId);
        } catch (ApiService.NonRetryableApiException error) {
            // 4xx: the failure may already be recorded (a lost response makes
            // the retry a conflict) or the claim moved. Either way, retrying
            // this call cannot help.
            pendingFailures.remove(requestId);
            log.warn("Fix failure for ticket {} was not recorded ({}); "
                + "it may already have been applied", ticketId, safe(error));
        } catch (IOException | RuntimeException error) {
            pendingFailures.put(requestId, new PendingFailure(ticketId, requestId, reason, attempt));
            log.warn("Could not record the fix failure for ticket {}; "
                + "will retry next cycle: {}", ticketId, safe(error));
        }
    }

    private void retryPendingFailures() {
        if (pendingFailures.isEmpty()) {
            return;
        }
        for (PendingFailure pending : List.copyOf(pendingFailures.values())) {
            try {
                api.failFix(pending.ticketId(), pending.requestId(), pending.reason(),
                    pending.attempt());
                pendingFailures.remove(pending.requestId());
                log.info("Deferred fix failure for ticket {} recorded", pending.ticketId());
            } catch (ApiService.NonRetryableApiException error) {
                pendingFailures.remove(pending.requestId());
                log.warn("Deferred fix failure for ticket {} was not recorded ({}); "
                    + "it may already have been applied", pending.ticketId(), safe(error));
            } catch (IOException | RuntimeException error) {
                log.warn("Deferred fix failure for ticket {} still failing: {}",
                    pending.ticketId(), safe(error));
            }
        }
    }

    private void retryPendingCompletions() {
        if (pendingCompletions.isEmpty()) {
            return;
        }
        for (PendingCompletion pending : List.copyOf(pendingCompletions.values())) {
            try {
                api.completeFix(pending.ticketId(), pending.requestId(), pending.headSha());
                pendingCompletions.remove(pending.requestId());
                log.info("Deferred completion for ticket {} succeeded", pending.ticketId());
            } catch (ApiService.NonRetryableApiException error) {
                pendingCompletions.remove(pending.requestId());
                log.error("Deferred completion for ticket {} was rejected ({}); "
                    + "not retrying", pending.ticketId(), safe(error));
            } catch (IOException | RuntimeException error) {
                log.warn("Deferred completion for ticket {} still failing: {}",
                    pending.ticketId(), safe(error));
            }
        }
    }

    private record PendingCompletion(long ticketId, String requestId, String headSha) {
    }

    private record PendingFailure(long ticketId, String requestId, String reason, int attempt) {
    }

    /**
     * Keep completions and failures that were not acknowledged when the
     * runtime rebuilds its worker (for example on a provider config change).
     * A restart still loses them; D14 covers durable recovery.
     */
    public void inheritPendingState(FixWorker previous) {
        if (previous == null || previous == this) {
            return;
        }
        pendingCompletions.putAll(previous.pendingCompletions);
        pendingFailures.putAll(previous.pendingFailures);
    }

    /**
     * fg-36b2b: the base the fixer merges into its branch. A profile value
     * wins; a blank profile inherits the backend resolution (fg-36a). A
     * failure returns null so the fix proceeds unmerged instead of guessing a
     * base and merging the wrong branch.
     */
    private String resolveFixBaseBranch(RepoProfile profile) {
        if (profile != null && profile.baseBranch() != null
                && !profile.baseBranch().isBlank()) {
            return profile.baseBranch().trim();
        }
        String projectId = config.getProjectId();
        if (projectId == null || projectId.isBlank()) {
            return null;
        }
        try {
            String branch = api.getBaseBranch(projectId);
            return branch == null || branch.isBlank() ? null : branch.trim();
        } catch (IOException | RuntimeException error) {
            log.warn("Could not resolve the base branch for the fix; "
                + "continuing without a base merge: {}", safe(error));
            return null;
        }
    }

    private FixTicketProcessor.Workspace workspace(
        WorkspaceManager manager,
        Instant deadline,
        String baseBranch
    ) {
        return new FixTicketProcessor.Workspace() {
            @Override
            public Path root() {
                // Available before checkout (the run start needs it); after
                // checkout it is the same path.
                return manager.plannedRepoDir();
            }

            @Override
            public void checkout(String branch, String reviewedSha) throws IOException {
                Duration timeout = remaining(deadline);
                Duration cloneTimeout = timeout.compareTo(DEFAULT_CLONE_TIMEOUT) < 0
                    ? timeout
                    : DEFAULT_CLONE_TIMEOUT;
                manager.cloneExistingBranch(repoUrl, branch, reviewedSha, cloneTimeout);
            }

            @Override
            public List<String> prepareConflicts() throws IOException {
                if (baseBranch == null || baseBranch.isBlank()) {
                    return List.of();
                }
                try {
                    List<String> conflicts = manager.mergeBaseForConflicts(
                        baseBranch, remaining(deadline));
                    if (!conflicts.isEmpty()) {
                        log.info("The fix branch conflicts with {} in {} file(s); "
                            + "leaving the merge for the fixer to resolve",
                            baseBranch, conflicts.size());
                    }
                    return conflicts;
                } catch (IOException | RuntimeException error) {
                    // A merge that cannot even be attempted must not fail the
                    // run: the fix is still valuable and the reviewer/merge
                    // gate reports the conflict separately.
                    log.warn("Could not attempt the base merge; continuing unmerged: {}",
                        safe(error));
                    return List.of();
                }
            }

            @Override
            public void assertConflictsResolved() throws IOException {
                // The worktree is authoritative, not the index: the supervisor
                // stages the worktree when it publishes, so an unstaged
                // resolution is valid. A leftover marker is not.
                List<String> unresolved = manager.conflictMarkerPaths();
                if (!unresolved.isEmpty()) {
                    throw new IOException("conflict_unresolved: " + unresolved.size()
                        + " file(s) still contain conflict markers: "
                        + String.join(", ", unresolved));
                }
            }
        };
    }

    /**
     * Opens the sandbox, installs dependencies, then runs the fix session. The
     * environment must exist before the prompt: the model edits files through
     * the sandbox bridge.
     */
    private FixTicketProcessor.Harness harness(
        WorkspaceManager manager,
        Environment[] reference,
        Instant deadline,
        ResolvedProfile resolved,
        RepoProfile profile
    ) {
        return new FixTicketProcessor.Harness() {
            @Override
            public void fix(Path root, String title, String prompt) throws IOException {
                fix(root, title, prompt, false);
            }

            @Override
            public void fix(
                Path root,
                String title,
                String prompt,
                boolean skipInstall
            ) throws IOException {
                Environment environment = environments.create(
                    manager.getRepoDir(), manager.getCacheDir(), resolved);
                reference[0] = environment;
                if (skipInstall) {
                    // A conflicted lockfile makes the install fail before the
                    // model can regenerate it; verify() installs again after
                    // the conflicts are resolved.
                    log.info("Skipping the pre-fix dependency install: the "
                        + "workspace has an unresolved base merge");
                } else {
                    List<String> install = installCommands(profile, manager.getRepoDir());
                    if (!install.isEmpty()) {
                        List<VerificationResult> results =
                            environment.run(install, installTimeout(deadline, profile));
                        VerificationResult failure = firstFailure(results);
                        if (failure != null) {
                            throw new IOException("dependency install failed: cmd="
                                + shortDigest(failure.command())
                                + " exited " + failure.exitCode()
                                + (failure.timedOut() ? " timed out" : "")
                                + " digest=" + shortDigest(failure.output()));
                        }
                    }
                }
                Path tempDir = Files.createTempDirectory(
                    WorkspaceManager.FIX_HARNESS_TEMP_PREFIX);
                try {
                    HarnessClient client = harnesses.create(tempDir, environment.bridge());
                    try {
                        new HarnessPromptRunner("fix", "fixer returned no text", terminalTimeout(deadline))
                            .run(client, root, title, prompt);
                    } finally {
                        closeQuietly(client);
                    }
                } finally {
                    deleteQuietly(tempDir);
                }
                regenerateLockfiles(manager, environment, profile, deadline);
            }
        };
    }

    /**
     * fg-36 D8: after the model resolves the source conflicts, replace every
     * conflicted managed lockfile with one generated by its package manager.
     * The step is deterministic and fail-closed: a failed command aborts the
     * run before verification, so a hand-edited lockfile cannot be published.
     */
    private void regenerateLockfiles(
        WorkspaceManager manager,
        Environment environment,
        RepoProfile profile,
        Instant deadline
    ) throws IOException {
        List<VerificationResult> results = LockfileRegenerator.regenerate(
            manager.getRepoDir(),
            manager.conflictPaths(),
            installTimeout(deadline, profile),
            environment::run);
        VerificationResult failure = firstFailure(results);
        if (failure == null) {
            return;
        }
        throw new IOException("lockfile_regeneration_failed: cmd="
            + shortDigest(failure.command())
            + " exited " + failure.exitCode()
            + (failure.timedOut() ? " timed out" : "")
            + " digest=" + shortDigest(failure.output()));
    }

    private FixTicketProcessor.Verification verify(
        WorkspaceManager manager,
        Environment[] reference,
        RepoProfile profile
    ) {
        return (root, timeout) -> {
            Environment environment = reference[0];
            if (environment == null) {
                throw new IOException("fix sandbox is not ready");
            }
            // The model may have added a dependency while fixing. Install again
            // after the prompt so verification runs against the updated tree.
            List<String> install = installCommands(profile, manager.getRepoDir());
            if (!install.isEmpty()) {
                log.info("Re-installing dependencies after the fix before verification");
                Instant installStarted = clock.instant();
                List<VerificationResult> installResults =
                    environment.run(install, installTimeout(timeout, profile));
                VerificationResult failure = firstFailure(installResults);
                if (failure != null) {
                    log.warn("Post-fix dependency install failed: {} exited {}",
                        failure.command(), failure.exitCode());
                    throw new IOException(verificationFailureReason("install", failure));
                }
                timeout = timeout.minus(Duration.between(installStarted, clock.instant()));
                if (timeout.isNegative() || timeout.isZero()) {
                    log.warn("Fix verification budget was exhausted by the post-fix install");
                    throw new IOException(
                        "verification failed: budget exhausted by the post-fix install");
                }
            }
            if (profile != null) {
                Duration cap = Duration.ofMinutes(profile.timeouts().verifyMinutes());
                if (timeout.compareTo(cap) > 0) {
                    timeout = cap;
                }
            }
            List<String> commands = verifyCommands(profile, manager.getRepoDir());
            if (commands.isEmpty()) {
                log.error("No verification commands were detected for the fix; refusing to publish");
                throw new IOException(
                    "verification failed: no verification commands were detected");
            }
            List<VerificationResult> results = environment.run(commands, timeout);
            VerificationResult failure = firstFailure(results);
            if (failure != null) {
                log.warn("Fix verification failed: {} exited {}",
                    failure.command(), failure.exitCode());
                throw new IOException(verificationFailureReason("command", failure));
            }
            return !results.isEmpty();
        };
    }

    /**
     * A stable fingerprint lets the backend apply FR10 ("verification fails
     * identically twice") without receiving the raw command or output: the
     * same command/exit and the same output digest match, a different failure
     * does not. The command is hashed rather than embedded because the reason
     * is persisted in `fix_requests.last_error` and the phase history (NFR5).
     */
    private static String verificationFailureReason(
        String kind,
        VerificationResult failure
    ) {
        return "verification failed: " + kind
            + " cmd=" + shortDigest(failure.command())
            + " exited " + failure.exitCode()
            + (failure.timedOut() ? " timed out" : "")
            + " digest=" + shortDigest(failure.output());
    }

    private static String shortDigest(String value) {
        String digest = HarnessDigest.sha256(value == null ? "" : value);
        return digest == null ? "none" : digest.substring(0, 16);
    }

    /**
     * Stage, guard, commit locally, then fast-forward publish. The fg-33
     * {@code commitAndPushStaged} path is deliberately not used: it pushes with
     * a lease derived from the current head, which could overwrite a human push.
     */
    private FixTicketProcessor.Publisher publish(WorkspaceManager workspace) {
        return (message, claim) -> {
            DiffSummary diff = workspace.stageFreshDiff();
            publishingGuard.assertPublishable(diff);
            secretLeakGuard.assertClean(workspace.guardedChangedBlobs());
            String commit = workspace.commitStaged(message);
            workspace.discardStaged();
            return publishFastForward(workspace, commit, claim.branch(), claim.reviewedSha());
        };
    }

    /**
     * A push whose acknowledgement was lost is ambiguous. The fg-32c1 publish
     * is idempotent (it fetches first and returns when the head is already the
     * commit), so one retry resolves it: either the remote confirms the commit
     * or a human push wins with {@code remote_head_moved}.
     */
    private String publishFastForward(
        WorkspaceManager workspace,
        String commit,
        String branch,
        String reviewedSha
    ) throws IOException {
        // A second ambiguous IOException is intentionally not retried again:
        // the run is marked failed, and fg-33 recovery adopts the recorded
        // publish evidence instead of re-pushing the same commit.
        try {
            return workspace.publishFastForward(commit, branch, reviewedSha);
        } catch (IOException first) {
            if (!possiblyPublished(first)) {
                throw first;
            }
            log.warn("Fix publish acknowledgement was lost; re-reading the remote: {}",
                safe(first));
            return workspace.publishFastForward(commit, branch, reviewedSha);
        }
    }

    /** Renew at a third of the lease, never slower than every 15 seconds. */
    static Duration heartbeatInterval(int leaseSeconds) {
        return Duration.ofSeconds(Math.max(15, leaseSeconds / 3));
    }

    private FixTicketProcessor.Journal journal(
        WorkspaceManager workspace,
        long ticketId,
        String requestId,
        int attempt,
        RepoProfileSnapshot profile
    ) {
        return new FixTicketProcessor.Journal() {
            @Override
            public boolean renew() throws IOException {
                return api.renewFix(ticketId, config.getFixLeaseSeconds());
            }

            @Override
            public Duration heartbeatInterval() {
                return FixWorker.heartbeatInterval(config.getFixLeaseSeconds());
            }

            @Override
            public String startRun(FixTicketProcessor.FixClaim claim) throws IOException {
                Path repoDir = workspace.plannedRepoDir();
                Map<String, Object> run = api.startFixHarnessRun(
                    ticketId,
                    claim.branch(),
                    repoDir == null ? null : repoDir.toString(),
                    provider == null ? null : provider.type(),
                    provider == null ? null : provider.model(),
                    attempt,
                    requestId,
                    claim.reviewedSha(),
                    profile == null ? null : profile.id(),
                    profile == null ? null : profile.version()
                );
                Object id = run == null ? null : run.get("id");
                return id == null ? null : String.valueOf(id);
            }

            @Override
            public void finishRun(
                String runId,
                boolean succeeded,
                String error,
                String headSha
            ) throws IOException {
                if (succeeded && headSha != null && !headSha.isBlank()) {
                    // Persist publish evidence before the terminal finish so a
                    // lost finish response can be adopted by fg-33 recovery.
                    api.recordHarnessPublish(runId, headSha, null);
                }
                api.finishHarnessRun(
                    runId,
                    succeeded ? "succeeded" : "failed",
                    error,
                    headSha,
                    null
                );
            }
        };
    }

    private FixTicketProcessor.FixClaim claim(
        Map<String, Object> entry,
        Map<String, Object> request,
        long ticketId,
        String requestId,
        String branch,
        String reviewedSha,
        String ciContext
    ) {
        return new FixTicketProcessor.FixClaim(
            requestId,
            ticketId,
            branch,
            reviewedSha,
            intValue(entry.get("review_round")),
            findings(entry.get("findings")),
            string(request.get("feedback")),
            harnessConfig.verificationCommands() == null
                ? List.of() : harnessConfig.verificationCommands(),
            previousVerification(entry.get("previous_verification")),
            previousDiffSummary(entry.get("previous_diff_summary")),
            acceptanceCriteria(ticketId),
            planningDocuments(ticketId),
            requirementIds(entry.get("requirement_ids")),
            ciContext
        );
    }

    static List<String> requirementIds(Object raw) {
        if (!(raw instanceof List<?> list)) {
            return List.of();
        }
        List<String> ids = new ArrayList<>();
        for (Object item : list) {
            String id = text(item);
            if (id != null && !id.isBlank()) {
                ids.add(id);
            }
        }
        return ids;
    }

    private List<String> acceptanceCriteria(long ticketId) {
        try {
            List<String> criteria = api.listAcceptanceCriteria(ticketId);
            return criteria == null ? List.of() : criteria;
        } catch (IOException | RuntimeException error) {
            log.warn("Could not fetch acceptance criteria for ticket {}: {}",
                ticketId, safe(error));
            return List.of();
        }
    }

    private List<String> planningDocuments(long ticketId) {
        try {
            List<String> docs = planningDocs.fetch(ticketId);
            return docs == null ? List.of() : docs;
        } catch (RuntimeException error) {
            log.warn("Could not fetch planning documents for ticket {}: {}",
                ticketId, safe(error));
            return List.of();
        }
    }

    static List<PromptBuilder.FixFinding> findings(Object raw) {
        if (!(raw instanceof List<?> list)) {
            return List.of();
        }
        List<PromptBuilder.FixFinding> findings = new ArrayList<>();
        int index = 0;
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> map)) {
                continue;
            }
            index++;
            Object id = map.get("finding_key");
            String findingId = id == null || String.valueOf(id).isBlank()
                ? "F" + index
                : String.valueOf(id);
            findings.add(new PromptBuilder.FixFinding(
                findingId,
                text(map.get("severity")),
                text(map.get("file")),
                integer(map.get("line")),
                text(map.get("message")),
                text(map.get("suggestion"))
            ));
        }
        return findings;
    }

    static List<String> previousVerification(Object raw) {
        if (!(raw instanceof List<?> list)) {
            return List.of();
        }
        List<String> results = new ArrayList<>();
        for (Object item : list) {
            String text = text(item);
            if (text != null) {
                results.add(text);
            }
        }
        return results;
    }

    static String previousDiffSummary(Object raw) {
        return text(raw);
    }

    static Ticket ticket(Map<String, Object> entry, long ticketId) {
        Ticket ticket = new Ticket();
        ticket.setId(ticketId);
        ticket.setTitle(text(entry.get("title")));
        ticket.setDescription(text(entry.get("description")));
        // FixQueueService aliases tickets.status AS ticket_status.
        ticket.setStatus(text(entry.get("ticket_status")));
        ticket.setPrUrl(text(entry.get("pr_url")));
        return ticket;
    }

    private List<String> installCommands(RepoProfile profile, Path repoDir) throws IOException {
        if (profile != null && !profile.setup().isEmpty()) {
            return profile.setup();
        }
        return verification.resolveInstallCommands(repoDir);
    }

    private List<String> verifyCommands(RepoProfile profile, Path repoDir) throws IOException {
        if (profile != null && !profile.verify().isEmpty()) {
            return profile.verify();
        }
        return verification.resolveCommands(repoDir);
    }

    private Duration installTimeout(Instant deadline, RepoProfile profile) {
        return installTimeout(remaining(deadline), profile);
    }

    private static Duration installTimeout(Duration remaining, RepoProfile profile) {
        Duration cap = profile == null
            ? INSTALL_TIMEOUT
            : Duration.ofMinutes(profile.timeouts().setupMinutes());
        return remaining.compareTo(cap) < 0 ? remaining : cap;
    }

    private Duration terminalTimeout(Instant deadline) {
        Duration left = remaining(deadline);
        return left.compareTo(TERMINAL_TIMEOUT) < 0 ? left : TERMINAL_TIMEOUT;
    }

    private Duration remaining(Instant deadline) {
        Duration left = Duration.between(clock.instant(), deadline);
        if (left.isNegative() || left.isZero()) {
            return Duration.ofSeconds(1);
        }
        return left;
    }

    private static VerificationResult firstFailure(List<VerificationResult> results) {
        if (results == null || results.isEmpty()) {
            return null;
        }
        for (VerificationResult result : results) {
            if (!result.passed()) {
                return result;
            }
        }
        return null;
    }

    static boolean possiblyPublished(IOException error) {
        return error != null && error.getMessage() != null
            && error.getMessage().contains("possibly_published");
    }

    private static WorkspaceFactory defaultWorkspaces(
        AgentConfig config,
        GitHubTokenSource tokenSource,
        String githubToken,
        String repoName
    ) {
        return () -> {
            WorkspaceManager manager = new WorkspaceManager(
                config.getRepoCloneDir(), repoName, config.isDryRun(), githubToken,
                tokenSource, null, tokenOrigin(config));
            manager.setLocalRepoRoot(config.getLocalRepoRoot());
            return manager;
        };
    }

    private SandboxConfig sandboxConfig() {
        return config.getSandboxConfig() == null
            ? SandboxConfig.defaults()
            : config.getSandboxConfig();
    }

    static Duration fixBudget(int maxDurationMinutes, RepoProfile profile) {
        Duration budget = Duration.ofMinutes(maxDurationMinutes);
        if (profile != null) {
            Duration profileBudget = Duration.ofMinutes(profile.maxRoundMinutes());
            if (profileBudget.compareTo(budget) < 0) {
                return profileBudget;
            }
        }
        return budget;
    }

    private boolean profileRepoMatchesConfigured(RepoProfile profile) {
        if (profile == null || profile.repoUrl() == null || profile.repoUrl().isBlank()) {
            return true;
        }
        String configured = repoUrl;
        String owner = config.getRepoOwner();
        String name = config.getRepoName();
        if (owner != null && !owner.isBlank() && name != null && !name.isBlank()) {
            configured = "https://github.com/" + owner + "/" + name;
        }
        if (configured == null || configured.isBlank()) {
            return true;
        }
        return normalizeRepoUrl(profile.repoUrl()).equals(normalizeRepoUrl(configured));
    }

    private static String normalizeRepoUrl(String value) {
        String normalized = String.valueOf(value).trim().toLowerCase(java.util.Locale.ROOT);
        // git@github.com:owner/repo, ssh://git@github.com/owner/repo and
        // ssh://git@github.com:22/owner/repo are the same repository as
        // https://github.com/owner/repo.
        normalized = normalized.replaceFirst("^git@([^:]+):", "https://$1/");
        normalized = normalized.replaceFirst("^ssh://git@([^/:]+)(?::\\d+)?/", "https://$1/");
        return normalized
            .replaceAll("\\.git$", "")
            .replaceAll("/+$", "");
    }

    private static boolean usesMtls(RepoProfile profile) {
        return profile != null && profile.egress() != null && profile.egress().mtls() != null;
    }

    /**
     * The material is scoped to exactly the hosts declared by the profile.
     * An extra host would send the client certificate beyond the approved
     * scope; a missing host would leave it without the certificate.
     */
    private static boolean mtlsHostsMatch(RepoProfile profile, EgressMtlsMaterial material) {
        if (profile == null || profile.egress() == null || profile.egress().mtls() == null) {
            return material == null;
        }
        if (material == null) {
            return false;
        }
        return new HashSet<>(profile.egress().mtls().hosts())
            .equals(new HashSet<>(material.hosts()));
    }

    /**
     * Prepare the profile against the planned workspace before claiming, so an
     * origin-CA/TLS mismatch or cache preparation failure leaves the request
     * queued instead of stranding a live lease.
     */
    private void validateProfile(ResolvedProfile resolved, long ticketId) throws IOException {
        WorkspaceManager probe = workspaces.create();
        try {
            probe.setWorkspaceKey(String.valueOf(ticketId));
            // The result is discarded: this pre-claim call exists only to run
            // the same cache/origin-CA/TLS validations the real factory will
            // run after the clone.
            SandboxConfig effective = sandboxConfig().withRepoProfile(
                resolved.profile(), config.getProjectId(), resolved.snapshot().version(),
                probe.plannedRepoDir(), probe.getCacheDir());
            if (resolved.mtls() != null) {
                effective.withEgressMtls(resolved.mtls());
            }
        } finally {
            probe.cleanup();
        }
    }

    private static EnvironmentFactory defaultEnvironments(
        AgentConfig config,
        HarnessConfig harnessConfig
    ) {
        SandboxConfig sandboxConfig = config.getSandboxConfig() == null
            ? SandboxConfig.defaults()
            : config.getSandboxConfig();
        SandboxRunner runner = SandboxRunnerFactory.create(sandboxConfig);
        VerificationRunner verification = new VerificationRunner(harnessConfig);
        return new EnvironmentFactory() {
            @Override
            public Environment create(Path repoDir) throws IOException {
                return create(repoDir, null, (ResolvedProfile) null);
            }

            @Override
            public Environment create(
                Path repoDir,
                Path cacheRoot,
                RepoProfileSnapshot profile
            ) throws IOException {
                return openEnvironment(runner, sandboxConfig, config.getProjectId(),
                    verification, repoDir, cacheRoot, profile, null);
            }

            @Override
            public Environment create(
                Path repoDir,
                Path cacheRoot,
                ResolvedProfile profile
            ) throws IOException {
                return openEnvironment(runner, sandboxConfig, config.getProjectId(),
                    verification, repoDir, cacheRoot,
                    profile == null ? null : profile.snapshot(),
                    profile == null ? null : profile.mtls());
            }
        };
    }

    private static Environment openEnvironment(
        SandboxRunner runner,
        SandboxConfig base,
        String projectId,
        VerificationRunner verification,
        Path repoDir,
        Path cacheRoot,
        RepoProfileSnapshot profile,
        EgressMtlsMaterial mtls
    ) throws IOException {
        SandboxConfig effective = effectiveConfig(
            base, projectId, repoDir, cacheRoot, profile, mtls);
        return DockerEnvironment.open(runner, effective, repoDir, verification);
    }

    static SandboxConfig effectiveConfig(
        SandboxConfig base,
        String projectId,
        Path repoDir,
        Path cacheRoot,
        RepoProfileSnapshot profile,
        EgressMtlsMaterial mtls
    ) {
        SandboxConfig effective = base;
        if (profile != null) {
            effective = base.withRepoProfile(
                profile.profile(), projectId, profile.version(), repoDir, cacheRoot);
        }
        if (mtls != null) {
            effective = effective.withEgressMtls(mtls);
        }
        return effective;
    }

    private static final class DockerEnvironment implements Environment {

        private final SandboxHandle handle;
        private final SandboxBashBridge bridge;
        private final SandboxRunner runner;
        private final VerificationRunner verification;

        private DockerEnvironment(
            SandboxRunner runner,
            SandboxHandle handle,
            SandboxBashBridge bridge,
            VerificationRunner verification
        ) {
            this.runner = runner;
            this.handle = handle;
            this.bridge = bridge;
            this.verification = verification;
        }

        static DockerEnvironment open(
            SandboxRunner runner,
            SandboxConfig config,
            Path repoDir,
            VerificationRunner verification
        ) throws IOException {
            SandboxHandle handle = null;
            SandboxBashBridge bridge = null;
            try {
                handle = runner.create(config.specFor(repoDir));
                bridge = new SandboxBashBridge(runner, handle, repoDir, config.execTimeout());
                bridge.start();
                return new DockerEnvironment(runner, handle, bridge, verification);
            } catch (IOException | RuntimeException error) {
                if (bridge != null) {
                    coverQuietly(bridge);
                }
                if (handle != null) {
                    destroyQuietly(runner, handle);
                }
                throw error instanceof IOException io
                    ? io
                    : new IOException("Could not start the fix sandbox: " + error.getMessage(), error);
            }
        }

        @Override
        public SandboxBashBridge bridge() {
            return bridge;
        }

        @Override
        public List<VerificationResult> run(List<String> commands, Duration timeout) {
            return verification.run(runner, handle, commands, timeout);
        }

        @Override
        public void close() {
            coverQuietly(bridge);
            destroyQuietly(runner, handle);
        }
    }

    private static void coverQuietly(SandboxBashBridge bridge) {
        try {
            bridge.close();
        } catch (RuntimeException error) {
            log.warn("Could not close the fix sandbox bridge: {}", error.getMessage());
        }
    }

    private static void destroyQuietly(SandboxRunner runner, SandboxHandle handle) {
        try {
            runner.destroy(handle);
        } catch (IOException | RuntimeException error) {
            log.warn("Could not destroy the fix sandbox: {}", error.getMessage());
        }
    }

    private void closeEnvironment(Environment environment) {
        if (environment == null) {
            return;
        }
        try {
            environment.close();
        } catch (RuntimeException error) {
            log.warn("Could not close the fix environment: {}", error.getMessage());
        }
    }

    private static void closeQuietly(HarnessClient client) {
        try {
            client.close();
        } catch (RuntimeException error) {
            log.warn("Could not close the fix harness: {}", error.getMessage());
        }
    }

    private static void deleteQuietly(Path path) {
        if (path == null) {
            return;
        }
        try {
            Files.deleteIfExists(path);
        } catch (IOException error) {
            log.debug("Could not delete {}: {}", path, error.getMessage());
        }
    }

    private void warnOnce(String key, String message) {
        if (key.equals(warnedAbout)) {
            return;
        }
        warnedAbout = key;
        log.warn(message);
    }

    static String tokenOrigin(AgentConfig config) {
        String base = config.getRepoBaseUrl();
        return base != null && !base.isBlank() ? base : config.getRepoUrl();
    }

    private static List<String> knownSecrets(ProviderSettings provider, String githubToken) {
        List<String> secrets = new ArrayList<>();
        if (provider != null) {
            secrets.add(provider.apiKey());
        }
        secrets.add(githubToken);
        return secrets;
    }

    private static Long parseProjectId(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            long value = Long.parseLong(raw.trim());
            return value > 0 ? value : null;
        } catch (NumberFormatException error) {
            return null;
        }
    }

    private static Map<String, Object> mapValue(Object value) {
        if (value instanceof Map<?, ?> map) {
            @SuppressWarnings("unchecked")
            Map<String, Object> typed = (Map<String, Object>) map;
            return typed;
        }
        return null;
    }

    private static String string(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    private static String text(Object value) {
        String text = string(value);
        return text == null || text.isBlank() ? null : text;
    }

    private static long longValue(Object value) {
        if (value instanceof Number number) {
            return number.longValue();
        }
        try {
            return value == null ? 0L : Long.parseLong(String.valueOf(value));
        } catch (NumberFormatException error) {
            return 0L;
        }
    }

    private static int intValue(Object value) {
        if (value instanceof Number number) {
            return number.intValue();
        }
        try {
            return value == null ? 0 : Integer.parseInt(String.valueOf(value));
        } catch (NumberFormatException error) {
            return 0;
        }
    }

    private static Integer integer(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof Number number) {
            return number.intValue();
        }
        try {
            return Integer.valueOf(String.valueOf(value));
        } catch (NumberFormatException error) {
            return null;
        }
    }

    private static String safe(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        return message == null || message.isBlank() ? error.getClass().getSimpleName() : message;
    }
}
