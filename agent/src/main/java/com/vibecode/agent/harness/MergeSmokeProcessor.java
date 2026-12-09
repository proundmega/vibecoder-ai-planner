package com.vibecode.agent.harness;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.GitHubTokenSource;
import com.vibecode.agent.service.WorkspaceManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.function.LongSupplier;

/**
 * fg-115: run a project post-merge smoke command in the agent sandbox.
 *
 * <p>The agent claims a backend job, clones the recorded merge commit, runs the
 * command once with the job timeout and reports the bounded result. It never
 * starts a model session, writes a branch or publishes. The backend stores only
 * redacted output; the sandbox remains the execution boundary.</p>
 */
public final class MergeSmokeProcessor {

    private static final Logger log = LoggerFactory.getLogger(MergeSmokeProcessor.class);
    private static final int DEFAULT_LEASE_SECONDS = 900;

    private final AgentConfig config;
    private final ApiService apiService;
    private final SandboxConfig sandboxConfig;
    private final SandboxRunner sandboxRunner;
    private final java.util.function.Function<String, WorkspaceManager> workspaceFactory;
    private final VerificationRunner verificationRunner;
    private final LongSupplier nowNanos;
    private final RepoProfileSource repoProfileSource;
    private volatile boolean warnedNoSandbox = false;

    public MergeSmokeProcessor(
        AgentConfig config,
        ApiService apiService,
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        GitHubTokenSource tokenSource,
        String githubToken
    ) {
        this(
            config,
            apiService,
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
            new VerificationRunner(),
            System::nanoTime
        );
    }

    MergeSmokeProcessor(
        AgentConfig config,
        ApiService apiService,
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        java.util.function.Function<String, WorkspaceManager> workspaceFactory,
        VerificationRunner verificationRunner
    ) {
        this(
            config,
            apiService,
            sandboxConfig,
            sandboxRunner,
            workspaceFactory,
            verificationRunner,
            System::nanoTime
        );
    }

    MergeSmokeProcessor(
        AgentConfig config,
        ApiService apiService,
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        java.util.function.Function<String, WorkspaceManager> workspaceFactory,
        VerificationRunner verificationRunner,
        LongSupplier nowNanos
    ) {
        this(
            config,
            apiService,
            sandboxConfig,
            sandboxRunner,
            workspaceFactory,
            verificationRunner,
            nowNanos,
            null
        );
    }

    MergeSmokeProcessor(
        AgentConfig config,
        ApiService apiService,
        SandboxConfig sandboxConfig,
        SandboxRunner sandboxRunner,
        java.util.function.Function<String, WorkspaceManager> workspaceFactory,
        VerificationRunner verificationRunner,
        LongSupplier nowNanos,
        RepoProfileSource repoProfileSource
    ) {
        this.config = config;
        this.apiService = apiService;
        this.sandboxConfig = sandboxConfig == null ? SandboxConfig.defaults() : sandboxConfig;
        // Never substitute a host runner: project code must run in the sandbox.
        this.sandboxRunner = sandboxRunner;
        this.workspaceFactory = workspaceFactory;
        this.verificationRunner = verificationRunner == null
            ? new VerificationRunner()
            : verificationRunner;
        this.nowNanos = nowNanos == null ? System::nanoTime : nowNanos;
        this.repoProfileSource = repoProfileSource == null
            ? new RepoProfileFetcher(apiService, config)
            : repoProfileSource;
    }

    /** Claim and run at most one smoke job per agent poll cycle. */
    public void pollOnce() {
        String projectId = config.getProjectId();
        if (projectId == null || projectId.isBlank() || config.isDryRun()) {
            return;
        }
        long project;
        try {
            project = Long.parseLong(projectId);
        } catch (NumberFormatException error) {
            return;
        }
        if (!sandboxConfig.isDocker()) {
            // Project code must never run on the supervisor host. Refuse before
            // claiming so a host agent cannot strand a job for a docker agent.
            if (!warnedNoSandbox) {
                warnedNoSandbox = true;
                log.warn("Post-merge smoke commands require SANDBOX_MODE=docker; "
                    + "host mode is not a security boundary");
            }
            return;
        }
        if (sandboxRunner == null) {
            if (!warnedNoSandbox) {
                warnedNoSandbox = true;
                log.warn("No sandbox runner is available for post-merge smoke commands");
            }
            return;
        }
        MergeSmokeJob job;
        try {
            job = apiService.claimMergeSmoke(project, DEFAULT_LEASE_SECONDS);
        } catch (IOException error) {
            log.warn("Could not claim a merge smoke job: {}", error.getMessage());
            return;
        }
        if (job == null) {
            return;
        }
        run(project, job);
    }

    private void run(long projectId, MergeSmokeJob job) {
        WorkspaceManager workspace = null;
        SandboxHandle sandbox = null;
        VerificationResult result = null;
        boolean timedOut = false;
        try {
            if (job.baseBranch() == null || job.baseBranch().isBlank()) {
                finish(projectId, job, "failed", null, null,
                    "smoke job has no base branch");
                return;
            }
            String repoUrl = config.getRepoUrl();
            if (repoUrl == null || repoUrl.isBlank()) {
                finish(projectId, job, "failed", null, null,
                    "no repository URL is configured for this agent");
                return;
            }
            // fg-124 (fg-115 D3): fetch the active repo profile before the
            // deadline starts, then apply its image/env/caches/services to the
            // sandbox. A missing profile keeps the default sandbox.
            RepoProfileSnapshot profileSnapshot = null;
            try {
                profileSnapshot = repoProfileSource.fetch();
            } catch (IOException error) {
                log.warn("Could not fetch the repo profile for smoke job {}: {}",
                    job.id(), error.getMessage());
            } catch (IllegalArgumentException error) {
                finish(projectId, job, "failed", null, null,
                    "invalid repo profile: " + error.getMessage());
                return;
            }
            // fg-124 review: the profile must describe the repository this job
            // clones. The backend returns the project's active profile by
            // project/status only, so a project reconnected to another
            // repository can still report the previous profile; applying its
            // image/env/caches/services to the new repository would be wrong.
            if (profileSnapshot != null
                && !profileRepoMatchesConfigured(profileSnapshot.profile(), repoUrl)) {
                finish(projectId, job, "failed", null, null,
                    "the active repo profile points at a different repository "
                        + "than the one this agent clones; refusing to run the "
                        + "smoke command");
                return;
            }
            if (profileSnapshot != null && profileSnapshot.profile() != null
                && profileSnapshot.profile().egress() != null
                && profileSnapshot.profile().egress().mtls() != null) {
                finish(projectId, job, "failed", null, null,
                    "the active repo profile requires mTLS, which the smoke sandbox "
                        + "does not support");
                return;
            }
            // One total deadline covers clone + command. The backend lease is
            // timeout + 60s, so charging each step the full timeout could let
            // the lease expire and a second agent rerun the command.
            Duration totalTimeout = Duration.ofSeconds(job.timeoutSeconds());
            long deadlineNanos = nowNanos.getAsLong() + totalTimeout.toNanos();
            workspace = workspaceFactory.apply(repoName(repoUrl));
            // The base branch may have moved past the merge commit by the time
            // the job is claimed; clone the exact commit if it is still in the
            // branch history instead of requiring it to be the current tip.
            workspace.cloneAtCommit(
                repoUrl, job.baseBranch(), job.mergeCommitSha(),
                remaining(deadlineNanos));
            SandboxConfig effectiveSandbox = sandboxConfig;
            if (profileSnapshot != null) {
                effectiveSandbox = sandboxConfig.withRepoProfile(
                    profileSnapshot.profile(), config.getProjectId(),
                    profileSnapshot.version(), workspace.getRepoDir(),
                    workspace.getCacheDir());
            }
            sandbox = sandboxRunner.create(
                effectiveSandbox.specFor(workspace.getRepoDir()));
            if (sandbox == null) {
                finish(projectId, job, "failed", null, null,
                    "sandbox is unavailable for the smoke command");
                return;
            }
            Duration commandBudget = remaining(deadlineNanos);
            if (commandBudget.isZero() || commandBudget.isNegative()) {
                timedOut = true;
                finish(projectId, job, "timed_out", null, null,
                    "smoke command timed out");
                return;
            }
            List<VerificationResult> results = verificationRunner.run(
                sandboxRunner, sandbox, List.of(job.command()), commandBudget);
            result = results.isEmpty() ? null : results.get(0);
            timedOut = result != null && result.timedOut();
            boolean passed = result != null && result.passed();
            String error = passed ? null
                : (result == null
                    ? "smoke command produced no result"
                    : (timedOut
                        ? "smoke command timed out"
                        : "smoke command exited " + result.exitCode()));
            finish(projectId, job,
                passed ? "passed" : (timedOut ? "timed_out" : "failed"),
                result == null ? null : result.exitCode(),
                result == null ? null : result.output(),
                error);
        } catch (IOException | RuntimeException error) {
            log.warn("Merge smoke job {} failed: {}", job.id(), error.getMessage());
            try {
                finish(projectId, job, timedOut ? "timed_out" : "failed",
                    result == null ? null : result.exitCode(),
                    result == null ? null : result.output(),
                    "smoke run failed: " + error.getMessage());
            } catch (IOException reportError) {
                log.warn("Could not report merge smoke job {}: {}",
                    job.id(), reportError.getMessage());
            }
        } finally {
            if (sandbox != null) {
                try {
                    sandboxRunner.destroy(sandbox);
                } catch (IOException | RuntimeException error) {
                    log.warn("Could not destroy smoke sandbox: {}", error.getMessage());
                }
            }
            if (workspace != null) {
                try {
                    workspace.cleanup();
                } catch (RuntimeException error) {
                    log.warn("Could not clean up smoke workspace: {}", error.getMessage());
                }
            }
        }
    }

    private void finish(
        long projectId,
        MergeSmokeJob job,
        String status,
        Integer exitCode,
        String output,
        String error
    ) throws IOException {
        apiService.finishMergeSmoke(
            projectId, job.id(), status, exitCode, output, error);
    }

    private Duration remaining(long deadlineNanos) {
        long left = deadlineNanos - nowNanos.getAsLong();
        return Duration.ofNanos(Math.max(0L, left));
    }

    private static boolean profileRepoMatchesConfigured(
        RepoProfile profile,
        String configuredUrl
    ) {
        if (profile == null || profile.repoUrl() == null || profile.repoUrl().isBlank()) {
            return true;
        }
        if (configuredUrl == null || configuredUrl.isBlank()) {
            return true;
        }
        return normalizeRepoUrl(profile.repoUrl()).equals(normalizeRepoUrl(configuredUrl));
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

    private static String repoName(String repoUrl) {
        String trimmed = repoUrl.replaceAll("/+$", "");
        int slash = trimmed.lastIndexOf('/');
        String last = slash >= 0 ? trimmed.substring(slash + 1) : trimmed;
        if (last.endsWith(".git")) {
            last = last.substring(0, last.length() - 4);
        }
        return last.isBlank() ? "repo" : last;
    }
}
