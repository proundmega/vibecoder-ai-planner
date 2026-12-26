package com.vibecode.agent.harness;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Pattern;

/**
 * Blocks publishing empty, protected or dangerously large diffs.
 *
 * <p>Limits are configurable through {@code HARNESS_MAX_FILES},
 * {@code HARNESS_MAX_LINES} and {@code HARNESS_MAX_BYTES} so a legitimate large
 * ticket can be handled without weakening the default guard.</p>
 */
public final class PublishingGuard {

    private static final int DEFAULT_MAX_FILES = 50;
    private static final int DEFAULT_MAX_LINES = 2_000;
    private static final long DEFAULT_MAX_BYTES = 5L * 1024 * 1024;

    private final List<Pattern> protectedPatterns;
    private final int maxFiles;
    private final int maxLines;
    private final long maxBytes;

    public PublishingGuard(List<String> protectedGlobs) {
        this(
            protectedGlobs,
            intEnv("HARNESS_MAX_FILES", DEFAULT_MAX_FILES),
            intEnv("HARNESS_MAX_LINES", DEFAULT_MAX_LINES),
            longEnv("HARNESS_MAX_BYTES", DEFAULT_MAX_BYTES)
        );
    }

    public PublishingGuard(List<String> protectedGlobs, int maxFiles, int maxLines, long maxBytes) {
        this.protectedPatterns = protectedGlobs == null
            ? List.of()
            : protectedGlobs.stream()
                .filter(glob -> glob != null && !glob.isBlank())
                .map(PublishingGuard::globToRegex)
                .toList();
        this.maxFiles = maxFiles > 0 ? maxFiles : DEFAULT_MAX_FILES;
        this.maxLines = maxLines > 0 ? maxLines : DEFAULT_MAX_LINES;
        this.maxBytes = maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
    }

    public void assertPublishable(DiffSummary diff) {
        assertPublishable(diff, null);
    }

    public void assertPublishable(DiffSummary diff, Collection<String> treePaths) {
        if (diff == null || diff.isEmpty()) {
            throw new IllegalStateException("Nothing to publish: the workspace has no changes");
        }
        if (diff.changedFileCount() > maxFiles) {
            throw new IllegalStateException("Diff touches too many files: "
                + diff.changedFileCount() + " (limit " + maxFiles + ")");
        }
        if (diff.changedLines() > maxLines) {
            throw new IllegalStateException("Diff is too large: "
                + diff.changedLines() + " changed lines (limit " + maxLines + ")");
        }
        if (diff.changedBytes() > maxBytes) {
            throw new IllegalStateException("Diff is too large: "
                + diff.changedBytes() + " bytes (limit " + maxBytes + ")");
        }

        for (DiffSummary.ChangedFile file : diff.files()) {
            String path = normalizePath(file.path());
            if (path.indexOf('\n') >= 0 || path.indexOf('\r') >= 0 || path.indexOf('\u0000') >= 0) {
                throw new IllegalStateException("Refusing to publish a path with control characters");
            }
            if (isAllowedEnvExample(path)) {
                continue;
            }
            for (Pattern pattern : protectedPatterns) {
                if (pattern.matcher(path).matches()) {
                    throw new IllegalStateException("Refusing to publish protected path: " + path);
                }
            }
        }
        assertNoAliasCollisions(diff, treePaths);
    }

    /**
     * FIX-2: refuse to publish newly added files that normalize to the same
     * module path as another file in the published tree. The prompt asks the
     * model not to create aliases (`color-mode.js`/`colormode.js`), but that is
     * probabilistic; this deterministic check stops the collision before push.
     *
     * <p>When a tree listing is available, only newly added paths can introduce
     * a collision so pre-existing repository files do not block unrelated
     * edits. The one-argument overload treats the diff itself as the universe
     * for compatibility with callers that only have a diff.</p>
     */
    private void assertNoAliasCollisions(DiffSummary diff, Collection<String> treePaths) {
        boolean diffOnly = treePaths == null;
        Set<String> changedPaths = new TreeSet<>();
        Set<String> addedPaths = new TreeSet<>();
        for (DiffSummary.ChangedFile file : diff.files()) {
            if (file == null || file.path() == null) continue;
            String path = normalizePath(file.path());
            if (path.isBlank() || "deleted".equalsIgnoreCase(file.status())) continue;
            changedPaths.add(path);
            if ("added".equalsIgnoreCase(file.status())) {
                addedPaths.add(path);
            }
        }
        if (changedPaths.isEmpty()) return;

        Set<String> universe = new TreeSet<>(changedPaths);
        if (!diffOnly) {
            for (String path : treePaths) {
                if (path == null) continue;
                String normalized = normalizePath(path);
                if (!normalized.isBlank()) universe.add(normalized);
            }
        }

        Map<String, Set<String>> groups = new TreeMap<>();
        for (String path : universe) {
            String key = aliasCollisionKey(path);
            if (key == null) continue;
            groups.computeIfAbsent(key, ignored -> new TreeSet<>()).add(path);
        }
        for (Map.Entry<String, Set<String>> entry : groups.entrySet()) {
            Set<String> paths = entry.getValue();
            if (paths.size() < 2) continue;
            boolean introducesCollision = diffOnly
                || paths.stream().anyMatch(addedPaths::contains);
            if (!introducesCollision) continue;
            List<String> listed = new ArrayList<>(paths);
            throw new IllegalStateException(
                "Refusing to publish duplicate alias paths that normalize to '"
                    + entry.getKey() + "': " + String.join(", ", listed)
                    + ". Consolidate them into one canonical file before publishing.");
        }
    }

    /**
     * Normalize a path for duplicate-alias detection: same directory, same
     * extension, and a case-insensitive stem with separators removed, so
     * `color-mode.js`, `color_mode.js`, `ColorMode.js` and `colormode.js` share
     * one key. Hidden files and extensionless names are ignored to avoid
     * clashing build metadata such as `.gitignore` or `Makefile`.
     */
    static String aliasCollisionKey(String path) {
        String normalized = normalizePath(path).toLowerCase(Locale.ROOT);
        int slash = normalized.lastIndexOf('/');
        String directory = slash >= 0 ? normalized.substring(0, slash + 1) : "";
        String name = slash >= 0 ? normalized.substring(slash + 1) : normalized;
        if (name.startsWith(".")) return null;
        int dot = name.lastIndexOf('.');
        if (dot <= 0 || dot == name.length() - 1) return null;
        String stem = name.substring(0, dot).replaceAll("[^a-z0-9]", "");
        if (stem.isEmpty()) return null;
        return directory + stem + name.substring(dot);
    }

    private static String normalizePath(String path) {
        String value = path == null ? "" : path.replace('\\', '/');
        while (value.startsWith("./")) {
            value = value.substring(2);
        }
        return value;
    }

    /**
     * Example files contain placeholders, not live credentials. The read
     * permission explicitly allows them; the guard should not contradict it.
     */
    private static boolean isAllowedEnvExample(String path) {
        String name = path;
        int slash = name.lastIndexOf('/');
        if (slash >= 0) {
            name = name.substring(slash + 1);
        }
        return name.equals(".env.example") || name.endsWith(".env.example");
    }

    static Pattern globToRegex(String glob) {
        String normalized = glob.trim().replace('\\', '/');
        while (normalized.startsWith("./")) {
            normalized = normalized.substring(2);
        }
        StringBuilder regex = new StringBuilder("^");
        for (int i = 0; i < normalized.length(); i++) {
            char c = normalized.charAt(i);
            if (c == '*') {
                boolean doubleStar = i + 1 < normalized.length() && normalized.charAt(i + 1) == '*';
                if (doubleStar) {
                    i++;
                    if (i + 1 < normalized.length() && normalized.charAt(i + 1) == '/') {
                        i++;
                        regex.append("(?:.*/)?");
                    } else {
                        regex.append(".*");
                    }
                } else {
                    regex.append("[^/]*");
                }
            } else if (c == '?') {
                regex.append("[^/]");
            } else if ("\\.[]{}()+-^$|".indexOf(c) >= 0) {
                regex.append('\\').append(c);
            } else {
                regex.append(c);
            }
        }
        regex.append('$');
        // DOTALL: a newline is a legal path character in Git, so `.*` for **
        // must not stop at a line break (which would bypass .github/**).
        return Pattern.compile(regex.toString(), Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    }

    private static int intEnv(String name, int fallback) {
        try {
            String value = System.getenv(name);
            if (value == null || value.isBlank()) {
                return fallback;
            }
            int parsed = Integer.parseInt(value.trim());
            return parsed > 0 ? parsed : fallback;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static long longEnv(String name, long fallback) {
        try {
            String value = System.getenv(name);
            if (value == null || value.isBlank()) {
                return fallback;
            }
            long parsed = Long.parseLong(value.trim());
            return parsed > 0 ? parsed : fallback;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }
}
