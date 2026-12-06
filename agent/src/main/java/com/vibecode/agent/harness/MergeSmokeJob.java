package com.vibecode.agent.harness;

import com.fasterxml.jackson.annotation.JsonAutoDetect;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

/**
 * A claimed post-merge smoke job (fg-115).
 *
 * <p>The backend serializes {@code MergeSmokeService.mapRow} as camelCase
 * ({@code mergeCommitSha}, {@code baseBranch}, {@code timeoutSeconds}), so the
 * field names here must stay camelCase. A snake_case payload silently parses
 * to nulls and the processor then fails every job before running it.</p>
 */
@JsonAutoDetect(fieldVisibility = JsonAutoDetect.Visibility.ANY,
    getterVisibility = JsonAutoDetect.Visibility.NONE,
    isGetterVisibility = JsonAutoDetect.Visibility.NONE,
    setterVisibility = JsonAutoDetect.Visibility.NONE)
@JsonIgnoreProperties(ignoreUnknown = true)
public class MergeSmokeJob {

    private String id;
    private String mergeCommitSha;
    private String baseBranch;
    private String command;
    private int timeoutSeconds;
    private String status;

    public String id() {
        return id;
    }

    public String mergeCommitSha() {
        return mergeCommitSha;
    }

    public String baseBranch() {
        return baseBranch;
    }

    public String command() {
        return command;
    }

    public int timeoutSeconds() {
        return timeoutSeconds > 0 ? timeoutSeconds : 600;
    }

    public String status() {
        return status;
    }
}
