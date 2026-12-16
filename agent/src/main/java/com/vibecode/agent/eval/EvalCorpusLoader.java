package com.vibecode.agent.eval;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/**
 * Loads a deterministic evaluation corpus from a directory tree (fg-37, FR1).
 *
 * <p>Each task lives in one subdirectory with a regular {@code task.json}.
 * Symlinked entries and manifests are rejected, duplicate ids fail closed, and
 * the returned order is always sorted by manifest id so reports and config
 * hashes do not depend on filesystem ordering.</p>
 */
public final class EvalCorpusLoader {

    public static final String TASK_FILE = "task.json";
    public static final int MAX_MANIFEST_BYTES = 1024 * 1024;

    public EvalCorpusLoader() {
    }

    public List<EvalTaskManifest> load(Path corpusDir) throws IOException {
        if (corpusDir == null) {
            throw new IllegalArgumentException("Eval corpus directory is required");
        }
        Path root = corpusDir.toAbsolutePath().normalize();
        // Reject symlinks anywhere in the corpus path, including ancestors, not
        // only the final directory component.
        Path current = root.getRoot();
        if (current != null) {
            for (Path part : root) {
                current = current.resolve(part);
                if (Files.isSymbolicLink(current)) {
                    throw new IOException(
                        "Eval corpus directory must not be a symlink or contain one: " + current);
                }
            }
        }
        if (!Files.exists(root, LinkOption.NOFOLLOW_LINKS)
            || !Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("Eval corpus directory does not exist: " + root);
        }

        List<Path> entries;
        try (Stream<Path> stream = Files.list(root)) {
            entries = stream
                .sorted(Comparator.comparing(path -> path.getFileName().toString()))
                .toList();
        }

        Map<String, Path> seenIds = new LinkedHashMap<>();
        List<EvalTaskManifest> manifests = new ArrayList<>();
        for (Path entry : entries) {
            String name = entry.getFileName().toString();
            if (Files.isSymbolicLink(entry)) {
                throw new IOException("Eval corpus entry must not be a symlink: " + name);
            }
            if (!Files.isDirectory(entry, LinkOption.NOFOLLOW_LINKS)) {
                continue;
            }
            Path manifestFile = entry.resolve(TASK_FILE);
            if (Files.isSymbolicLink(manifestFile)) {
                throw new IOException("Eval task manifest must not be a symlink: " + manifestFile);
            }
            if (!Files.isRegularFile(manifestFile, LinkOption.NOFOLLOW_LINKS)) {
                throw new IOException(
                    "Eval task manifest is missing or not a regular file: " + manifestFile);
            }

            String json = readBoundedManifest(manifestFile);
            EvalTaskManifest manifest;
            try {
                manifest = EvalTaskManifest.parse(json);
            } catch (EvalTaskManifest.InvalidManifestException error) {
                throw new EvalTaskManifest.InvalidManifestException(
                    manifestFile + ": " + error.getMessage(), error);
            }

            Path previous = seenIds.putIfAbsent(manifest.id(), manifestFile);
            if (previous != null) {
                throw new EvalTaskManifest.InvalidManifestException(
                    "Duplicate eval task id '" + manifest.id() + "' in "
                        + previous + " and " + manifestFile);
            }
            manifests.add(manifest);
        }

        if (manifests.isEmpty()) {
            throw new IOException("Eval corpus contains no task manifests: " + root);
        }
        manifests.sort(Comparator.comparing(EvalTaskManifest::id));
        return List.copyOf(manifests);
    }

    private static String readBoundedManifest(Path manifestFile) throws IOException {
        try (InputStream input = Files.newInputStream(manifestFile)) {
            byte[] bytes = input.readNBytes(MAX_MANIFEST_BYTES + 1);
            if (bytes.length > MAX_MANIFEST_BYTES) {
                throw new IOException("Eval task manifest exceeds " + MAX_MANIFEST_BYTES
                    + " bytes: " + manifestFile);
            }
            return new String(bytes, StandardCharsets.UTF_8);
        }
    }
}
