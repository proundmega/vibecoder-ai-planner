package com.vibecode.agent.harness;

import com.fasterxml.jackson.annotation.JsonAutoDetect;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/** A claimed post-merge smoke job (fg-115). */
@JsonAutoDetect(fieldVisibility = JsonAutoDetect.Visibility.ANY,
    getterVisibility = JsonAutoDetect.Visibility.NONE,
    isGetterVisibility = JsonAutoDetect.Visibility.NONE,
    setterVisibility = JsonAutoDetect.Visibility.NONE)
@JsonIgnoreProperties(ignoreUnknown = true)
public class MergeSmokeJob {

    private String id;
    @JsonProperty("merge_commit_sha")
    private String mergeCommitSha;
    @JsonProperty("base_branch")
    private String baseBranch;
    private String command;
    @JsonProperty("timeout_seconds")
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
