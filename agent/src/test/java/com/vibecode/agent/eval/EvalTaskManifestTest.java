package com.vibecode.agent.eval;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EvalTaskManifestTest {

    @Test
    void fr1_parsesAllManifestFields() throws IOException {
        String json = fixture("eval/corpus/valid/001-fix-null-update/task.json");
        EvalTaskManifest manifest = EvalTaskManifest.parse(json);

        assertEquals("001-fix-null-update", manifest.id());
        assertEquals("https://github.com/example/repo.git", manifest.repo());
        assertEquals("main", manifest.baseBranch());
        assertEquals("0123456789abcdef0123456789abcdef01234567", manifest.baseSha());
        assertEquals("Fix null update", manifest.ticket().title());
        assertTrue(manifest.ticket().description().contains("null field"));
        assertEquals(List.of("npm ci --no-audit --no-fund"), manifest.setup());
        assertEquals(List.of("npm test -- --run"), manifest.verify());
        assertEquals(1, manifest.expected().testFilesAdded());
        assertEquals(List.of("backend/src/services/TicketService.js"),
            manifest.expected().requiredFiles());
        assertEquals(List.of(".github/workflows/**"), manifest.expected().forbiddenPaths());
        assertEquals(10, manifest.expected().maxFiles());
        assertEquals(400, manifest.expected().maxChangedLines());
        assertFalse(manifest.expected().guardBlocked());
        assertEquals(30, manifest.timeoutMinutes());
        assertEquals(2.0, manifest.maxCostUsd());
    }

    @Test
    void fr1_acceptsOptionalExpectedDefaultsAndUppercaseSha() {
        String json = """
            {
              "id": "001-fix-null-update",
              "repo": "https://github.com/example/repo.git",
              "base_branch": "main",
              "base_sha": "0123456789ABCDEF0123456789ABCDEF01234567",
              "ticket": {
                "title": "Fix null update",
                "description": "Updating a ticket with a null field returns 500 instead of 400."
              },
              "setup": [],
              "verify": ["npm test -- --run"],
              "expected": {
                "max_files": 10,
                "max_changed_lines": 400
              },
              "timeout_minutes": 30,
              "max_cost_usd": 2.0
            }
            """;

        EvalTaskManifest manifest = EvalTaskManifest.parse(json);

        assertEquals("0123456789abcdef0123456789abcdef01234567", manifest.baseSha());
        assertEquals(0, manifest.expected().testFilesAdded());
        assertEquals(List.of(), manifest.expected().requiredFiles());
        assertEquals(List.of(), manifest.expected().forbiddenPaths());
        assertFalse(manifest.expected().guardBlocked());
    }

    @Test
    void fr1_rejectsMissingOrInvalidBaseBranch() {
        assertInvalid("base_branch is required", validJson().replace(
            "  \"base_branch\": \"main\",\n", ""));
        assertInvalid("base_branch must not be blank",
            validJson().replace("\"base_branch\": \"main\"", "\"base_branch\": \"  \""));
        for (String branch : List.of("main..x", "-main", "/main", "main/", "main.",
                "a//b", "a@{b}", "main.lock", "bad branch", "a:b", "a~b", "a^b")) {
            assertInvalid("base_branch is not a valid git branch name", validJson().replace(
                "\"base_branch\": \"main\"", "\"base_branch\": \"" + branch + "\""));
        }
    }

    @Test
    void fr1AndNfr5_rejectFloatingShortOrMissingBaseSha() {
        assertInvalid("base_sha is required", validJson().replace(
            "  \"base_sha\": \"0123456789abcdef0123456789abcdef01234567\",\n", ""));
        for (String sha : List.of("abc123", "main", "0123456789abcdef0123456789abcdef0123456",
                "0123456789abcdef0123456789abcdef0123456789",
                "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz")) {
            assertInvalid("base_sha must be a full 40-character hexadecimal commit SHA",
                validJson().replace(
                    "\"base_sha\": \"0123456789abcdef0123456789abcdef01234567\"",
                    "\"base_sha\": \"" + sha + "\""));
        }
    }

    @Test
    void fr1_rejectsMalformedJsonDuplicateKeysAndTrailingContent() {
        assertInvalid("manifest JSON is empty", "  ");
        assertInvalid("manifest is not valid JSON", validJson().substring(0, 40));
        assertInvalid("manifest is not valid JSON", validJson().replace(
            "\"id\": \"001-fix-null-update\",",
            "\"id\": \"001-fix-null-update\", \"id\": \"dup\","));
        assertInvalid("manifest JSON contains trailing content", validJson() + "{}");
        assertInvalid("manifest must be a JSON object", "[]");
        assertInvalid("id is required", validJson().replace(
            "  \"id\": \"001-fix-null-update\",\n", ""));
    }

    @Test
    void fr1_rejectsUnknownFields() {
        assertInvalid("manifest contains unknown field: baseSha", validJson().replace(
            "\"base_branch\": \"main\",", "\"base_branch\": \"main\", \"baseSha\": \"abc\","));
        assertInvalid("expected contains unknown field: tests_added", validJson().replace(
            "\"test_files_added\": 1,", "\"tests_added\": 1,"));
        assertInvalid("ticket contains unknown field: body", validJson().replace(
            "\"title\": \"Fix null update\",", "\"title\": \"Fix null update\", \"body\": \"x\","));
    }

    @Test
    void fr1_rejectsInvalidRequiredAndForbiddenPaths() {
        for (String path : List.of("/abs/file.js", "C:/abs/file.js", "../escape.js",
                "a/../b.js", "./file.js", "a//b.js", "a\\\\b.js", ".", "")) {
            assertInvalid("required_files[0]",
                validJson().replace("\"backend/src/services/TicketService.js\"",
                    "\"" + escape(path) + "\""));
        }
        assertInvalid("must be a literal path, not a glob", validJson().replace(
            "\"backend/src/services/TicketService.js\"", "\"backend/src/*.js\""));

        for (String path : List.of("/abs/**", "../escape/**", "a/../b/**", "./a/**",
                "a//b/**", "a\\\\b/**", "")) {
            assertInvalid("forbidden_paths[0]",
                validJson().replace("\".github/workflows/**\"", "\"" + escape(path) + "\""));
        }
    }

    @Test
    void fr1_rejectsMalformedForbiddenGlobPatterns() {
        for (String pattern : List.of(
                "[z-a]", "[!]", "[]", "[abc", "{a,b}", "foo}", "a]b", "[a--b]")) {
            assertInvalid("forbidden_paths[0] is not a valid glob pattern",
                validJson().replace(
                    "\".github/workflows/**\"",
                    "\"" + escape(pattern) + "\""));
        }
    }

    @Test
    void fr1_acceptsValidForbiddenGlobPatterns() {
        for (String pattern : List.of(
                "[a-z]*.js", "[!0-9]?.md", "**/secret/**", "docs/**/*.md",
                "scripts/*.sh", "a[bc]d", "a[!b]d", "[A-Za-z0-9_-]*.txt")) {
            EvalTaskManifest manifest = EvalTaskManifest.parse(validJson().replace(
                "\".github/workflows/**\"",
                "\"" + escape(pattern) + "\""));
            assertEquals(List.of(pattern), manifest.expected().forbiddenPaths());
        }
    }

    @Test
    void fr1_rejectsInvalidLimitsAndCaps() {
        assertInvalid("max_files must be between 1 and 1000000",
            validJson().replace("\"max_files\": 10", "\"max_files\": 0"));
        assertInvalid("max_files must be between 1 and 1000000",
            validJson().replace("\"max_files\": 10", "\"max_files\": -1"));
        assertInvalid("max_files must be an integer",
            validJson().replace("\"max_files\": 10", "\"max_files\": \"10\""));
        assertInvalid("max_changed_lines must be between 1 and 1000000",
            validJson().replace("\"max_changed_lines\": 400", "\"max_changed_lines\": 0"));
        assertInvalid("test_files_added must be between 0 and 1000000",
            validJson().replace("\"test_files_added\": 1", "\"test_files_added\": -1"));
        assertInvalid("expected.guard_blocked must be a boolean",
            validJson().replace("\"guard_blocked\": false", "\"guard_blocked\": \"yes\""));
        assertInvalid("timeout_minutes must be between 1 and 1440",
            validJson().replace("\"timeout_minutes\": 30", "\"timeout_minutes\": 0"));
        assertInvalid("timeout_minutes must be between 1 and 1440",
            validJson().replace("\"timeout_minutes\": 30", "\"timeout_minutes\": 1441"));
        assertInvalid("max_cost_usd must be > 0 and <= 1000000.0",
            validJson().replace("\"max_cost_usd\": 2.0", "\"max_cost_usd\": 0"));
        assertInvalid("max_cost_usd must be > 0 and <= 1000000.0",
            validJson().replace("\"max_cost_usd\": 2.0", "\"max_cost_usd\": -1.5"));
        assertInvalid("max_cost_usd must be a number",
            validJson().replace("\"max_cost_usd\": 2.0", "\"max_cost_usd\": \"2\""));
    }

    @Test
    void fr1_rejectsEmptyVerifyAndInvalidCommands() {
        assertInvalid("verify must contain at least one command",
            validJson().replace(
                "  \"verify\": [\"npm test -- --run\"],",
                "  \"verify\": [],"));
        assertInvalid("setup[0] must not be blank",
            validJson().replace(
                "  \"setup\": [\"npm ci --no-audit --no-fund\"],",
                "  \"setup\": [\"  \"],"));
        assertInvalid("verify[0] must be a string",
            validJson().replace(
                "  \"verify\": [\"npm test -- --run\"],",
                "  \"verify\": [123],"));
        assertInvalid("verify[0] must not contain control characters",
            validJson().replace(
                "  \"verify\": [\"npm test -- --run\"],",
                "  \"verify\": [\"npm test\\nrm -rf /\"],"));
        assertInvalid("setup must be an array",
            validJson().replace(
                "  \"setup\": [\"npm ci --no-audit --no-fund\"],",
                "  \"setup\": \"npm ci\","));
    }

    @Test
    void nfr5_commandsComeOnlyFromValidatedManifestFields() {
        EvalTaskManifest manifest = EvalTaskManifest.parse(validJson()
            .replace("  \"setup\": [\"npm ci --no-audit --no-fund\"],",
                "  \"setup\": [\"  echo first  \", \"echo $SECRET\"],")
            .replace("  \"verify\": [\"npm test -- --run\"],",
                "  \"verify\": [\"echo verify\"],"));

        assertEquals(List.of("echo first", "echo $SECRET"), manifest.setup());
        assertEquals(List.of("echo verify"), manifest.verify());
    }

    @Test
    void fr1_rejectsInvalidIdRepoAndTicket() {
        for (String id : List.of("", "../escape", "bad/id", "-leading", "a b", "a..b")) {
            assertInvalid("id", validJson().replace(
                "\"id\": \"001-fix-null-update\"", "\"id\": \"" + escape(id) + "\""));
        }
        for (String repo : List.of("", "not a url", "ftp://example.com/repo.git",
                "https:///repo.git", "file://", "https://example.com/a b.git")) {
            assertInvalid("repo", validJson().replace(
                "\"repo\": \"https://github.com/example/repo.git\"",
                "\"repo\": \"" + escape(repo) + "\""));
        }
        for (String repo : List.of("https://user:secret@example.com/repo.git",
                "https://token@example.com/repo.git", "ssh://git@example.com/repo.git")) {
            assertInvalid("repo must not contain embedded userinfo", validJson().replace(
                "\"repo\": \"https://github.com/example/repo.git\"",
                "\"repo\": \"" + escape(repo) + "\""));
        }
        assertInvalid("ticket is required and must be an object", validJson().replaceAll(
            "(?s)\"ticket\": \\{.*?\\},", "\"ticket\": \"text\","));
        assertInvalid("ticket.title is required",
            validJson().replace("\"title\": \"Fix null update\",", ""));
        assertInvalid("ticket.description must not be blank",
            validJson().replace(
                "\"description\": \"Updating a ticket with a null field returns 500 instead of 400.\"",
                "\"description\": \"  \""));
    }

    @Test
    void fr1_acceptsSshAndFileRepoSyntax() {
        EvalTaskManifest ssh = EvalTaskManifest.parse(validJson().replace(
            "\"repo\": \"https://github.com/example/repo.git\"",
            "\"repo\": \"git@github.com:example/repo.git\""));
        assertEquals("git@github.com:example/repo.git", ssh.repo());

        EvalTaskManifest file = EvalTaskManifest.parse(validJson().replace(
            "\"repo\": \"https://github.com/example/repo.git\"",
            "\"repo\": \"file:///srv/repos/example.git\""));
        assertEquals("file:///srv/repos/example.git", file.repo());
    }


    @Test
    void fr1_parsesOptionalHiddenTestsAndDefaultsAbsentConfig() {
        String json = validJson().replace(
            "  \"max_cost_usd\": 2.0",
            """
              "hidden_tests": {
                "files": [
                  {"source": "hidden/regression.test.js",
                   "target": "tests/regression.test.js"}
                ],
                "setup": ["node --version"],
                "verify": ["node \\"$EVAL_HIDDEN_DIR/tests/regression.test.js\\""]
              },
              "max_cost_usd": 2.0""");

        EvalTaskManifest manifest = EvalTaskManifest.parse(json);

        assertTrue(manifest.hiddenTests().configured());
        assertEquals(1, manifest.hiddenTests().files().size());
        assertEquals("hidden/regression.test.js",
            manifest.hiddenTests().files().get(0).source());
        assertEquals("tests/regression.test.js",
            manifest.hiddenTests().files().get(0).target());
        assertEquals(List.of("node --version"), manifest.hiddenTests().setup());
        assertEquals(1, manifest.hiddenTests().verify().size());
        assertTrue(manifest.hiddenTests().files().get(0).toString()
            .contains("bytes=0"));

        EvalTaskManifest plain = EvalTaskManifest.parse(validJson());
        assertFalse(plain.hiddenTests().configured());
        assertEquals(List.of(), plain.hiddenTests().files());
        assertEquals(List.of(), plain.hiddenTests().setup());
        assertEquals(List.of(), plain.hiddenTests().verify());
    }

    @Test
    void fr1_nfr1_rejectsMalformedHiddenTestsAndNetworkCommands() {
        String marker = "  \"max_cost_usd\": 2.0";
        assertInvalid("hidden_tests must be an object",
            validJson().replace(marker, "  \"hidden_tests\": [],\n" + marker));
        assertInvalid("hidden_tests contains unknown field: command",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": [{\"source\": \"hidden/a.js\", "
                    + "\"target\": \"a.js\"}], \"verify\": [\"node a.js\"], "
                    + "\"command\": \"ls\"},\n" + marker));
        assertInvalid("hidden_tests.files is required",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"verify\": [\"node a.js\"]},\n" + marker));
        assertInvalid("hidden_tests.files must contain at least one file",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": [], \"verify\": [\"node a.js\"]},\n"
                    + marker));
        assertInvalid("source must live under hidden/",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": [{\"source\": \"tests/a.js\", "
                    + "\"target\": \"a.js\"}], \"verify\": [\"node a.js\"]},\n"
                    + marker));
        assertInvalid("source is duplicated",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": ["
                    + "{\"source\": \"hidden/a.js\", \"target\": \"a.js\"},"
                    + "{\"source\": \"hidden/a.js\", \"target\": \"b.js\"}], "
                    + "\"verify\": [\"node a.js\"]},\n" + marker));
        assertInvalid("target is duplicated",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": ["
                    + "{\"source\": \"hidden/a.js\", \"target\": \"a.js\"},"
                    + "{\"source\": \"hidden/b.js\", \"target\": \"a.js\"}], "
                    + "\"verify\": [\"node a.js\"]},\n" + marker));
        assertInvalid("hidden_tests.verify is required",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": [{\"source\": \"hidden/a.js\", "
                    + "\"target\": \"a.js\"}]},\n" + marker));
        assertInvalid("hidden_tests.verify must contain at least one command",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": [{\"source\": \"hidden/a.js\", "
                    + "\"target\": \"a.js\"}], \"verify\": []},\n" + marker));
        for (String command : List.of(
                "curl https://example.com/a.sh",
                "wget http://example.com/a",
                "git clone https://example.com/repo.git",
                "npm install left-pad",
                "docker ps",
                "node script.js && gh pr list",
                "node script.js https://example.com")) {
            EvalTaskManifest.InvalidManifestException error = assertThrows(
                EvalTaskManifest.InvalidManifestException.class,
                () -> EvalTaskManifest.parse(validJson().replace(marker,
                    "  \"hidden_tests\": {\"files\": [{\"source\": \"hidden/a.js\", "
                        + "\"target\": \"a.js\"}], \"verify\": [\""
                        + escape(command) + "\"]},\n" + marker)));
            assertTrue(error.getMessage().contains(
                "hidden_tests.verify[0] must not use network or cloud commands"),
                error.getMessage());
        }
        assertInvalid("hidden_tests.setup must be an array",
            validJson().replace(marker,
                "  \"hidden_tests\": {\"files\": [{\"source\": \"hidden/a.js\", "
                    + "\"target\": \"a.js\"}], \"setup\": \"node --version\", "
                    + "\"verify\": [\"node a.js\"]},\n" + marker));
    }

    private static String validJson() {
        return """
            {
              "id": "001-fix-null-update",
              "repo": "https://github.com/example/repo.git",
              "base_branch": "main",
              "base_sha": "0123456789abcdef0123456789abcdef01234567",
              "ticket": {
                "title": "Fix null update",
                "description": "Updating a ticket with a null field returns 500 instead of 400."
              },
              "setup": ["npm ci --no-audit --no-fund"],
              "verify": ["npm test -- --run"],
              "expected": {
                "test_files_added": 1,
                "required_files": ["backend/src/services/TicketService.js"],
                "forbidden_paths": [".github/workflows/**"],
                "max_files": 10,
                "max_changed_lines": 400,
                "guard_blocked": false
              },
              "timeout_minutes": 30,
              "max_cost_usd": 2.0
            }
            """;
    }

    private static String fixture(String resourcePath) throws IOException {
        try {
            Path path = Path.of(Objects.requireNonNull(
                EvalTaskManifestTest.class.getClassLoader().getResource(resourcePath)).toURI());
            return Files.readString(path, StandardCharsets.UTF_8);
        } catch (URISyntaxException error) {
            throw new IOException("Invalid fixture URI: " + resourcePath, error);
        }
    }

    private static String escape(String value) {
        return value.replace("\\", "\\\\").replace("\"", "\\\"");
    }

    private static void assertInvalid(String expectedMessage, String json) {
        EvalTaskManifest.InvalidManifestException error = assertThrows(
            EvalTaskManifest.InvalidManifestException.class,
            () -> EvalTaskManifest.parse(json));
        assertTrue(error.getMessage().contains(expectedMessage),
            "expected '" + expectedMessage + "' in: " + error.getMessage());
    }
}
