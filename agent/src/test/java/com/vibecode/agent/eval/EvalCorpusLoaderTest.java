package com.vibecode.agent.eval;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EvalCorpusLoaderTest {

    private final EvalCorpusLoader loader = new EvalCorpusLoader();

    @Test
    void fr1_loadsValidCorpusSortedByIdAndRepeatably() throws IOException {
        Path corpus = fixturePath("eval/corpus/valid");

        List<EvalTaskManifest> manifests = loader.load(corpus);

        assertEquals(List.of("001-fix-null-update", "002-add-regression-test"),
            manifests.stream().map(EvalTaskManifest::id).toList());
        assertEquals("main", manifests.get(0).baseBranch());
        assertEquals("release/1.x", manifests.get(1).baseBranch());
        assertEquals(manifests, loader.load(corpus));
    }

    @Test
    void fr1_sortsByIdRegardlessOfDirectoryNames(@TempDir Path tempDir) throws IOException {
        writeTask(tempDir.resolve("z-dir"), "aaa-task");
        writeTask(tempDir.resolve("a-dir"), "zzz-task");
        writeTask(tempDir.resolve("m-dir"), "mmm-task");

        List<EvalTaskManifest> manifests = loader.load(tempDir);

        assertEquals(List.of("aaa-task", "mmm-task", "zzz-task"),
            manifests.stream().map(EvalTaskManifest::id).toList());
    }

    @Test
    void fr1_rejectsDuplicateTaskIds() throws IOException {
        Path corpus = fixturePath("eval/corpus/invalid/duplicate-id");

        EvalTaskManifest.InvalidManifestException error = assertThrows(
            EvalTaskManifest.InvalidManifestException.class,
            () -> loader.load(corpus));

        assertTrue(error.getMessage().contains("Duplicate eval task id 'duplicate-task'"),
            error.getMessage());
        assertTrue(error.getMessage().contains("001"),
            error.getMessage());
        assertTrue(error.getMessage().contains("002"),
            error.getMessage());
    }

    @Test
    void nfr5_rejectsInvalidManifestFixtures() throws IOException {
        assertFixtureError("invalid/floating-sha", "base_sha must be a full 40-character");
        assertFixtureError("invalid/missing-base-branch", "base_branch is required");
        assertFixtureError("invalid/bad-path", "forbidden_paths[0]");
        assertFixtureError("invalid/bad-limit", "max_files must be between");
        assertFixtureError("invalid/empty-verify", "verify must contain at least one command");
        assertFixtureError("invalid/malformed-json", "manifest is not valid JSON");
    }

    @Test
    void fr1_rejectsMissingOrEmptyCorpus(@TempDir Path tempDir) throws IOException {
        IOException missing = assertThrows(
            IOException.class,
            () -> loader.load(tempDir.resolve("does-not-exist")));
        assertTrue(missing.getMessage().contains("does not exist"));

        IOException empty = assertThrows(IOException.class, () -> loader.load(tempDir));
        assertTrue(empty.getMessage().contains("contains no task manifests"));

        Path file = tempDir.resolve("not-a-dir");
        Files.writeString(file, "x", StandardCharsets.UTF_8);
        IOException notDir = assertThrows(IOException.class, () -> loader.load(file));
        assertTrue(notDir.getMessage().contains("does not exist"));

        assertThrows(IllegalArgumentException.class, () -> loader.load(null));
    }

    @Test
    void fr1_rejectsMissingOrNonRegularTaskManifest(@TempDir Path tempDir) throws IOException {
        Path missingTask = tempDir.resolve("001-missing");
        Files.createDirectories(missingTask);
        IOException missing = assertThrows(IOException.class, () -> loader.load(tempDir));
        assertTrue(missing.getMessage().contains("missing or not a regular file"));

        Files.createDirectories(missingTask.resolve("task.json"));
        IOException directory = assertThrows(IOException.class, () -> loader.load(tempDir));
        assertTrue(directory.getMessage().contains("missing or not a regular file"));
    }

    @Test
    void fr1_rejectsSymlinkedCorpusEntries(@TempDir Path tempDir) throws IOException {
        Path valid = fixturePath("eval/corpus/valid/001-fix-null-update");
        Path corpus = Files.createDirectories(tempDir.resolve("corpus"));
        Files.createSymbolicLink(corpus.resolve("001-link"), valid);

        IOException linkedEntry = assertThrows(IOException.class, () -> loader.load(corpus));
        assertTrue(linkedEntry.getMessage().contains("must not be a symlink"),
            linkedEntry.getMessage());

        Path corpus2 = Files.createDirectories(tempDir.resolve("corpus2"));
        Path taskDir = Files.createDirectories(corpus2.resolve("001-link-file"));
        Files.createSymbolicLink(taskDir.resolve("task.json"), valid.resolve("task.json"));

        IOException linkedFile = assertThrows(IOException.class, () -> loader.load(corpus2));
        assertTrue(linkedFile.getMessage().contains("must not be a symlink"),
            linkedFile.getMessage());

        Path linkedRoot = tempDir.resolve("root-link");
        Files.createSymbolicLink(linkedRoot, corpus2);
        IOException root = assertThrows(IOException.class, () -> loader.load(linkedRoot));
        assertTrue(root.getMessage().contains("must not be a symlink"), root.getMessage());
    }

    @Test
    void fr1_rejectsSymlinkedAncestorOfCorpusPath(@TempDir Path tempDir) throws IOException {
        Path realCorpus = tempDir.resolve("real").resolve("corpus");
        writeTask(realCorpus.resolve("001-task"), "001-task");
        Path alias = tempDir.resolve("alias");
        Files.createSymbolicLink(alias, tempDir.resolve("real"));

        IOException error = assertThrows(IOException.class,
            () -> loader.load(alias.resolve("corpus")));
        assertTrue(error.getMessage().contains("must not be a symlink"),
            error.getMessage());
        assertTrue(error.getMessage().contains("alias"), error.getMessage());
    }

    @Test
    void fr1_rejectsOversizedTaskManifest(@TempDir Path tempDir) throws IOException {
        Path taskDir = Files.createDirectories(tempDir.resolve("001-oversized"));
        String padded = writeTaskJson("001-oversized")
            + " ".repeat(EvalCorpusLoader.MAX_MANIFEST_BYTES + 10);
        Files.writeString(taskDir.resolve(EvalCorpusLoader.TASK_FILE), padded,
            StandardCharsets.UTF_8);

        IOException error = assertThrows(IOException.class, () -> loader.load(tempDir));
        assertTrue(error.getMessage().contains("exceeds " + EvalCorpusLoader.MAX_MANIFEST_BYTES
            + " bytes"), error.getMessage());
    }

    @Test
    void fr1_ignoresNonDirectoryEntriesAtCorpusRoot(@TempDir Path tempDir) throws IOException {
        Files.writeString(tempDir.resolve("README.md"), "notes", StandardCharsets.UTF_8);
        writeTask(tempDir.resolve("001-task"), "001-task");

        List<EvalTaskManifest> manifests = loader.load(tempDir);

        assertEquals(List.of("001-task"), manifests.stream().map(EvalTaskManifest::id).toList());
    }

    private void assertFixtureError(String fixture, String expectedMessage) throws IOException {
        Path corpus = fixturePath("eval/corpus/" + fixture);
        EvalTaskManifest.InvalidManifestException error = assertThrows(
            EvalTaskManifest.InvalidManifestException.class,
            () -> loader.load(corpus));
        assertTrue(error.getMessage().contains("task.json"),
            "expected manifest path in: " + error.getMessage());
        assertTrue(error.getMessage().contains(expectedMessage),
            "expected '" + expectedMessage + "' in: " + error.getMessage());
    }

    private static void writeTask(Path dir, String id) throws IOException {
        Files.createDirectories(dir);
        Files.writeString(dir.resolve(EvalCorpusLoader.TASK_FILE), writeTaskJson(id),
            StandardCharsets.UTF_8);
    }

    private static String writeTaskJson(String id) {
        return """
            {
              "id": "%s",
              "repo": "https://github.com/example/repo.git",
              "base_branch": "main",
              "base_sha": "0123456789abcdef0123456789abcdef01234567",
              "ticket": {
                "title": "Task %s",
                "description": "Fixture task"
              },
              "setup": [],
              "verify": ["true"],
              "expected": {
                "max_files": 5,
                "max_changed_lines": 50
              },
              "timeout_minutes": 5,
              "max_cost_usd": 1.0
            }
            """.formatted(id, id);
    }

    private static Path fixturePath(String resourcePath) throws IOException {
        try {
            return Path.of(Objects.requireNonNull(
                EvalCorpusLoaderTest.class.getClassLoader().getResource(resourcePath)).toURI());
        } catch (URISyntaxException error) {
            throw new IOException("Invalid fixture URI: " + resourcePath, error);
        }
    }
}
