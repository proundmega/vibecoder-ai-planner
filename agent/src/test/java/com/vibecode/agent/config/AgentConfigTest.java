package com.vibecode.agent.config;

import com.vibecode.agent.harness.HarnessConfig;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Unit tests for AgentConfig parsing and validation.
 */
class AgentConfigTest {

    @Test
    void FR1StaleReviewModeEnvVarsDoNotRestoreLegacyReviewerOnAgentStartup() throws Exception {
        String javaBin = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        String classpath = System.getProperty(
            "surefire.test.class.path", System.getProperty("java.class.path"));
        ProcessBuilder builder = new ProcessBuilder(
            javaBin, "-cp", classpath,
            com.vibecode.agent.StaleReviewEnvAgentProbe.class.getName());
        builder.environment().put("AGENT_ROLE", "reviewer");
        builder.environment().put("REVIEW_HARNESS_MODE", "legacy");
        builder.environment().put("REVIEW_LEGACY_SHADOW", "true");
        builder.redirectErrorStream(true);
        Process process = builder.start();
        String output = new String(
            process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        boolean exited = process.waitFor(30, java.util.concurrent.TimeUnit.SECONDS);
        assertTrue(exited, "stale-env agent startup probe did not finish: " + output);
        assertEquals(0, process.exitValue(), output);
        assertTrue(output.contains("REVIEW_WORKER_ONLY"), output);
    }

    private static String probeRuntimeCredentialEnv(String runtimeFile,
                                                    String nodeFile,
                                                    String enabled) throws Exception {
        String javaBin = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        String classpath = System.getProperty(
            "surefire.test.class.path", System.getProperty("java.class.path"));
        ProcessBuilder builder = new ProcessBuilder(
            javaBin, "-cp", classpath,
            RuntimeCredentialEnvProbe.class.getName());
        builder.environment().remove("AGENT_CREDENTIALS_FILE");
        builder.environment().remove("ENROLLMENT_TOKEN");
        builder.environment().remove("AGENT_RUNTIME_CREDENTIAL_FILE");
        builder.environment().remove("AGENT_RUNTIME_CREDENTIALS_ENABLED");
        if (nodeFile != null) builder.environment().put("AGENT_CREDENTIALS_FILE", nodeFile);
        if (runtimeFile != null) builder.environment().put("AGENT_RUNTIME_CREDENTIAL_FILE", runtimeFile);
        if (enabled != null) builder.environment().put("AGENT_RUNTIME_CREDENTIALS_ENABLED", enabled);
        builder.redirectErrorStream(true);
        Process process = builder.start();
        String output = new String(
            process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        boolean exited = process.waitFor(30, java.util.concurrent.TimeUnit.SECONDS);
        assertTrue(exited, "runtime credential env probe did not finish: " + output);
        assertEquals(0, process.exitValue(), output);
        return output;
    }

    @Test
    void runtimeCredentialChildStartsWithoutNodeCredentialFile() throws Exception {
        String output = probeRuntimeCredentialEnv("/runtime/3.json", null, "true");
        assertTrue(output.contains("runtime=/runtime/3.json"), output);
        assertTrue(output.contains("uses=true"), output);
        assertTrue(output.contains("cred=null"), output);
    }

    @Test
    void disabledRuntimeCredentialsIgnoreStaleFileAndUseNodeCredential() throws Exception {
        String output = probeRuntimeCredentialEnv("/runtime/3.json", "/node.json", "false");
        assertTrue(output.contains("runtime=null"), output);
        assertTrue(output.contains("enabled=false"), output);
        assertTrue(output.contains("uses=false"), output);
        assertTrue(output.contains("cred=/node.json"), output);
    }

    @Test
    void testGetGitHubBranchName() {
        AgentConfig config = new AgentConfig();
        String branchName = config.getGitHubBranchName(42L, "Fix authentication middleware");
        assertEquals("vibecode/ticket-42-fix-authentication-middleware", branchName);
    }

    @Test
    void testGetGitHubBranchNameWithSpecialChars() {
        AgentConfig config = new AgentConfig();
        String branchName = config.getGitHubBranchName(99L, "Add support for @users & teams!");
        assertEquals("vibecode/ticket-99-add-support-for-users-teams", branchName);
    }

    @Test
    void testGetGitHubBranchNameLongTitle() {
        AgentConfig config = new AgentConfig();
        String longTitle = "This is a very long ticket title that should be truncated to fifty characters maximum as per the naming convention";
        String branchName = config.getGitHubBranchName(1L, longTitle);
        assertTrue(branchName.startsWith("vibecode/ticket-1-"));
        // The slug part should be at most 50 chars
        String slug = branchName.substring("vibecode/ticket-1-".length());
        assertTrue(slug.length() <= 50);
    }

    @Test
    void testGetApiUrl() {
        AgentConfig config = new AgentConfig();
        String apiUrl = config.getApiUrl();
        assertTrue(apiUrl.endsWith("/api/v1"));
    }

    @Test
    void testHarnessConfigMatchesEnvironment() {
        AgentConfig config = new AgentConfig();
        HarnessConfig expected = HarnessConfig.fromEnvironment();

        assertEquals(expected.binary(), config.getHarnessBin());
        assertEquals(expected.startupTimeout().toMillis(), config.getHarnessStartupTimeoutMs());
        assertEquals(expected.maxDuration().toMinutes(), config.getHarnessMaxDurationMinutes());
        assertEquals(expected.protectedPaths(), config.getHarnessProtectedPaths());
        assertEquals(expected.modelOverride(), config.getHarnessModel());
    }

    @Test
    void testGitHubAuthModeIsExplicitAndValid() {
        AgentConfig config = new AgentConfig();

        assertTrue(config.getGitHubAuthMode().equals("app")
            || config.getGitHubAuthMode().equals("pat"));
        assertEquals(
            "true".equalsIgnoreCase(System.getenv("ALLOW_PAT")),
            config.isAllowPat());
    }

    @Test
    void testGitAliasesAndRepoMetadata() {
        AgentConfig config = new AgentConfig();

        assertEquals(config.getGitHubAuthMode(), config.getGitAuthMode());
        assertEquals(config.getGitHubToken(), config.getGitToken());
        assertEquals("github", config.getRepoProvider());
        assertEquals(config.getGitAuthMode(), config.getRepoAuthMode());

        config.setRepoUrl("https://git.example.com/group/repo.git");
        config.setRepoProvider("Forgejo");
        config.setRepoAuthMode("PAT");

        assertEquals("https://git.example.com/group/repo.git", config.getRepoUrl());
        assertEquals("forgejo", config.getRepoProvider());
        assertEquals("pat", config.getRepoAuthMode());
    }

    @Test
    void testToStringNeverIncludesSecrets() {
        AgentConfig config = new AgentConfig();
        String text = config.toString();

        assertFalse(text.contains("OPENCODE_SERVER_PASSWORD"));
        assertFalse(text.contains("provider.key"));
        if (config.getAiApiKey() != null) {
            assertFalse(text.contains(config.getAiApiKey()));
        }
        if (config.getGitHubToken() != null) {
            assertFalse(text.contains(config.getGitHubToken()));
        }
    }

    @Test
    void fixWorkerDefaultsToDisabledWithBoundedLeaseAndDuration() {
        AgentConfig config = new AgentConfig();

        assertFalse(config.isFixWorkerEnabled());
        assertEquals(30, config.getFixMaxDurationMinutes());
        assertEquals(2400, config.getFixLeaseSeconds());
    }

    @Test
    void fixWorkerIsOnlyAllowedOnAWorker() {
        assertFalse(AgentConfig.fixWorkerAllowed(false, false));
        assertTrue(AgentConfig.fixWorkerAllowed(true, false));
        assertFalse(AgentConfig.fixWorkerAllowed(true, true));
        assertFalse(AgentConfig.fixWorkerAllowed(false, true));
    }

    @Test
    void theFixBudgetCapsAndLeaseFollowIt() {
        assertEquals(60, AgentConfig.boundedInt(120, 1, 60));
        assertEquals(4200, AgentConfig.fixLeaseSeconds(60));
        assertEquals(1, AgentConfig.boundedInt(0, 1, 60));
        assertEquals(660, AgentConfig.fixLeaseSeconds(1));
        assertEquals(86_400, AgentConfig.fixLeaseSeconds(10_000));
    }

    @Test
    void anExplicitLeaseCanOnlyShortenTheDerivedLease() {
        assertEquals(2_400, AgentConfig.fixLeaseSeconds(30, null));
        assertEquals(600, AgentConfig.fixLeaseSeconds(30, 600));
        assertEquals(60, AgentConfig.fixLeaseSeconds(1, 60));
        assertEquals(86_400, AgentConfig.fixLeaseSeconds(10_000, 86_400));
        assertThrows(IllegalStateException.class,
            () -> AgentConfig.fixLeaseSeconds(30, 59));
        assertThrows(IllegalStateException.class,
            () -> AgentConfig.fixLeaseSeconds(30, 2_401));
    }

    @Test
    void fixWorkerSettingsAreClampedToTheirFloors() {
        assertEquals(60, AgentConfig.boundedInt(0, 60, 86_400));
        assertEquals(60, AgentConfig.boundedInt(-5, 60, 86_400));
        assertEquals(86_400, AgentConfig.boundedInt(999_999, 60, 86_400));
        assertEquals(1, AgentConfig.boundedInt(0, 1, 24 * 60));
        assertEquals(1, AgentConfig.boundedInt(-1, 1, 24 * 60));
        assertEquals(1800, AgentConfig.boundedInt(1800, 60, 86_400));
    }
}
