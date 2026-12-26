package com.vibecode.agent.harness;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PublishingGuardTest {

    private final PublishingGuard guard = new PublishingGuard(
        List.of(".env*", "**/.env*", "Jenkinsfile", "**/Jenkinsfile",
            ".github/**", "**/.github/**", "**/secrets/**"));

    private DiffSummary diff(String... paths) {
        return new DiffSummary(
            java.util.Arrays.stream(paths)
                .map(path -> new DiffSummary.ChangedFile(path, "modified"))
                .toList(),
            10,
            2
        );
    }

    @Test
    void allowsNormalDiff() {
        assertDoesNotThrow(() -> guard.assertPublishable(diff("src/App.java", "README.md")));
    }

    @Test
    void rejectsEmptyDiff() {
        assertThrows(IllegalStateException.class, () -> guard.assertPublishable(DiffSummary.empty()));
        assertThrows(IllegalStateException.class, () -> guard.assertPublishable(null));
    }

    @Test
    void rejectsProtectedPaths() {
        for (String path : List.of(
            ".env",
            ".env.local",
            "backend/.env",
            "backend/.env.local",
            "Jenkinsfile",
            ".github/workflows/ci.yml",
            ".github/actions/build/action.yml",
            "backend/secrets/token.txt",
            "secrets/nested/key"
        )) {
            IllegalStateException error = assertThrows(
                IllegalStateException.class,
                () -> guard.assertPublishable(diff(path)),
                "Expected " + path + " to be protected"
            );
            assertTrue(error.getMessage().contains(path));
        }
    }

    @Test
    void rejectsProtectedPathWhenOnlyTheOldPathRemains() {
        DiffSummary renamed = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("Jenkinsfile", "deleted"),
                new DiffSummary.ChangedFile("docs/old-jenkins.txt", "added")
            ), 1, 1);

        assertThrows(IllegalStateException.class, () -> guard.assertPublishable(renamed));
    }

    @Test
    void rejectsControlCharactersInPaths() {
        DiffSummary newline = new DiffSummary(
            List.of(new DiffSummary.ChangedFile(".github/workflows/evil\n.yml", "added")),
            1, 0);

        assertThrows(IllegalStateException.class, () -> guard.assertPublishable(newline));
    }

    @Test
    void allowsEnvExampleFiles() {
        assertDoesNotThrow(() -> guard.assertPublishable(diff(
            ".env.example", "backend/.env.example", "frontend/.env.example")));
    }

    @Test
    void rejectsTooManyFiles() {
        String[] paths = new String[51];
        for (int i = 0; i < paths.length; i++) {
            paths[i] = "src/File" + i + ".java";
        }

        assertThrows(IllegalStateException.class, () -> guard.assertPublishable(diff(paths)));
    }

    @Test
    void rejectsTooManyLines() {
        DiffSummary huge = new DiffSummary(
            List.of(new DiffSummary.ChangedFile("src/App.java", "modified")),
            1_500,
            600
        );

        assertThrows(IllegalStateException.class, () -> guard.assertPublishable(huge));
    }

    @Test
    void rejectsOversizedBinaryDiffByBytes() {
        PublishingGuard byteGuard = new PublishingGuard(
            List.of(), 50, 2_000, 10);
        DiffSummary binary = new DiffSummary(
            List.of(new DiffSummary.ChangedFile("fixture.bin", "added")),
            0, 0, 11);

        assertThrows(IllegalStateException.class, () -> byteGuard.assertPublishable(binary));
    }

    @Test
    void configurableLimitsAllowLegitimateLargeDiffs() {
        PublishingGuard larger = new PublishingGuard(List.of(), 100, 5_000, 1_000_000);
        String[] paths = new String[80];
        for (int i = 0; i < paths.length; i++) {
            paths[i] = "src/File" + i + ".java";
        }

        assertDoesNotThrow(() -> larger.assertPublishable(diff(paths)));
    }

    @Test
    void rejectsNormalizedDuplicateAliasPathsBeforePublish() {
        DiffSummary aliases = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("src/color-mode.js", "added"),
                new DiffSummary.ChangedFile("src/colormode.js", "added")
            ), 4, 0);

        IllegalStateException error = assertThrows(
            IllegalStateException.class, () -> guard.assertPublishable(aliases));

        assertTrue(error.getMessage().contains("duplicate alias paths"), error.getMessage());
        assertTrue(error.getMessage().contains("src/color-mode.js"), error.getMessage());
        assertTrue(error.getMessage().contains("src/colormode.js"), error.getMessage());
    }

    @Test
    void detectsCaseAndSeparatorVariantsOfTheSameModule() {
        for (List<String> paths : List.of(
            List.of("src/dark-mode.js", "src/dark_mode.js"),
            List.of("src/dark-mode.js", "src/DarkMode.js"),
            List.of("src/Color_Mode.ts", "src/color-mode.ts")
        )) {
            DiffSummary aliases = new DiffSummary(
                paths.stream()
                    .map(path -> new DiffSummary.ChangedFile(path, "added"))
                    .toList(),
                2, 0
            );
            assertThrows(IllegalStateException.class, () -> guard.assertPublishable(aliases));
        }
    }

    @Test
    void rejectsANewAliasAgainstAnExistingTreeFile() {
        DiffSummary added = new DiffSummary(
            List.of(new DiffSummary.ChangedFile("src/darkmode.js", "added")), 2, 0);

        IllegalStateException error = assertThrows(
            IllegalStateException.class,
            () -> guard.assertPublishable(
                added, List.of("README.md", "src/dark-mode.js", "src/darkmode.js")));

        assertTrue(error.getMessage().contains("src/dark-mode.js"), error.getMessage());
        assertTrue(error.getMessage().contains("src/darkmode.js"), error.getMessage());
    }

    @Test
    void allowsPreExistingAliasPairsAndUnrelatedCanonicalFiles() {
        DiffSummary edit = new DiffSummary(
            List.of(new DiffSummary.ChangedFile("README.md", "modified")), 1, 1);

        assertDoesNotThrow(() -> guard.assertPublishable(
            edit, List.of("README.md", "src/dark-mode.js", "src/darkmode.js")));

        DiffSummary canonical = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("src/color-mode.js", "modified"),
                new DiffSummary.ChangedFile("src/color-picker.js", "modified")
            ), 2, 0);
        assertDoesNotThrow(() -> guard.assertPublishable(canonical, List.of(
            "src/color-mode.js", "src/color-picker.js")));
    }

    @Test
    void treatsDifferentDirectoriesExtensionsAndExtensionlessNamesAsDistinct() {
        assertDoesNotThrow(() -> guard.assertPublishable(diff(
            "a/color-mode.js", "b/colormode.js", "src/colormode.ts", "Makefile", "make_file")));

        DiffSummary added = new DiffSummary(
            List.of(
                new DiffSummary.ChangedFile("src/color-mode.js", "added"),
                new DiffSummary.ChangedFile("src/colormode.ts", "added"),
                new DiffSummary.ChangedFile(".gitignore", "added"),
                new DiffSummary.ChangedFile("gitignore", "added")
            ), 2, 0);
        assertDoesNotThrow(() -> guard.assertPublishable(added));
    }
}
