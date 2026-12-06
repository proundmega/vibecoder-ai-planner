package com.vibecode.agent.harness;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LockfileRegeneratorTest {

    @TempDir
    Path root;

    @Test
    void plansTheRootAndNestedPackageLocks() throws Exception {
        Files.createDirectory(root.resolve("frontend"));
        List<LockfileRegenerator.Plan> plans = LockfileRegenerator.plan(root, List.of(
            "package-lock.json", "frontend/package-lock.json"));

        assertEquals(2, plans.size());
        assertEquals(root.resolve("package-lock.json").normalize(), plans.get(0).path());
        assertEquals(LockfileRegenerator.NPM_COMMAND, plans.get(0).command());
        assertEquals(root.resolve("frontend/package-lock.json").normalize(),
            plans.get(1).path());
        assertEquals("cd frontend && " + LockfileRegenerator.NPM_COMMAND,
            plans.get(1).command());
    }

    @Test
    void quotesAPackageDirectoryWithSpaces() throws Exception {
        Files.createDirectory(root.resolve("app dir"));
        List<LockfileRegenerator.Plan> plans = LockfileRegenerator.plan(
            root, List.of("app dir/package-lock.json"));

        assertEquals("cd 'app dir' && " + LockfileRegenerator.NPM_COMMAND,
            plans.get(0).command());
    }

    @Test
    void ignoresUnsupportedLockfilesManifestsAndEscapes() throws Exception {
        List<LockfileRegenerator.Plan> plans = LockfileRegenerator.plan(root, List.of(
            "yarn.lock",
            "package-lock.json.bak",
            "package.json",
            "src/App.java",
            "/etc/package-lock.json",
            "../outside/package-lock.json",
            "a/../../outside/package-lock.json"
        ));

        assertTrue(plans.isEmpty(), plans.toString());
    }

    @Test
    void deduplicatesTheSamePath() throws Exception {
        List<LockfileRegenerator.Plan> plans = LockfileRegenerator.plan(
            root, List.of("package-lock.json", "./package-lock.json"));

        assertEquals(1, plans.size());
    }

    @Test
    void deletesTheConflictedLockfileBeforeRunningTheCommand() throws Exception {
        Path lockfile = root.resolve("package-lock.json");
        Files.writeString(lockfile, "<<<<<<< HEAD\n");
        List<List<String>> runs = new ArrayList<>();

        List<VerificationResult> results = LockfileRegenerator.regenerate(
            root,
            List.of("package-lock.json"),
            Duration.ofSeconds(5),
            (commands, timeout) -> {
                runs.add(List.copyOf(commands));
                assertFalse(Files.exists(lockfile),
                    "the conflicted lockfile must be removed before regeneration");
                assertEquals(Duration.ofSeconds(5), timeout);
                return List.of(new VerificationResult(
                    LockfileRegenerator.NPM_COMMAND, 0, "ok", false));
            });

        assertEquals(List.of(List.of(LockfileRegenerator.NPM_COMMAND)), runs);
        assertEquals(1, results.size());
    }

    @Test
    void runsNothingWhenNoManagedLockfileConflicted() throws Exception {
        List<String> commands = LockfileRegenerator.regenerate(
            root,
            List.of("src/App.java", "yarn.lock"),
            Duration.ofSeconds(5),
            (runs, timeout) -> {
                throw new AssertionError("no command should run");
            }).stream().map(VerificationResult::command).toList();

        assertTrue(commands.isEmpty());
    }

    @Test
    void refusesASymlinkedParentAndLeavesTheOutsideFileAlone() throws Exception {
        Path outside = Files.createTempDirectory("fg109-outside");
        Path outsideLockfile = outside.resolve("package-lock.json");
        Files.writeString(outsideLockfile, "{}");
        Files.createSymbolicLink(root.resolve("frontend"), outside);
        List<String> runs = new ArrayList<>();

        IOException error = assertThrows(IOException.class, () ->
            LockfileRegenerator.regenerate(
                root, List.of("frontend/package-lock.json"), Duration.ofSeconds(5),
                (commands, timeout) -> {
                    runs.addAll(commands);
                    return List.of();
                }));

        assertTrue(error.getMessage().contains("lockfile_regeneration_refused"),
            error.getMessage());
        assertTrue(Files.exists(outsideLockfile), "the outside file must survive");
        assertTrue(runs.isEmpty(), "no command may run for a refused path");
        Files.deleteIfExists(outsideLockfile);
        Files.deleteIfExists(outside);
    }

    @Test
    void refusesASymlinkedParentThatStaysInsideTheWorkspace() throws Exception {
        Path real = Files.createDirectory(root.resolve("real"));
        Files.writeString(real.resolve("package-lock.json"), "{}");
        Files.createSymbolicLink(root.resolve("alias"), real);

        IOException error = assertThrows(IOException.class, () ->
            LockfileRegenerator.regenerate(
                root, List.of("alias/package-lock.json"), Duration.ofSeconds(5),
                (commands, timeout) -> List.of()));

        assertTrue(error.getMessage().contains("symlinked parent"), error.getMessage());
    }

    @Test
    void refusesADirectoryTarget() throws Exception {
        Files.createDirectory(root.resolve("package-lock.json"));

        IOException error = assertThrows(IOException.class, () ->
            LockfileRegenerator.regenerate(
                root, List.of("package-lock.json"), Duration.ofSeconds(5),
                (commands, timeout) -> List.of()));

        assertTrue(error.getMessage().contains("directory"), error.getMessage());
    }

    @Test
    void refusesASymlinkedLockfile() throws Exception {
        Path target = root.resolve("real-lock.json");
        Files.writeString(target, "{}");
        Path link = root.resolve("package-lock.json");
        Files.createSymbolicLink(link, target);

        IOException error = assertThrows(IOException.class, () ->
            LockfileRegenerator.regenerate(
                root, List.of("package-lock.json"), Duration.ofSeconds(5),
                (commands, timeout) -> List.of()));

        assertTrue(error.getMessage().contains("lockfile_regeneration_refused"),
            error.getMessage());
    }

    @Test
    void identifiesOnlyTheSupportedBasename() {
        assertTrue(LockfileRegenerator.isManaged("package-lock.json"));
        assertTrue(LockfileRegenerator.isManaged("frontend/package-lock.json"));
        assertFalse(LockfileRegenerator.isManaged("yarn.lock"));
        assertFalse(LockfileRegenerator.isManaged("package-lock.json.bak"));
        assertFalse(LockfileRegenerator.isManaged("a\\package-lock.json"),
            "a literal backslash is not a path separator on Linux");
        assertFalse(LockfileRegenerator.isManaged(null));
    }
}
