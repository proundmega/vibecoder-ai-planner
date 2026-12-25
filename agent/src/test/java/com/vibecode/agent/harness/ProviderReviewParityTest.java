package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.time.Duration;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-157 FR3/NFR1: the OpenCode harness reviewer supports every provider
 * family the retired direct-API reviewer accepted, with read-only review
 * permissions and isolated secret material.
 */
class ProviderReviewParityTest {

    @TempDir
    Path tempDir;

    private final ObjectMapper mapper = new ObjectMapper();

    private static HarnessConfig harnessConfig() {
        return new HarnessConfig(
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of(),
            List.of(".env*", ".github/workflows/**", "**/secrets/**"),
            null,
            "restart"
        );
    }

    private static final class ExpectedProvider {
        final String type;
        final String baseUrl;
        final String model;
        final String providerId;
        final String npm;
        final String expectedBaseUrl;

        ExpectedProvider(String type, String baseUrl, String model,
                         String providerId, String npm, String expectedBaseUrl) {
            this.type = type;
            this.baseUrl = baseUrl;
            this.model = model;
            this.providerId = providerId;
            this.npm = npm;
            this.expectedBaseUrl = expectedBaseUrl;
        }
    }

    @Test
    void FR3MapsEverySupportedProviderFamilyForReviewHarness() throws Exception {
        List<ExpectedProvider> cases = List.of(
            new ExpectedProvider("claude", null, "claude-sonnet", "anthropic", null, null),
            new ExpectedProvider("anthropic", null, "claude-opus", "anthropic", null, null),
            new ExpectedProvider("openai", null, "gpt-6-sol", "openai", null, null),
            new ExpectedProvider("opencode", null, "big-pickle", "opencode",
                "@ai-sdk/openai", "https://opencode.ai/inference/openai/v1"),
            new ExpectedProvider("opencode-go", null, "deepseek-v4.1-flash", "opencode-go",
                "@ai-sdk/openai", "https://opencode.ai/inference/go/openai/v1"),
            new ExpectedProvider("generic", "https://llm.example/v1", "model-x", "vibecode",
                "@ai-sdk/openai-compatible", "https://llm.example/v1")
        );

        for (ExpectedProvider expected : cases) {
            Path dir = tempDir.resolve(expected.type);
            String key = "secret-key-" + expected.type + "-123456";
            ProviderSettings provider = new ProviderSettings(
                expected.type, key, expected.baseUrl, expected.model, 4096);

            Path configFile = OpenCodeConfigWriter.write(
                dir, provider, harnessConfig(), false, true);
            JsonNode root = mapper.readTree(configFile.toFile());
            JsonNode providerNode = root.path("provider").path(expected.providerId);

            assertEquals(expected.providerId + "/" + expected.model,
                root.path("model").asText(), expected.type);
            assertTrue(root.path("provider").has(expected.providerId), expected.type);
            if (expected.npm == null) {
                assertFalse(providerNode.has("npm"), expected.type);
            } else {
                assertEquals(expected.npm, providerNode.path("npm").asText(), expected.type);
            }
            if (expected.expectedBaseUrl == null) {
                assertFalse(providerNode.path("options").has("baseURL"), expected.type);
            } else {
                assertEquals(expected.expectedBaseUrl,
                    providerNode.path("options").path("baseURL").asText(), expected.type);
            }
            assertEquals("{file:./provider.key}",
                providerNode.path("options").path("apiKey").asText(), expected.type);
            assertEquals(key, Files.readString(dir.resolve("provider.key")).trim(), expected.type);
            assertFalse(Files.readString(configFile).contains(key), expected.type);
        }
    }

    @Test
    void NFR1ReviewConfigKeepsReadOnlyPermissionsAndSecretFileIsolation() throws Exception {
        Path dir = tempDir.resolve("review");
        String key = "review-provider-key-abcdef123456";
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", key, null, "deepseek-v4.1-flash", 4096);

        Path configFile = OpenCodeConfigWriter.write(
            dir, provider, harnessConfig(), false, true);
        JsonNode root = mapper.readTree(configFile.toFile());
        JsonNode permission = root.path("permission");

        for (String denied : List.of("edit", "write", "multiedit", "patch",
                "read", "grep", "lsp", "sandbox_write", "sandbox_edit")) {
            assertEquals("deny", permission.path(denied).asText(), denied);
        }
        for (String allowed : List.of("glob", "sandbox_read", "sandbox_grep")) {
            assertEquals("allow", permission.path(allowed).asText(), allowed);
        }
        assertEquals("disabled", root.path("share").asText());
        assertFalse(Files.readString(configFile).contains(key));
        assertEquals(key, Files.readString(dir.resolve("provider.key")).trim());
        assertEquals(List.of("provider.key"), Files.list(dir)
            .map(path -> path.getFileName().toString())
            .filter(name -> !name.equals("opencode.json"))
            .toList());
        try {
            Set<PosixFilePermission> perms = Files.getPosixFilePermissions(dir.resolve("provider.key"));
            assertEquals(Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE), perms);
        } catch (UnsupportedOperationException ignored) {
            // POSIX permissions are not available on this filesystem.
        }
    }
}
