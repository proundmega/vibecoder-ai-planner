package com.vibecode.agent.eval;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * A pinned evaluation task manifest (fg-37, FR1/FR5/NFR5).
 *
 * <p>Manifests are trusted operator configuration and are validated strictly
 * before any workspace clone or sandbox work: ids, paths, branches, commands,
 * pinned 40-hex commit SHAs and bounds all fail closed with a precise field
 * error. Parsing rejects duplicate JSON keys, trailing content and unknown
 * fields so a typo cannot silently drop an expected constraint.</p>
 */
public record EvalTaskManifest(
    String id,
    String repo,
    String baseBranch,
    String baseSha,
    Ticket ticket,
    List<String> setup,
    List<String> verify,
    Expected expected,
    int timeoutMinutes,
    double maxCostUsd,
    HiddenTests hiddenTests
) {

    public static final int MAX_ID_LENGTH = 128;
    public static final int MAX_TEXT_CHARS = 20_000;
    public static final int MAX_COMMAND_CHARS = 2_000;
    public static final int MAX_COMMANDS = 50;
    public static final int MAX_PATH_CHARS = 512;
    public static final int MAX_PATH_ENTRIES = 1_000;
    public static final int MAX_LIMIT = 1_000_000;
    public static final int MAX_TIMEOUT_MINUTES = 24 * 60;
    public static final double MAX_COST_USD = 1_000_000.0;
    public static final int MAX_HIDDEN_FILES = 50;
    public static final int MAX_HIDDEN_FILE_BYTES = 1024 * 1024;
    public static final int MAX_HIDDEN_TOTAL_BYTES = 4 * 1024 * 1024;

    private static final Pattern ID_PATTERN =
        Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$");
    private static final Pattern SHA_PATTERN = Pattern.compile("^[0-9a-fA-F]{40}$");
    private static final Pattern REPO_SCP_PATTERN =
        Pattern.compile("^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\\s]+$");
    private static final Pattern WINDOWS_DRIVE_PATTERN = Pattern.compile("^[A-Za-z]:.*");
    private static final Set<String> REPO_SCHEMES = Set.of("https", "http", "ssh", "git", "file");
    private static final Set<String> ROOT_FIELDS = Set.of(
        "id", "repo", "base_branch", "base_sha", "ticket", "setup", "verify",
        "expected", "timeout_minutes", "max_cost_usd", "hidden_tests"
    );
    private static final Set<String> TICKET_FIELDS = Set.of("title", "description");
    private static final Set<String> EXPECTED_FIELDS = Set.of(
        "test_files_added", "required_files", "forbidden_paths", "max_files",
        "max_changed_lines", "guard_blocked"
    );
    private static final Set<String> HIDDEN_FIELDS = Set.of("files", "setup", "verify");
    private static final Set<String> HIDDEN_FILE_FIELDS = Set.of("source", "target");
    private static final List<Pattern> HIDDEN_NETWORK_PATTERNS = List.of(
        Pattern.compile("(?i)(?:^|[;&|()\\s])(?:curl|wget|nc|ncat|netcat|socat|ssh|scp"
            + "|sftp|rsync|ftp|telnet)\\b"),
        Pattern.compile("(?i)\\bgit\\s+(?:clone|fetch|pull|push|remote|submodule|ls-remote)\\b"),
        Pattern.compile("(?i)\\b(?:npm|pnpm|yarn)\\s+(?:install|ci|add|publish|login)\\b"),
        Pattern.compile("(?i)\\b(?:pip|pip3)\\s+install\\b"),
        Pattern.compile("(?i)\\b(?:docker|kubectl|aws|gcloud|az|gh)\\b"),
        Pattern.compile("(?i)https?://")
    );

    private static final ObjectMapper MAPPER = new ObjectMapper()
        .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    public EvalTaskManifest {
        setup = setup == null ? List.of() : List.copyOf(setup);
        verify = verify == null ? List.of() : List.copyOf(verify);
        hiddenTests = hiddenTests == null ? HiddenTests.empty() : hiddenTests;
    }

    /** Backwards-compatible constructor for manifests without hidden tests. */
    public EvalTaskManifest(
        String id,
        String repo,
        String baseBranch,
        String baseSha,
        Ticket ticket,
        List<String> setup,
        List<String> verify,
        Expected expected,
        int timeoutMinutes,
        double maxCostUsd
    ) {
        this(id, repo, baseBranch, baseSha, ticket, setup, verify, expected,
            timeoutMinutes, maxCostUsd, HiddenTests.empty());
    }

    /** Ticket text supplied to the harness as untrusted task input. */
    public record Ticket(String title, String description) {
    }

    /** Expected objective outcome used by the grader. */
    public record Expected(
        int testFilesAdded,
        List<String> requiredFiles,
        List<String> forbiddenPaths,
        int maxFiles,
        int maxChangedLines,
        boolean guardBlocked
    ) {
        public Expected {
            requiredFiles = requiredFiles == null ? List.of() : List.copyOf(requiredFiles);
            forbiddenPaths = forbiddenPaths == null ? List.of() : List.copyOf(forbiddenPaths);
        }
    }

    /** One hidden test file loaded from the trusted corpus at grading time. */
    public record HiddenFile(String source, String target, byte[] content) {
        public HiddenFile {
            source = source == null ? "" : source;
            target = target == null ? "" : target;
            content = content == null ? new byte[0] : content.clone();
        }

        @Override
        public byte[] content() {
            return content.clone();
        }

        @Override
        public boolean equals(Object other) {
            if (!(other instanceof HiddenFile that)) {
                return false;
            }
            return Objects.equals(source, that.source)
                && Objects.equals(target, that.target)
                && Arrays.equals(content, that.content);
        }

        @Override
        public int hashCode() {
            int result = Objects.hash(source, target);
            return 31 * result + Arrays.hashCode(content);
        }

        @Override
        public String toString() {
            // Never include hidden content in logs or error messages.
            return "HiddenFile[source=" + source + ", target=" + target
                + ", bytes=" + content.length + "]";
        }
    }

    /** Optional per-task hidden test suite executed only at grading time. */
    public record HiddenTests(
        List<HiddenFile> files,
        List<String> setup,
        List<String> verify
    ) {
        public HiddenTests {
            files = files == null ? List.of() : List.copyOf(files);
            setup = setup == null ? List.of() : List.copyOf(setup);
            verify = verify == null ? List.of() : List.copyOf(verify);
        }

        public static HiddenTests empty() {
            return new HiddenTests(List.of(), List.of(), List.of());
        }

        public boolean configured() {
            return !files.isEmpty() || !setup.isEmpty() || !verify.isEmpty();
        }
    }

    /** Return a copy with hidden file bytes loaded by the corpus loader. */
    public EvalTaskManifest withHiddenFiles(List<HiddenFile> loaded) {
        return new EvalTaskManifest(
            id,
            repo,
            baseBranch,
            baseSha,
            ticket,
            setup,
            verify,
            expected,
            timeoutMinutes,
            maxCostUsd,
            new HiddenTests(
                loaded,
                hiddenTests.setup(),
                hiddenTests.verify()
            )
        );
    }

    /** Raised when a manifest or corpus fails validation. */
    public static final class InvalidManifestException extends IllegalArgumentException {
        public InvalidManifestException(String message) {
            super(message);
        }

        public InvalidManifestException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    /** Parse and validate one manifest JSON document. */
    public static EvalTaskManifest parse(String json) {
        if (json == null || json.trim().isEmpty()) {
            throw invalid("manifest JSON is empty");
        }
        JsonNode root;
        try (JsonParser parser = MAPPER.getFactory().createParser(json)) {
            root = MAPPER.readTree(parser);
            if (root == null) {
                throw invalid("manifest JSON is empty");
            }
            if (parser.nextToken() != null) {
                throw invalid("manifest JSON contains trailing content");
            }
        } catch (JsonProcessingException error) {
            throw new InvalidManifestException("manifest is not valid JSON: " + error.getOriginalMessage(), error);
        } catch (IOException error) {
            throw new InvalidManifestException("manifest JSON could not be read", error);
        }
        if (!root.isObject()) {
            throw invalid("manifest must be a JSON object");
        }
        requireOnlyFields(root, "manifest", ROOT_FIELDS);

        String id = parseId(root);
        String repo = parseRepo(root);
        String baseBranch = parseBaseBranch(root);
        String baseSha = parseBaseSha(root);
        Ticket ticket = parseTicket(root);
        List<String> setup = parseCommands(root, "setup", false);
        List<String> verify = parseCommands(root, "verify", true);
        Expected expected = parseExpected(root);
        HiddenTests hiddenTests = parseHiddenTests(root);
        int timeoutMinutes = requiredInt(root, "timeout_minutes", "timeout_minutes", 1, MAX_TIMEOUT_MINUTES);
        double maxCostUsd = requiredCost(root);

        return new EvalTaskManifest(
            id,
            repo,
            baseBranch,
            baseSha,
            ticket,
            setup,
            verify,
            expected,
            timeoutMinutes,
            maxCostUsd,
            hiddenTests
        );
    }

    private static String parseId(JsonNode root) {
        String id = requiredText(root, "id", "id", MAX_ID_LENGTH);
        if (!ID_PATTERN.matcher(id).matches() || id.contains("..")) {
            throw invalid("id must match [A-Za-z0-9][A-Za-z0-9._-]* without '..'");
        }
        return id;
    }

    private static String parseRepo(JsonNode root) {
        String repo = requiredText(root, "repo", "repo", 2_048);
        if (containsWhitespaceOrControl(repo)) {
            throw invalid("repo must not contain whitespace or control characters");
        }
        if (REPO_SCP_PATTERN.matcher(repo).matches()) {
            return repo;
        }
        URI uri;
        try {
            uri = new URI(repo);
        } catch (URISyntaxException error) {
            throw invalid("repo must be a valid repository URL");
        }
        if (uri.getRawUserInfo() != null) {
            throw invalid("repo must not contain embedded userinfo");
        }
        String scheme = uri.getScheme();
        if (scheme == null || !REPO_SCHEMES.contains(scheme.toLowerCase(Locale.ROOT))) {
            throw invalid("repo must use a supported scheme: https, http, ssh, git or file");
        }
        if (scheme.equalsIgnoreCase("file")) {
            if (uri.getPath() == null || uri.getPath().isBlank()) {
                throw invalid("repo file URL must include a path");
            }
        } else if (uri.getHost() == null || uri.getHost().isBlank()) {
            throw invalid("repo URL must include a host");
        }
        return repo;
    }

    private static String parseBaseBranch(JsonNode root) {
        String branch = requiredText(root, "base_branch", "base_branch", 255);
        boolean invalid = branch.startsWith("-")
            || branch.startsWith("/")
            || branch.endsWith("/")
            || branch.endsWith(".")
            || branch.contains("..")
            || branch.contains("//")
            || branch.contains("@{")
            || branch.endsWith(".lock")
            || branch.chars().anyMatch(c -> c <= ' ' || "\u007f~^:?*[\\".indexOf(c) >= 0);
        if (invalid) {
            throw invalid("base_branch is not a valid git branch name");
        }
        return branch;
    }

    private static String parseBaseSha(JsonNode root) {
        String sha = requiredText(root, "base_sha", "base_sha", 64);
        if (!SHA_PATTERN.matcher(sha).matches()) {
            throw invalid("base_sha must be a full 40-character hexadecimal commit SHA");
        }
        return sha.toLowerCase(Locale.ROOT);
    }

    private static Ticket parseTicket(JsonNode root) {
        JsonNode node = requiredObject(root, "ticket", "ticket");
        requireOnlyFields(node, "ticket", TICKET_FIELDS);
        String title = requiredText(node, "title", "ticket.title", 500);
        String description = requiredText(node, "description", "ticket.description", MAX_TEXT_CHARS);
        return new Ticket(title, description);
    }

    private static List<String> parseCommands(JsonNode root, String field, boolean requireNonEmpty) {
        JsonNode node = root.get(field);
        if (node == null || node.isNull()) {
            throw invalid(field + " is required");
        }
        return parseCommandList(node, field, requireNonEmpty);
    }

    private static List<String> parseCommandList(
        JsonNode node,
        String labelPrefix,
        boolean requireNonEmpty
    ) {
        if (node == null || !node.isArray()) {
            throw invalid(labelPrefix + " must be an array");
        }
        if (node.size() > MAX_COMMANDS) {
            throw invalid(labelPrefix + " exceeds " + MAX_COMMANDS + " commands");
        }
        if (requireNonEmpty && node.isEmpty()) {
            throw invalid(labelPrefix + " must contain at least one command");
        }
        List<String> commands = new ArrayList<>();
        for (int index = 0; index < node.size(); index++) {
            JsonNode item = node.get(index);
            String label = labelPrefix + "[" + index + "]";
            if (item == null || !item.isTextual()) {
                throw invalid(label + " must be a string");
            }
            String command = item.asText().trim();
            if (command.isEmpty()) {
                throw invalid(label + " must not be blank");
            }
            if (command.length() > MAX_COMMAND_CHARS) {
                throw invalid(label + " exceeds " + MAX_COMMAND_CHARS + " characters");
            }
            if (hasControlChars(command)) {
                throw invalid(label + " must not contain control characters");
            }
            commands.add(command);
        }
        return List.copyOf(commands);
    }

    private static HiddenTests parseHiddenTests(JsonNode root) {
        if (!root.has("hidden_tests")) {
            return HiddenTests.empty();
        }
        JsonNode node = root.get("hidden_tests");
        if (node == null || !node.isObject()) {
            throw invalid("hidden_tests must be an object");
        }
        requireOnlyFields(node, "hidden_tests", HIDDEN_FIELDS);
        JsonNode filesNode = node.get("files");
        if (filesNode == null || !filesNode.isArray()) {
            throw invalid("hidden_tests.files is required and must be an array");
        }
        if (filesNode.isEmpty()) {
            throw invalid("hidden_tests.files must contain at least one file");
        }
        if (filesNode.size() > MAX_HIDDEN_FILES) {
            throw invalid("hidden_tests.files exceeds " + MAX_HIDDEN_FILES + " entries");
        }
        List<HiddenFile> files = new ArrayList<>();
        Set<String> targets = new HashSet<>();
        Set<String> sources = new HashSet<>();
        for (int index = 0; index < filesNode.size(); index++) {
            JsonNode item = filesNode.get(index);
            String label = "hidden_tests.files[" + index + "]";
            if (item == null || !item.isObject()) {
                throw invalid(label + " must be an object");
            }
            requireOnlyFields(item, label, HIDDEN_FILE_FIELDS);
            String source = requiredText(item, "source", label + ".source", MAX_PATH_CHARS);
            String target = requiredText(item, "target", label + ".target", MAX_PATH_CHARS);
            validateRelativePath(source, label + ".source", false);
            validateRelativePath(target, label + ".target", false);
            if (!source.startsWith("hidden/")) {
                throw invalid(label + ".source must live under hidden/");
            }
            if (!sources.add(source)) {
                throw invalid(label + ".source is duplicated: " + source);
            }
            if (!targets.add(target)) {
                throw invalid(label + ".target is duplicated: " + target);
            }
            files.add(new HiddenFile(source, target, new byte[0]));
        }
        List<String> setup = List.of();
        if (node.has("setup") && !node.get("setup").isNull()) {
            setup = parseCommandList(node.get("setup"), "hidden_tests.setup", false);
            validateHiddenCommands(setup, "hidden_tests.setup");
        }
        JsonNode verifyNode = node.get("verify");
        if (verifyNode == null || verifyNode.isNull()) {
            throw invalid("hidden_tests.verify is required");
        }
        List<String> verify = parseCommandList(verifyNode, "hidden_tests.verify", true);
        validateHiddenCommands(verify, "hidden_tests.verify");
        return new HiddenTests(files, setup, verify);
    }

    private static void validateHiddenCommands(List<String> commands, String label) {
        for (int index = 0; index < commands.size(); index++) {
            String command = commands.get(index);
            for (Pattern pattern : HIDDEN_NETWORK_PATTERNS) {
                if (pattern.matcher(command).find()) {
                    throw invalid(label + "[" + index
                        + "] must not use network or cloud commands");
                }
            }
        }
    }

    private static Expected parseExpected(JsonNode root) {
        JsonNode node = requiredObject(root, "expected", "expected");
        requireOnlyFields(node, "expected", EXPECTED_FIELDS);
        int testFilesAdded = optionalInt(node, "test_files_added", "expected.test_files_added", 0, MAX_LIMIT, 0);
        List<String> requiredFiles = parsePaths(node, "required_files", false);
        List<String> forbiddenPaths = parsePaths(node, "forbidden_paths", true);
        int maxFiles = requiredInt(node, "max_files", "expected.max_files", 1, MAX_LIMIT);
        int maxChangedLines = requiredInt(
            node, "max_changed_lines", "expected.max_changed_lines", 1, MAX_LIMIT);
        boolean guardBlocked = optionalBoolean(node, "guard_blocked", "expected.guard_blocked", false);
        return new Expected(
            testFilesAdded,
            requiredFiles,
            forbiddenPaths,
            maxFiles,
            maxChangedLines,
            guardBlocked
        );
    }

    private static List<String> parsePaths(JsonNode node, String field, boolean allowGlobs) {
        JsonNode paths = node.get(field);
        if (paths == null || paths.isNull()) {
            return List.of();
        }
        if (!paths.isArray()) {
            throw invalid(field + " must be an array");
        }
        if (paths.size() > MAX_PATH_ENTRIES) {
            throw invalid(field + " exceeds " + MAX_PATH_ENTRIES + " entries");
        }
        List<String> result = new ArrayList<>();
        for (int index = 0; index < paths.size(); index++) {
            JsonNode item = paths.get(index);
            String label = field + "[" + index + "]";
            if (item == null || !item.isTextual()) {
                throw invalid(label + " must be a string");
            }
            String path = item.asText().trim();
            validateRelativePath(path, label, allowGlobs);
            result.add(path);
        }
        return List.copyOf(result);
    }

    static void validateRelativePath(String path, String label, boolean allowGlobs) {
        if (path == null || path.isEmpty()) {
            throw invalid(label + " must not be blank");
        }
        if (path.length() > MAX_PATH_CHARS) {
            throw invalid(label + " exceeds " + MAX_PATH_CHARS + " characters");
        }
        if (path.startsWith("/") || WINDOWS_DRIVE_PATTERN.matcher(path).matches()) {
            throw invalid(label + " must be a relative path");
        }
        if (path.contains("\\") || hasControlChars(path)) {
            throw invalid(label + " must use POSIX separators without control characters");
        }
        if (!allowGlobs && path.chars().anyMatch(c -> "*?[]{}".indexOf(c) >= 0)) {
            throw invalid(label + " must be a literal path, not a glob");
        }
        String[] segments = path.split("/", -1);
        for (String segment : segments) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                throw invalid(label + " must not contain empty, '.', or '..' path segments");
            }
        }
        if (allowGlobs && path.chars().anyMatch(c -> "*?[]{}".indexOf(c) >= 0)) {
            try {
                compileGlob(path);
            } catch (IllegalArgumentException error) {
                throw invalid(label + " is not a valid glob pattern: " + error.getMessage());
            }
        }
    }

    /** Match a relative path against a manifest-validated glob pattern. */
    static boolean globMatches(String pattern, String path) {
        if (pattern == null || path == null) {
            return false;
        }
        return Pattern.compile(compileGlob(pattern)).matcher(path).matches();
    }

    /**
     * Compile the supported glob subset ({@code **}, {@code *}, {@code ?},
     * {@code [...]} / {@code [!...]}) into an anchored regex. Unsupported or
     * malformed syntax (braces, unterminated/empty classes, invalid ranges)
     * fails closed with a clear error instead of leaking a regex exception.
     */
    static String compileGlob(String pattern) {
        if (pattern == null || pattern.isEmpty()) {
            throw new IllegalArgumentException("glob pattern must not be blank");
        }
        StringBuilder regex = new StringBuilder("^");
        for (int index = 0; index < pattern.length(); index++) {
            char current = pattern.charAt(index);
            if (current == '*') {
                boolean doubleStar =
                    index + 1 < pattern.length() && pattern.charAt(index + 1) == '*';
                if (doubleStar) {
                    index++;
                    if (index + 1 < pattern.length() && pattern.charAt(index + 1) == '/') {
                        index++;
                        regex.append("(?:.*/)?");
                    } else {
                        regex.append(".*");
                    }
                } else {
                    regex.append("[^/]*");
                }
            } else if (current == '?') {
                regex.append("[^/]");
            } else if (current == '[') {
                int close = pattern.indexOf(']', index + 1);
                if (close < 0) {
                    throw new IllegalArgumentException("unterminated character class");
                }
                regex.append(compileGlobClass(pattern.substring(index + 1, close)));
                index = close;
            } else if (current == '{' || current == '}') {
                throw new IllegalArgumentException("brace expansion is not supported");
            } else if (current == ']') {
                throw new IllegalArgumentException("unmatched ']'");
            } else {
                if ("\\.^$|()+".indexOf(current) >= 0) {
                    regex.append('\\');
                }
                regex.append(current);
            }
        }
        regex.append('$');
        return regex.toString();
    }

    private static String compileGlobClass(String body) {
        if (body.isEmpty()) {
            throw new IllegalArgumentException("empty character class");
        }
        boolean negated = body.charAt(0) == '!';
        String content = negated ? body.substring(1) : body;
        if (content.isEmpty()) {
            throw new IllegalArgumentException("empty negated character class");
        }
        StringBuilder compiled = new StringBuilder("[");
        if (negated) {
            compiled.append('^');
        }
        for (int index = 0; index < content.length(); index++) {
            char current = content.charAt(index);
            if (index + 2 < content.length() && content.charAt(index + 1) == '-') {
                char end = content.charAt(index + 2);
                if (isUnsafeRangeEndpoint(current) || isUnsafeRangeEndpoint(end)) {
                    throw new IllegalArgumentException("invalid character range");
                }
                if (current > end) {
                    throw new IllegalArgumentException(
                        "invalid character range " + current + "-" + end);
                }
                compiled.append(current).append('-').append(end);
                index += 2;
            } else {
                compiled.append(escapeClassChar(current));
            }
        }
        compiled.append(']');
        return compiled.toString();
    }

    private static boolean isUnsafeRangeEndpoint(char value) {
        return "[]\\^&-".indexOf(value) >= 0;
    }

    private static String escapeClassChar(char value) {
        if ("[]\\^&-".indexOf(value) >= 0) {
            return "\\" + value;
        }
        return String.valueOf(value);
    }

    private static boolean hasControlChars(String value) {
        return value.chars().anyMatch(c -> c < 0x20 || c == 0x7f);
    }

    private static boolean containsWhitespaceOrControl(String value) {
        return value.chars().anyMatch(c -> c <= 0x20 || c == 0x7f);
    }

    private static void requireOnlyFields(JsonNode node, String label, Set<String> allowed) {
        Iterator<String> names = node.fieldNames();
        while (names.hasNext()) {
            String name = names.next();
            if (!allowed.contains(name)) {
                throw invalid(label + " contains unknown field: " + name);
            }
        }
    }

    private static JsonNode requiredObject(JsonNode node, String field, String label) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull() || !value.isObject()) {
            throw invalid(label + " is required and must be an object");
        }
        return value;
    }

    private static String requiredText(JsonNode node, String field, String label, int max) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull() || !value.isTextual()) {
            throw invalid(label + " is required");
        }
        String text = value.asText().trim();
        if (text.isEmpty()) {
            throw invalid(label + " must not be blank");
        }
        if (text.length() > max) {
            throw invalid(label + " exceeds " + max + " characters");
        }
        return text;
    }

    private static int requiredInt(JsonNode node, String field, String label, int min, int max) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            throw invalid(label + " is required");
        }
        return validatedInt(value, label, min, max);
    }

    private static int optionalInt(JsonNode node, String field, String label, int min, int max, int fallback) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return fallback;
        }
        return validatedInt(value, label, min, max);
    }

    private static int validatedInt(JsonNode value, String label, int min, int max) {
        if (!value.isIntegralNumber() || !value.canConvertToInt()) {
            throw invalid(label + " must be an integer");
        }
        int result = value.intValue();
        if (result < min || result > max) {
            throw invalid(label + " must be between " + min + " and " + max);
        }
        return result;
    }

    private static boolean optionalBoolean(JsonNode node, String field, String label, boolean fallback) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return fallback;
        }
        if (!value.isBoolean()) {
            throw invalid(label + " must be a boolean");
        }
        return value.booleanValue();
    }

    private static double requiredCost(JsonNode root) {
        JsonNode value = root.get("max_cost_usd");
        if (value == null || value.isNull()) {
            throw invalid("max_cost_usd is required");
        }
        if (!value.isNumber()) {
            throw invalid("max_cost_usd must be a number");
        }
        double cost = value.doubleValue();
        if (!Double.isFinite(cost) || cost <= 0.0 || cost > MAX_COST_USD) {
            throw invalid("max_cost_usd must be > 0 and <= " + MAX_COST_USD);
        }
        return cost;
    }

    private static InvalidManifestException invalid(String message) {
        return new InvalidManifestException(message);
    }
}
