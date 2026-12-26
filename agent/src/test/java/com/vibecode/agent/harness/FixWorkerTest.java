package com.vibecode.agent.harness;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.ApiService;
import com.vibecode.agent.service.WorkspaceManager;
import org.junit.jupiter.api.BeforeEach;
import org.slf4j.LoggerFactory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class FixWorkerTest {

    private static final String SHA = "a".repeat(40);
    private static final String REPO_URL = "https://github.com/example/repo.git";

    @TempDir
    Path tempDir;

    private AgentConfig config;
    private ApiService api;
    private SandboxConfig sandboxConfig;
    private WorkspaceManager workspace;
    private VerificationRunner verification;
    private PublishingGuard publishingGuard;
    private SecretLeakGuard secretLeakGuard;
    private PlanningDocFetcher planningDocs;
    private FakeEnv environment;
    private FakeHarness harness;
    private HarnessConfig harnessConfig;
    private final Clock clock = Clock.fixed(Instant.parse("2026-11-28T10:00:00Z"), ZoneOffset.UTC);

    @BeforeEach
    void setUp() throws IOException {
        config = mock(AgentConfig.class);
        when(config.isFixWorkerEnabled()).thenReturn(true);
        when(config.getProjectId()).thenReturn("7");
        when(config.getRuntimeId()).thenReturn("7");
        sandboxConfig = mock(SandboxConfig.class);
        when(sandboxConfig.isDocker()).thenReturn(true);
        when(config.getSandboxConfig()).thenReturn(sandboxConfig);
        when(config.getRepoUrl()).thenReturn(REPO_URL);
        when(config.getFixLeaseSeconds()).thenReturn(2400);
        when(config.getFixMaxDurationMinutes()).thenReturn(30);

        api = mock(ApiService.class);
        when(api.renewFix(anyLong(), any())).thenReturn(true);
        when(api.startFixHarnessRun(
            anyLong(), anyString(), anyString(), any(), any(), anyInt(),
            anyString(), anyString(), any(), any()
        )).thenReturn(Map.of("id", "run-1"));
        when(api.listAcceptanceCriteria(42L)).thenReturn(List.of("filter works"));
        when(api.finishHarnessRun(anyString(), anyString(), any(), any(), any()))
            .thenReturn("succeeded");
        when(api.completeFix(anyLong(), anyString(), anyString()))
            .thenReturn(Map.of("completed", true));
        when(api.failFix(anyLong(), anyString(), any(), anyInt()))
            .thenReturn(Map.of("requeued", true));

        workspace = mock(WorkspaceManager.class);
        when(workspace.getRepoDir()).thenReturn(tempDir);
        when(workspace.plannedRepoDir()).thenReturn(tempDir);
        when(workspace.stageFreshDiff()).thenReturn(new DiffSummary(
            List.of(new DiffSummary.ChangedFile("src/App.java", "modified")), 12, 3));
        when(workspace.guardedChangedBlobs()).thenReturn(List.of());
        when(workspace.guardedTreePaths()).thenReturn(List.of("src/App.java"));
        when(workspace.commitStaged(anyString())).thenReturn("commit1");
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenReturn("commit1");

        verification = mock(VerificationRunner.class);
        when(verification.resolveInstallCommands(any())).thenReturn(List.of("npm ci"));
        when(verification.resolveCommands(any())).thenReturn(List.of("npm test"));

        publishingGuard = mock(PublishingGuard.class);
        secretLeakGuard = mock(SecretLeakGuard.class);
        planningDocs = mock(PlanningDocFetcher.class);
        when(planningDocs.fetch(42L)).thenReturn(List.of("planning: filter scope"));

        environment = new FakeEnv();
        harness = new FakeHarness();
        harnessConfig = new HarnessConfig(
            "opencode", Duration.ofSeconds(5), Duration.ofMinutes(30),
            List.of("npm test"), List.of(".env*"), null, "restart");
    }

    private FixWorker worker() {
        return worker(() -> null);
    }

    private FixWorker worker(RepoProfileSource repoProfileSource) {
        return worker(repoProfileSource, repoDir -> environment);
    }

    private FixWorker worker(
        RepoProfileSource repoProfileSource,
        FixWorker.EnvironmentFactory environmentFactory
    ) {
        return new FixWorker(
            config, api, null, harnessConfig, "repo", null, null,
            planningDocs, verification, publishingGuard, secretLeakGuard,
            () -> workspace,
            environmentFactory,
            (tempDir, bridge) -> harness,
            repoProfileSource,
            clock
        );
    }

    private Map<String, Object> entry() {
        return Map.ofEntries(
            Map.entry("id", "req-1"),
            Map.entry("ticket_id", 42L),
            Map.entry("branch", "feat/filter"),
            Map.entry("reviewed_sha", SHA),
            Map.entry("review_round", 1),
            Map.entry("attempts", 0),
            Map.entry("feedback", "please fix"),
            Map.entry("title", "Add filter"),
            Map.entry("description", "Filter tickets."),
            Map.entry("ticket_status", "in_progress"),
            Map.entry("findings", List.of(Map.of(
                "severity", "critical",
                "file", "src/App.java",
                "line", 4,
                "message", "Dropped scope",
                "suggestion", "Restore the filter")))
        );
    }

    private RepoProfile defaultProfile() {
        RepoProfile profile = mock(RepoProfile.class);
        when(profile.setup()).thenReturn(List.of("profile-install"));
        when(profile.verify()).thenReturn(List.of("profile-test"));
        when(profile.repoUrl()).thenReturn(REPO_URL);
        when(profile.maxRoundMinutes()).thenReturn(30);
        RepoProfile.Timeouts timeouts = mock(RepoProfile.Timeouts.class);
        when(timeouts.setupMinutes()).thenReturn(7);
        when(timeouts.verifyMinutes()).thenReturn(11);
        when(profile.timeouts()).thenReturn(timeouts);
        return profile;
    }

    private RepoProfile mtlsProfile(long credentialId) {
        return mtlsProfile(credentialId, List.of("api.example.com"));
    }

    private RepoProfile mtlsProfile(long credentialId, List<String> hosts) {
        RepoProfile profile = defaultProfile();
        RepoProfile.Egress egress = mock(RepoProfile.Egress.class);
        RepoProfile.Mtls mtls = mock(RepoProfile.Mtls.class);
        when(mtls.credentialId()).thenReturn(credentialId);
        when(mtls.hosts()).thenReturn(hosts);
        when(egress.mtls()).thenReturn(mtls);
        when(profile.egress()).thenReturn(egress);
        return profile;
    }

    private RepoProfileSnapshot profileSnapshot() {
        return profileSnapshot(defaultProfile(), "profile-id", 3);
    }

    private RepoProfileSnapshot profileSnapshot(RepoProfile profile) {
        return profileSnapshot(profile, "profile-id", 3);
    }

    private RepoProfileSnapshot profileSnapshot(RepoProfile profile, String id, int version) {
        RepoProfileSnapshot snapshot = mock(RepoProfileSnapshot.class);
        when(snapshot.id()).thenReturn(id);
        when(snapshot.profile()).thenReturn(profile);
        when(snapshot.version()).thenReturn(version);
        return snapshot;
    }

    private Map<String, Object> claimData(boolean claimed) {
        return Map.of(
            "claimed", claimed,
            "request", Map.of(
                "id", "req-1",
                "ticket_id", 42L,
                "branch", "feat/filter",
                "reviewed_sha", SHA,
                "feedback", "please fix",
                "attempts", 0)
        );
    }

    private void due(Map<String, Object> entry) throws IOException {
        when(api.listFixQueue(7L, 1)).thenReturn(List.of(entry));
        when(api.claimFix(42L, 2400)).thenReturn(claimData(true));
    }

    @Test
    void heartbeatIntervalFollowsTheLease() {
        assertEquals(Duration.ofSeconds(800), FixWorker.heartbeatInterval(2_400));
        assertEquals(Duration.ofSeconds(20), FixWorker.heartbeatInterval(60));
        assertEquals(Duration.ofSeconds(15), FixWorker.heartbeatInterval(30));
    }

    @Test
    void doesNothingWhenTheFixWorkerIsDisabled() throws Exception {
        when(config.isFixWorkerEnabled()).thenReturn(false);

        assertEquals(0, worker().pollOnce());
        verify(api, never()).listFixQueue(anyLong(), any(Integer.class));
    }

    @Test
    void refusesHostSandboxMode() throws IOException {
        SandboxConfig host = mock(SandboxConfig.class);
        when(host.isDocker()).thenReturn(false);
        when(config.getSandboxConfig()).thenReturn(host);

        assertEquals(0, worker().pollOnce());
        verify(api, never()).listFixQueue(anyLong(), any(Integer.class));
    }

    @Test
    void doesNothingInDryRunMode() throws IOException {
        when(config.isDryRun()).thenReturn(true);

        assertEquals(0, worker().pollOnce());
        verify(api, never()).listFixQueue(anyLong(), any(Integer.class));
    }

    @Test
    void skipsWhenTheRuntimeHasNoProject() throws IOException {
        when(config.getProjectId()).thenReturn(" ");

        assertEquals(0, worker().pollOnce());
        verify(api, never()).listFixQueue(anyLong(), any(Integer.class));
    }

    @Test
    void skipsARequestAnotherRuntimeOwns() throws IOException {
        when(api.listFixQueue(7L, 1)).thenReturn(List.of(entry()));
        when(api.claimFix(42L, 2400)).thenReturn(null);

        assertEquals(0, worker().pollOnce());
        verify(api, never()).startFixHarnessRun(
            anyLong(), any(), any(), any(), any(), anyInt(), any(), any(), any(), any());
    }

    @Test
    void skipsARequestThisRuntimeAlreadyHolds() throws IOException {
        when(api.listFixQueue(7L, 1)).thenReturn(List.of(entry()));
        when(api.claimFix(42L, 2400)).thenReturn(claimData(false));

        assertEquals(0, worker().pollOnce());
        verify(workspace, never()).cloneExistingBranch(any(), any(), any(), any());
    }

    @Test
    void requeuesWhenTheSandboxCannotBeOpened() throws Exception {
        due(entry());
        FixWorker failing = worker(
            () -> null,
            (Path repoDir) -> { throw new IOException("docker daemon down"); });

        assertEquals(1, failing.pollOnce());

        verify(api).failFix(eq(42L), eq("req-1"),
            org.mockito.ArgumentMatchers.contains("docker daemon down"), eq(1));
    }

    @Test
    void requeuesWhenTheAttemptCannotStartAfterTheClaim() throws Exception {
        due(entry());
        doThrow(new IllegalStateException("workspace root is not writable"))
            .when(workspace).setWorkspaceKey("42");

        assertEquals(0, worker().pollOnce());

        verify(api).failFix(eq(42L), eq("req-1"),
            org.mockito.ArgumentMatchers.contains("could not start"), eq(1));
        verify(workspace).cleanup();
    }

    @Test
    void publishesAFixThroughTheProductionAdapters() throws Exception {
        due(entry());

        assertEquals(1, worker().pollOnce());

        verify(api).startFixHarnessRun(
            eq(42L), eq("feat/filter"), eq(tempDir.toString()), isNull(), isNull(),
            eq(1), eq("req-1"), eq(SHA), isNull(), isNull());
        verify(workspace).cloneExistingBranch(eq(REPO_URL), eq("feat/filter"), eq(SHA), any());
        verify(workspace).setPublishOwner("7", 1);
        verify(publishingGuard).assertPublishable(any(DiffSummary.class), anyList());
        verify(secretLeakGuard).assertClean(any());
        verify(workspace).commitStaged(
            "fix(#42): address review feedback for Add filter");
        verify(workspace).publishFastForward("commit1", "feat/filter", SHA);
        verify(api).recordHarnessPublish("run-1", "commit1", null);
        verify(api).finishHarnessRun("run-1", "succeeded", null, "commit1", null);
        verify(api).completeFix(42L, "req-1", "commit1");
        verify(workspace).cleanup();
        assertTrue(environment.closed, "the sandbox is closed after the attempt");

        String prompt = harness.prompt;
        assertTrue(prompt.contains("filter works"), prompt);
        assertTrue(prompt.contains("planning: filter scope"), prompt);
        assertTrue(prompt.contains("id=F1"), prompt);
        assertTrue(prompt.contains("please fix"), prompt);
        assertTrue(prompt.contains("Round: 1"), prompt);
        assertTrue(prompt.contains("npm test"), prompt);
        assertTrue(prompt.contains("src/App.java:4"), prompt);
        assertEquals(List.of("npm ci"), environment.installCommands);
        assertEquals(List.of("npm ci"), environment.reinstallCommands,
            "dependencies are installed again after the model may have changed them");
        assertEquals(List.of("npm test"), environment.verificationCommands);
    }

    @Test
    void regeneratesAConflictedPackageLockBeforeVerification() throws Exception {
        when(api.getBaseBranch("7")).thenReturn("main");
        when(workspace.mergeBaseForConflicts(eq("main"), any()))
            .thenReturn(List.of("package-lock.json"));
        when(workspace.conflictPaths()).thenReturn(List.of("package-lock.json"));
        Files.writeString(tempDir.resolve("package-lock.json"), "<<<<<<< HEAD\n");
        due(entry());

        assertEquals(1, worker().pollOnce());

        assertEquals(List.of(
            List.of(LockfileRegenerator.NPM_COMMAND),
            List.of("npm ci"),
            List.of("npm test")), environment.runs);
        verify(api).completeFix(42L, "req-1", "commit1");
    }

    @Test
    void leavesAnUnsupportedLockfileToTheModel() throws Exception {
        when(api.getBaseBranch("7")).thenReturn("main");
        when(workspace.mergeBaseForConflicts(eq("main"), any()))
            .thenReturn(List.of("yarn.lock"));
        when(workspace.conflictPaths()).thenReturn(List.of("yarn.lock"));
        due(entry());

        assertEquals(1, worker().pollOnce());

        assertEquals(List.of(List.of("npm ci"), List.of("npm test")), environment.runs);
        assertFalse(environment.runs.stream()
            .flatMap(List::stream)
            .anyMatch(command -> command.contains("package-lock-only")));
    }

    @Test
    void failsTheRunWhenLockfileRegenerationFails() throws Exception {
        when(api.getBaseBranch("7")).thenReturn("main");
        when(workspace.mergeBaseForConflicts(eq("main"), any()))
            .thenReturn(List.of("package-lock.json"));
        when(workspace.conflictPaths()).thenReturn(List.of("package-lock.json"));
        Files.writeString(tempDir.resolve("package-lock.json"), "<<<<<<< HEAD\n");
        environment.failInstallWith(new VerificationResult(
            LockfileRegenerator.NPM_COMMAND, 1, "boom", false));
        due(entry());

        assertEquals(1, worker().pollOnce());

        verify(api).failFix(eq(42L), eq("req-1"),
            org.mockito.ArgumentMatchers.contains("lockfile_regeneration_failed"), eq(1));
        verify(workspace, never()).commitStaged(anyString());
        assertEquals(List.of(List.of(LockfileRegenerator.NPM_COMMAND)), environment.runs,
            "verification and the post-fix install must not run after a regeneration failure");
    }

    @Test
    void sendsThePreviousVerificationAndDiffToThePrompt() throws Exception {
        Map<String, Object> withEvidence = new HashMap<>(entry());
        withEvidence.put("previous_verification",
            List.of("npm test (exit 1): boom"));
        withEvidence.put("previous_diff_summary",
            "2 files changed, +5/-1: src/a.js, src/b.js");
        due(withEvidence);

        assertEquals(1, worker().pollOnce());

        String prompt = harness.prompt;
        assertTrue(prompt.contains("Previous verification output"), prompt);
        assertTrue(prompt.contains("npm test (exit 1): boom"), prompt);
        assertTrue(prompt.contains("Previous diff summary"), prompt);
        assertTrue(prompt.contains("2 files changed, +5/-1"), prompt);
    }

    @Test
    void usesTheActiveRepoProfileCommandsForTheFix() throws Exception {
        due(entry());

        assertEquals(1, worker(() -> profileSnapshot()).pollOnce());

        assertEquals(List.of(
            List.of("profile-install"),
            List.of("profile-install"),
            List.of("profile-test")), environment.runs);
        assertEquals(List.of(
            Duration.ofMinutes(7),
            Duration.ofMinutes(7),
            Duration.ofMinutes(11)), environment.timeouts);
        verify(api).startFixHarnessRun(
            eq(42L), eq("feat/filter"), eq(tempDir.toString()), isNull(), isNull(),
            eq(1), eq("req-1"), eq(SHA), eq("profile-id"), eq(3));
        verify(api, never()).getRepoProfile(anyString());
    }

    @Test
    void fallsBackToAutodetectionWhenTheRepoProfileFetchFails() throws Exception {
        due(entry());
        RepoProfileSource failing = () -> {
            throw new IOException("backend down");
        };

        assertEquals(1, worker(failing).pollOnce());

        assertEquals(List.of(
            List.of("npm ci"),
            List.of("npm ci"),
            List.of("npm test")), environment.runs);
    }

    @Test
    void skipsTheCycleWhenTheRepoProfileIsInvalid() throws Exception {
        due(entry());
        RepoProfileSource invalid = () -> {
            throw new IllegalArgumentException("invalid profile");
        };

        assertEquals(0, worker(invalid).pollOnce());

        verify(api, never()).claimFix(anyLong(), anyInt());
    }

    @Test
    void skipsWhenTheProfilePointsAtAnotherRepository() throws Exception {
        due(entry());
        RepoProfileSnapshot profile = profileSnapshot();
        when(profile.profile().repoUrl()).thenReturn("https://github.com/other/repo");

        assertEquals(0, worker(() -> profile).pollOnce());

        verify(api, never()).claimFix(anyLong(), anyInt());
    }

    @Test
    void acceptsAProfileForTheSameRepositoryOverSsh() throws Exception {
        due(entry());
        when(config.getRepoUrl()).thenReturn("git@github.com:example/repo.git");

        assertEquals(1, worker(() -> profileSnapshot()).pollOnce());
    }

    @Test
    void acceptsAProfileForTheSameRepositoryOverSshWithAPort() throws Exception {
        due(entry());
        when(config.getRepoUrl()).thenReturn("ssh://git@github.com:22/example/repo.git");

        assertEquals(1, worker(() -> profileSnapshot()).pollOnce());
    }

    @Test
    void fetchesAndAppliesMtlsProfileMaterial() throws Exception {
        due(entry());
        RepoProfile profile = mtlsProfile(9L, List.of("b.example.com", "a.example.com"));
        EgressMtlsMaterial material = mock(EgressMtlsMaterial.class);
        when(material.hosts()).thenReturn(List.of("a.example.com", "b.example.com"));
        when(api.getRepoProfileMtls("7", "profile-id", 3, 9L)).thenReturn(material);
        SandboxConfig effective = mock(SandboxConfig.class);
        when(sandboxConfig.withRepoProfile(any(), anyString(), anyInt(), any(), any()))
            .thenReturn(effective);
        when(effective.withEgressMtls(material)).thenReturn(effective);
        EgressMtlsMaterial[] seen = new EgressMtlsMaterial[1];
        FixWorker worker = worker(() -> profileSnapshot(profile), new FixWorker.EnvironmentFactory() {
            @Override
            public FixWorker.Environment create(Path repoDir) {
                return environment;
            }

            @Override
            public FixWorker.Environment create(
                Path repoDir, Path cacheRoot, FixWorker.ResolvedProfile resolved) {
                seen[0] = resolved == null ? null : resolved.mtls();
                return environment;
            }
        });

        assertEquals(1, worker.pollOnce());

        assertSame(material, seen[0]);
    }

    @Test
    void skipsBeforeClaimWhenMtlsMaterialCannotBeFetched() throws Exception {
        due(entry());
        RepoProfile profile = mtlsProfile(9L);
        when(api.getRepoProfileMtls(anyString(), anyString(), anyInt(), anyLong()))
            .thenThrow(new IOException("mTLS backend down"));

        assertEquals(0, worker(() -> profileSnapshot(profile)).pollOnce());

        verify(api, never()).claimFix(anyLong(), anyInt());
    }

    @Test
    void skipsBeforeClaimWhenMtlsMaterialCannotBeApplied() throws Exception {
        due(entry());
        RepoProfile profile = mtlsProfile(9L);
        EgressMtlsMaterial material = mock(EgressMtlsMaterial.class);
        when(material.hosts()).thenReturn(List.of("api.example.com"));
        when(api.getRepoProfileMtls(anyString(), anyString(), anyInt(), anyLong()))
            .thenReturn(material);
        SandboxConfig effective = mock(SandboxConfig.class);
        when(sandboxConfig.withRepoProfile(any(), anyString(), anyInt(), any(), any()))
            .thenReturn(effective);
        when(effective.withEgressMtls(material))
            .thenThrow(new IllegalStateException("TLS mode is not terminate"));

        assertEquals(0, worker(() -> profileSnapshot(profile)).pollOnce());

        verify(api, never()).claimFix(anyLong(), anyInt());
    }

    @Test
    void skipsBeforeClaimWhenMtlsMaterialHostsDoNotMatch() throws Exception {
        due(entry());
        RepoProfile profile = mtlsProfile(9L, List.of("api.example.com"));
        EgressMtlsMaterial material = mock(EgressMtlsMaterial.class);
        when(material.hosts()).thenReturn(List.of("api.example.com", "extra.example.com"));
        when(api.getRepoProfileMtls(anyString(), anyString(), anyInt(), anyLong()))
            .thenReturn(material);

        assertEquals(0, worker(() -> profileSnapshot(profile)).pollOnce());

        verify(api, never()).claimFix(anyLong(), anyInt());
    }

    @Test
    void productionEnvironmentConfigAppliesProfileAndMtls() {
        SandboxConfig base = mock(SandboxConfig.class);
        SandboxConfig afterProfile = mock(SandboxConfig.class);
        SandboxConfig afterMtls = mock(SandboxConfig.class);
        RepoProfileSnapshot snapshot = profileSnapshot();
        EgressMtlsMaterial material = mock(EgressMtlsMaterial.class);
        Path cache = tempDir.resolve("cache");
        when(base.withRepoProfile(snapshot.profile(), "7", 3, tempDir, cache))
            .thenReturn(afterProfile);
        when(afterProfile.withEgressMtls(material)).thenReturn(afterMtls);

        assertSame(afterMtls, FixWorker.effectiveConfig(
            base, "7", tempDir, cache, snapshot, material));
        verify(afterProfile).withEgressMtls(material);
    }

    @Test
    void compatibilityEnvironmentFactoryRejectsMtlsProfiles() {
        FixWorker.EnvironmentFactory factory = repoDir -> environment;
        FixWorker.ResolvedProfile resolved = new FixWorker.ResolvedProfile(
            profileSnapshot(), mock(EgressMtlsMaterial.class));

        assertThrows(IOException.class, () -> factory.create(tempDir, tempDir, resolved));
    }

    @Test
    void skipsBeforeClaimWhenTheProfileCannotBeApplied() throws Exception {
        due(entry());
        when(sandboxConfig.withRepoProfile(any(), anyString(), anyInt(), any(), any()))
            .thenThrow(new IllegalStateException("origin CA requires terminate"));

        assertEquals(0, worker(() -> profileSnapshot()).pollOnce());

        verify(api, never()).claimFix(anyLong(), anyInt());
    }

    @Test
    void capsTheFixBudgetAtTheProfileMaxRoundMinutes() {
        RepoProfile profile = mock(RepoProfile.class);
        when(profile.maxRoundMinutes()).thenReturn(5);

        assertEquals(Duration.ofMinutes(5), FixWorker.fixBudget(30, profile));
        assertEquals(Duration.ofMinutes(30), FixWorker.fixBudget(30, null));
    }

    @Test
    void passesTheProfileAndCacheRootToTheEnvironmentFactory() throws Exception {
        due(entry());
        RepoProfileSnapshot snapshot = profileSnapshot();
        RepoProfileSnapshot[] seen = new RepoProfileSnapshot[1];
        EgressMtlsMaterial[] seenMtls = new EgressMtlsMaterial[1];
        Path[] cache = new Path[1];
        when(workspace.getCacheDir()).thenReturn(tempDir.resolve("cache"));
        FixWorker worker = worker(() -> snapshot, new FixWorker.EnvironmentFactory() {
            @Override
            public FixWorker.Environment create(Path repoDir) {
                return environment;
            }

            @Override
            public FixWorker.Environment create(
                Path repoDir, Path cacheRoot, FixWorker.ResolvedProfile profile) {
                seen[0] = profile == null ? null : profile.snapshot();
                seenMtls[0] = profile == null ? null : profile.mtls();
                cache[0] = cacheRoot;
                return environment;
            }
        });

        assertEquals(1, worker.pollOnce());

        assertSame(snapshot, seen[0]);
        assertNull(seenMtls[0]);
        assertEquals(tempDir.resolve("cache"), cache[0]);
    }

    @Test
    void logsTheDoneWarningReason() throws Exception {
        due(entry());
        when(api.finishHarnessRun(anyString(), anyString(), any(), any(), any()))
            .thenThrow(new IOException("backend down"))
            .thenThrow(new IOException("backend down"));

        Logger logger = (Logger) LoggerFactory.getLogger(FixWorker.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            assertEquals(1, worker().pollOnce());
        } finally {
            logger.detachAppender(appender);
        }

        assertTrue(appender.list.stream().anyMatch(event ->
            event.getFormattedMessage().contains("with warning")
                && event.getFormattedMessage().contains("finishRun(succeeded) failed")
                && event.getFormattedMessage().contains("backend down")),
            appender.list.toString());
        // D9: the run bookkeeping warning never blocks the hand-back.
        verify(api).completeFix(42L, "req-1", "commit1");
    }

    @Test
    void sendsThePlannedWorkspacePathBeforeCheckout() throws Exception {
        due(entry());
        // getRepoDir() is null until cloneExistingBranch prepares the workspace;
        // the run start happens first and must not send the string "null".
        when(workspace.getRepoDir()).thenReturn(null);

        assertEquals(1, worker().pollOnce());

        verify(api).startFixHarnessRun(
            eq(42L), eq("feat/filter"), eq(tempDir.toString()), isNull(), isNull(),
            eq(1), eq("req-1"), eq(SHA), isNull(), isNull());
    }

    @Test
    void readsTheQueueTicketStatusColumn() {
        Ticket ticket = FixWorker.ticket(entry(), 42L);

        assertEquals("in_progress", ticket.getStatus());
    }

    @Test
    void retriesOnceWhenThePublishAcknowledgementWasLost() throws Exception {
        due(entry());
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenThrow(new IOException("possibly_published: pushed commit1 to feat/filter"))
            .thenReturn("commit1");

        assertEquals(1, worker().pollOnce());

        verify(workspace, org.mockito.Mockito.times(2))
            .publishFastForward("commit1", "feat/filter", SHA);
        verify(api).finishHarnessRun("run-1", "succeeded", null, "commit1", null);
    }

    @Test
    void failsTheRunWhenTheGuardRejectsTheDiff() throws Exception {
        due(entry());
        doThrow(new IllegalStateException("Refusing to publish protected path: .env"))
            .when(publishingGuard).assertPublishable(any(DiffSummary.class), anyList());

        assertEquals(1, worker().pollOnce());

        verify(workspace, never()).commitStaged(anyString());
        verify(workspace, never()).publishFastForward(any(), any(), any());
        verify(api).finishHarnessRun(
            eq("run-1"), eq("failed"),
            org.mockito.ArgumentMatchers.contains("protected path"), isNull(), isNull());
        verify(workspace).cleanup();
    }

    @Test
    void refusesToPublishWithoutVerificationCommands() throws Exception {
        due(entry());
        when(verification.resolveCommands(any())).thenReturn(List.of());

        assertEquals(1, worker().pollOnce());

        verify(workspace, never()).stageFreshDiff();
        verify(api).finishHarnessRun(
            eq("run-1"), eq("failed"),
            org.mockito.ArgumentMatchers.contains("verification failed"), isNull(), isNull());
    }

    @Test
    void fingerprintsIdenticalVerificationFailures() throws Exception {
        due(entry());
        environment.failVerificationWith(
            new VerificationResult("npm test", 1, "AssertionError: boom", false));

        assertEquals(1, worker().pollOnce());

        verify(api).finishHarnessRun(
            eq("run-1"), eq("failed"),
            org.mockito.ArgumentMatchers.argThat(reason ->
                reason.contains("verification failed: command cmd=")
                    && reason.contains("exited 1")
                    && reason.contains("digest=")
                    && !reason.contains("npm test")),
            isNull(), isNull());
        verify(api).failFix(
            eq(42L), eq("req-1"),
            org.mockito.ArgumentMatchers.contains("digest="), anyInt());
    }

    @Test
    void hashesThePrePromptInstallFailureCommand() throws Exception {
        due(entry());
        environment.failInstallWith(
            new VerificationResult("npm ci", 1, "secret output", false));

        assertEquals(1, worker().pollOnce());

        verify(api).finishHarnessRun(
            eq("run-1"), eq("failed"),
            org.mockito.ArgumentMatchers.argThat(reason ->
                reason.contains("dependency install failed: cmd=")
                    && reason.contains("exited 1")
                    && reason.contains("digest=")
                    && !reason.contains("npm ci")
                    && !reason.contains("secret output")),
            isNull(), isNull());
        verify(api).failFix(
            eq(42L), eq("req-1"),
            org.mockito.ArgumentMatchers.contains("dependency install failed"), anyInt());
    }

    @Test
    void isolatesQueueFailuresFromTheBuildLoop() throws IOException {
        when(api.listFixQueue(7L, 1)).thenThrow(new IOException("backend down"));

        assertEquals(0, worker().pollOnce());
    }

    @Test
    void dropsAPermanentlyRejectedCompletion() throws Exception {
        due(entry());
        when(api.completeFix(42L, "req-1", "commit1"))
            .thenThrow(new ApiService.NonRetryableApiException("CONFLICT", "already completed"));
        FixWorker worker = worker();

        assertEquals(1, worker.pollOnce());
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, worker.pollOnce());

        verify(api, org.mockito.Mockito.times(1)).completeFix(42L, "req-1", "commit1");
    }

    @Test
    void keepsPendingCompletionsWhenTheWorkerIsRebuilt() throws Exception {
        due(entry());
        when(api.completeFix(42L, "req-1", "commit1"))
            .thenThrow(new IOException("backend down"))
            .thenReturn(Map.of("completed", true));
        FixWorker first = worker();
        assertEquals(1, first.pollOnce());

        // A provider refresh rebuilds the worker; unacknowledged completions
        // must survive the swap.
        FixWorker rebuilt = worker();
        rebuilt.inheritPendingState(first);
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, rebuilt.pollOnce());

        verify(api, org.mockito.Mockito.times(2)).completeFix(42L, "req-1", "commit1");
        verify(workspace, org.mockito.Mockito.times(1))
            .publishFastForward(anyString(), anyString(), anyString());
    }

    @Test
    void recordsAFailureForRequeueOrEscalation() throws Exception {
        due(entry());
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenThrow(new IOException("remote_head_moved: feat/filter is at abc"));

        assertEquals(1, worker().pollOnce());

        verify(api).failFix(eq(42L), eq("req-1"),
            org.mockito.ArgumentMatchers.contains("remote_head_moved"), eq(1));
        verify(api, never()).completeFix(anyLong(), anyString(), anyString());
    }

    @Test
    void retriesAFailureRecordThatCouldNotBeSent() throws Exception {
        due(entry());
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenThrow(new IOException("remote_head_moved: moved"));
        when(api.failFix(eq(42L), eq("req-1"), anyString(), anyInt()))
            .thenThrow(new IOException("backend down"))
            .thenReturn(Map.of("requeued", true));
        FixWorker worker = worker();

        assertEquals(1, worker.pollOnce());
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, worker.pollOnce());

        verify(api, org.mockito.Mockito.times(2))
            .failFix(eq(42L), eq("req-1"), anyString(), eq(1));
    }

    @Test
    void dropsAPermanentlyRejectedFailureRecord() throws Exception {
        due(entry());
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenThrow(new IOException("remote_head_moved: moved"));
        when(api.failFix(eq(42L), eq("req-1"), any(), anyInt()))
            .thenThrow(new ApiService.NonRetryableApiException("CONFLICT", "already recorded"));
        FixWorker worker = worker();

        assertEquals(1, worker.pollOnce());
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, worker.pollOnce());

        verify(api, org.mockito.Mockito.times(1))
            .failFix(eq(42L), eq("req-1"), any(), anyInt());
    }

    @Test
    void keepsPendingFailuresWhenTheWorkerIsRebuilt() throws Exception {
        due(entry());
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenThrow(new IOException("remote_head_moved: moved"));
        when(api.failFix(eq(42L), eq("req-1"), any(), anyInt()))
            .thenThrow(new IOException("backend down"))
            .thenReturn(Map.of("requeued", true));
        FixWorker first = worker();
        assertEquals(1, first.pollOnce());

        FixWorker rebuilt = worker();
        rebuilt.inheritPendingState(first);
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, rebuilt.pollOnce());

        verify(api, org.mockito.Mockito.times(2))
            .failFix(eq(42L), eq("req-1"), anyString(), eq(1));
    }

    @Test
    void supersedesAPendingFailureWhenANewAttemptStarts() throws Exception {
        due(entry());
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenThrow(new IOException("remote_head_moved: moved"));
        when(api.failFix(eq(42L), eq("req-1"), any(), anyInt()))
            .thenThrow(new IOException("backend down"))
            .thenThrow(new IOException("backend down"))
            .thenReturn(Map.of("requeued", true));
        FixWorker worker = worker();

        // First attempt fails and the failure record is not accepted.
        assertEquals(1, worker.pollOnce());
        // Next cycle retries the record (still failing), reclaims the request
        // and starts a new attempt; the stale failure must be dropped.
        assertEquals(1, worker.pollOnce());
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, worker.pollOnce());

        // 1 first attempt + 1 retry + 1 new attempt; no fourth retry of the
        // superseded failure.
        verify(api, org.mockito.Mockito.times(3))
            .failFix(eq(42L), eq("req-1"), any(), eq(1));
    }

    @Test
    void supersedesAPendingCompletionWhenANewAttemptStarts() throws Exception {
        due(entry());
        when(api.completeFix(42L, "req-1", "commit1"))
            .thenThrow(new IOException("backend down"))
            .thenThrow(new IOException("backend down"));
        when(workspace.publishFastForward(anyString(), anyString(), anyString()))
            .thenReturn("commit1")
            .thenThrow(new IOException("remote_head_moved: moved"));
        FixWorker worker = worker();

        // First attempt publishes but cannot complete: the head is pending.
        assertEquals(1, worker.pollOnce());
        // Next cycle retries the completion (still failing), then re-claims and
        // starts a new attempt; that attempt supersedes the old head.
        assertEquals(1, worker.pollOnce());
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, worker.pollOnce());

        verify(api, org.mockito.Mockito.times(2)).completeFix(42L, "req-1", "commit1");
        verify(api, org.mockito.Mockito.times(1))
            .failFix(eq(42L), eq("req-1"), any(), anyInt());
    }

    @Test
    void retriesACompletionThatFailsAfterPublishing() throws Exception {
        due(entry());
        when(api.completeFix(42L, "req-1", "commit1"))
            .thenThrow(new IOException("backend down"))
            .thenReturn(Map.of("completed", true));
        FixWorker worker = worker();

        assertEquals(1, worker.pollOnce());
        // Next cycle: the queue is empty (the backend still holds our lease),
        // and the deferred completion is retried before polling.
        when(api.listFixQueue(7L, 1)).thenReturn(List.of());
        assertEquals(0, worker.pollOnce());

        verify(api, org.mockito.Mockito.times(2)).completeFix(42L, "req-1", "commit1");
        verify(workspace, org.mockito.Mockito.times(1))
            .publishFastForward(anyString(), anyString(), anyString());
    }

    @Test
    void mapsFindingsAndTicketsFromTheQueueRow() {
        Ticket ticket = FixWorker.ticket(entry(), 42L);
        assertEquals(42L, ticket.getId());
        assertEquals("Add filter", ticket.getTitle());
        assertEquals("in_progress", ticket.getStatus());

        List<PromptBuilder.FixFinding> findings = FixWorker.findings(entry().get("findings"));
        assertEquals(1, findings.size());
        assertEquals("F1", findings.get(0).id());
        assertEquals("critical", findings.get(0).severity());
        assertEquals("src/App.java", findings.get(0).file());
        assertEquals(4, findings.get(0).line());
        assertEquals("Restore the filter", findings.get(0).suggestion());

        assertTrue(FixWorker.findings(null).isEmpty());
        assertTrue(FixWorker.findings("not a list").isEmpty());
    }

    @Test
    void mapsRequirementIdsFromTheQueueRow() {
        assertEquals(List.of("FR1", "NFR2"),
            FixWorker.requirementIds(java.util.Arrays.asList("FR1", "NFR2", " ", null)));
        assertTrue(FixWorker.requirementIds(null).isEmpty());
        assertTrue(FixWorker.requirementIds("not a list").isEmpty());
    }

    @Test
    void detectsAnAmbiguousPublish() {
        assertTrue(FixWorker.possiblyPublished(
            new IOException("possibly_published: pushed abc to x")));
        assertFalse(FixWorker.possiblyPublished(
            new IOException("remote_head_moved: x is at abc")));
        assertFalse(FixWorker.possiblyPublished(new IOException((String) null)));
    }

    private static final class FakeEnv implements FixWorker.Environment {
        private final List<String> installCommands = new ArrayList<>();
        private final List<String> reinstallCommands = new ArrayList<>();
        private final List<String> verificationCommands = new ArrayList<>();
        private final List<List<String>> runs = new ArrayList<>();
        private final List<Duration> timeouts = new ArrayList<>();
        private VerificationResult verificationFailure;
        private VerificationResult installFailure;
        private boolean closed;

        void failVerificationWith(VerificationResult failure) {
            this.verificationFailure = failure;
        }

        void failInstallWith(VerificationResult failure) {
            this.installFailure = failure;
        }

        @Override
        public SandboxBashBridge bridge() {
            return null;
        }

        @Override
        public List<VerificationResult> run(List<String> commands, Duration timeout) {
            runs.add(List.copyOf(commands));
            timeouts.add(timeout);
            if (commands.equals(List.of("npm ci"))) {
                if (installCommands.isEmpty()) {
                    installCommands.addAll(commands);
                } else {
                    reinstallCommands.addAll(commands);
                }
            } else {
                verificationCommands.addAll(commands);
            }
            List<VerificationResult> results = new ArrayList<>();
            for (String command : commands) {
                if (installFailure != null
                    && installFailure.command().equals(command)) {
                    results.add(installFailure);
                } else if (verificationFailure != null
                    && verificationFailure.command().equals(command)) {
                    results.add(verificationFailure);
                } else {
                    results.add(new VerificationResult(command, 0, "ok", false));
                }
            }
            return results;
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    private static final class FakeHarness implements HarnessClient {
        private static final ObjectMapper MAPPER = new ObjectMapper();
        private Consumer<HarnessEvent> listener;
        private String prompt = "";

        @Override
        public void start(Path workspace) {
        }

        @Override
        public String createSession(String title) {
            return "ses_fix";
        }

        @Override
        public void sendPrompt(String sessionId, String prompt) {
            this.prompt = prompt;
            ObjectNode text = MAPPER.createObjectNode();
            text.put("type", "message.part.updated");
            ObjectNode part = text.putObject("properties").putObject("part");
            part.put("id", "p1");
            part.put("messageID", "msg1");
            part.put("type", "text");
            part.put("text", "done");
            listener.accept(HarnessEvent.of("message.part.updated", text));

            ObjectNode idle = MAPPER.createObjectNode();
            idle.put("type", "session.idle");
            idle.putObject("properties").put("sessionID", "ses_fix");
            listener.accept(HarnessEvent.of("session.idle", idle));
        }

        @Override
        public void subscribe(String sessionId, Consumer<HarnessEvent> listener) {
            this.listener = listener;
        }

        @Override
        public DiffSummary getDiff(String sessionId) {
            return DiffSummary.empty();
        }

        @Override
        public boolean isHealthy() {
            return true;
        }

        @Override
        public void close() {
        }
    }
}
