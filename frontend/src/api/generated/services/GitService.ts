/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { GitWebhookDeliveryPage } from '../models/GitWebhookDeliveryPage';
import type { GitWebhookInfo } from '../models/GitWebhookInfo';
import type { GitWebhookSecret } from '../models/GitWebhookSecret';
import type { NumericId } from '../models/NumericId';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class GitService {
    /**
     * Receive a signed provider webhook
     * Verifies the provider signature over the raw body, binds the payload repository to the connected `(project, provider)` row, matches the ticket by PR URL or branch, and applies only `tickets.pr_state`. Delivery ids are idempotent. Review events are audit-only until the phase C fix handoff. Unauthenticated by design: signature plus repository binding is the authorization boundary.
     *
     * @param projectId
     * @param provider
     * @returns any Applied, ignored or duplicate delivery
     * @throws ApiError
     */
    public static postGitWebhooks(
        projectId: NumericId,
        provider: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/webhooks/{projectId}/{provider}',
            path: {
                'projectId': projectId,
                'provider': provider,
            },
            errors: {
                400: `Invalid JSON after a valid signature`,
                401: `Unsupported provider, missing secret or invalid signature`,
                404: `Webhooks disabled or no connected repository`,
                413: `Body over the 1 MiB limit`,
            },
        });
    }
    /**
     * List Git providers and their capabilities
     * @returns any Providers with capability flags and registration state
     * @throws ApiError
     */
    public static getGitProviders(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/providers',
        });
    }
    /**
     * List repository connections for a project
     * @param projectId
     * @returns any Repository connections
     * @throws ApiError
     */
    public static getGitRepos(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/repos',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * Get repository connection status
     * @param projectId
     * @param provider
     * @returns any Repository status or null
     * @throws ApiError
     */
    public static getGitRepo(
        projectId: NumericId,
        provider?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/repo',
            path: {
                'projectId': projectId,
            },
            query: {
                'provider': provider,
            },
        });
    }
    /**
     * Disconnect a repository (optionally scoped to one provider)
     * @param projectId
     * @param provider
     * @returns any Repository disconnected
     * @throws ApiError
     */
    public static deleteGitRepo(
        projectId: NumericId,
        provider?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/git/{projectId}/repo',
            path: {
                'projectId': projectId,
            },
            query: {
                'provider': provider,
            },
        });
    }
    /**
     * Get the provider-scoped repository credential for the agent
     * @param projectId
     * @returns any Provider, clone URL, auth mode and credential (or SSH key)
     * @throws ApiError
     */
    public static getGitRepoAgent(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/repo/agent',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * Resolve the base branch for a project
     * Active repo profile `base_branch` > `projects.base_branch` > the connected repository default > `main`. Returns the branch and the source that won.
     *
     * @param projectId
     * @returns any Resolved base branch and source
     * @throws ApiError
     */
    public static getGitBaseBranch(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/base-branch',
            path: {
                'projectId': projectId,
            },
            errors: {
                404: `Project not found`,
            },
        });
    }
    /**
     * Mint or return the provider-scoped Git credential for the agent
     * @param projectId
     * @param provider Select one connected provider; defaults to the newest active repo
     * @param requestBody
     * @returns any Token, mode, expiry and provider
     * @throws ApiError
     */
    public static postGitToken(
        projectId: NumericId,
        provider?: string,
        requestBody?: {
            operation?: string;
            /**
             * Optional repo binding checked against the connected repo
             */
            repo?: string;
            forceRefresh?: boolean;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{projectId}/token',
            path: {
                'projectId': projectId,
            },
            query: {
                'provider': provider,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `The repository uses SSH and cannot return a bearer token`,
                404: `No repository connected to this project`,
            },
        });
    }
    /**
     * Connect a repository using any registered provider
     * @param projectId
     * @param requestBody
     * @returns any Repository connected
     * @throws ApiError
     */
    public static postGitRepoConnect(
        projectId: NumericId,
        requestBody?: {
            provider?: string;
            repoUrl: string;
            baseUrl?: string;
            authMode?: string;
            token?: string;
            /**
             * GitHub-compatible alias for token
             */
            accessToken?: string;
            sshKey?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{projectId}/repo/connect',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Read webhook configuration for one connected provider
     * @param projectId
     * @param provider
     * @returns any Configured flag, current/previous-secret usability (null current when unconfigured), receiver URL, creation time and active previous-secret expiry (never the secret)
     * @throws ApiError
     */
    public static getGitRepoWebhook(
        projectId: NumericId,
        provider: string,
    ): CancelablePromise<{
        success: boolean;
        data: GitWebhookInfo;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/repo/{provider}/webhook',
            path: {
                'projectId': projectId,
                'provider': provider,
            },
        });
    }
    /**
     * Rotate the webhook secret for one connected provider
     * @param projectId
     * @param provider
     * @returns any New secret, receiver URL, current/previous-secret usability and active previous-secret expiry (the secret is returned once)
     * @throws ApiError
     */
    public static postGitRepoWebhookSecret(
        projectId: NumericId,
        provider: string,
    ): CancelablePromise<{
        success: boolean;
        data: GitWebhookSecret;
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{projectId}/repo/{provider}/webhook/secret',
            path: {
                'projectId': projectId,
                'provider': provider,
            },
        });
    }
    /**
     * List recent webhook deliveries for one provider repository
     * Owner or super admin only. Audit fields only; no payload, hash or secret.
     * @param projectId
     * @param provider
     * @param limit
     * @param before Exclusive delivery id cursor from the previous page
     * @param outcome Filter by delivery outcome
     * @param event Filter by stored event name (normalized or raw header)
     * @param ticketId Filter by bound ticket id
     * @returns any Newest-first delivery page with a hasMore flag
     * @throws ApiError
     */
    public static getGitRepoWebhookDeliveries(
        projectId: NumericId,
        provider: string,
        limit: number = 20,
        before?: string,
        outcome?: 'received' | 'applied' | 'ignored' | 'failed',
        event?: string,
        ticketId?: string,
    ): CancelablePromise<{
        success?: boolean;
        data?: GitWebhookDeliveryPage;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/repo/{provider}/webhook/deliveries',
            path: {
                'projectId': projectId,
                'provider': provider,
            },
            query: {
                'limit': limit,
                'before': before,
                'outcome': outcome,
                'event': event,
                'ticketId': ticketId,
            },
            errors: {
                400: `Invalid provider, limit, cursor or filter, or webhooks unavailable`,
                403: `Not the project owner or a super admin`,
                404: `No active repository for the provider`,
            },
        });
    }
    /**
     * List ticket branches for a project
     * @returns any Branch names
     * @throws ApiError
     */
    public static getGitBranches(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/branches',
        });
    }
    /**
     * List open review requests for a project
     * @returns any Review requests
     * @throws ApiError
     */
    public static getGitReviews(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/reviews',
        });
    }
    /**
     * List the project's merge queue
     * fg-36c: returns recent entries newest first. `status` filters to one of queued, merging, merged, failed or cancelled. The queue serializes merges per project and records the head SHA, check evidence, method and merge commit.
     *
     * @param projectId
     * @param status
     * @param limit
     * @returns any Merge queue entries
     * @throws ApiError
     */
    public static getGitMergeQueue(
        projectId: NumericId,
        status?: string,
        limit?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/merge-queue',
            path: {
                'projectId': projectId,
            },
            query: {
                'status': status,
                'limit': limit,
            },
            errors: {
                403: `Not the project owner or a granted node`,
            },
        });
    }
    /**
     * Read the effective merge-queue force limit
     * fg-126 (fg-122 D1): returns the per-user force limit and window the manual force route enforces, from the same bounded env helper (`mergeForceRateLimitConfig`). Read access matches the merge-queue list (owner/super-admin, node grant preserved).
     *
     * @param projectId
     * @returns any Effective force limit and window seconds
     * @throws ApiError
     */
    public static getGitMergeQueuePolicy(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/merge-queue-policy',
            path: {
                'projectId': projectId,
            },
            errors: {
                403: `Not the project owner or a granted node`,
            },
        });
    }
    /**
     * Read one merge queue entry
     * @param projectId
     * @param queueId
     * @returns any Merge queue entry
     * @throws ApiError
     */
    public static getGitMergeQueue1(
        projectId: NumericId,
        queueId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{projectId}/merge-queue/{queueId}',
            path: {
                'projectId': projectId,
                'queueId': queueId,
            },
            errors: {
                404: `Entry not found`,
            },
        });
    }
    /**
     * Process the next queued merge
     * Claims the oldest queued entry under a per-project advisory lock, re-checks the pinned head SHA and the project check policy, then runs the approval/audit merge gate. Returns `processed=false` when the queue is empty or another merge is active. Human owner/super-admin only, matching POST /review/merge.
     *
     * @param projectId
     * @returns any Processing result (entry or reason)
     * @throws ApiError
     */
    public static postGitMergeQueueProcess(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{projectId}/merge-queue/process',
            path: {
                'projectId': projectId,
            },
            errors: {
                403: `Not the project owner or a super admin`,
            },
        });
    }
    /**
     * Force a queued merge entry to run now
     * fg-118 (fg-82 D3): clears one queued entry's retry backoff and processes that entry through the normal merge gate. Human owner/super-admin only. An unknown entry is 404; a non-queued entry is 409 `MERGE_BLOCKED` with its current state. Other queued entries keep their backoff, and the head pin, checks and approval gates still run. At most `MERGE_FORCE_RATE_LIMIT` calls (default 10) per authenticated user per `MERGE_FORCE_RATE_WINDOW_SECONDS` (default 60); the next call is 429 with `Retry-After` (fg-121/fg-122).
     *
     * @param projectId
     * @param queueId
     * @returns any Processing result (entry or reason)
     * @throws ApiError
     */
    public static postGitMergeQueueForce(
        projectId: NumericId,
        queueId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{projectId}/merge-queue/{queueId}/force',
            path: {
                'projectId': projectId,
                'queueId': queueId,
            },
            errors: {
                403: `Not the project owner or a super admin`,
                404: `Merge queue entry not found`,
                409: `The entry is not queued`,
                429: `Too many force calls for this user; RATE_LIMITED envelope with retryAfter seconds`,
            },
        });
    }
    /**
     * Process pending post-merge verifications
     * fg-36d1: evaluates up to `limit` due verifications for the project (provider checks on the recorded merge commit). A real failure or an unknown state opens one incident and notifies the project audience; a pending/absent check stays pending until the project deadline. Human owner/super-admin only, matching the merge route. `limit` is bounded to 1..100 (default 20).
     *
     * @param projectId
     * @param limit
     * @returns any Sweep result (processed count and verification rows)
     * @throws ApiError
     */
    public static postGitMergeVerifyProcess(
        projectId: NumericId,
        limit?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{projectId}/merge-verify/process',
            path: {
                'projectId': projectId,
            },
            query: {
                'limit': limit,
            },
            errors: {
                403: `Not the project owner or a super admin`,
            },
        });
    }
    /**
     * Create the ticket branch through the connected provider
     * @returns any Branch created
     * @throws ApiError
     */
    public static postGitBranch(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/branch',
        });
    }
    /**
     * Delete the ticket branch
     * @returns any Branch deleted
     * @throws ApiError
     */
    public static deleteGitBranch(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/git/{ticketId}/branch',
        });
    }
    /**
     * Create or reuse the ticket review request
     * Agents pass the pushed headBranch (and optional baseBranch); humans may omit them to use the ticket branch.
     * @param ticketId
     * @param requestBody
     * @returns any Review request created or reused (or branch + SHA for branch-only providers)
     * @throws ApiError
     */
    public static postGitReview(
        ticketId: NumericId,
        requestBody?: {
            provider?: string;
            description?: string;
            /**
             * Branch the agent pushed
             */
            headBranch?: string;
            /**
             * Branch the review targets
             */
            baseBranch?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/review',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Publish or update a marker-keyed review report
     * Provider-neutral report publishing used by reviewer runtimes. The provider updates an existing marker comment/review in place so reruns replace stale reports; the report never approves or merges.
     *
     * @param ticketId
     * @returns any Report published or updated
     * @throws ApiError
     */
    public static postGitReviewReport(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/review/report',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Read the review mergeability state
     * Normalizes the provider's mergeable state for the ticket's PR: `clean`, `conflict`, `behind`, `blocked`, `unstable`, `draft`, `unknown` or `unsupported`. `state` is authoritative; `mergeable` is the provider boolean (on GitLab it is only the conflict signal). GitHub may return `unknown` while it computes mergeability, and transient GitLab CI is `unstable`; both are retryable with backoff.
     *
     * @param ticketId
     * @param provider
     * @returns any Normalized mergeability state
     * @throws ApiError
     */
    public static getGitReviewMergeability(
        ticketId: NumericId,
        provider?: string,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            ticketId?: number;
            reviewNumber?: number;
            provider?: string | null;
            state?: string;
            mergeable?: boolean | null;
            mergeableState?: string | null;
            baseBranch?: string | null;
            baseSha?: string | null;
            headRef?: string | null;
            headSha?: string | null;
            checkedAt?: string;
        };
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{ticketId}/review/mergeability',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'provider': provider,
            },
            errors: {
                400: `No review request is linked to the ticket`,
                404: `Project or ticket not found`,
            },
        });
    }
    /**
     * Update a review branch with its base
     * Merges the base branch into the ticket's review branch through the provider (no force) and re-reads mergeability. `expectedHeadSha` pins the reviewed commit; a moved head is a 409. A provider conflict is a structured `state=conflict`; `unknown`/`unstable` are retryable. A provider that cannot update without rewriting history (GitLab) returns `state=unsupported` and the agent updates the branch locally. After a successful update the backend re-reads mergeability up to `MERGE_UPDATE_POLL_ATTEMPTS` times, waiting `MERGE_UPDATE_POLL_SECONDS` for GitHub's async computation; a still-unchanged state is retryable.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Update result
     * @throws ApiError
     */
    public static postGitReviewUpdateBranch(
        ticketId: NumericId,
        requestBody?: {
            /**
             * Full reviewed head SHA
             */
            expectedHeadSha?: string;
            provider?: string;
        },
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            updated?: boolean;
            state?: string;
            previousState?: string | null;
            retryable?: boolean;
            headSha?: string | null;
            message?: string | null;
            error?: string | null;
            /**
             * Extra mergeability re-reads performed
             */
            polls?: number;
            /**
             * Why the last re-read stopped polling
             */
            pollError?: string | null;
            before?: Record<string, any>;
            after?: Record<string, any>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/review/update-branch',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `The review is not updatable (a local repository has no review request)`,
                409: `The review head moved; refresh and retry`,
                502: `The provider refused or failed the update (rate limit, 5xx, not allowed)`,
            },
        });
    }
    /**
     * Classify a review conflict and hand it off
     * The agent reports the files it could not merge. A lockfile-only conflict returns `action=regenerate` (no fix round); a source conflict becomes a fix request through the fg-32 path (`action=fixer`), or `action=escalate` when the round cap is reached. A reviewer hand-off requires `attemptId`: the completed review is the idempotency key and supplies the round and the pinned head, so the cap and no-progress rules apply. A human may omit it (a manual request is never capped). `headSha` is optional; when present it must equal both the provider head and the attempt head, otherwise the call is a 409. Dispatch mode (`FIX_LOOP_MODE`) is asserted for the caller's source (`reviewer` for a node, `human` for a person), so `off`/`manual` still refuse an automatic hand-off.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Conflict decision
     * @throws ApiError
     */
    public static postGitReviewConflicts(
        ticketId: NumericId,
        requestBody: {
            files: Array<string>;
            /**
             * Optional merged head SHA
             */
            headSha?: string;
            /**
             * Completed review attempt. Required for a node (reviewer) caller; optional for a human.
             *
             */
            attemptId?: string;
            provider?: string;
        },
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            state?: 'lockfile' | 'source' | 'unknown';
            action?: 'regenerate' | 'fixer' | 'escalate';
            headSha?: string | null;
            baseSha?: string | null;
            mergeState?: string | null;
            lockfiles?: Array<string>;
            sources?: Array<string>;
            created?: boolean;
            request?: Record<string, any>;
            reason?: string | null;
            round?: number | null;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/review/conflicts',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error or a provider without a review request`,
                409: `The review head moved, the attempt does not match the reported head, or the head is not available yet
                `,
            },
        });
    }
    /**
     * Read the checks attached to the review head
     * Returns the provider's check runs and legacy commit statuses normalized to `success`/`pending`/`failure`, plus the aggregate `state` (`success`, `pending`, `failure`, `none` or `unsupported`). A provider without a checks API is `unsupported`; the merge gate then fails closed when `MERGE_REQUIRE_CHECKS` is on. The response also includes `reviewGate` with the exact-SHA review-attestation state (`mode`, `state`, `approved`, `reason`, reviewer/writer evidence).
     *
     * @param ticketId
     * @param provider
     * @returns any Normalized check state
     * @throws ApiError
     */
    public static getGitReviewChecks(
        ticketId: NumericId,
        provider?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{ticketId}/review/checks',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'provider': provider,
            },
            errors: {
                400: `No review request is linked to the ticket`,
                404: `Project or ticket not found`,
            },
        });
    }
    /**
     * Merge an approved review
     * Enqueues the ticket's review request and makes one processing pass. The ticket must be in `human_approval`, the review must be open (or already merged, which reconciles it), and its head must equal the approved `reviewed_sha`. The project merge policy (`merge_require_checks`/`merge_checks_required`) must be green; a provider without a checks API fails closed. `expectedHeadSha` pins the head and is re-checked before the provider call. `method` overrides the project `merge_method` (`squash` by default). One merge runs per project at a time; if another entry is active the request returns `202` with the queued entry. When a newer approved head replaces a still-queued entry, the replaced row is returned in `superseded`; an unapproved head never cancels a valid queued merge. The merge is audited and the ticket moves to `done`. A `merger` runtime can call this route only for an allowlisted `auto_merge_low_risk` project; the backend re-checks policy, kill switch, actor separation, final-diff, daily cap and queue before any provider merge.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Merge result (or the reconciled terminal queue entry)
     * @throws ApiError
     */
    public static postGitReviewMerge(
        ticketId: NumericId,
        requestBody?: {
            method?: 'squash' | 'merge' | 'rebase';
            /**
             * Full approved head SHA
             */
            expectedHeadSha?: string;
            provider?: string;
            /**
             * Queue priority; higher is processed first
             */
            priority?: number;
        },
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            merged?: boolean;
            alreadyMerged?: boolean;
            method?: string;
            reviewNumber?: number;
            headSha?: string | null;
            mergeCommitSha?: string | null;
            checks?: Record<string, any>;
            auditRecorded?: boolean;
            ticketPhase?: string;
            warning?: string | null;
            /**
             * The merge queue row
             */
            queueEntry?: Record<string, any>;
            /**
             * Post-merge verification row when started
             */
            verification?: Record<string, any> | null;
            /**
             * The cancelled queue row when a newer approved head replaced it
             */
            superseded?: Record<string, any> | null;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/review/merge',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `The ticket has no review request or the body is invalid`,
                403: `Only the project owner or a super admin can merge`,
                409: `Wrong phase, moved head, required checks not green, or the review is not open/mergeable
                `,
                502: `The provider failed the merge (rate limit or 5xx)`,
            },
        });
    }
    /**
     * Read the latest post-merge verification
     * fg-36d1: returns the verification row for the ticket's latest merged queue entry, its normalized check evidence, and the incident when the verification failed or timed out. Reads allow the project owner, a super admin or a granted ticket node.
     *
     * @param ticketId
     * @returns any Latest verification (and incident, if any)
     * @throws ApiError
     */
    public static getGitReviewVerification(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{ticketId}/review/verification',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                404: `No verification for this ticket`,
            },
        });
    }
    /**
     * Run or retry post-merge verification
     * fg-36d1: evaluates the latest merged queue entry for the ticket now (one provider snapshot). It is idempotent: a terminal verification is returned as-is and never opens a second incident. Human owner/super-admin only.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Verification result
     * @throws ApiError
     */
    public static postGitReviewVerify(
        ticketId: NumericId,
        requestBody?: {
            provider?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/review/verify',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                403: `Only the project owner or a super admin can verify a merge`,
                404: `Project or ticket not found`,
            },
        });
    }
    /**
     * Open a revert PR/MR for a merged review
     * fg-36d2: rolls back a merged change without rewriting history. GitHub opens a revert pull request; GitLab creates a `vibecode/revert-*` branch, reverts the merge commit and opens a merge request. The merge commit is pinned from the incident, the incident is claimed once, the ticket moves back to `in_progress`, the rollback is audited and the project audience is notified. A fresh concurrent request returns `inProgress`; a stale claim is retried after 15 minutes. Human owner/super-admin only.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Rollback request (or the already-requested incident)
     * @throws ApiError
     */
    public static postGitReviewRollback(
        ticketId: NumericId,
        requestBody?: {
            incidentId?: string;
            /**
             * Pinned merge commit
             */
            expectedMergeCommitSha?: string;
            reason?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/git/{ticketId}/review/rollback',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `The incident has no merge commit`,
                403: `Only the project owner or a super admin can roll back a merge`,
                404: `No merge incident to roll back`,
                409: `Closed incident, moved merge commit or an unsupported provider`,
            },
        });
    }
    /**
     * Read the ticket review diff
     * @returns any Review files
     * @throws ApiError
     */
    public static getGitReviewDiff(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/git/{ticketId}/review/diff',
        });
    }
}
