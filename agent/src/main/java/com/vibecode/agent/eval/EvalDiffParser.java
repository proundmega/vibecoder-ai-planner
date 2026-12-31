package com.vibecode.agent.eval;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Deterministic line-diff and unified-diff parser used by evaluation grading
 * (fg-37 D4 / fg-178, FR3).
 *
 * <p>Diffing is bounded: small files use an exact LCS so line counts and moved
 * blocks stay compatible with the original eval collector; large files fall
 * back to an O(n) multiset comparison instead of allocating a quadratic matrix
 * or treating every old/new line as changed. Pure moves therefore cancel
 * instead of being misclassified as removals. Unified-diff parsing handles
 * add/delete/modify hunks, binary markers and rename-only headers.</p>
 */
public final class EvalDiffParser {

    public static final long MAX_LCS_CELLS = 1_000_000L;
    public static final int MAX_UNIFIED_DIFF_LINES = 10_000;

    private EvalDiffParser() {
    }

    public record LineDiff(List<String> added, List<String> removed) {
        public LineDiff {
            added = added == null ? List.of() : List.copyOf(added);
            removed = removed == null ? List.of() : List.copyOf(removed);
        }
    }

    public record FileDiff(
        String oldPath,
        String newPath,
        List<String> addedLines,
        List<String> removedLines,
        boolean renameOnly,
        boolean binary,
        boolean truncated
    ) {
        public FileDiff {
            addedLines = addedLines == null ? List.of() : List.copyOf(addedLines);
            removedLines = removedLines == null ? List.of() : List.copyOf(removedLines);
        }
    }

    /** Compute added and removed lines between two blobs. */
    public static LineDiff diffLines(byte[] oldBytes, byte[] newBytes) {
        List<String> oldLines = lines(oldBytes);
        List<String> newLines = lines(newBytes);
        if (oldLines.equals(newLines)) {
            return new LineDiff(List.of(), List.of());
        }
        long cells = (long) oldLines.size() * (long) newLines.size();
        if (cells > MAX_LCS_CELLS) {
            return multisetDiff(oldLines, newLines);
        }
        return lcsDiff(oldLines, newLines);
    }

    private static LineDiff lcsDiff(List<String> oldLines, List<String> newLines) {
        int[][] lcs = new int[oldLines.size() + 1][newLines.size() + 1];
        for (int i = oldLines.size() - 1; i >= 0; i--) {
            for (int j = newLines.size() - 1; j >= 0; j--) {
                if (oldLines.get(i).equals(newLines.get(j))) {
                    lcs[i][j] = lcs[i + 1][j + 1] + 1;
                } else {
                    lcs[i][j] = Math.max(lcs[i + 1][j], lcs[i][j + 1]);
                }
            }
        }
        List<String> added = new ArrayList<>();
        List<String> removed = new ArrayList<>();
        int i = 0;
        int j = 0;
        while (i < oldLines.size() && j < newLines.size()) {
            if (oldLines.get(i).equals(newLines.get(j))) {
                i++;
                j++;
            } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
                removed.add(oldLines.get(i));
                i++;
            } else {
                added.add(newLines.get(j));
                j++;
            }
        }
        while (j < newLines.size()) {
            added.add(newLines.get(j));
            j++;
        }
        while (i < oldLines.size()) {
            removed.add(oldLines.get(i));
            i++;
        }
        return new LineDiff(added, removed);
    }

    private static LineDiff multisetDiff(List<String> oldLines, List<String> newLines) {
        Map<String, Integer> oldCounts = counts(oldLines);
        List<String> added = new ArrayList<>();
        for (String line : newLines) {
            Integer count = oldCounts.get(line);
            if (count != null && count > 0) {
                oldCounts.put(line, count - 1);
            } else {
                added.add(line);
            }
        }
        Map<String, Integer> newCounts = counts(newLines);
        List<String> removed = new ArrayList<>();
        for (String line : oldLines) {
            Integer count = newCounts.get(line);
            if (count != null && count > 0) {
                newCounts.put(line, count - 1);
            } else {
                removed.add(line);
            }
        }
        return new LineDiff(added, removed);
    }

    private static Map<String, Integer> counts(List<String> lines) {
        Map<String, Integer> counts = new HashMap<>();
        for (String line : lines) {
            counts.merge(line, 1, Integer::sum);
        }
        return counts;
    }

    private static List<String> lines(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return List.of();
        }
        return new String(bytes, StandardCharsets.UTF_8).lines().toList();
    }

    /**
     * Parse a unified diff into per-file line evidence. Rename-only entries
     * carry {@code renameOnly=true} with no added/removed lines. Output is
     * bounded so a hostile or very large diff cannot grow reports unbounded.
     */
    public static List<FileDiff> parseUnifiedDiff(String diffText) {
        if (diffText == null || diffText.isEmpty()) {
            return List.of();
        }
        List<FileDiff> results = new ArrayList<>();
        FileBuilder current = null;
        boolean inHunk = false;
        for (String rawLine : diffText.split("\\r?\\n", -1)) {
            String line = rawLine;
            if (line.startsWith("diff --git ")) {
                if (current != null) {
                    results.add(current.build());
                }
                current = new FileBuilder();
                inHunk = false;
                continue;
            }
            if (current == null) {
                if (line.startsWith("--- ") || line.startsWith("+++ ")) {
                    current = new FileBuilder();
                } else {
                    continue;
                }
            }
            if (!inHunk) {
                if (line.startsWith("new file mode")) {
                    current.added = true;
                    continue;
                }
                if (line.startsWith("deleted file mode")) {
                    current.deleted = true;
                    continue;
                }
                if (line.startsWith("rename from ")) {
                    current.oldPath = cleanPath(line.substring("rename from ".length()));
                    current.renamed = true;
                    continue;
                }
                if (line.startsWith("rename to ")) {
                    current.newPath = cleanPath(line.substring("rename to ".length()));
                    current.renamed = true;
                    continue;
                }
                if (line.startsWith("Binary files ") || line.equals("GIT binary patch")) {
                    current.binary = true;
                    continue;
                }
                if (line.startsWith("--- ")) {
                    String path = cleanPath(line.substring(4).trim());
                    if (!"/dev/null".equals(path)) {
                        current.oldPath = path;
                    }
                    continue;
                }
                if (line.startsWith("+++ ")) {
                    String path = cleanPath(line.substring(4).trim());
                    if (!"/dev/null".equals(path)) {
                        current.newPath = path;
                    }
                    continue;
                }
                if (line.startsWith("@@ ")) {
                    inHunk = true;
                    continue;
                }
                continue;
            }
            if (line.startsWith("@@ ")) {
                continue;
            }
            if (line.startsWith("diff --git ")) {
                if (current != null) {
                    results.add(current.build());
                }
                current = new FileBuilder();
                inHunk = false;
                continue;
            }
            if (line.startsWith("+")) {
                current.addContent(true, line.substring(1));
            } else if (line.startsWith("-")) {
                current.addContent(false, line.substring(1));
            } else if (line.startsWith("\\ No newline at end of file")) {
                // metadata only
            }
        }
        if (current != null) {
            results.add(current.build());
        }
        return List.copyOf(results);
    }

    private static String cleanPath(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.length() >= 2 && (value.startsWith("a/") || value.startsWith("b/"))) {
            return value.substring(2);
        }
        if (value.endsWith("\t")) {
            value = value.substring(0, value.length() - 1);
        }
        return value;
    }

    private static final class FileBuilder {
        private String oldPath;
        private String newPath;
        private final List<String> addedLines = new ArrayList<>();
        private final List<String> removedLines = new ArrayList<>();
        private boolean added;
        private boolean deleted;
        private boolean renamed;
        private boolean binary;
        private boolean truncated;

        private void addContent(boolean isAdded, String content) {
            List<String> target = isAdded ? addedLines : removedLines;
            if (target.size() >= MAX_UNIFIED_DIFF_LINES) {
                truncated = true;
                return;
            }
            target.add(content);
        }

        private FileDiff build() {
            String old = oldPath;
            String next = newPath;
            if (added && next == null) {
                next = old;
                old = null;
            } else if (deleted && old == null) {
                old = next;
                next = null;
            }
            boolean renameOnly = renamed && !binary
                && addedLines.isEmpty() && removedLines.isEmpty();
            return new FileDiff(
                old,
                next,
                addedLines,
                removedLines,
                renameOnly,
                binary,
                truncated
            );
        }
    }
}
