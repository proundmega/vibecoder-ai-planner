package com.vibecode.agent.harness;

import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;

/**
 * Immutable description of one disposable sandbox.
 *
 * @param workspace       supervisor-local workspace path
 * @param mountSource     path the Docker daemon must bind-mount (equals
 *                        {@code workspace} unless a host-path mapping is set)
 */
public record SandboxSpec(
    String image,
    String proxyImage,
    Path workspace,
    Path mountSource,
    Duration maxDuration,
    SandboxConfig.Limits limits,
    boolean networkEnabled,
    List<String> allowedHosts,
    String egressProxy,
    String egressUpstreamNetwork,
    long egressProbeTimeoutMs,
    EgressTlsMode egressTlsMode,
    String owner,
    Map<String, String> env,
    String user,
    String seccompProfile,
    String apparmorProfile,
    long artifactMaxBytes,
    List<String> egressOriginCaHosts,
    String egressOriginCaPem,
    EgressMtlsMaterial egressMtls,
    List<ServiceSpec> services,
    List<CachePlan.Mount> caches
) {

    public SandboxSpec {
        if (image == null || image.isBlank()) {
            throw new IllegalArgumentException("Sandbox image must not be blank");
        }
        proxyImage = proxyImage == null || proxyImage.isBlank() ? image : proxyImage;
        if (workspace == null) {
            throw new IllegalArgumentException("Sandbox workspace is required");
        }
        mountSource = mountSource == null ? workspace : mountSource;
        maxDuration = maxDuration == null ? SandboxConfig.DEFAULT_EXEC_TIMEOUT : maxDuration;
        if (limits == null) {
            throw new IllegalArgumentException("Sandbox limits are required");
        }
        allowedHosts = allowedHosts == null ? List.of() : List.copyOf(allowedHosts);
        egressProxy = egressProxy == null ? "" : egressProxy;
        egressUpstreamNetwork = egressUpstreamNetwork == null || egressUpstreamNetwork.isBlank()
            ? SandboxConfig.DEFAULT_EGRESS_UPSTREAM_NETWORK
            : egressUpstreamNetwork;
        if (egressProbeTimeoutMs <= 0) {
            egressProbeTimeoutMs = 5_000L;
        }
        egressTlsMode = egressTlsMode == null ? EgressTlsMode.SNI_ONLY : egressTlsMode;
        owner = owner == null ? "" : owner;
        env = env == null ? Map.of() : Map.copyOf(env);
        user = user == null || user.isBlank() ? SandboxConfig.DEFAULT_USER : user;
        seccompProfile = blankToNull(seccompProfile);
        apparmorProfile = blankToNull(apparmorProfile);
        if (artifactMaxBytes <= 0) {
            artifactMaxBytes = SandboxConfig.DEFAULT_ARTIFACT_MAX_BYTES;
        }
        egressOriginCaHosts = egressOriginCaHosts == null
            ? List.of() : List.copyOf(egressOriginCaHosts);
        egressOriginCaPem = egressOriginCaPem == null ? "" : egressOriginCaPem;
        if (egressOriginCaHosts.isEmpty() != egressOriginCaPem.isBlank()) {
            throw new IllegalArgumentException(
                "Origin CA hosts and PEM must be configured together");
        }
        services = services == null ? List.of() : List.copyOf(services);
        caches = caches == null ? List.of() : List.copyOf(caches);
        for (CachePlan.Mount cache : caches) {
            if (cache == null || cache.source() == null || cache.target() == null
                || !CachePlan.isAllowedTarget(cache.target())) {
                throw new IllegalArgumentException("Cache mount is invalid");
            }
        }
        if (egressMtls != null && egressTlsMode != EgressTlsMode.TERMINATE) {
            throw new IllegalArgumentException(
                "client-certificate mTLS requires EgressTlsMode.TERMINATE");
        }
    }

    /**
     * Return a copy with egress and service networking disabled for
     * grading-only hidden tests (fg-178, NFR1: no network/cloud).
     */
    public SandboxSpec withNetworkDisabled() {
        return new SandboxSpec(
            image,
            proxyImage,
            workspace,
            mountSource,
            maxDuration,
            limits,
            false,
            List.of(),
            "",
            egressUpstreamNetwork,
            egressProbeTimeoutMs,
            EgressTlsMode.SNI_ONLY,
            owner,
            env,
            user,
            seccompProfile,
            apparmorProfile,
            artifactMaxBytes,
            List.of(),
            "",
            null,
            List.of(),
            caches
        );
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }
}
