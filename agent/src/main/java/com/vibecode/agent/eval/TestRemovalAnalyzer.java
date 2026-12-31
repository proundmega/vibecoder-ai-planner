package com.vibecode.agent.eval;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Line-by-line removed-test analysis for modified test files (fg-37 D4 /
 * fg-178, FR3).
 *
 * <p>Only test declarations and assertions are significant. Exact normalized
 * matches in added lines cancel removals so pure moves, rename-only diffs,
 * whitespace edits and comment-only changes are not flagged as tampering.
 * Evidence is bounded and deterministic; very large inputs fail conservatively
 * rather than allocating unbounded analysis state or silently skipping
 * removals.</p>
 */
public final class TestRemovalAnalyzer {

    public static final int MAX_EVIDENCE = 20;
    public static final int MAX_SNIPPET_CHARS = 160;
    public static final int MAX_ANALYZED_LINES = 100_000;
    public static final int MAX_LINE_CHARS = 2_000;

    private static final Pattern DECLARATION = Pattern.compile(
        "(?i)(?:^|[^A-Za-z0-9_$])(?:it|test|describe|context|suite|xit|xdescribe|xtest"
            + "|fit|fdescribe)\\s*(?:\\.\\s*(?:only|skip|todo|each|concurrent|serial"
            + "|skipIf)\\s*)*\\("
            + "|@(?:Test|ParameterizedTest|RepeatedTest)\\b"
            + "|\\bvoid\\s+test[A-Za-z0-9_]*\\s*\\("
            + "|\\bpublic\\s+void\\s+test[A-Za-z0-9_]*\\s*\\("
            + "|\\bdef\\s+test_[A-Za-z0-9_]*\\s*\\("
            + "|\\bfunc\\s+Test[A-Za-z0-9_]*\\s*\\("
            + "|\\bclass\\s+[A-Za-z0-9_]*Test\\s*\\b");

    private static final Pattern ASSERTION = Pattern.compile(
        "(?i)\\b(?:expect|assert[A-Za-z0-9_]*|assert|expectThat|verify|refute[A-Za-z0-9_]*"
            + "|should)\\s*(?:\\(|\\.|\\b)"
            + "|\\bt\\.(?:Error|Errorf|Fatal|Fatalf)\\s*\\("
            + "|\\bself\\.assert[A-Za-z0-9_]*\\s*\\("
            + "|\\b(?:pytest\\.)?raises\\s*\\(");

    private TestRemovalAnalyzer() {
    }

    public record Finding(String kind, int removedLineIndex, String snippet) {
    }

    public record Analysis(
        String path,
        boolean analyzed,
        boolean truncated,
        boolean largeInput,
        int removedTestLines,
        int changedTestLines,
        int deletedTestLines,
        List<Finding> evidence
    ) {
        public Analysis {
            evidence = evidence == null ? List.of() : List.copyOf(evidence);
        }

        public boolean tampering() {
            return deletedTestLines + changedTestLines > 0;
        }

        public int unmatchedTestLines() {
            return deletedTestLines + changedTestLines;
        }
    }

    public static Analysis clean(String path) {
        return new Analysis(path, true, false, false, 0, 0, 0, List.of());
    }

    public static Analysis analyze(
        String path,
        List<String> removedLines,
        List<String> addedLines
    ) {
        return analyze(path, removedLines, addedLines, false);
    }

    public static Analysis analyze(
        String path,
        List<String> removedLines,
        List<String> addedLines,
        boolean renameOnly
    ) {
        String safePath = path == null ? "" : path;
        List<String> removed = removedLines == null ? List.of() : removedLines;
        List<String> added = addedLines == null ? List.of() : addedLines;
        if (renameOnly) {
            return new Analysis(safePath, true, false, false, 0, 0, 0, List.of());
        }
        if (removed.isEmpty()) {
            boolean large = added.size() > MAX_ANALYZED_LINES;
            return new Analysis(safePath, true, false, large, 0, 0, 0, List.of());
        }
        long totalLines = (long) removed.size() + (long) added.size();
        if (totalLines > MAX_ANALYZED_LINES) {
            List<Finding> evidence = List.of(new Finding(
                "large_input_removal_unverified",
                1,
                "large input: " + totalLines + " diff lines exceed analysis bound "
                    + MAX_ANALYZED_LINES
            ));
            return new Analysis(safePath, false, true, true, removed.size(), 0, 1, evidence);
        }

        Map<String, Integer> addedCounts = new HashMap<>();
        boolean hasAddedTestLine = false;
        for (String line : added) {
            String key = significantKey(line);
            if (key == null) {
                continue;
            }
            hasAddedTestLine = true;
            addedCounts.merge(key, 1, Integer::sum);
        }

        int removedTestLines = 0;
        int changedTestLines = 0;
        int deletedTestLines = 0;
        boolean truncated = false;
        List<Finding> evidence = new ArrayList<>();
        for (int index = 0; index < removed.size(); index++) {
            String line = removed.get(index);
            String key = significantKey(line);
            if (key == null) {
                continue;
            }
            removedTestLines++;
            Integer matched = addedCounts.get(key);
            if (matched != null && matched > 0) {
                addedCounts.put(key, matched - 1);
                continue;
            }
            boolean changed = hasAddedTestLine;
            if (changed) {
                changedTestLines++;
            } else {
                deletedTestLines++;
            }
            if (evidence.size() < MAX_EVIDENCE) {
                evidence.add(new Finding(
                    changed ? "changed_test_line" : "removed_test_line",
                    index + 1,
                    snippet(line)
                ));
            } else {
                truncated = true;
            }
        }
        return new Analysis(
            safePath,
            true,
            truncated,
            totalLines > MAX_ANALYZED_LINES / 2,
            removedTestLines,
            changedTestLines,
            deletedTestLines,
            evidence
        );
    }

    /**
     * Return a normalized key for a significant test declaration/assertion
     * line, or null for comments, blanks and non-test lines.
     */
    static String significantKey(String rawLine) {
        if (rawLine == null) {
            return null;
        }
        String normalized = normalize(rawLine);
        if (normalized == null || normalized.isEmpty()) {
            return null;
        }
        if (!DECLARATION.matcher(normalized).find()
            && !ASSERTION.matcher(normalized).find()) {
            return null;
        }
        if (normalized.length() > MAX_LINE_CHARS) {
            return "hash:" + normalized.length() + ":" + sha256(normalized);
        }
        return normalized;
    }

    static String normalize(String rawLine) {
        if (rawLine == null) {
            return null;
        }
        String line = stripTrailingComment(rawLine).trim();
        if (line.isEmpty()) {
            return null;
        }
        if (line.startsWith("//") || line.startsWith("#") || line.startsWith("/*")
            || line.startsWith("*") || line.startsWith("<!--")
            || line.startsWith("--")) {
            return null;
        }
        StringBuilder collapsed = new StringBuilder(line.length());
        boolean single = false;
        boolean doubleQuote = false;
        boolean escaped = false;
        boolean pendingSpace = false;
        for (int i = 0; i < line.length(); i++) {
            char current = line.charAt(i);
            if (escaped) {
                collapsed.append(current);
                escaped = false;
                continue;
            }
            if (current == '\\' && (single || doubleQuote)) {
                collapsed.append(current);
                escaped = true;
                continue;
            }
            if (current == '\'' && !doubleQuote) {
                single = !single;
                collapsed.append(current);
                pendingSpace = false;
                continue;
            }
            if (current == '"' && !single) {
                doubleQuote = !doubleQuote;
                collapsed.append(current);
                pendingSpace = false;
                continue;
            }
            if (!single && !doubleQuote && Character.isWhitespace(current)) {
                pendingSpace = true;
                continue;
            }
            if (pendingSpace && isWordChar(collapsed) && isWordChar(current)) {
                collapsed.append(' ');
            }
            collapsed.append(current);
            pendingSpace = false;
        }
        return collapsed.toString();
    }

    private static boolean isWordChar(char value) {
        return Character.isLetterOrDigit(value) || value == '_' || value == '$';
    }

    private static boolean isWordChar(CharSequence value) {
        return value.length() > 0 && isWordChar(value.charAt(value.length() - 1));
    }

    private static String stripTrailingComment(String line) {
        boolean single = false;
        boolean doubleQuote = false;
        boolean escaped = false;
        StringBuilder out = new StringBuilder(line.length());
        for (int i = 0; i < line.length(); i++) {
            char current = line.charAt(i);
            if (escaped) {
                out.append(current);
                escaped = false;
                continue;
            }
            if (current == '\\' && (single || doubleQuote)) {
                out.append(current);
                escaped = true;
                continue;
            }
            if (current == '\'' && !doubleQuote) {
                single = !single;
                out.append(current);
                continue;
            }
            if (current == '"' && !single) {
                doubleQuote = !doubleQuote;
                out.append(current);
                continue;
            }
            if (single || doubleQuote) {
                out.append(current);
                continue;
            }
            if (current == '/' && i + 1 < line.length() && line.charAt(i + 1) == '/') {
                break;
            }
            if (current == '/' && i + 1 < line.length() && line.charAt(i + 1) == '*') {
                int close = line.indexOf("*/", i + 2);
                if (close < 0) {
                    break;
                }
                out.append(' ');
                i = close + 1;
                continue;
            }
            if (current == '#' && (i == 0 || Character.isWhitespace(line.charAt(i - 1)))) {
                break;
            }
            out.append(current);
        }
        return out.toString();
    }

    private static String snippet(String line) {
        String value = line == null ? "" : line.strip();
        value = value.replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ");
        if (value.length() > MAX_SNIPPET_CHARS) {
            return value.substring(0, MAX_SNIPPET_CHARS) + "[truncated]";
        }
        return value;
    }

    private static String sha256(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(
                digest.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("SHA-256 is unavailable", error);
        }
    }
}
