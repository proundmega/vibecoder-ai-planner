package com.vibecode.agent.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Writes a temporary OpenCode config and provider key outside the repository.
 *
 * <p>The harness runs with a per-run HOME, so this file is the only place the
 * provider key touches disk. It is deleted with the temporary directory when the
 * session ends.</p>
 */
public final class OpenCodeConfigWriter {

    private static final Set<String> KNOWN_PROVIDER_IDS = Set.of(
        "opencode", "opencode-go", "anthropic", "openai", "vibecode", "claude"
    );

    /** Session policy mode for the generated OpenCode config. */
    public enum Mode {
        NORMAL,
        REVIEW,
        /** Tool-less completion-judge session: every tool is denied. */
        JUDGE,
        /** Read-only QA session: sandbox read/grep/bash allowed, edits denied. */
        QA
    }

    private OpenCodeConfigWriter() {
    }

    /**
     * @deprecated The workspace is not needed to write the config; use
     * {@link #write(Path, ProviderSettings, HarnessConfig)}.
     */
    @Deprecated
    public static Path write(
        Path tempDir,
        ProviderSettings provider,
        HarnessConfig config,
        Path workspace
    ) throws IOException {
        return write(tempDir, provider, config);
    }

    public static Path write(
        Path tempDir,
        ProviderSettings provider,
        HarnessConfig config
    ) throws IOException {
        return write(tempDir, provider, config, false);
    }

    public static Path write(
        Path tempDir,
        ProviderSettings provider,
        HarnessConfig config,
        boolean sandboxedBash
    ) throws IOException {
        return write(tempDir, provider, config, sandboxedBash, false);
    }

    /**
     * @param reviewMode read-only review session: guarded write/edit tools are
     *     denied even though the workspace itself stays writable for builds.
     */
    public static Path write(
        Path tempDir,
        ProviderSettings provider,
        HarnessConfig config,
        boolean sandboxedBash,
        boolean reviewMode
    ) throws IOException {
        return write(tempDir, provider, config, sandboxedBash,
            reviewMode ? Mode.REVIEW : Mode.NORMAL);
    }

    /** Write an explicit session mode; JUDGE denies every tool. */
    public static Path write(
        Path tempDir,
        ProviderSettings provider,
        HarnessConfig config,
        boolean sandboxedBash,
        Mode mode
    ) throws IOException {
        Files.createDirectories(tempDir);
        Mode effectiveMode = mode == null ? Mode.NORMAL : mode;

        ModelSelection selection = selectModel(provider, config);

        Path keyFile = tempDir.resolve("provider.key");
        if (provider.hasApiKey()) {
            Files.writeString(keyFile, provider.apiKey(), StandardCharsets.UTF_8);
            restrictPermissions(keyFile);
        }

        ProviderMapping mapping = mapProvider(
            provider.normalizedType(),
            selection.model(),
            provider.baseUrl(),
            provider.hasApiKey());

        Map<String, Object> root = new LinkedHashMap<>();
        root.put("$schema", "https://opencode.ai/config.json");
        root.put("autoupdate", false);
        root.put("share", "disabled");
        root.put("snapshot", false);
        root.put("permission", permissions(
            sandboxedBash,
            config != null
                && config.questionLoop() != null
                && config.questionLoop().enabled(),
            effectiveMode));
        List<Map<String, String>> v2Permissions = v2Permissions(effectiveMode);
        if (!v2Permissions.isEmpty()) {
            // V2 ignores the deprecated permission object for new actions;
            // an explicit ordered ruleset enforces the session policy. Rules
            // are evaluated last-match-wins, so the catch-all deny comes first
            // and the narrow allows follow it.
            root.put("permissions", v2Permissions);
        }

        Map<String, Object> providers = new LinkedHashMap<>();
        providers.put(mapping.providerId, providerEntry(mapping));
        root.put("provider", providers);
        root.put("model", selection.modelId());
        root.put("small_model", selection.modelId());

        Path configFile = tempDir.resolve("opencode.json");
        ObjectMapper mapper = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);
        mapper.writeValue(configFile.toFile(), root);
        restrictPermissions(configFile);
        return configFile;
    }

    /**
     * Normalize the configured model and reject an override that names a
     * provider different from the temporary config's only provider. An
     * {@code HARNESS_MODEL=anthropic/...} override on an opencode-go agent
     * would otherwise point at a provider that does not exist.
     */
    private static ModelSelection selectModel(ProviderSettings provider, HarnessConfig config) throws IOException {
        String providerId = providerIdFor(provider.normalizedType());
        String raw = config != null && config.modelOverride() != null
            && !config.modelOverride().isBlank()
            ? config.modelOverride().trim()
            : provider.model();
        if (raw == null || raw.isBlank()) {
            throw new IOException("No model configured for the harness provider");
        }

        String qualifiedProvider = null;
        String model = raw;
        int slash = raw.indexOf('/');
        if (slash > 0 && slash < raw.length() - 1) {
            String prefix = raw.substring(0, slash);
            if (KNOWN_PROVIDER_IDS.contains(prefix)) {
                qualifiedProvider = canonicalProviderId(prefix);
                model = raw.substring(slash + 1);
            }
        }
        if (qualifiedProvider != null && !qualifiedProvider.equals(providerId)) {
            throw new IOException("HARNESS_MODEL provider '" + qualifiedProvider
                + "' does not match the configured provider '" + providerId + "'");
        }
        if (model.isBlank()) {
            throw new IOException("No model configured for the harness provider");
        }
        return new ModelSelection(providerId + "/" + model, model);
    }

    private static String providerIdFor(String type) {
        String normalized = type == null ? "generic" : type.replace('_', '-');
        return switch (normalized) {
            case "opencode-go", "opencodego" -> "opencode-go";
            case "opencode", "opencode-console" -> "opencode";
            case "claude", "anthropic" -> "anthropic";
            case "openai" -> "openai";
            default -> "vibecode";
        };
    }

    private static String canonicalProviderId(String id) {
        return "claude".equals(id) ? "anthropic" : id;
    }

    private static ProviderMapping mapProvider(
        String type,
        String model,
        String baseUrl,
        boolean hasApiKey
    ) {
        String providerId = providerIdFor(type);
        String npm = null;
        String name = null;
        if ("vibecode".equals(providerId)) {
            npm = "@ai-sdk/openai-compatible";
            name = "Vibecode provider";
        } else if ("opencode-go".equals(providerId)) {
            // OpenCode Go rejects the chat-completions tool-result shape
            // (input/N/output). Its native Responses API accepts the same
            // tool calls, so use the Responses package instead of the
            // built-in chat adapter.
            npm = "@ai-sdk/openai";
            name = "OpenCode Go";
        } else if ("opencode".equals(providerId)) {
            npm = "@ai-sdk/openai";
            name = "OpenCode";
        }
        String effectiveBaseUrl = baseUrl != null && !baseUrl.isBlank()
            ? baseUrl
            : defaultBaseUrl(providerId);
        return new ProviderMapping(providerId, model, effectiveBaseUrl, npm, name, hasApiKey);
    }

    private static String defaultBaseUrl(String providerId) {
        return switch (providerId) {
            case "opencode-go" -> "https://opencode.ai/inference/go/openai/v1";
            case "opencode" -> "https://opencode.ai/inference/openai/v1";
            default -> null;
        };
    }

    private static Map<String, Object> providerEntry(ProviderMapping mapping) {
        Map<String, Object> entry = new LinkedHashMap<>();
        if (mapping.npm != null) {
            entry.put("npm", mapping.npm);
            if (mapping.name != null) {
                entry.put("name", mapping.name);
            }
        }

        Map<String, Object> options = new LinkedHashMap<>();
        // Preserve a custom base URL for every provider type. The legacy path
        // supports it for opencode/opencode-go too; dropping it silently sent
        // those agents to the public endpoint.
        if (mapping.baseUrl != null && !mapping.baseUrl.isBlank()) {
            options.put("baseURL", mapping.baseUrl);
        }
        if (mapping.hasApiKey) {
            options.put("apiKey", "{file:./provider.key}");
        }
        if (!options.isEmpty()) {
            entry.put("options", options);
        }

        String modelName = mapping.model;
        entry.put("models", Map.of(modelName, Map.of("name", modelName)));
        return entry;
    }

    private static Map<String, Object> permissions(
        boolean sandboxedBash,
        boolean questionLoopEnabled,
        Mode mode
    ) {
        if (mode == Mode.QA) {
            Map<String, Object> permission = new LinkedHashMap<>();
            permission.put("edit", "deny");
            permission.put("write", "deny");
            permission.put("multiedit", "deny");
            permission.put("patch", "deny");
            permission.put("apply_patch", "deny");
            permission.put("sandbox_write", "deny");
            permission.put("sandbox_edit", "deny");
            for (String tool : List.of("glob", "todowrite")) {
                permission.put(tool, "allow");
            }
            permission.put("read", "deny");
            permission.put("grep", "deny");
            permission.put("lsp", "deny");
            permission.put("sandbox_read", "allow");
            permission.put("sandbox_grep", "allow");
            permission.put("webfetch", "deny");
            permission.put("websearch", "deny");
            permission.put("task", "deny");
            permission.put("question", "deny");
            permission.put("doom_loop", "deny");
            permission.put("external_directory", "deny");
            permission.put("bash", "deny");
            permission.put("shell", "deny");
            permission.put("sandbox_bash", "allow");
            return permission;
        }
        if (mode == Mode.JUDGE) {
            Map<String, Object> denied = new LinkedHashMap<>();
            // Catch-all for tools not enumerated below (including future or
            // MCP-provided tools), then explicit denies as defense in depth.
            denied.put("*", "deny");
            for (String tool : List.of(
                "edit", "write", "multiedit", "patch", "apply_patch",
                "sandbox_write", "sandbox_edit",
                "read", "grep", "lsp", "glob", "todowrite",
                "sandbox_read", "sandbox_grep",
                "webfetch", "websearch", "task", "question", "doom_loop",
                "external_directory", "bash", "shell", "sandbox_bash"
            )) {
                denied.put(tool, "deny");
            }
            return denied;
        }
        boolean reviewMode = mode == Mode.REVIEW;
        Map<String, Object> permission = new LinkedHashMap<>();
        // Built-in edit/write tools only apply a lexical external-directory
        // deny, so a workspace symlink can redirect a write. Replace them with
        // guarded wrappers that resolve the parent with toRealPath().
        // OpenCode 1.19.5 maps the edit/write/apply_patch tool IDs to the
        // `edit` permission action; the extra keys are defense in depth for
        // future versions.
        permission.put("edit", "deny");
        permission.put("write", "deny");
        permission.put("multiedit", "deny");
        permission.put("patch", "deny");
        // A review session may read and run inspection commands, but its
        // writable workspace must never be edited through the bridge.
        permission.put("sandbox_write", reviewMode ? "deny" : "allow");
        permission.put("sandbox_edit", reviewMode ? "deny" : "allow");

        for (String tool : List.of("glob", "todowrite")) {
            permission.put(tool, "allow");
        }
        // The built-in read/grep/lsp tools can bypass literal path denies or
        // follow workspace symlinks. Replace read/grep with guarded wrappers and
        // keep lsp disabled until it has the same path policy.
        permission.put("read", "deny");
        permission.put("grep", "deny");
        permission.put("lsp", "deny");
        permission.put("sandbox_read", "allow");
        permission.put("sandbox_grep", "allow");
        permission.put("webfetch", "deny");
        permission.put("websearch", "deny");
        permission.put("task", "deny");
        // fg-55: the human question loop is opt-in. Even when enabled, the
        // non-portable doom_loop action stays denied; repetition is handled by
        // the supervisor so it also works after the OpenCode V2 removal.
        permission.put("question", reviewMode
            ? "deny"
            : (questionLoopEnabled ? "allow" : "deny"));
        permission.put("doom_loop", "deny");
        permission.put("external_directory", "deny");

        Map<String, Object> bash = new LinkedHashMap<>();
        bash.put("*", "allow");
        for (String denied : List.of(
            "git push*", "git commit*", "git merge*", "git reset --hard*",
            "git clean*", "git -C * push*", "git -c * push*",
            "bash -c *git*push*", "sh -c *git*push*", "env *git*push*",
            "rm -rf*", "sudo*", "docker*", "kubectl*",
            "curl*|*sh*", "wget*|*sh*", "*| sh*", "*| bash*", "*|sh*", "*|bash*"
        )) {
            bash.put(denied, "deny");
        }
        if (sandboxedBash) {
            // Fail closed: the built-in bash/shell tool must never execute on
            // the supervisor. The model uses the sandbox_bash custom tool,
            // which forwards to the disposable sandbox instead. Deny both
            // names because OpenCode v2 renamed bash to shell.
            permission.put("bash", "deny");
            permission.put("shell", "deny");
            permission.put("sandbox_bash", "allow");
        } else {
            permission.put("bash", bash);
        }
        if (reviewMode) {
            // A review session is read-only. It inspects through the guarded
            // sandbox_read/sandbox_grep tools; shell execution is denied so it
            // cannot read .env, edit files or install packages on the host.
            permission.put("bash", "deny");
            permission.put("shell", "deny");
            permission.put("sandbox_bash", "deny");
        }

        return permission;
    }

    /**
     * V2 ordered permission rules. The list is appended after OpenCode's
     * default allow-all base policy, and the last matching rule wins: deny
     * every action first, then allow only the guarded read-only QA/review
     * tools. JUDGE has no allow rules at all.
     */
    private static List<Map<String, String>> v2Permissions(Mode mode) {
        if (mode != Mode.QA && mode != Mode.JUDGE && mode != Mode.REVIEW) {
            return List.of();
        }
        List<Map<String, String>> rules = new java.util.ArrayList<>();
        rules.add(rule("*", "*", "deny"));
        if (mode == Mode.JUDGE) {
            return rules;
        }
        for (String action : List.of("glob", "todowrite", "sandbox_read", "sandbox_grep")) {
            rules.add(rule(action, "*", "allow"));
        }
        if (mode == Mode.QA) {
            rules.add(rule("sandbox_bash", "*", "allow"));
        }
        return rules;
    }

    private static Map<String, String> rule(String action, String resource, String effect) {
        Map<String, String> rule = new LinkedHashMap<>();
        rule.put("action", action);
        rule.put("resource", resource);
        rule.put("effect", effect);
        return rule;
    }

    private static void restrictPermissions(Path file) {
        try {
            if (FileSystems.getDefault().supportedFileAttributeViews().contains("posix")) {
                Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-------"));
            }
        } catch (Exception ignored) {
            // Windows and other non-POSIX filesystems are handled by OS ACLs.
        }
    }

    private record ModelSelection(String modelId, String model) {
    }

    private static final class ProviderMapping {
        private final String providerId;
        private final String model;
        private final String baseUrl;
        private final String npm;
        private final String name;
        private final boolean hasApiKey;

        private ProviderMapping(
            String providerId,
            String model,
            String baseUrl,
            String npm,
            String name,
            boolean hasApiKey
        ) {
            this.providerId = providerId;
            this.model = model;
            this.baseUrl = baseUrl;
            this.npm = npm;
            this.name = name;
            this.hasApiKey = hasApiKey;
        }
    }
}
