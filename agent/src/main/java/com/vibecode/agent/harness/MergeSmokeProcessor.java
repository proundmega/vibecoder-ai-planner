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
            new VerificationRunner()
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
        this.config = config;
        this.apiService = apiService;
        this.sandboxConfig = sandboxConfig == null ? SandboxConfig.defaults() : sandboxConfig;
        this.sandboxRunner = sandboxRunner == null ? SandboxRunnerFactory.hostOnly() : sandboxRunner;
        this.workspaceFactory = workspaceFactory;
        this.verificationRunner = verificationRunner == null
            ? new VerificationRunner()
            : verificationRunner;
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
            Duration timeout = Duration.ofSeconds(job.timeoutSeconds());
            workspace = workspaceFactory.apply(repoName(repoUrl));
            workspace.cloneExistingBranch(
                repoUrl, job.baseBranch(), job.mergeCommitSha(), timeout);
            if (sandboxConfig.isDocker()) {
                sandbox = sandboxRunner.create(
                    sandboxConfig.specFor(workspace.getRepoDir()));
            }
            List<VerificationResult> results = sandbox != null
                ? verificationRunner.run(
                    sandboxRunner, sandbox, List.of(job.command()), timeout)
                : verificationRunner.run(
                    workspace.getRepoDir(), List.of(job.command()), timeout);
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
