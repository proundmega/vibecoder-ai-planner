package com.vibecode.agent;

import com.vibecode.agent.config.AgentConfig;
import com.vibecode.agent.config.RepoCoordinates;
import com.vibecode.agent.harness.AutoMergeClient;
import com.vibecode.agent.harness.FixWorker;
import com.vibecode.agent.harness.HarnessConfig;
import com.vibecode.agent.harness.RedactionRegistry;
import com.vibecode.agent.harness.HarnessTicketProcessor;
import com.vibecode.agent.harness.MergeSmokeProcessor;
import com.vibecode.agent.harness.ProfileValidationProcessor;
import com.vibecode.agent.harness.ProviderSettings;
import com.vibecode.agent.harness.ReviewMode;
import com.vibecode.agent.harness.ReviewWorker;
import com.vibecode.agent.harness.SpecReviewWorker;
import com.vibecode.agent.model.Ticket;
import com.vibecode.agent.service.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

/**
 * Main entry point for the Vibecode AI Agent.
 * 
 * The agent runs in a loop:
 * 1. Poll for available backlog tickets
 * 2. Pick up and process each ticket
 * 3. Wait for the poll interval
 * 4. Repeat
 * 
 * Run with:
 *   java -jar agent.jar
 * 
 * Or with env vars:
 *   # enrolled node runtime (the supervisor also sets the runtime fields)
 *   ENROLLMENT_TOKEN=enr_xxx \
 *   BACKEND_URL=http://localhost:3001 AGENT_CREDENTIALS_FILE=/credentials/node.json \
 *   AGENT_ROLE=worker AGENT_LLM_MODEL=acme/claude-sonnet \
 *   java -jar agent.jar
 */
public class AgentApp {

    private static final Logger log = LoggerFactory.getLogger(AgentApp.class);

    private final AgentConfig config;
    private final ApiService apiService;
    private final com.vibecode.agent.service.AgentAuthManager authManager;
    private final com.vibecode.agent.service.RuntimeApi runtimeApi;
    private volatile ProviderSettings providerSettings;
    private volatile GitHubService gitHubService;
    private final GitHubTokenProvider githubTokenProvider;
    private volatile TicketWorker ticketWorker;
    private volatile ReviewProcessor reviewProcessor;
    /** fg-138: harness reviewer; null in legacy mode or without a harness worker. */
    private volatile ReviewWorker reviewWorker;
    /** fg-52: independent spec-review/estimator passes; null when disabled. */
    private volatile SpecReviewWorker specReviewWorker;
    /** fg-139: merge-only client for a merger runtime; null on other roles. */
    private volatile AutoMergeClient autoMergeClient;
    /** fg-139: per-ticket retry state to avoid duplicate merge/audit requests. */
    static final long MERGER_RETRY_INTERVAL_MS = 300_000L;
    private final Map<Long, MergerAttempt> mergerAttempts = new ConcurrentHashMap<>();
    private final LongSupplier mergerClock;
    private final ReviewMode reviewMode;
    private volatile long lastProviderRefreshAt = 0;
    /** Minimum interval between provider-config reads (audit volume). */
    private static final long MIN_PROVIDER_REFRESH_MS = 60_000L;
    private static final long DEFAULT_PROVIDER_REFRESH_MS = 300_000L;
    private final long providerRefreshIntervalMs;
    private final long providerRefreshJitterMs;
    private final ProfileValidationProcessor profileValidationProcessor;
    private final MergeSmokeProcessor mergeSmokeProcessor;
    /** fg-32c2c3b3b: fix queue polling for a worker runtime; null when disabled. */
    private FixWorker fixWorker;
    private ScheduledExecutorService heartbeatScheduler;
    private String githubAccessToken;
    private volatile boolean shuttingDown = false;
    private volatile boolean startupRecoveryComplete = false;
    private final java.util.concurrent.atomic.AtomicBoolean runtimeStatusReported =
        new java.util.concurrent.atomic.AtomicBoolean(false);
    private volatile String lastPoolLeaseErrorCode;

    public AgentApp(AgentConfig config) {
        this(config, null);
    }

    public AgentApp(AgentConfig config, AgentAuthManager authManager) {
        this(config, authManager, new ApiService(config, authManager));
    }

    AgentApp(AgentConfig config, AgentAuthManager authManager, ApiService apiService) {
        this(config, authManager, apiService, ReviewMode.fromEnvironment());
    }

    /**
     * @param reviewMode explicit mode for tests; production reads the
     *     environment through the delegating constructor.
     */
    AgentApp(
        AgentConfig config,
        AgentAuthManager authManager,
        ApiService apiService,
        ReviewMode reviewMode
    ) {
        this(config, authManager, apiService, reviewMode, System::currentTimeMillis);
    }

    AgentApp(
        AgentConfig config,
        AgentAuthManager authManager,
        ApiService apiService,
        ReviewMode reviewMode,
        LongSupplier mergerClock
    ) {
        this.config = config;
        this.apiService = apiService;
        this.authManager = authManager;
        this.runtimeApi = authManager != null
            ? new com.vibecode.agent.service.RuntimeApi(config, authManager)
            : null;
        this.mergerClock = mergerClock == null ? System::currentTimeMillis : mergerClock;
        this.reviewMode = reviewMode == null ? ReviewMode.fromEnvironment() : reviewMode;
        // #182 gates repository/token reads on a running runtime. Report
        // running before the constructor reads the project repository; the
        // supervisor declares the runtime as pending before spawning us.
        reportRuntimeRunningBeforeStartup();
        if (config.isMerger()) {
            // fg-139 FR2: a merger is merge-only. Do not fetch repo/token or
            // build any edit/push/review worker; only the narrow client exists.
            this.providerRefreshIntervalMs = providerRefreshIntervalMs();
            this.providerRefreshJitterMs = providerRefreshJitterMs(config.getRuntimeId());
            this.lastProviderRefreshAt = System.currentTimeMillis();
            this.providerSettings = null;
            this.githubTokenProvider = null;
            this.githubAccessToken = null;
            this.gitHubService = null;
            this.ticketWorker = null;
            this.reviewProcessor = null;
            this.reviewWorker = null;
            this.specReviewWorker = null;
            this.fixWorker = null;
            this.profileValidationProcessor = null;
            this.mergeSmokeProcessor = null;
            this.autoMergeClient = new AutoMergeClient(config, apiService);
            log.info("Merger runtime {}: build and review loops disabled",
                config.getRuntimeId());
            return;
        }
        applyServerRepoConfig();
        this.providerSettings = resolveProviderSettings();
        this.providerRefreshIntervalMs = providerRefreshIntervalMs();
        this.providerRefreshJitterMs = providerRefreshJitterMs(config.getRuntimeId());
        // The constructor already read the provider config; do not read it
        // again on the first poll (each read is an audited event).
        this.lastProviderRefreshAt = System.currentTimeMillis();
        RedactionRegistry.register(config.getEnrollmentToken(), config.getPoolLeaseToken(),
            config.getAiApiKey(), providerSettings.apiKey(), System.getenv("GITHUB_TOKEN"));
        AiProvider aiProvider = createAiProvider(providerSettings);
        this.githubTokenProvider = createGitHubTokenProvider();
        // Local/SSH repositories have no bearer credential; do not call the
        // token route just to log a 400 at startup.
        boolean credentiallessRepo = "none".equals(config.getRepoAuthMode())
            || "ssh".equals(config.getRepoAuthMode());
        this.githubAccessToken = credentiallessRepo
            ? null
            : fetchGitHubToken(githubTokenProvider);
        if (githubAccessToken != null) {
            RedactionRegistry.register(githubAccessToken);
        }
        RedactionRegistry.register(githubTokenProvider.knownTokens());
        GitHubWiring wiring = createGitHubWiring(
            config, apiService, providerSettings,
            githubTokenProvider, githubAccessToken, config.getHarnessConfig());
        this.gitHubService = wiring.gitHubService();
        this.ticketWorker = wiring.ticketWorker();
        this.fixWorker = createFixWorker(providerSettings);
        if (ticketWorker instanceof HarnessTicketProcessor harnessWorker) {
            this.profileValidationProcessor = new ProfileValidationProcessor(
                config, apiService, harnessWorker.sandboxConfig(),
                harnessWorker.sandboxRunner(), githubTokenProvider, githubAccessToken);
            this.mergeSmokeProcessor = new MergeSmokeProcessor(
                config, apiService, harnessWorker.sandboxConfig(),
                harnessWorker.sandboxRunner(), githubTokenProvider, githubAccessToken);
        } else {
            this.profileValidationProcessor = null;
            this.mergeSmokeProcessor = null;
        }

        HarnessConfig harnessConfig = config.getHarnessConfig();
        log.info("Harness mode: opencode (binary={}, model={})",
            harnessConfig.binary(),
            harnessConfig.modelOverride() != null
                ? harnessConfig.modelOverride()
                : providerSettings.model());

        configureReviewers(providerSettings, aiProvider, wiring);
        if (this.reviewMode.legacyShadow()) {
            log.info("Legacy reviewer shadow mode: comments only, no status writes");
        }
    }

    /**
     * Build both reviewer paths from the current provider and wiring. Called by
     * the constructor and by a provider refresh (fg-138 FR4): rebuilding only
     * the legacy processor would re-enable status writes in shadow mode and
     * leave the harness on a stale key/model.
     */
    private void configureReviewers(
        ProviderSettings settings,
        AiProvider aiProvider,
        GitHubWiring wiring
    ) {
        boolean openCode = isOpenCodeProvider(settings);
        if (supportsLegacyProvider(settings)) {
            this.reviewProcessor = new ReviewProcessor(
                apiService, aiProvider, config.getRuntimeId(),
                reviewMode.legacyWritesAllowed(), reviewMode.harnessEnabled());
        } else {
            this.reviewProcessor = null;
            if (openCode && !reviewMode.harnessEnabled()) {
                log.warn("Review processing disabled for provider '{}': "
                        + "set REVIEW_HARNESS_MODE=opencode to use the OpenCode harness",
                    boundedProviderType(settings));
            } else if (!openCode) {
                log.warn("Review processing disabled: provider '{}' is not supported by the legacy reviewer",
                    boundedProviderType(settings));
            }
        }

        if (shouldRunHarnessReviewer(reviewMode) && ticketWorker instanceof HarnessTicketProcessor) {
            this.reviewWorker = new ReviewWorker(
                config, apiService, settings, wiring.gitHubService(),
                githubTokenProvider, githubAccessToken, config.getHarnessConfig(),
                wiring.gitService());
            log.info("Review harness enabled (REVIEW_HARNESS_MODE=opencode)");
        } else {
            this.reviewWorker = null;
            if (shouldRunHarnessReviewer(reviewMode)) {
                log.warn("Review harness requested but the ticket worker is not the OpenCode harness");
            }
        }

        // fg-52: the spec passes are independent of REVIEW_HARNESS_MODE. They
        // use the OpenCode harness and only run on a reviewer runtime; the
        // project must still opt into shadow autonomy.
        if (config.isReviewer()
            && ticketWorker instanceof HarnessTicketProcessor
            && settings != null) {
            this.specReviewWorker = new SpecReviewWorker(
                config, apiService, settings, config.getHarnessConfig(),
                githubTokenProvider, githubAccessToken);
            log.info("Autonomy spec-review/estimator passes enabled");
        } else {
            this.specReviewWorker = null;
        }
    }

    /** The harness reviewer runs only in `opencode` mode (fg-138 FR4). */
    static boolean shouldRunHarnessReviewer(ReviewMode mode) {
        return mode != null && mode.harnessEnabled();
    }

    /**
     * Legacy keeps commenting in `legacy` mode and, during the bake, alongside
     * the harness when `REVIEW_LEGACY_SHADOW=true`. Its status writes stay off
     * outside plain legacy mode.
     */
    static boolean shouldRunLegacyReviewer(ReviewMode mode) {
        return mode != null
            && (mode.mode() == ReviewMode.Mode.LEGACY || mode.legacyShadow());
    }

    record GitHubWiring(
        GitHubService gitHubService,
        TicketWorker ticketWorker,
        GitService gitService
    ) {
    }

    /**
     * Builds the GitHub clients from the provider object itself. The parameter
     * type is GitHubTokenProvider (not GitHubTokenSource) so a method reference
     * cannot silently drop the provider's refresh() override.
     */
    static GitHubWiring createGitHubWiring(
        AgentConfig config,
        ApiService apiService,
        ProviderSettings providerSettings,
        GitHubTokenProvider tokenProvider,
        String githubToken,
        HarnessConfig harnessConfig
    ) {
        RedactionRegistry.register(config.getEnrollmentToken(), config.getPoolLeaseToken(),
            config.getAiApiKey(), System.getenv("GITHUB_TOKEN"), githubToken);
        GitHubService gitHubService = null;
        GitService gitService = null;
        if (providerSettings != null) {
            RedactionRegistry.register(providerSettings.apiKey());
        }
        if (tokenProvider != null) {
            RedactionRegistry.register(tokenProvider.knownTokens());
        }
        GitCredentialProvider credentials = GitCredentialProvider.fromConfig(config);
        gitHubService = credentials.createGitHubService(tokenProvider);
        gitService = credentials.createGitService(
            gitHubService,
            new BackendReviewClient(apiService, config.getRepoProvider()));
        harnessConfig.validate();
        TicketWorker ticketWorker = new HarnessTicketProcessor(
            config, apiService, providerSettings, gitHubService,
            tokenProvider, githubToken, harnessConfig, gitService);
        return new GitHubWiring(gitHubService, ticketWorker, gitService);
    }

    private static boolean isOpenCodeProvider(ProviderSettings settings) {
        if (settings == null) return false;
        String type = settings.normalizedType();
        return type.equals("opencode") || type.equals("opencode-go");
    }

    private static boolean supportsLegacyProvider(ProviderSettings settings) {
        return settings != null && !isOpenCodeProvider(settings);
    }

    private static String boundedProviderType(ProviderSettings settings) {
        String type = settings == null ? "unknown" : settings.normalizedType();
        return type.length() > 32 ? type.substring(0, 32) : type;
    }

    private GitHubTokenProvider createGitHubTokenProvider() {
        boolean github = "github".equals(config.getRepoProvider());
        GitHubTokenSource legacyFallback = null;
        if (github && "pat".equals(config.getGitHubAuthMode()) && config.isAllowPat()) {
            legacyFallback = this::fetchLegacyPat;
        }
        return buildTokenProvider(
            config,
            force -> apiService.requestGitHubToken(
                config.getProjectId(), config.getRepoProvider(), force),
            legacyFallback);
    }

    /**
     * The deployment-wide GitHub mode only constrains GitHub; a self-hosted
     * provider's auth mode comes from the project repo config (applied before
     * this provider is built). A stored self-hosted PAT is the normal
     * credential, not the GitHub fallback, so it is always allowed.
     */
    static GitHubTokenProvider buildTokenProvider(
            AgentConfig config,
            GitHubTokenProvider.Fetcher fetcher,
            GitHubTokenSource fallback) {
        boolean github = "github".equals(config.getRepoProvider());
        String expectedMode = github
            ? config.getGitHubAuthMode()
            : config.getRepoAuthMode();
        boolean allowPat = !github || config.isAllowPat();
        return new GitHubTokenProvider(fetcher, fallback, expectedMode, allowPat);
    }

    private String fetchGitHubToken(GitHubTokenProvider provider) {
        try {
            String token = provider.get();
            log.info("Fetched GitHub credential from backend (mode={})", provider.getMode());
            return token;
        } catch (Exception e) {
            // Never log the exception message: a mapping error can include a
            // source snippet from the token response.
            log.warn("No GitHub credential available — publishing will fail closed");
        }
        return null;
    }

    private String fetchLegacyPat() {
        try {
            Map<String, Object> repoConfig = apiService.getRepoConfig(config.getProjectId());
            Object accessToken = repoConfig.get("accessToken");
            if (accessToken instanceof String) {
                String token = (String) accessToken;
                if (token != null && !token.isBlank()) {
                    log.info("Fetched GitHub PAT from backend (explicit fallback)");
                    return token;
                }
            }
        } catch (Exception e) {
            log.debug("Could not fetch GitHub PAT from the backend");
        }

        String envToken = config.getGitHubToken();
        if (envToken != null && !envToken.isBlank()) {
            log.warn("Using GITHUB_TOKEN env fallback (explicit pat mode)");
            return envToken;
        }

        log.warn("No GitHub PAT available in explicit pat mode");
        return null;
    }

    /**
     * The project's configured repository is authoritative for build and
     * reviewer runtimes. Reviewers need the repo identity/settings to clone the
     * reviewed branch and to request the project credential; planners and
     * mergers never clone or publish.
     */
    private void applyServerRepoConfig() {
        if (config.isMerger() || config.isPlanner()) {
            log.info("Runtime role {}: repository not loaded", config.getRole());
            return;
        }

        if (config.getProjectId() == null || config.getProjectId().isBlank()) {
            if (config.isBuildMode()) {
                throw new IllegalStateException(
                    "A worker runtime requires a project id and a configured repository");
            }
            log.warn("Runtime role {} has no project id; repository not loaded from the backend",
                config.getRole());
            return;
        }

        resolveRepoConfig(config, () -> apiService.getRepoConfig(config.getProjectId()));
    }

    /**
     * Fetch/apply the project repo for an already-selected mode. Package-private
     * static so build/review/failure behavior is testable without constructing
     * a live AgentApp.
     */
    static void resolveRepoConfig(
            AgentConfig config,
            java.util.concurrent.Callable<Map<String, Object>> loader) {
        if (config.isMerger() || config.isPlanner()) return;
        boolean buildMode = config.isBuildMode();

        Map<String, Object> repo;
        try {
            repo = loader.call();
        } catch (AgentAuthFatalException e) {
            throw new IllegalStateException(
                "Agent credentials failed while loading the project repository; re-enroll this node", e);
        } catch (Exception e) {
            if (buildMode && !config.hasRepoCoordinates()) {
                throw new IllegalStateException(
                    "The worker runtime could not load the project repository: " + e.getMessage(), e);
            }
            log.warn("Could not load the project repository from the backend; using REPO_OWNER/REPO_NAME if set");
            return;
        }

        boolean applied = repo != null && applyRepoCoordinates(config, repo);
        if (!applied) {
            if (buildMode && !config.hasRepoCoordinates()) {
                throw new IllegalStateException(
                    "The worker runtime has no usable project repository configured");
            }
            log.info("No usable project repository from the backend; using REPO_OWNER/REPO_NAME if set");
        }
    }

    static boolean applyRepoCoordinates(AgentConfig config, Map<String, Object> repoConfig) {
        if (repoConfig == null) return false;
        Object url = repoConfig.get("repoUrl");
        if (url == null) return false;
        config.setRepoUrl(String.valueOf(url));
        Object provider = repoConfig.get("provider");
        if (provider instanceof String value && !value.isBlank()) {
            config.setRepoProvider(value);
        }
        Object baseUrl = repoConfig.get("providerBaseUrl");
        if (baseUrl instanceof String value && !value.isBlank()) {
            config.setRepoBaseUrl(value);
        }
        Object authMode = repoConfig.get("authMode");
        if (authMode instanceof String value && !value.isBlank()) {
            config.setRepoAuthMode(value);
        }
        Object sshKey = repoConfig.get("sshKey");
        if (sshKey instanceof String value && !value.isBlank()) {
            config.setGitSshKeyPem(value);
        }
        return RepoCoordinates.parse(String.valueOf(url)).map(coordinates -> {
            config.setRepoCoordinates(coordinates.owner(), coordinates.name());
            log.info("Using project repository {}/{} from the backend", coordinates.owner(), coordinates.name());
            return true;
        }).orElseGet(() -> {
            log.warn("Project repository URL is not a usable Git URL");
            return false;
        });
    }

    /**
     * Resolves provider settings once so the legacy path and the harness share
     * the same credentials, model and endpoint.
     */
    private ProviderSettings resolveProviderSettings() {
        ProviderSettings fromBackend = fetchProviderSettings();
        if (fromBackend != null) {
            return fromBackend;
        }

        // Fall back to env vars
        String endpointUrl = config.getAiEndpointUrl();
        String model = config.getAiModel();
        String apiKey = config.getAiApiKey();

        if (apiKey == null || apiKey.isBlank()) {
            log.warn("No AI_API_KEY set (from env or backend), agent may not function");
        }

        String type = endpointUrl != null && !endpointUrl.isBlank()
            ? "generic"
            : config.getAiProvider().toLowerCase();
        String effort = com.vibecode.agent.service.ProviderEffort.canonical(config.getEffort());
        return new ProviderSettings(type, apiKey, endpointUrl, model, config.getAiMaxTokens(), effort,
            config.getEffort() != null);
    }

    /**
     * Fetch the runtime provider config. Returns null on failure so a refresh
     * never replaces a working provider with an env fallback.
     */
    private ProviderSettings fetchProviderSettings() {
        Map<String, Object> providerConfig = null;
        try {
            providerConfig = unwrapProviderConfig(apiService.getProviderConfig());
            log.info("Fetched provider config from backend: type={}, model={}",
                providerConfig != null ? first(providerConfig, "provider_type", "providerType") : "null",
                providerConfig != null ? providerConfig.get("model") : "null");
        } catch (Exception e) {
            log.warn("Failed to fetch provider config from backend: {}", e.getMessage());
            return null;
        }

        if (providerConfig == null || first(providerConfig, "api_key", "apiKey") == null) {
            return null;
        }
        String apiKey = first(providerConfig, "api_key", "apiKey");
        String baseUrl = first(providerConfig, "base_url", "baseUrl");
        String model = providerConfig.get("model") != null
            ? String.valueOf(providerConfig.get("model"))
            : config.getAiModel();
        String providerType = first(providerConfig, "provider_type", "providerType");
        Object maxTokensRaw = providerConfig.get("max_tokens") != null
            ? providerConfig.get("max_tokens")
            : providerConfig.get("maxTokens");
        int maxTokens = maxTokensRaw instanceof Number number
            ? number.intValue()
            : config.getAiMaxTokens();
        Object effortRaw = providerConfig.get("effort");
        String effort = com.vibecode.agent.service.ProviderEffort.resolve(
            effortRaw != null ? String.valueOf(effortRaw) : null,
            config.getEffort());

        String type = providerType == null ? "claude" : providerType;
        String normalized = type.toLowerCase().replace('_', '-');
        boolean openCode = normalized.equals("opencode") || normalized.equals("opencode-go");
        if (baseUrl != null && !baseUrl.isBlank() && !openCode) {
            normalized = "generic";
        }
        return new ProviderSettings(normalized, apiKey, baseUrl, model, maxTokens, effort,
            config.getEffort() != null);
    }

    /**
     * Re-resolve the provider config at a bounded interval so a rotated key or
     * effort change is picked up without restarting the runtime. Runs between
     * tickets, where no harness client is active.
     */
    void refreshProviderSettingsIfDue() {
        if (config.isMerger()) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastProviderRefreshAt < providerRefreshIntervalMs + providerRefreshJitterMs) {
            return;
        }
        lastProviderRefreshAt = now;
        ProviderSettings next;
        try {
            next = fetchProviderSettings();
        } catch (RuntimeException e) {
            log.warn("Provider refresh failed: {}", e.getMessage());
            return;
        }
        if (next == null || sameProviderSettings(providerSettings, next)) {
            return;
        }
        log.info("Provider config changed; rebuilding runtime providers (type={}, model={})",
            next.normalizedType(), next.model());
        this.providerSettings = next;
        RedactionRegistry.register(next.apiKey());
        AiProvider aiProvider = createAiProvider(next);
        GitHubWiring wiring = createGitHubWiring(
            config, apiService, next,
            githubTokenProvider, githubAccessToken, config.getHarnessConfig());
        this.gitHubService = wiring.gitHubService();
        this.ticketWorker = wiring.ticketWorker();
        this.fixWorker = createFixWorker(next);
        configureReviewers(next, aiProvider, wiring);
        startupRecoveryComplete = false;
    }

    static long providerRefreshIntervalMs() {
        String raw = System.getenv("PROVIDER_CONFIG_REFRESH_SECONDS");
        if (raw == null || raw.isBlank()) {
            return DEFAULT_PROVIDER_REFRESH_MS;
        }
        try {
            long seconds = Long.parseLong(raw.trim());
            return Math.max(MIN_PROVIDER_REFRESH_MS, seconds * 1000L);
        } catch (NumberFormatException e) {
            return DEFAULT_PROVIDER_REFRESH_MS;
        }
    }

    /** Spread refreshes so a large fleet does not read config in lockstep. */
    static long providerRefreshJitterMs(String runtimeId) {
        if (runtimeId == null || runtimeId.isBlank()) {
            return 0;
        }
        return Math.floorMod(runtimeId.hashCode(), 30_000);
    }

    static boolean sameProviderSettings(ProviderSettings a, ProviderSettings b) {
        if (a == null || b == null) return a == b;
        return java.util.Objects.equals(a.normalizedType(), b.normalizedType())
            && java.util.Objects.equals(a.apiKey(), b.apiKey())
            && java.util.Objects.equals(a.baseUrl(), b.baseUrl())
            && java.util.Objects.equals(a.model(), b.model())
            && a.maxTokens() == b.maxTokens()
            && java.util.Objects.equals(a.effort(), b.effort());
    }

    private AiProvider createAiProvider(ProviderSettings settings) {
        String type = settings.normalizedType();
        int maxTokens = settings.maxTokens() > 0 ? settings.maxTokens() : config.getAiMaxTokens();

        switch (type) {
            case "openai":
                log.info("Using OpenAI provider, model: {}", settings.model());
                return new OpenAiProvider(settings.apiKey(), settings.model(), settings.effort(), settings.effortExplicit());
            case "generic":
                log.info("Using OpenAI-compatible provider: {}, model: {}",
                    settings.baseUrl(), settings.model());
                return new OpenAiCompatibleProvider(
                    settings.baseUrl(), settings.model(), settings.apiKey(), maxTokens,
                    settings.effort(), settings.effortExplicit());
            case "opencode":
            case "opencode-go":
                if (settings.baseUrl() != null && !settings.baseUrl().isBlank()) {
                    log.info("Using OpenAI-compatible OpenCode endpoint: {}, model: {}",
                        settings.baseUrl(), settings.model());
                    return new OpenAiCompatibleProvider(
                        settings.baseUrl(), settings.model(), settings.apiKey(), maxTokens,
                        settings.effort(), settings.effortExplicit());
                }
                log.warn("Provider '{}' is supported by the OpenCode harness; legacy provider disabled",
                    type);
                return new ClaudeProvider(settings.apiKey(), settings.model(), settings.effort(), settings.effortExplicit());
            case "claude":
            case "anthropic":
            default:
                log.info("Using Claude provider, model: {}", settings.model());
                return new ClaudeProvider(settings.apiKey(), settings.model(), settings.effort(), settings.effortExplicit());
        }
    }

    /**
     * Defensive unwrap for provider config responses.
     * Handles both flat (fixed backend) and double-wrapped (buggy backend) response formats.
     */
    private static String first(Map<String, Object> map, String... keys) {
        for (String key : keys) {
            Object value = map.get(key);
            if (value != null && !String.valueOf(value).isBlank()) {
                return String.valueOf(value);
            }
        }
        return null;
    }

    private static Map<String, Object> unwrapProviderConfig(Map<String, Object> raw) {
        if (raw == null) return null;
        if (raw.get("provider") instanceof Map) {
            return (Map<String, Object>) raw.get("provider");
        }
        if (raw.containsKey("success") && raw.containsKey("data") && raw.get("data") instanceof Map) {
            Map<String, Object> inner = (Map<String, Object>) raw.get("data");
            if (inner.containsKey("success") && inner.containsKey("data") && inner.get("data") instanceof Map) {
                // Double-wrapped — unwrap once (buggy backend)
                return (Map<String, Object>) inner.get("data");
            }
            // Already flat — good (backend fixed)
            return inner;
        }
        return raw;
    }

    /**
     * Main entry point - starts the polling loop.
     */
    public void start() {
        log.info("Starting Vibecode AI Agent");
        log.info("Config: {}", config);
        log.info("Dry run: {}", config.isDryRun() ? "YES (no branches/PRs will be created)" : "NO");

        Runtime.getRuntime().addShutdownHook(new Thread(this::shutdown, "shutdown-hook"));

        try {
            Class<?> signalClass = Class.forName("sun.misc.Signal");
            Object signal = signalClass.getMethod("lookup", String.class).invoke(null, "INT");
            signalClass.getMethod("handle", signalClass, 
                Class.forName("sun.misc.SignalHandler")).invoke(null, signal,
                new sun.misc.SignalHandler() {
                    @Override
                    public void handle(sun.misc.Signal signal) {
                        log.info("Received SIGINT (Ctrl-C), initiating graceful shutdown...");
                        shuttingDown = true;
                        shutdown();
                        System.exit(0);
                    }
                });
            log.info("SIGINT handler registered for graceful shutdown");
        } catch (Exception e) {
            log.warn("Could not register SIGINT handler: {}", e.getMessage());
        }

        // fg-155: ephemeral pool workers process exactly one assigned ticket
        // and exit. They never poll backlog/review/fix queues.
        if (config.isPoolLeaseMode()) {
            runPoolLeaseOnce();
            return;
        }

        // Reconcile runs left active by a previous process before polling. A
        // published run keeps its reviewed ticket; anything else is failed and
        // returned only through the backend's guarded release path.
        recoverStartupOnce();

        heartbeatScheduler = Executors.newScheduledThreadPool(1, runnable -> {
            Thread thread = new Thread(runnable, "agent-heartbeat");
            thread.setDaemon(true);
            return thread;
        });
        heartbeatScheduler.scheduleAtFixedRate(this::heartbeatTick, 30, 30, TimeUnit.SECONDS);
        // A child without a runtime id resolved at construction reports
        // `running` here, after the supervisor's declaration succeeds.
        if (!runtimeStatusReported.get()) {
            heartbeatTick();
        }

        log.info("Polling for tickets every {} ms", config.getPollInterval().toMillis());

        while (!Thread.currentThread().isInterrupted()) {
            try {
                processCycle();
            } catch (AgentAuthFatalException e) {
                exitOnFatalAuth(e);
            } catch (Exception e) {
                log.error("Error in processing cycle", e);
            }

            try {
                log.info("Waiting {} ms before next poll...", config.getPollInterval().toMillis());
                Thread.sleep(config.getPollInterval().toMillis());
            } catch (InterruptedException e) {
                log.info("Agent interrupted, shutting down");
                Thread.currentThread().interrupt();
                break;
            }
        }

        log.info("Agent stopped");
    }
    /**
     * One heartbeat tick. The first successful send reports {@code running};
     * later sends omit the status so an admin drain/stop is preserved. A
     * failed first send is retried on the next tick.
     */
    void heartbeatTick() {
        if (config.isPoolLeaseMode()) {
            try {
                apiService.sendHeartbeat(config.getRuntimeId(), null, config.getProjectId());
            } catch (com.vibecode.agent.service.ApiService.RuntimeRevokedException e) {
                log.error("Pool lease is no longer authorized: {}", e.getMessage());
                shuttingDown = true;
            } catch (Exception e) {
                log.warn("Pool lease heartbeat failed", e);
            }
            return;
        }
        try {
            Map<String, Object> mem = new HashMap<>();
            mem.put("free", Runtime.getRuntime().freeMemory());
            mem.put("total", Runtime.getRuntime().totalMemory());
            mem.put("max", Runtime.getRuntime().maxMemory());

            Map<String, Object> cpu = new HashMap<>();
            cpu.put("availableProcessors", Runtime.getRuntime().availableProcessors());

            if ((config.getRuntimeId() == null || config.getRuntimeId().isBlank())
                    && runtimeApi != null) {
                // A child may start before the supervisor's declaration
                // succeeds. Retry on the heartbeat tick rather than
                // exiting into a restart loop.
                resolveRuntimeIdentity(config, runtimeApi);
            }
            if (config.getRuntimeId() == null || config.getRuntimeId().isBlank()) {
                log.debug("Skipping heartbeat: runtime id is not resolved yet");
                return;
            }
            // Report running once. Later heartbeats send no status so an
            // admin drain/stop is not overwritten by COALESCE($3, status).
            boolean firstHeartbeat = !runtimeStatusReported.get();
            apiService.sendHeartbeat(
                config.getRuntimeId(),
                firstHeartbeat ? "running" : null,
                config.getProjectId()
            );
            if (firstHeartbeat) {
                runtimeStatusReported.set(true);
            }
        } catch (AgentAuthFatalException e) {
            exitOnFatalAuth(e);
        } catch (com.vibecode.agent.service.ApiService.RuntimeRevokedException e) {
            log.error("Runtime is no longer authorized: {}", e.getMessage());
            releaseCurrentClaim();
            writeStopMarker();
            shuttingDown = true;
            shutdown();
            System.exit(0);
        } catch (Exception e) {
            log.warn("Heartbeat send failed", e);
        }
    }

    /**
     * Report {@code running} before constructor wiring. #182 requires a live
     * runtime for the project repository/token reads, and the supervisor
     * creates the row as {@code pending}.
     */
    private void reportRuntimeRunningBeforeStartup() {
        if (config.isPoolLeaseMode()) {
            return;
        }
        if (config.getRuntimeId() == null || config.getRuntimeId().isBlank()) {
            return;
        }
        try {
            apiService.sendHeartbeat(config.getRuntimeId(), "running", config.getProjectId());
            runtimeStatusReported.set(true);
        } catch (Exception e) {
            log.warn("Could not report the runtime running before startup: {}", e.getMessage());
        }
    }

    /**
     * Retry startup recovery on each poll until the active-run listing
     * succeeds. The backend reaper still reconciles terminal runs, so a failed
     * listing delays recovery rather than losing it.
     */
    private void recoverStartupOnce() {
        if (startupRecoveryComplete) {
            return;
        }
        if (config.getRuntimeConcurrency() > 1) {
            // Several children share one runtime id. Recovery lists runs by
            // runtime id, so a sibling would see and reconcile another child's
            // active run. Let the run reaper own shared-runtime recovery.
            log.info("Skipping per-child harness recovery: runtime concurrency is {}",
                config.getRuntimeConcurrency());
            startupRecoveryComplete = true;
            return;
        }
        if (!(ticketWorker instanceof HarnessTicketProcessor harnessWorker)) {
            startupRecoveryComplete = true;
            return;
        }
        try {
            int recovered = harnessWorker.recoverActiveRuns();
            if (recovered < 0) {
                log.warn("Harness startup recovery could not list active runs; "
                    + "will retry on the next cycle");
                return;
            }
            if (harnessWorker.isRecoveryDeferred()) {
                log.info("Harness startup recovery skipped fresh run(s); "
                    + "will retry on the next cycle");
                return;
            }
            startupRecoveryComplete = true;
            log.info("Harness startup recovery reconciled {} run(s)", recovered);
            // Cleanup is only safe after the active-run listing succeeded; the
            // processor also fails closed if it cannot fetch protected paths.
            harnessWorker.pruneStaleWorkspaces();
        } catch (RuntimeException e) {
            log.warn("Harness startup recovery failed; will retry: {}", e.getMessage());
        }
    }

    private static Long asLongValue(Object value) {
        if (value == null) return null;
        if (value instanceof Number number) {
            return number.longValue();
        }
        try {
            return Long.valueOf(String.valueOf(value).trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * Validate the backend lease bootstrap against the driver-injected scope
     * and adopt its authoritative project/runtime identity. Any mismatch is
     * refused before any ticket read or API call.
     */
    boolean applyPoolLeaseContext(Map<String, Object> context) {
        if (context == null) {
            log.warn("Pool lease bootstrap context is missing");
            return false;
        }
        Long projectId = asLongValue(context.get("projectId"));
        Long ticketId = asLongValue(context.get("ticketId"));
        Object leaseIdValue = context.get("leaseId");
        String leaseId = leaseIdValue == null ? null : String.valueOf(leaseIdValue).trim();
        if (leaseId == null || leaseId.isBlank() || projectId == null || ticketId == null) {
            log.warn("Pool lease bootstrap context is incomplete");
            return false;
        }
        String expectedTicket = config.getPoolLeaseTicketId();
        if (expectedTicket != null && !expectedTicket.isBlank()
                && !expectedTicket.trim().equals(String.valueOf(ticketId))) {
            log.warn("Pool lease ticket mismatch: expected {}, context {}",
                expectedTicket.trim(), ticketId);
            return false;
        }
        String expectedProject = config.getProjectId();
        if (expectedProject != null && !expectedProject.isBlank()
                && !expectedProject.trim().equals(String.valueOf(projectId))) {
            log.warn("Pool lease project mismatch: expected {}, context {}",
                expectedProject.trim(), projectId);
            return false;
        }
        String expectedLease = config.getPoolLeaseId();
        if (expectedLease != null && !expectedLease.isBlank()
                && !expectedLease.trim().equals(leaseId)) {
            log.warn("Pool lease id mismatch: expected {}", expectedLease.trim());
            return false;
        }
        Object roleValue = context.get("role");
        String contextRole = roleValue == null ? null : String.valueOf(roleValue).trim().toLowerCase();
        if (contextRole != null && !contextRole.isBlank()
                && !contextRole.equals(config.getRole())) {
            log.warn("Pool lease role mismatch: expected {}, context {}",
                config.getRole(), contextRole);
            return false;
        }
        config.setProjectId(String.valueOf(projectId));
        Object runtimeValue = context.get("runtimeId");
        if (runtimeValue != null && !String.valueOf(runtimeValue).isBlank()) {
            config.setRuntimeIdentity(
                String.valueOf(runtimeValue),
                contextRole,
                null,
                null);
        }
        log.info("Pool lease {} scoped to project {} ticket {} role {}",
            leaseId, projectId, ticketId, config.getRole());
        return true;
    }

    /**
     * Fetch and process the single assigned ticket. No backlog listing,
     * review/fix loop or polling occurs in lease mode.
     */
    static String poolLeaseErrorCodeForOutcome(String outcome) {
        if (outcome == null) return "WORKER_FAILED";
        return switch (outcome.trim().toLowerCase()) {
            case "readiness_blocked" -> "READINESS_BLOCKED";
            case "pickup_failed" -> "PICKUP_FAILED";
            case "backoff_skipped" -> "FAILURE_BACKOFF";
            case "invalid_ticket" -> "INVALID_TICKET";
            case "budget_exceeded" -> "BUDGET_EXCEEDED";
            case "dead_letter" -> "DEAD_LETTER";
            default -> "WORKER_FAILED";
        };
    }

    boolean processPoolLeaseTicket(Map<String, Object> context) throws IOException {
        lastPoolLeaseErrorCode = "LEASE_SCOPE_DENIED";
        if (!applyPoolLeaseContext(context)) return false;
        long projectId = asLongValue(context.get("projectId"));
        long ticketId = asLongValue(context.get("ticketId"));
        Ticket ticket;
        try {
            ticket = apiService.getTicket(ticketId);
        } catch (IOException error) {
            lastPoolLeaseErrorCode = "TICKET_FETCH_FAILED";
            log.warn("Could not fetch assigned ticket {}: {}", ticketId,
                RedactionRegistry.redact(String.valueOf(error.getMessage())));
            return false;
        }
        if (ticket == null || ticket.getId() == null
                || ticket.getId().longValue() != ticketId) {
            lastPoolLeaseErrorCode = "TICKET_SCOPE_DENIED";
            log.warn("Pool lease worker refused ticket {}: bootstrap returned {}",
                ticketId, ticket == null ? null : ticket.getId());
            return false;
        }
        if (ticket.getProjectId() != null
                && ticket.getProjectId().longValue() != projectId) {
            lastPoolLeaseErrorCode = "TICKET_PROJECT_MISMATCH";
            log.warn("Pool lease worker refused ticket {} from another project",
                ticketId);
            return false;
        }
        if (ticketWorker == null) {
            lastPoolLeaseErrorCode = "WORKER_UNAVAILABLE";
            log.warn("Pool lease worker has no ticket worker wired");
            return false;
        }
        ticketWorker.processTicket(ticket);
        String outcome = ticketWorker.getLastOutcome();
        if (outcome == null || "succeeded".equalsIgnoreCase(outcome.trim())) {
            lastPoolLeaseErrorCode = null;
            return true;
        }
        lastPoolLeaseErrorCode = poolLeaseErrorCodeForOutcome(outcome);
        log.warn("Pool lease worker did not succeed for ticket {}: outcome={}",
            ticketId, outcome);
        return false;
    }

    /**
     * One-shot lease-mode execution: bootstrap, heartbeat, process exactly the
     * assigned ticket, report the terminal result and exit. The backend/reaper
     * owns container/volume cleanup after the result is reported.
     */
    boolean runPoolLeaseOnce() {
        boolean success = false;
        String resultState = "failed";
        String resultCode = "LEASE_EXECUTION_FAILED";
        try {
            Map<String, Object> context = apiService.getPoolLeaseContext();
            if (!applyPoolLeaseContext(context)) {
                lastPoolLeaseErrorCode = "LEASE_SCOPE_DENIED";
                resultCode = "LEASE_SCOPE_DENIED";
                return false;
            }
            heartbeatScheduler = Executors.newScheduledThreadPool(1, runnable -> {
                Thread thread = new Thread(runnable, "agent-heartbeat");
                thread.setDaemon(true);
                return thread;
            });
            heartbeatScheduler.scheduleAtFixedRate(this::heartbeatTick, 15, 15, TimeUnit.SECONDS);
            heartbeatTick();
            if (shuttingDown) {
                resultCode = "LEASE_REVOKED";
                return false;
            }
            success = processPoolLeaseTicket(context);
            if (success) {
                resultState = "succeeded";
                resultCode = null;
            } else {
                resultCode = lastPoolLeaseErrorCode != null
                    ? lastPoolLeaseErrorCode : "LEASE_EXECUTION_FAILED";
            }
        } catch (Exception error) {
            log.error("Pool lease worker failed: {}",
                RedactionRegistry.redact(String.valueOf(error.getMessage())));
        } finally {
            try {
                apiService.reportPoolLeaseResult(resultState, resultCode);
            } catch (Exception reportError) {
                log.warn("Could not report pool lease result: {}",
                    RedactionRegistry.redact(String.valueOf(reportError.getMessage())));
            }
            shutdown();
        }
        return success;
    }

    private void processCycle() throws IOException {
        if (config.isMerger()) {
            processMergerCycle();
            return;
        }
        refreshProviderSettingsIfDue();
        recoverStartupOnce();

        if (config.isPlanner()) {
            // Planning runtimes use the guarded planning API; the build loop
            // never runs here. The planner claim path is exposed in the joint
            // fg-40/fg-54 integration.
            log.info("Planner runtime is idle: build and review cycles are disabled");
            pollProfileValidation();
            return;
        }
        if (config.isReviewer()) {
            log.info("Reviewer runtime {}: build ticket processing is disabled", config.getRuntimeId());
            boolean ran = false;
            if (reviewWorker != null) {
                reviewWorker.pollOnce();
                ran = true;
            }
            if (specReviewWorker != null) {
                specReviewWorker.pollOnce();
                ran = true;
            }
            // A shadow comparison keeps the legacy comments while the harness
            // proves parity; neither can write status in shadow mode.
            if (reviewProcessor != null && shouldRunLegacyReviewer(reviewMode)) {
                reviewProcessor.processReviewCycle();
                ran = true;
            }
            if (!ran) {
                log.warn("Review cycle skipped: no reviewer is enabled for this runtime");
            }
            pollProfileValidation();
            return;
        }
        
        log.info("Fetching available tickets...");
        List<Ticket> backlogTickets = apiService.listBacklogTickets();
        log.info("Found {} backlog tickets", backlogTickets.size());

        int processed = 0;
        for (Ticket ticket : backlogTickets) {
            if (processed >= config.getMaxTicketsPerCycle()) {
                log.info("Reached max tickets per cycle ({}), stopping", config.getMaxTicketsPerCycle());
                break;
            }

            if (ticket.isAvailable()) {
                ticketWorker.processTicket(ticket);
                processed++;
            }
        }

        if (processed == 0) {
            log.info("No tickets to process this cycle");
        } else {
            log.info("Processed {} ticket(s) this cycle", processed);
        }

        if (fixWorker != null) {
            // One fix request per cycle, isolated from the build loop: a fix
            // failure must never cost the worker its next build cycle.
            try {
                fixWorker.pollOnce();
            } catch (RuntimeException e) {
                log.warn("Fix cycle failed: {}", e.getMessage());
            }
        }

        // Dry runs run after ticket work so a long profile validation cannot
        // starve the build queue in the same poll cycle.
        pollProfileValidation();
        pollMergeSmoke();
    }

    /**
     * fg-139 merger cycle: ask the merge-only client about review tickets. The
     * client only calls the backend merge route pinned to the reviewed SHA;
     * the backend re-checks the allow decision and final-diff re-score before
     * any provider merge.
     */
    void processMergerCycle() {
        AutoMergeClient client = autoMergeClient;
        if (client == null) {
            return;
        }
        List<Ticket> tickets;
        try {
            tickets = apiService.listReviewTickets();
        } catch (IOException | RuntimeException error) {
            log.warn("Could not list tickets for auto-merge: {}",
                RedactionRegistry.redact(String.valueOf(error.getMessage())));
            return;
        }
        log.info("Found {} review ticket(s) for auto-merge", tickets.size());
        long now = mergerClock.getAsLong();
        Set<Long> listed = new HashSet<>();
        for (Ticket ticket : tickets) {
            if (ticket == null || ticket.getId() == null) {
                continue;
            }
            long ticketId = ticket.getId();
            listed.add(ticketId);
            if (ticket.getPrUrl() == null || ticket.getPrUrl().isBlank()) {
                continue;
            }
            if (ticket.getPhase() != null && !ticket.getPhase().isBlank()
                    && !"human_approval".equals(ticket.getPhase())) {
                continue;
            }
            String reviewedSha = ticket.getReviewedSha();
            if (reviewedSha == null || reviewedSha.isBlank()) {
                log.debug("Auto-merge blocked for ticket {}: reviewed_sha_missing",
                    ticketId);
                continue;
            }
            MergerAttempt previous = mergerAttempts.get(ticketId);
            if (previous != null
                    && previous.reviewedSha().equalsIgnoreCase(reviewedSha)
                    && now < previous.retryAfterMs()) {
                log.debug("Auto-merge deferred for ticket {}: previous {} retry pending",
                    ticketId, previous.status());
                continue;
            }
            AutoMergeClient.AttemptResult result =
                client.attemptMerge(ticketId, reviewedSha);
            long retryAfterMs = result.status() == AutoMergeClient.Status.MERGED
                ? Long.MAX_VALUE
                : now + MERGER_RETRY_INTERVAL_MS;
            mergerAttempts.put(ticketId, new MergerAttempt(
                reviewedSha, result.status(), retryAfterMs));
            if (result.blocked()) {
                log.debug("Auto-merge blocked for ticket {}: {}",
                    ticketId, result.reason());
            } else {
                log.info("Auto-merge {} for ticket {} (reviewedSha={})",
                    result.status(), ticketId, result.reviewedSha());
            }
        }
        mergerAttempts.keySet().removeIf(id -> !listed.contains(id));
    }

    private record MergerAttempt(
        String reviewedSha,
        AutoMergeClient.Status status,
        long retryAfterMs
    ) {
    }

    /**
     * A fix worker needs the same provider and git credentials as the build
     * path. Only worker runtimes poll the fix queue; reviewer/planner runtimes
     * stay single-purpose.
     */
    private FixWorker createFixWorker(ProviderSettings settings) {
        if (!config.isFixWorkerEnabled() || !config.isBuildMode()) {
            return null;
        }
        FixWorker worker = new FixWorker(
            config, apiService, settings, githubTokenProvider, githubAccessToken,
            config.getHarnessConfig(), repoName(config));
        // A provider refresh rebuilds the worker; keep unacknowledged
        // completions instead of losing them with the old instance.
        worker.inheritPendingState(this.fixWorker);
        log.info("Fix worker enabled: polling the fix queue for project {}",
            config.getProjectId());
        return worker;
    }

    /** The workspace key: repo name from config, else the clone URL's last segment. */
    static String repoName(AgentConfig config) {
        String name = config.getRepoName();
        if (name != null && !name.isBlank()) {
            return name;
        }
        String url = config.getRepoUrl();
        if (url == null || url.isBlank()) {
            return "repo";
        }
        String trimmed = url.replaceAll("/+$", "");
        int slash = trimmed.lastIndexOf('/');
        String last = slash >= 0 ? trimmed.substring(slash + 1) : trimmed;
        if (last.endsWith(".git")) {
            last = last.substring(0, last.length() - 4);
        }
        return last.isBlank() ? "repo" : last;
    }

    private void pollMergeSmoke() {
        if (mergeSmokeProcessor == null) {
            return;
        }
        try {
            mergeSmokeProcessor.pollOnce();
        } catch (RuntimeException e) {
            log.warn("Merge smoke cycle failed: {}", e.getMessage());
        }
    }

    private void pollProfileValidation() {
        if (profileValidationProcessor == null) {
            return;
        }
        try {
            profileValidationProcessor.pollOnce();
        } catch (RuntimeException e) {
            log.warn("Repo profile validation cycle failed: {}", e.getMessage());
        }
    }

    static volatile java.util.function.IntConsumer exitHook = System::exit;

    /**
     * A child started before the supervisor declared its runtimes resolves its
     * own id/role/model from the node config. The server is authoritative; the
     * child still cannot assert a role.
     */
    static void resolveRuntimeIdentity(AgentConfig config, com.vibecode.agent.service.RuntimeApi api) {
        String wanted = System.getenv("AGENT_RUNTIME_NAME");
        for (int attempt = 1; attempt <= 5; attempt++) {
            try {
                Map<String, Object> nodeConfig = api.fetchConfig();
                Map<String, Object> match = findRuntime(nodeConfig, wanted);
                if (match != null && match.get("id") != null) {
                    config.setRuntimeIdentity(
                        String.valueOf(match.get("id")),
                        string(match.get("role")),
                        string(match.get("modelRef") != null ? match.get("modelRef") : match.get("model_ref")),
                        string(match.get("effort")));
                    log.info("Resolved runtime identity from node config (runtimeId={}, role={})",
                        config.getRuntimeId(), config.getRole());
                    if (config.isBuildMode()
                        && (config.getProjectId() == null || config.getProjectId().isBlank())) {
                        log.warn("Worker runtime has no project hint; set project in agent.ini "
                            + "or AGENT_PROJECT_ID until the runtime claim API lands");
                    }
                    return;
                }
            } catch (Exception e) {
                log.warn("Could not resolve runtime identity (attempt {}/5): {}", attempt, e.getMessage());
            }
            if (attempt < 5) {
                try {
                    Thread.sleep(2000L * attempt);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
        log.error("Runtime identity is unresolved; the supervisor must declare this runtime");
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> findRuntime(Map<String, Object> nodeConfig, String wanted) {
        if (nodeConfig == null || wanted == null) return null;
        Object runtimes = nodeConfig.get("runtimes");
        if (runtimes == null) runtimes = nodeConfig.get("data");
        if (runtimes instanceof Map<?, ?> map) runtimes = map.get("runtimes");
        if (!(runtimes instanceof List<?> list)) return null;
        for (Object item : list) {
            if (item instanceof Map<?, ?> row) {
                Map<String, Object> runtime = (Map<String, Object>) row;
                String name = string(runtime.get("name"));
                if (name != null && (wanted.equals(name) || name.startsWith(wanted + "-"))) {
                    return runtime;
                }
            }
        }
        return null;
    }

    private static String string(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    static void exitOnFatalAuth(AgentAuthFatalException error) {
        log.error("Agent authentication failed: {}", error.getMessage());
        System.err.println("Error: " + RedactionRegistry.redact(error.getMessage()));
        exitHook.accept(1);
    }

    private void releaseCurrentClaim() {
        try {
            String ticketId = ticketWorker == null ? null : ticketWorker.getCurrentTicketId();
            if (ticketId != null && !ticketId.isBlank()) {
                apiService.releaseTicket(Long.valueOf(ticketId));
                log.info("Released claim for ticket {} after runtime revocation", ticketId);
            }
        } catch (Exception releaseError) {
            // The revocation may also deny the release; the reaper owns the
            // final cleanup. Never loop here.
            log.warn("Could not release the claim after revocation: {}", releaseError.getMessage());
        }
    }

    private void writeStopMarker() {
        String path = config.getRuntimeStopFile();
        if (path == null || path.isBlank()) {
            return;
        }
        try {
            java.nio.file.Path marker = java.nio.file.Path.of(path);
            if (marker.getParent() != null) {
                java.nio.file.Files.createDirectories(marker.getParent());
            }
            java.nio.file.Files.writeString(marker, "revoked");
        } catch (Exception e) {
            log.warn("Could not write the runtime stop marker: {}", e.getMessage());
        }
    }

    private void shutdown() {
        log.info("Shutting down agent...");
        if (heartbeatScheduler != null) {
            if (Thread.currentThread().getName().startsWith("agent-heartbeat")) {
                // Called from the heartbeat task; do not await our own pool.
                heartbeatScheduler.shutdownNow();
                return;
            }
            heartbeatScheduler.shutdown();
            try {
                heartbeatScheduler.awaitTermination(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }

    public String getGitHubAccessToken() {
        return githubAccessToken;
    }

    public static void main(String[] args) {
        try {
            AgentConfig config = new AgentConfig();
            AgentAuthManager authManager = null;
            if (config.isPoolLeaseMode()) {
                log.info("Starting ephemeral pool lease worker");
                AgentApp app = new AgentApp(config, null);
                app.start();
                return;
            }
            String supervisorConfig = System.getenv("SUPERVISOR_CONFIG");
            if (supervisorConfig != null && !supervisorConfig.isBlank()) {
                com.vibecode.agent.supervisor.SupervisorMain.run(supervisorConfig);
                return;
            }
            AgentCredentialStore store = new AgentCredentialStore(
                java.nio.file.Path.of(config.getCredentialsFile()));
            authManager = new AgentAuthManager(config, store, new AgentEnrollmentClient(config));
            authManager.initialize();
            log.info("Node authenticated via enrollment (nodeId={})", config.getNodeId());
            if (config.getRuntimeId() == null || config.getRuntimeId().isBlank()) {
                resolveRuntimeIdentity(config, new com.vibecode.agent.service.RuntimeApi(config, authManager));
            }
            AgentApp app = new AgentApp(config, authManager);
            app.start();
        } catch (IllegalStateException e) {
            log.error("Configuration error: {}", e.getMessage());
            System.err.println("Error: " + RedactionRegistry.redact(e.getMessage()));
            System.err.println("Required env vars: BACKEND_URL, AGENT_CREDENTIALS_FILE "
                + "and ENROLLMENT_TOKEN (first boot only)");
            System.err.println("The supervisor sets AGENT_ROLE, AGENT_RUNTIME_ID and AGENT_LLM_MODEL");
            System.exit(1);
        } catch (Exception e) {
            log.error("Fatal error", e);
            System.exit(1);
        }
    }
}
