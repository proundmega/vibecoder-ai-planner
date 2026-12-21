package com.vibecode.agent.harness;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JenkinsfileCiCleanupTest {

    private static final Path JENKINSFILE = Path.of("..", "Jenkinsfile")
        .toAbsolutePath().normalize();
    private static final Path CLEANUP_PIPELINE = Path.of("..", "Jenkinsfile.cleanup")
        .toAbsolutePath().normalize();

    @Test
    void fr1TeardownRunsBeforeCleanWsInPostAlways() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        int post = text.lastIndexOf("post {");
        assertTrue(post > 0, "Jenkinsfile has no post block");
        int always = text.indexOf("always {", post);
        int cleanup = text.indexOf("cleanup {", post);
        int cleanWs = text.indexOf("cleanWs()", post);
        int teardown = text.indexOf("jenkins-docker-cleanup.sh", post);
        assertTrue(always > post, "post has no always block");
        assertTrue(cleanup > always, "cleanWs is not in the cleanup condition");
        assertTrue(cleanWs > cleanup, "cleanWs is not after the cleanup condition");
        assertTrue(teardown > always && teardown < cleanWs,
            "teardown must run in always before cleanWs");
        assertFalse(text.substring(post).contains("success {"),
            "the old success-only cleanup is still present");
    }

    @Test
    void fr2SupervisorAndComposeBuildsCarryCiLabels() throws IOException {
        String jenkinsfile = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(jenkinsfile.contains("com.vibecode.ci.build"),
            "supervisor CI label is missing");
        for (String file : new String[] {
            "../docker-compose.yml", "../docker-compose.test.yml", "../docker-compose.e2e.yml"
        }) {
            String text = Files.readString(Path.of(file).toAbsolutePath().normalize(),
                StandardCharsets.UTF_8);
            assertTrue(text.contains("x-ci-labels"), file + " has no CI label anchor");
            assertTrue(text.contains("labels: *ci-labels"), file + " has no CI labels");
        }
        String compose = Files.readString(
            Path.of("../docker-compose.yml").toAbsolutePath().normalize(),
            StandardCharsets.UTF_8);
        assertTrue(compose.contains("labels: *ci-labels"),
            "Compose network/volume labels are missing");
    }

    @Test
    void fr5PostCleanupUsesPipelineDaemonVariable() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(text.contains("sh(script:"), "no sh(returnStdout) capture");
        assertTrue(text.contains("returnStdout: true"),
            "the daemon capture must use returnStdout");
        assertTrue(text.contains("env.CI_DOCKER_HOST"));
        assertTrue(text.contains("env.CI_DOCKER_DAEMON_ID"));
        assertTrue(text.contains("--compose-project"));
        assertTrue(text.contains("--build-images"));
        assertTrue(text.contains("--job \"\\$VIBECODE_CI_JOB\""),
            "post cleanup must be scoped to the Jenkins job without shell quoting the raw name");
        assertFalse(text.contains("target/ci-docker-daemon.env"),
            "the workspace daemon file must not be used");
    }

    @Test
    void fr1ComposeProjectNameIncludesJobIdentity() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(text.contains("JOB_SLUG"), "no job slug for the Compose project");
        assertTrue(text.contains("JOB_NAME"), "job slug does not use the Jenkins job name");
        assertTrue(text.contains("JOB_NAME.hashCode()"),
            "job slug has no collision-breaking hash");
        assertTrue(text.contains("-${JOB_SLUG}-${BUILD_NUMBER}"),
            "Compose project name is not job+build scoped");
    }

    @Test
    void fr1JobSlugDisambiguatesCollidingSanitizedNames() {
        assertNotEquals(jobSlug("team/a"), jobSlug("team-a"));
        assertNotEquals(jobSlug("Job"), jobSlug("job"));
        assertNotEquals(jobSlug("foo bar"), jobSlug("foo-bar"));
    }

    private static String jobSlug(String jobName) {
        // Mirrors the Jenkinsfile expression: sanitize, then append the raw
        // name's hash so distinct names cannot collapse to one project.
        return "ci-"
            + jobName.toLowerCase()
                .replaceAll("[^a-z0-9-]", "-")
                .replaceAll("-+", "-")
                .replaceAll("^-|-$", "")
            + "-" + jobName.hashCode();
    }

    @Test
    void fr1CleanWsRunsInPostCleanup() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        int post = text.lastIndexOf("post {");
        int cleanup = text.indexOf("cleanup {", post);
        int cleanWs = text.indexOf("cleanWs()", cleanup);
        assertTrue(cleanup > post, "cleanup condition is missing");
        assertTrue(cleanWs > cleanup, "cleanWs is not inside cleanup");
    }

    @Test
    void fr1SmokeFailureHookAndCiLabels() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(text.contains("CI_SMOKE_FAIL"), "CI_SMOKE_FAIL is missing");
        assertTrue(text.contains("com.vibecode.ci.build"), "CI build label is missing");
        assertTrue(text.contains("vibecode-agent:${BUILD_NUMBER}"),
            "supervisor build-unique tag is missing");
        assertTrue(text.contains("SANDBOX_IT_BUILD_TAG"),
            "sandbox build-unique tag is missing");
    }

    @Test
    void nfr4RunbookDocumentsTheSameDefaults() throws IOException {
        String runbook = Files.readString(
            Path.of("../planning/DONE/bp-135-ci-docker-resource-cleanup/05_RUNBOOK.md")
                .toAbsolutePath().normalize(), StandardCharsets.UTF_8);
        assertTrue(runbook.contains("CI_IMAGE_GRACE_HOURS"));
        assertTrue(runbook.contains("CI_CONTAINER_GRACE_HOURS"));
        assertTrue(runbook.contains("CI_BUILD_GRACE_HOURS"));
        String readme = Files.readString(
            Path.of("../README.md").toAbsolutePath().normalize(), StandardCharsets.UTF_8);
        assertTrue(readme.contains("CI_IMAGE_GRACE_HOURS"));
    }

    @Test
    void nfr5NoWorkspaceDaemonFileIsTrusted() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertFalse(text.contains("target/ci-docker-daemon.env"),
            "the Jenkinsfile must not trust a workspace daemon file");
    }

    @Test
    void fr5CypressTeardownRetainsImageForCache() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        int cypress = text.indexOf("stage('Cypress')");
        int sandbox = text.indexOf("stage('Sandbox Integration')", cypress);
        assertTrue(cypress > 0 && sandbox > cypress, "Cypress stage block not found");
        String block = text.substring(cypress, sandbox);
        assertTrue(block.contains("down -v --remove-orphans"), block);
        assertFalse(block.contains("--rmi local"), block);

        String cleanup = Files.readString(CLEANUP_PIPELINE, StandardCharsets.UTF_8);
        assertTrue(cleanup.contains("--orphans"), cleanup);
        assertTrue(cleanup.contains("CI_IMAGE_GRACE_HOURS"), cleanup);

        String script = Files.readString(
            Path.of("scripts", "jenkins-docker-cleanup.sh"), StandardCharsets.UTF_8);
        assertTrue(script.contains("old Compose project image for build"), script);
    }

    @Test
    void docsOnlyFastPathIsWired() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(text.contains("stage('Classify Changes')"),
            "change classification stage is missing");
        assertTrue(text.contains("stage('Planning Check')"),
            "planning check stage is missing");
        assertTrue(text.contains("stage('Docs Check')"),
            "docs-only check stage is missing");
        assertTrue(text.contains("scripts/ci-docs-only.sh"),
            "docs-only classifier is not invoked");
        assertTrue(text.contains("--no-renames"),
            "change classification must not collapse renames");
        assertTrue(text.contains("env.DOCS_ONLY"),
            "DOCS_ONLY is not set");
        assertTrue(text.contains("when { expression { env.DOCS_ONLY != 'true' } }"),
            "heavy stages do not skip docs-only PRs");
        int guards = text.split(
            "when \\{ expression \\{ env.DOCS_ONLY != 'true' \\} \\}", -1).length - 1;
        assertTrue(guards >= 7, "expected the heavy-stage guards, found " + guards);
        assertTrue(text.contains("node planning/check-planning.js"),
            "planning check is missing");
        assertTrue(text.contains("node planning/check-templates.js"),
            "planning template check is missing");
        assertTrue(text.contains("git diff --check"),
            "docs-only whitespace check is missing");
        assertTrue(text.contains("Change classification failed"),
            "classification failure fallback is missing");
        assertTrue(text.contains("env.DOCS_ONLY = 'false'"),
            "classification failure must run the full pipeline");
    }

    @Test
    void vitestWorkerCapIsWired() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(text.contains("string(name: 'VITEST_MAX_WORKERS', defaultValue: '4'"),
            "Vitest worker parameter or its 4-worker default is missing");
        assertTrue(text.contains("params.VITEST_MAX_WORKERS"),
            "Vitest worker parameter is not read");
        assertTrue(text.contains("--maxWorkers="),
            "Vitest worker cap is not passed to the test command");
        assertTrue(text.contains("--minWorkers=1"),
            "Vitest minimum worker must be pinned below the cap");
    }

    @Test
    void registrySmokePushIsOptInAndUsesFixedTrustedRegistry() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(text.contains("booleanParam(name: 'REGISTRY_SMOKE_PUSH', defaultValue: false"),
            "registry smoke push must be opt-in");
        assertFalse(text.contains("string(name: 'REGISTRY_CREDENTIALS_ID'"),
            "registry credential ID must not be a build parameter");
        assertFalse(text.contains("string(name: 'REGISTRY_URL'"),
            "registry URL must not be a build parameter");
        assertFalse(text.contains("string(name: 'REGISTRY_REPOSITORY'"),
            "registry repository must not be a build parameter");
        assertFalse(text.contains("params.REGISTRY_CREDENTIALS_ID"),
            "registry credential ID must not be read from build parameters");
        assertFalse(text.contains("params.REGISTRY_URL"),
            "registry URL must not be read from build parameters");
        assertFalse(text.contains("params.REGISTRY_REPOSITORY"),
            "registry repository must not be read from build parameters");
        assertTrue(text.contains("stage('Registry Smoke Push')"),
            "registry smoke push stage is missing");
        int stage = text.indexOf("stage('Registry Smoke Push')");
        int nextStage = text.indexOf("stage('Cypress')", stage);
        assertTrue(stage > 0 && nextStage > stage,
            "registry smoke push must run after Checks and before Cypress");
        String block = text.substring(stage, nextStage);
        assertTrue(block.contains("env.DOCS_ONLY != 'true' && params.REGISTRY_SMOKE_PUSH"),
            "registry smoke push must stay opt-in and skip docs-only builds");
        assertTrue(block.contains("def registryUrl = '192.168.3.51:3300'"),
            "registry host must be the fixed trusted Gitea registry");
        assertTrue(block.contains("def registryRepository = 'gitadmin/vibecode-agent'"),
            "registry repository must be fixed instead of user-controlled");
        assertTrue(block.contains("withCredentials([usernamePassword("),
            "registry push must bind a Jenkins username/password credential");
        assertTrue(block.contains("credentialsId: 'gitea-registry'"),
            "registry push must bind the fixed gitea-registry credential ID");
        assertFalse(block.contains("credentialsId: credsId"),
            "registry push must not bind a caller-selected credential ID");
        assertTrue(block.contains("usernameVariable: 'REGISTRY_USER'"),
            "registry push must bind the username variable");
        assertTrue(block.contains("passwordVariable: 'REGISTRY_PASSWORD'"),
            "registry push must bind the password variable");
        assertTrue(block.contains("--password-stdin"),
            "registry login must pass the token via stdin");
        assertTrue(block.contains("export DOCKER_CONFIG=\"$cfg\""),
            "registry credentials must use a temporary Docker config");
        assertTrue(block.contains("smoke-${BUILD_NUMBER}"),
            "smoke image must use a build-unique tag");
        assertTrue(block.contains("docker push \"$image\""),
            "registry smoke push command is missing");
        assertFalse(block.contains("REGISTRY_PASSWORD="),
            "registry password must not be embedded in the Jenkinsfile");
    }

    @Test
    void registryReleasePackageIsOptInAndArchivesDeployZip() throws IOException {
        String text = Files.readString(JENKINSFILE, StandardCharsets.UTF_8);
        assertTrue(text.contains("booleanParam(name: 'REGISTRY_RELEASE', defaultValue: false"),
            "registry release must be opt-in");
        assertTrue(text.contains("string(name: 'RELEASE_TAG', defaultValue: ''"),
            "release tag parameter is missing");
        assertFalse(text.contains("string(name: 'REGISTRY_CREDENTIALS_ID'"),
            "release credential ID must not be a build parameter");
        assertFalse(text.contains("string(name: 'REGISTRY_URL'"),
            "release registry URL must not be a build parameter");
        assertFalse(text.contains("string(name: 'REGISTRY_NAMESPACE'"),
            "release registry namespace must not be a build parameter");
        assertFalse(text.contains("params.REGISTRY_CREDENTIALS_ID"),
            "release credential ID must not be read from build parameters");
        assertFalse(text.contains("params.REGISTRY_URL"),
            "release registry URL must not be read from build parameters");
        assertFalse(text.contains("params.REGISTRY_NAMESPACE"),
            "release registry namespace must not be read from build parameters");
        int stage = text.indexOf("stage('Registry Release Package')");
        assertTrue(stage > 0, "registry release stage is missing");
        String block = text.substring(stage);
        assertTrue(block.contains("nodejs('Node')"),
            "registry release must run with the Node tool on PATH");
        assertTrue(block.contains("env.DOCS_ONLY != 'true' && params.REGISTRY_RELEASE"),
            "registry release must stay opt-in and skip docs-only builds");
        assertTrue(block.contains("def registryUrl = '192.168.3.51:3300'"),
            "release registry host must be the fixed trusted Gitea registry");
        assertTrue(block.contains("def namespace = 'gitadmin'"),
            "release registry namespace must be fixed instead of user-controlled");
        assertTrue(block.contains("releaseTag ==~ /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/"),
            "release tag must be validated against the safe tag allowlist");
        assertTrue(block.contains("withCredentials([usernamePassword("),
            "registry release must bind a Jenkins username/password credential");
        assertTrue(block.contains("credentialsId: 'gitea-registry'"),
            "registry release must bind the fixed gitea-registry credential ID");
        assertFalse(block.contains("credentialsId: credsId"),
            "registry release must not bind a caller-selected credential ID");
        assertTrue(block.contains("--password-stdin"),
            "registry login must pass the token via stdin");
        assertTrue(block.contains("bash scripts/publish-release.sh \"$@\""),
            "registry release must invoke the release packaging script");
        assertTrue(block.contains("archiveArtifacts artifacts: 'dist/release/*.zip'"),
            "deployment package ZIP must be archived as a build artifact");
        assertFalse(block.contains("REGISTRY_PASSWORD="),
            "registry password must not be embedded in the Jenkinsfile");
    }

    @Test
    void nfr1ScheduledCleanupDefaultsToDryRun() throws IOException {
        String text = Files.readString(CLEANUP_PIPELINE, StandardCharsets.UTF_8);
        assertTrue(text.contains("booleanParam(name: 'DRY_RUN', defaultValue: true"));
        assertTrue(text.contains("ENABLE_DESTRUCTIVE_CLEANUP"));
        assertTrue(text.contains("destructive cleanup requires"));
    }

    @Test
    void fr5ScheduledJobPinsNodeAndDaemon() throws IOException {
        String text = Files.readString(CLEANUP_PIPELINE, StandardCharsets.UTF_8);
        assertTrue(text.contains("agent { label 'vibecode-ci-docker' }"),
            "scheduled job is not pinned to the dedicated node");
        assertTrue(text.contains("cron('H */6 * * *')"), "cron trigger is missing");
        assertTrue(text.contains("--orphans"), "scheduled job does not run orphans");
        assertTrue(text.contains("CI_DOCKER_HOST"));
        assertTrue(text.contains("CI_DOCKER_DAEMON_ID"));
        assertTrue(text.matches("(?s).*string\\(name: 'CI_DOCKER_HOST', defaultValue: '[^']+'.*"),
            "scheduled cleanup needs a non-empty CI_DOCKER_HOST default");
        assertTrue(text.matches("(?s).*string\\(name: 'CI_DOCKER_DAEMON_ID', defaultValue: '[^']+'.*"),
            "scheduled cleanup needs a non-empty CI_DOCKER_DAEMON_ID default");
        assertFalse(text.contains("--job"),
            "the scheduled GC must stay job-agnostic");
    }
}
