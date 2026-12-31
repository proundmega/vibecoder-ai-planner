package com.vibecode.agent.harness;

import com.fasterxml.jackson.annotation.JsonAutoDetect;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

/**
 * A claimed behavioral QA verification (fg-159). Mirrors the camelCase row
 * mapping from QaVerificationService.mapRow.
 */
@JsonAutoDetect(fieldVisibility = JsonAutoDetect.Visibility.ANY,
    getterVisibility = JsonAutoDetect.Visibility.NONE,
    isGetterVisibility = JsonAutoDetect.Visibility.NONE,
    setterVisibility = JsonAutoDetect.Visibility.NONE)
@JsonIgnoreProperties(ignoreUnknown = true)
public class QaJob {
    private String id;
    private Long projectId;
    private Long ticketId;
    private String prUrl;
    private String baseRef;
    private String headRef;
    private String headSha;
    private String profileId;
    private String status;
    private String leaseExpiresAt;
    private int attempts;
    private int retryCount;
    private String nextAttemptAt;
    private String lastFailureKind;

    public String id() { return id; }
    public Long projectId() { return projectId; }
    public Long ticketId() { return ticketId; }
    public String prUrl() { return prUrl; }
    public String baseRef() { return baseRef; }
    public String headRef() { return headRef; }
    public String headSha() { return headSha; }
    public String profileId() { return profileId; }
    public String status() { return status; }
    public String leaseExpiresAt() { return leaseExpiresAt; }
    public int attempts() { return attempts; }
    public int retryCount() { return retryCount; }
    public String nextAttemptAt() { return nextAttemptAt; }
    public String lastFailureKind() { return lastFailureKind; }
}
