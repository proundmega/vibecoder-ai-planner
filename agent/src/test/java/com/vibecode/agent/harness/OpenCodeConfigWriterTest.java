package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class OpenCodeConfigWriterTest {

    @TempDir
    Path tempDir;

    private final ObjectMapper mapper = new ObjectMapper();

    private HarnessConfig config(String modelOverride) {
        return new HarnessConfig(
            
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of(),
            List.of(".env*", ".github/workflows/**", "**/secrets/**"),
            modelOverride,
            "restart"
        );
    }

    @Test
    void writesOpenCodeGoProviderWithoutLeakingKey() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);

        Path configFile = OpenCodeConfigWriter.write(tempDir, provider, config(null), tempDir);
        JsonNode root = mapper.readTree(configFile.toFile());

        assertEquals("opencode-go/beam-free", root.path("model").asText());
        assertEquals("disabled", root.path("share").asText());
        assertFalse(root.path("autoupdate").asBoolean());
        assertEquals("deny", root.path("permission").path("question").asText());
        assertEquals("deny", root.path("permission").path("doom_loop").asText());        assertEquals("deny", root.path("permission").path("bash").path("git push*").asText());
        assertEquals("deny", root.path("permission").path("edit").asText());
        assertEquals("deny", root.path("permission").path("write").asText());
        assertEquals("allow", root.path("permission").path("sandbox_write").asText());
        JsonNode go = root.path("provider").path("opencode-go");
        assertTrue(root.path("provider").has("opencode-go"));
        assertEquals("@ai-sdk/openai", go.path("npm").asText());
        assertEquals("https://opencode.ai/inference/go/openai/v1",
            go.path("options").path("baseURL").asText());
        assertEquals("{file:./provider.key}", go.path("options").path("apiKey").asText());

        String configText = Files.readString(configFile);
        assertFalse(configText.contains("oc_sk_secret"));
        assertEquals("oc_sk_secret", Files.readString(tempDir.resolve("provider.key")).trim());
    }

    @Test
    void opencodeProvidersUseTheResponsesApiAndKeepACustomBaseUrl() throws Exception {
        ProviderSettings custom = new ProviderSettings(
            "opencode-go", "oc_sk_secret", "https://proxy.example/v1", "model-x", 4096);
        Path customFile = OpenCodeConfigWriter.write(
            tempDir.resolve("custom"), custom, config(null), tempDir);
        JsonNode customProvider = mapper.readTree(customFile.toFile())
            .path("provider").path("opencode-go");
        assertEquals("@ai-sdk/openai", customProvider.path("npm").asText());
        assertEquals("https://proxy.example/v1",
            customProvider.path("options").path("baseURL").asText());

        ProviderSettings console = new ProviderSettings(
            "opencode", "oc_sk_secret", null, "model-y", 4096);
        Path consoleFile = OpenCodeConfigWriter.write(
            tempDir.resolve("console"), console, config(null), tempDir);
        JsonNode consoleProvider = mapper.readTree(consoleFile.toFile())
            .path("provider").path("opencode");
        assertEquals("@ai-sdk/openai", consoleProvider.path("npm").asText());
        assertEquals("https://opencode.ai/inference/openai/v1",
            consoleProvider.path("options").path("baseURL").asText());

        ProviderSettings vibecode = new ProviderSettings(
            "vibecode", "oc_sk_secret", "https://llm.example/v1", "model-z", 4096);
        Path vibecodeFile = OpenCodeConfigWriter.write(
            tempDir.resolve("vibecode"), vibecode, config(null), tempDir);
        JsonNode vibecodeProvider = mapper.readTree(vibecodeFile.toFile())
            .path("provider").path("vibecode");
        assertEquals("@ai-sdk/openai-compatible", vibecodeProvider.path("npm").asText());
        assertEquals("https://llm.example/v1",
            vibecodeProvider.path("options").path("baseURL").asText());
    }

    @Test
    void deniesBuiltInReadAndGrepAndAllowsGuardedTools() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);

        Path configFile = OpenCodeConfigWriter.write(tempDir, provider, config(null), tempDir);
        JsonNode permission = mapper.readTree(configFile.toFile()).path("permission");

        assertEquals("deny", permission.path("read").asText());
        assertEquals("deny", permission.path("grep").asText());
        assertEquals("deny", permission.path("lsp").asText());
        assertEquals("deny", permission.path("edit").asText());
        assertEquals("deny", permission.path("write").asText());
        assertEquals("deny", permission.path("multiedit").asText());
        assertEquals("deny", permission.path("patch").asText());
        assertEquals("allow", permission.path("sandbox_read").asText());
        assertEquals("allow", permission.path("sandbox_grep").asText());
        assertEquals("allow", permission.path("sandbox_write").asText());
        assertEquals("allow", permission.path("sandbox_edit").asText());
    }

    @Test
    void sandboxedBashDisablesTheBuiltInToolAndAllowsTheBridgeTool() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);

        Path configFile = OpenCodeConfigWriter.write(
            tempDir, provider, config(null), true);
        JsonNode root = mapper.readTree(configFile.toFile());

        assertEquals("deny", root.path("permission").path("bash").asText());
        assertEquals("deny", root.path("permission").path("shell").asText());
        assertEquals("deny", root.path("permission").path("grep").asText());
        assertEquals("deny", root.path("permission").path("read").asText());
        assertEquals("deny", root.path("permission").path("edit").asText());
        assertEquals("deny", root.path("permission").path("write").asText());
        assertEquals("allow", root.path("permission").path("sandbox_bash").asText());
        assertEquals("allow", root.path("permission").path("sandbox_grep").asText());
        assertEquals("allow", root.path("permission").path("sandbox_read").asText());
        assertEquals("allow", root.path("permission").path("sandbox_write").asText());
        assertEquals("allow", root.path("permission").path("sandbox_edit").asText());

        Path hostFile = OpenCodeConfigWriter.write(
            tempDir.resolve("host"), provider, config(null), false);
        JsonNode host = mapper.readTree(hostFile.toFile()).path("permission");
        assertEquals("deny", host.path("grep").asText());
        assertEquals("deny", host.path("read").asText());
        assertEquals("deny", host.path("edit").asText());
        assertEquals("deny", host.path("write").asText());
        assertEquals("allow", host.path("sandbox_grep").asText());
        assertEquals("allow", host.path("sandbox_read").asText());
        assertEquals("allow", host.path("sandbox_write").asText());
        assertEquals("allow", host.path("sandbox_edit").asText());
    }

    @Test
    void reviewModeDeniesWriteAndEditBridgeTools() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);
        HarnessConfig reviewConfig = new HarnessConfig(
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of(),
            List.of(".env*"),
            null,
            "restart",
            new HarnessConfig.QuestionLoopConfig(
                true, Duration.ofMinutes(60), Duration.ofSeconds(5), 3, 3));

        Path configFile = OpenCodeConfigWriter.write(
            tempDir, provider, reviewConfig, false, true);
        JsonNode permission = mapper.readTree(configFile.toFile()).path("permission");

        assertEquals("deny", permission.path("edit").asText());
        assertEquals("deny", permission.path("write").asText());
        assertEquals("deny", permission.path("multiedit").asText());
        assertEquals("deny", permission.path("patch").asText());
        assertEquals("deny", permission.path("sandbox_write").asText());
        assertEquals("deny", permission.path("sandbox_edit").asText());
        assertEquals("allow", permission.path("sandbox_read").asText());
        assertEquals("allow", permission.path("sandbox_grep").asText());
        // Review mode denies the human loop and every shell path even when the
        // operator enabled the question loop for the build harness.
        assertEquals("deny", permission.path("question").asText());
        assertEquals("deny", permission.path("bash").asText());
        assertEquals("deny", permission.path("shell").asText());
        assertEquals("deny", permission.path("sandbox_bash").asText());
    }

    @Test
    void judgeModeDeniesEveryToolIncludingCatchAll() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);
        Path configFile = OpenCodeConfigWriter.write(
            tempDir, provider, config(null), false, OpenCodeConfigWriter.Mode.JUDGE);
        JsonNode root = mapper.readTree(configFile.toFile());
        JsonNode permission = root.path("permission");

        // Every legacy permission entry must deny, and a catch-all must cover
        // tools that are not enumerated in the config.
        assertEquals("deny", permission.path("*").asText());
        var fields = permission.fields();
        int permissionFields = 0;
        while (fields.hasNext()) {
            var entry = fields.next();
            permissionFields++;
            assertEquals("deny", entry.getValue().asText(), entry.getKey());
        }
        assertTrue(permissionFields > 20);

        // V2 uses ordered rules; its catch-all must deny every action/resource.
        JsonNode rules = root.path("permissions");
        assertTrue(rules.isArray());
        assertEquals(1, rules.size());
        JsonNode catchAll = rules.get(0);
        assertEquals("*", catchAll.path("action").asText());
        assertEquals("*", catchAll.path("resource").asText());
        assertEquals("deny", catchAll.path("effect").asText());
    }

    @Test
    void qaModeAllowsSandboxBashButDeniesEditsAndPublishing() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);
        Path configFile = OpenCodeConfigWriter.write(
            tempDir, provider, config(null), true, OpenCodeConfigWriter.Mode.QA);
        JsonNode root = mapper.readTree(configFile.toFile());
        JsonNode permission = root.path("permission");

        for (String denied : List.of(
            "edit", "write", "multiedit", "patch", "apply_patch",
            "sandbox_write", "sandbox_edit", "read", "grep", "lsp",
            "webfetch", "websearch", "task", "question", "doom_loop",
            "external_directory", "bash", "shell"
        )) {
            assertEquals("deny", permission.path(denied).asText(), denied);
        }
        for (String allowed : List.of(
            "sandbox_bash", "sandbox_read", "sandbox_grep", "glob", "todowrite"
        )) {
            assertEquals("allow", permission.path(allowed).asText(), allowed);
        }

        // V2 ignores the deprecated map; QA must carry an ordered ruleset
        // with a catch-all deny followed by the guarded read-only allows.
        JsonNode rules = root.path("permissions");
        assertTrue(rules.isArray());
        assertEquals("*", rules.get(0).path("action").asText());
        assertEquals("deny", rules.get(0).path("effect").asText());
        java.util.Map<String, String> effects = new java.util.HashMap<>();
        for (JsonNode rule : rules) {
            assertEquals("*", rule.path("resource").asText());
            effects.put(rule.path("action").asText(), rule.path("effect").asText());
        }
        for (String allowed : List.of(
            "sandbox_bash", "sandbox_read", "sandbox_grep", "glob", "todowrite"
        )) {
            assertEquals("allow", effects.get(allowed), allowed);
        }
        assertFalse(effects.containsKey("edit"));
        assertFalse(effects.containsKey("write"));
        assertFalse(effects.containsKey("shell"));
        assertFalse(effects.containsKey("bash"));
        assertFalse(effects.containsKey("sandbox_write"));
        assertFalse(effects.containsKey("sandbox_edit"));
    }

    @Test
    void reviewModeAlsoCarriesAV2ReadOnlyRulesetWithoutShell() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);
        JsonNode root = mapper.readTree(OpenCodeConfigWriter.write(
            tempDir, provider, config(null), false, OpenCodeConfigWriter.Mode.REVIEW)
            .toFile());
        JsonNode rules = root.path("permissions");
        assertTrue(rules.isArray());
        assertEquals("*", rules.get(0).path("action").asText());
        assertEquals("deny", rules.get(0).path("effect").asText());
        java.util.Map<String, String> effects = new java.util.HashMap<>();
        for (JsonNode rule : rules) {
            effects.put(rule.path("action").asText(), rule.path("effect").asText());
        }
        assertEquals("allow", effects.get("sandbox_read"));
        assertEquals("allow", effects.get("sandbox_grep"));
        assertFalse(effects.containsKey("sandbox_bash"));
        assertFalse(effects.containsKey("sandbox_write"));
        assertFalse(effects.containsKey("sandbox_edit"));
    }

    @Test
    void writesGenericOpenAiCompatibleProvider() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "generic", "sk-local", "http://localhost:11434/v1", "qwen", 4096);

        Path configFile = OpenCodeConfigWriter.write(tempDir, provider, config(null), tempDir);
        JsonNode root = mapper.readTree(configFile.toFile());

        assertEquals("vibecode/qwen", root.path("model").asText());
        JsonNode entry = root.path("provider").path("vibecode");
        assertEquals("@ai-sdk/openai-compatible", entry.path("npm").asText());
        assertEquals("http://localhost:11434/v1", entry.path("options").path("baseURL").asText());
    }

    @Test
    void honorsFullyQualifiedModelOverride() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);

        Path configFile = OpenCodeConfigWriter.write(tempDir, provider, config("opencode-go/paid-model"), tempDir);
        JsonNode root = mapper.readTree(configFile.toFile());

        assertEquals("opencode-go/paid-model", root.path("model").asText());
        assertNotEquals("opencode-go/opencode-go/paid-model", root.path("model").asText());
    }

    @Test
    void stripsProviderPrefixStoredInProviderModel() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "opencode-go/beam-free", 4096);

        Path configFile = OpenCodeConfigWriter.write(tempDir, provider, config(null), tempDir);
        JsonNode root = mapper.readTree(configFile.toFile());

        assertEquals("opencode-go/beam-free", root.path("model").asText());
        assertTrue(root.path("provider").path("opencode-go").path("models").has("beam-free"));
    }

    @Test
    void stripsVibecodeAndClaudeProviderPrefixes() throws Exception {
        Path generic = OpenCodeConfigWriter.write(
            tempDir.resolve("generic-prefix"),
            new ProviderSettings("generic", "key", "http://localhost/v1", "vibecode/qwen", 4096),
            config(null),
            tempDir);
        assertEquals("vibecode/qwen",
            mapper.readTree(generic.toFile()).path("model").asText());

        Path claude = OpenCodeConfigWriter.write(
            tempDir.resolve("claude-prefix"),
            new ProviderSettings("claude", "key", null, "claude/claude-sonnet-4", 4096),
            config(null),
            tempDir);
        assertEquals("anthropic/claude-sonnet-4",
            mapper.readTree(claude.toFile()).path("model").asText());
        assertTrue(mapper.readTree(claude.toFile()).path("provider")
            .path("anthropic").path("models").has("claude-sonnet-4"));
    }

    @Test
    void rejectsModelOverrideForADifferentProvider() {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);

        assertThrows(java.io.IOException.class,
            () -> OpenCodeConfigWriter.write(
                tempDir, provider, config("anthropic/claude-sonnet-4"), tempDir));
    }

    @Test
    void preservesCustomBaseUrlForOpenCodeProviders() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", "http://localhost:9999/v1", "beam-free", 4096);

        Path configFile = OpenCodeConfigWriter.write(tempDir, provider, config(null), tempDir);
        JsonNode root = mapper.readTree(configFile.toFile());

        assertEquals("http://localhost:9999/v1",
            root.path("provider").path("opencode-go").path("options").path("baseURL").asText());
    }

    private HarnessConfig configWithQuestionLoop(boolean enabled) {
        return new HarnessConfig(
            "opencode",
            Duration.ofSeconds(30),
            Duration.ofMinutes(45),
            List.of(),
            List.of(".env*"),
            null,
            "restart",
            new HarnessConfig.QuestionLoopConfig(
                enabled,
                Duration.ofMinutes(60),
                Duration.ofSeconds(5),
                3,
                3)
        );
    }

    @Test
    void questionIsAllowedOnlyWhenTheFlagIsOnAndDoomLoopStaysDenied() throws Exception {
        ProviderSettings provider = new ProviderSettings(
            "opencode-go", "oc_sk_secret", null, "beam-free", 4096);

        JsonNode off = mapper.readTree(OpenCodeConfigWriter.write(
            tempDir.resolve("off"), provider, configWithQuestionLoop(false), tempDir).toFile());
        assertEquals("deny", off.path("permission").path("question").asText());
        assertEquals("deny", off.path("permission").path("doom_loop").asText());

        JsonNode on = mapper.readTree(OpenCodeConfigWriter.write(
            tempDir.resolve("on"), provider, configWithQuestionLoop(true), tempDir).toFile());
        assertEquals("allow", on.path("permission").path("question").asText());
        assertEquals("deny", on.path("permission").path("doom_loop").asText());
    }

    @Test
    void mapsClaudeAndOpenAiProviders() throws Exception {
        Path claude = OpenCodeConfigWriter.write(
            tempDir.resolve("claude"),
            new ProviderSettings("claude", "key", null, "claude-sonnet-4", 4096),
            config(null),
            tempDir
        );
        assertEquals("anthropic/claude-sonnet-4",
            mapper.readTree(claude.toFile()).path("model").asText());

        Path openai = OpenCodeConfigWriter.write(
            tempDir.resolve("openai"),
            new ProviderSettings("openai", "key", null, "gpt-4.1", 4096),
            config(null),
            tempDir
        );
        assertEquals("openai/gpt-4.1",
            mapper.readTree(openai.toFile()).path("model").asText());
    }
}
