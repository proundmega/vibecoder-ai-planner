/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { Ticket } from '../models/Ticket';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class TicketsService {
    /**
     * Create a new ticket
     * @param requestBody
     * @returns any Ticket created as a draft (readiness is enforced at execution, not creation)
     * @throws ApiError
     */
    public static postTickets(
        requestBody: {
            projectId: NumericId;
            title: string;
            description?: string;
            priority?: 'low' | 'medium' | 'high' | 'critical' | 'urgent';
            template?: 'architecture' | 'technical' | 'simple' | 'specification';
            acceptanceCriteria?: Array<string>;
            smallFix?: {
                reason?: string;
            };
            isBugFix?: boolean | null;
            is_bug_fix?: boolean | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets',
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Get tickets for a project
     * @param projectId
     * @param status
     * @param phase Applies only beside `status`; a lone phase is rejected.
     * @returns any List of tickets
     * @throws ApiError
     */
    public static getTicketsProject(
        projectId: NumericId,
        status?: 'backlog' | 'in_progress' | 'review' | 'done',
        phase?: 'draft' | 'planning' | 'plan_approved' | 'assigned' | 'in_progress' | 'blocked' | 'review' | 'human_approval' | 'done' | 'deployed',
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/project/{projectId}',
            path: {
                'projectId': projectId,
            },
            query: {
                'status': status,
                'phase': phase,
            },
        });
    }
    /**
     * Get dependency-ready backlog tickets for agent execution
     * @param projectId
     * @returns any Backlog tickets whose dependencies are complete
     * @throws ApiError
     */
    public static getTicketsProjectBacklog(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/project/{projectId}/backlog',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * Get single ticket
     * @param ticketId
     * @returns any Ticket details
     * @throws ApiError
     */
    public static getTickets(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                404: `Ticket not found`,
            },
        });
    }
    /**
     * Update ticket
     * @param ticketId
     * @param requestBody
     * @returns any Ticket updated
     * @throws ApiError
     */
    public static putTickets(
        ticketId: NumericId,
        requestBody?: {
            title?: string;
            description?: string;
            status?: string;
            priority?: string;
            assigneeId?: string | null;
            milestoneId?: string | null;
            estimate?: number | null;
            dependsOn?: Array<(number | string)>;
            isBugFix?: boolean | null;
            is_bug_fix?: boolean | null;
        },
    ): CancelablePromise<{
        success?: boolean;
        data?: Ticket;
    }> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/tickets/{ticketId}',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                409: `Ticket has incomplete dependencies or is not ready for execution (READINESS_FAILED)`,
            },
        });
    }
    /**
     * Delete ticket
     * @param ticketId
     * @returns any Ticket deleted
     * @throws ApiError
     */
    public static deleteTickets(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/tickets/{ticketId}',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                409: `Ticket is in progress or done (done tickets must be archived)`,
            },
        });
    }
    /**
     * Archive a completed ticket
     * Only `done` tickets can be archived. Archived tickets are hidden from the active project board and agent backlog and can be restored later.
     *
     * @param ticketId
     * @returns any Ticket archived
     * @throws ApiError
     */
    public static postTicketsArchive(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/archive',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                409: `Ticket is not done or is already archived`,
            },
        });
    }
    /**
     * Restore an archived ticket
     * Returns an archived ticket to the active project board.
     * @param ticketId
     * @returns any Ticket restored
     * @throws ApiError
     */
    public static postTicketsRestore(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/restore',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                409: `Ticket is not archived`,
            },
        });
    }
    /**
     * Change ticket status (agent workflow)
     * @param ticketId
     * @param requestBody
     * @returns any Status updated
     * @throws ApiError
     */
    public static postTicketsStatus(
        ticketId: NumericId,
        requestBody?: {
            status?: 'backlog' | 'in_progress' | 'review' | 'done';
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/status',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                409: `Ticket has incomplete dependencies`,
            },
        });
    }
    /**
     * Evaluate the ticket Definition of Ready
     * @param ticketId
     * @returns any Readiness result with issues
     * @throws ApiError
     */
    public static getTicketsReadiness(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/readiness',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Latest requirement traceability snapshot and gap report
     * @param ticketId
     * @returns any Requirement rows and counts for the latest evidence SHA
     * @throws ApiError
     */
    public static getTicketsTraceability(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/traceability',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Traceability computation/waiver events, optionally filtered by run_id
     * @param ticketId
     * @param runId
     * @returns any Event rows newest first
     * @throws ApiError
     */
    public static getTicketsTraceabilityEvents(
        ticketId: NumericId,
        runId?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/traceability/events',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'runId': runId,
            },
        });
    }
    /**
     * Waive named requirement gaps at the latest evidence SHA
     * @param ticketId
     * @param requestBody
     * @returns any Updated report with waived rows
     * @throws ApiError
     */
    public static postTicketsTraceabilityWaive(
        ticketId: NumericId,
        requestBody: {
            requirementIds: Array<string>;
            reason: string;
            expiresAt?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/traceability/waive',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Revoke a requirement traceability waiver
     * @param ticketId
     * @param requirementId
     * @returns any Updated report
     * @throws ApiError
     */
    public static deleteTicketsTraceabilityWaive(
        ticketId: NumericId,
        requirementId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/tickets/{ticketId}/traceability/waive/{requirementId}',
            path: {
                'ticketId': ticketId,
                'requirementId': requirementId,
            },
        });
    }
    /**
     * Recompute the requirement snapshot for the supplied PR head
     * @param ticketId
     * @param requestBody
     * @returns any Recomputed report
     * @throws ApiError
     */
    public static postTicketsTraceabilityRecompute(
        ticketId: NumericId,
        requestBody: {
            /**
             * PR head SHA the evidence was produced at
             */
            sha: string;
            /**
             * Harness run that produced the evidence
             */
            runId?: string;
            /**
             * Optional traceability.json manifest (requirement -> code/test mappings)
             */
            manifest?: Record<string, any>;
            annotations?: Array<string>;
            reports?: Array<Record<string, any>>;
            verification?: Array<Record<string, any>>;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/traceability/recompute',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                403: `Human recompute is disabled (TRACEABILITY_ALLOW_HUMAN_RECOMPUTE)`,
            },
        });
    }
    /**
     * Approve the plan (content-bound readiness approval)
     * @param ticketId
     * @returns any Plan approved
     * @throws ApiError
     */
    public static postTicketsReadinessApprovePlan(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/readiness/approve-plan',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                409: `Readiness checks still fail`,
            },
        });
    }
    /**
     * Record a small-fix template exemption
     * @param ticketId
     * @param requestBody
     * @returns any Exemption recorded
     * @throws ApiError
     */
    public static postTicketsReadinessSmallFix(
        ticketId: NumericId,
        requestBody: {
            reason: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/readiness/small-fix',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Reopen planning and clear approval/ready state
     * @param ticketId
     * @returns any Planning reopened
     * @throws ApiError
     */
    public static postTicketsReadinessReplan(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/readiness/replan',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Grant a scoped, expiring readiness waiver
     * @param ticketId
     * @param requestBody
     * @returns any Override granted
     * @throws ApiError
     */
    public static postTicketsReadinessOverride(
        ticketId: NumericId,
        requestBody: {
            codes: Array<string>;
            reason: string;
            expiresAt: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/readiness/override',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Revoke a readiness waiver
     * @param ticketId
     * @returns any Override revoked
     * @throws ApiError
     */
    public static deleteTicketsReadinessOverride(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/tickets/{ticketId}/readiness/override',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * List acceptance criteria
     * @param ticketId
     * @returns any Acceptance criteria
     * @throws ApiError
     */
    public static getTicketsAcceptanceCriteria(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/acceptance-criteria',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Add acceptance criteria (array or { criteria })
     * @param ticketId
     * @returns any Criteria created
     * @throws ApiError
     */
    public static postTicketsAcceptanceCriteria(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/acceptance-criteria',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Agent picks up a ticket
     * @param ticketId
     * @returns any Ticket picked up
     * @throws ApiError
     */
    public static postTicketsPickup(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/pickup',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                409: `Ticket has incomplete dependencies`,
            },
        });
    }
    /**
     * Agent releases a ticket
     * @param ticketId
     * @returns any Ticket released
     * @throws ApiError
     */
    public static postTicketsRelease(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/release',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Get ticket comments
     * @param ticketId
     * @returns any List of comments
     * @throws ApiError
     */
    public static getTicketsComments(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/comments',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Add comment to ticket
     * @param ticketId
     * @param requestBody
     * @returns any Comment added
     * @throws ApiError
     */
    public static postTicketsComments(
        ticketId: NumericId,
        requestBody?: {
            content?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/comments',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Get ticket messages
     * @param ticketId
     * @param limit
     * @returns any List of messages
     * @throws ApiError
     */
    public static getTicketsMessages(
        ticketId: NumericId,
        limit?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/messages',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'limit': limit,
            },
        });
    }
    /**
     * Post message to ticket
     * @param ticketId
     * @param requestBody
     * @returns any Message posted
     * @throws ApiError
     */
    public static postTicketsMessages(
        ticketId: NumericId,
        requestBody?: {
            messageType?: string;
            content?: string;
            metadata?: Record<string, any>;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/messages',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Get phase transition history
     * @param ticketId
     * @returns any Phase history
     * @throws ApiError
     */
    public static getTicketsPhases(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/phases',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Get current phase
     * @param ticketId
     * @returns any Current phase
     * @throws ApiError
     */
    public static getTicketsPhasesCurrent(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/phases/current',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Get allowed next phases
     * @param ticketId
     * @returns any Allowed next phases
     * @throws ApiError
     */
    public static getTicketsPhasesAllowed(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/phases/allowed',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Transition ticket to a new phase
     * @param ticketId
     * @param requestBody
     * @returns any Phase transitioned
     * @throws ApiError
     */
    public static postTicketsPhasesTransition(
        ticketId: NumericId,
        requestBody?: {
            toPhase: string;
            actorType?: 'human' | 'agent';
            metadata?: Record<string, any>;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/phases/transition',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                409: `Phase enters execution but dependencies are incomplete`,
            },
        });
    }
    /**
     * Reconcile a review ticket's phase
     * Sets `phase=review` when the ticket already reports `status=review` and its phase is `draft`, `planning`, `plan_approved`, `assigned` or `in_progress`. Idempotent when the phase is already `review`; rejects approval and terminal phases so a human gate is never skipped.
     *
     * @param ticketId
     * @returns any Phase reconciled (or already review)
     * @throws ApiError
     */
    public static postTicketsPhasesReconcile(
        ticketId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            ticketId?: number;
            fromPhase?: string;
            toPhase?: string;
            status?: string;
            idempotent?: boolean;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/phases/reconcile',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                400: `Invalid ticket id`,
                404: `Ticket not found`,
                409: `Ticket status is not review or the phase is not safe to reconcile`,
            },
        });
    }
    /**
     * Get PR diff for a ticket
     * @param ticketId
     * @returns any PR diff files
     * @throws ApiError
     */
    public static getTicketsReviewDiff(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/review/diff',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                400: `No PR linked or invalid URL`,
                404: `Ticket not found`,
            },
        });
    }
    /**
     * Request a fix for a completed request_changes review
     * Idempotent per `attempt_id`. Returns the request, or an escalation when the round cap or the FR10 no-progress rule stops the loop.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Existing request or an escalation
     * @throws ApiError
     */
    public static postTicketsReviewRequestChanges(
        ticketId: NumericId,
        requestBody?: {
            attempt_id?: string;
            feedback?: string;
        },
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            id?: string;
            state?: string;
            escalated?: boolean;
            reason?: string;
            round?: number;
            detail?: string;
            idempotent?: boolean;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/request-changes',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                409: `The ticket or review cannot be dispatched`,
            },
        });
    }
    /**
     * Escalate a stuck fix to a human
     * Phase-aware escalation (fg-32d1, FR9). Reviewer agents and human members may call it. It marks the ticket and its active fix request escalated; a ticket already in `human_approval` is an idempotent no-op.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Escalated, or an idempotent no-op
     * @throws ApiError
     */
    public static postTicketsFixEscalate(
        ticketId: NumericId,
        requestBody?: {
            reason?: string;
            requestId?: string;
            /**
             * Optional bounded evidence sets (for example both review passes) recorded in phase history
             */
            details?: Record<string, any>;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/fix/escalate',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                404: `Ticket or fix request not found`,
                409: `The current phase cannot be escalated`,
            },
        });
    }
    /**
     * Start or reuse a harness review attempt
     * Returns the completed attempt when the reviewed SHA was already reviewed. Otherwise it reuses the open `started` attempt for the same ticket/SHA/pass (so a retry keeps the GitHub marker) or starts one.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Existing or new attempt
     * @throws ApiError
     */
    public static postTicketsReviewAttempts(
        ticketId: NumericId,
        requestBody?: {
            reviewedSha: string;
            round?: number;
            provider?: string;
            model?: string;
            reviewPass?: 'primary' | 'second';
            parentAttemptId?: string;
            triggerReason?: string;
            promptVersion?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/attempts',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                404: `Ticket not found`,
            },
        });
    }
    /**
     * Complete a harness review attempt
     * Stores the verdict, supervisor verification, usage and structured findings. Completing an already-completed attempt is idempotent and does not rewrite its findings.
     *
     * @param ticketId
     * @param attemptId
     * @param requestBody
     * @returns any Completed attempt and findings
     * @throws ApiError
     */
    public static postTicketsReviewAttemptsComplete(
        ticketId: NumericId,
        attemptId: string,
        requestBody?: {
            verdict: 'approve' | 'request_changes' | 'comment';
            verification?: Record<string, any> | null;
            findings?: Array<{
                findingKey?: string;
                severity?: 'critical' | 'warning' | 'info';
                file?: string | null;
                line?: number | null;
                message?: string;
                suggestion?: string | null;
            }>;
            githubReviewId?: number | null;
            tokensIn?: number | null;
            tokensOut?: number | null;
            durationMs?: number | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/attempts/{attemptId}/complete',
            path: {
                'ticketId': ticketId,
                'attemptId': attemptId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                404: `Ticket or attempt not found`,
                409: `The attempt can no longer be completed`,
            },
        });
    }
    /**
     * Mark a harness review attempt failed
     * A failed attempt is retryable; only a completed attempt blocks the same ticket/SHA/pass.
     *
     * @param ticketId
     * @param attemptId
     * @param requestBody
     * @returns any Failed attempt
     * @throws ApiError
     */
    public static postTicketsReviewAttemptsFail(
        ticketId: NumericId,
        attemptId: string,
        requestBody?: {
            reason: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/attempts/{attemptId}/fail',
            path: {
                'ticketId': ticketId,
                'attemptId': attemptId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                404: `Ticket or attempt not found`,
                409: `A completed attempt cannot be failed`,
            },
        });
    }
    /**
     * Read a harness review attempt and its findings
     * @param ticketId
     * @param attemptId
     * @returns any Attempt and findings
     * @throws ApiError
     */
    public static getTicketsReviewAttempts(
        ticketId: NumericId,
        attemptId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/review/attempts/{attemptId}',
            path: {
                'ticketId': ticketId,
                'attemptId': attemptId,
            },
            errors: {
                404: `Ticket or attempt not found`,
            },
        });
    }
    /**
     * Decide whether a second review pass may run
     * Evaluates the fg-47 trigger policy against the completed primary attempt's findings and the changed files, records the decision, and returns the configured pass identity and caps. The agent never re-implements the policy. When `decision.run` is false the response is an explicit skip (`decision.status: "skipped"`, `skipped: true`, `pass: null`, `second: null`, `previousFindings: []`) so a consumer cannot mistake an unexecuted pass or stale verdict for a run; callers must gate any pass use on `decision.run`.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Second-pass decision
     * @throws ApiError
     */
    public static postTicketsReviewSecondPass(
        ticketId: NumericId,
        requestBody?: {
            parentAttemptId: string;
            files?: Array<string>;
            disagreement?: boolean;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/second-pass',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                404: `Ticket or attempt not found`,
                409: `The attempt is not a completed primary attempt`,
            },
        });
    }
    /**
     * Resolve the configured cross-provider second-pass credential
     * Resolves the backend-owned provider credential and verified reviewer model configured for the second review pass, scoped to the ticket's project and the authenticated reviewer runtime. The response is no-store and the credential is never persisted or echoed in pass events. Returns 404 SECOND_PROVIDER_UNAVAILABLE when the configured provider/model/credential is unavailable.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Decrypted provider config for the second pass (no-store)
     * @throws ApiError
     */
    public static postTicketsReviewSecondPassProviderConfig(
        ticketId: NumericId,
        requestBody?: {
            parentAttemptId: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/second-pass/provider-config',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                404: `Ticket, attempt or second-pass provider credential not found`,
                409: `The pass is not configured as an independent second pass`,
            },
        });
    }
    /**
     * Aggregate the primary and second review passes
     * Deduplicates findings by stable key, keeps the highest severity and both evidence sets, and returns the blocking/escalation decision. The per-pass finding rows remain authoritative.
     *
     * @param ticketId
     * @param primaryAttemptId
     * @param secondAttemptId
     * @returns any Aggregated findings and decision
     * @throws ApiError
     */
    public static getTicketsReviewPassesAggregate(
        ticketId: NumericId,
        primaryAttemptId: string,
        secondAttemptId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/review/passes/aggregate',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'primaryAttemptId': primaryAttemptId,
                'secondAttemptId': secondAttemptId,
            },
            errors: {
                400: `Validation error`,
                404: `Ticket or attempt not found`,
                409: `The attempts are not a completed primary/second pair`,
            },
        });
    }
    /**
     * Record a review pass lifecycle event
     * Stores started/completed/failed/skipped/escalated events emitted by the reviewer agent. The attempt rows remain the authoritative evidence; these rows are the pass timeline.
     *
     * @param ticketId
     * @returns any Event recorded
     * @throws ApiError
     */
    public static postTicketsReviewPassEvents(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/pass-events',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                400: `Validation error`,
                404: `Ticket or attempt not found`,
            },
        });
    }
    /**
     * List review pass events
     * Returns the newest pass decisions and lifecycle events for a ticket, optionally scoped to a SHA.
     * @param ticketId
     * @param sha
     * @param limit
     * @returns any Pass events
     * @throws ApiError
     */
    public static getTicketsReviewPassEvents(
        ticketId: NumericId,
        sha?: string,
        limit?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/review/pass-events',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'sha': sha,
                'limit': limit,
            },
            errors: {
                400: `Validation error`,
            },
        });
    }
    /**
     * Approve a reviewed ticket into human approval
     * Moves a `status=review`, `phase=review` ticket to `human_approval` after the harness reviewer approved it. Agents can never transition to `done`; a human still approves and merges. The fg-51 traceability gate applies like any other entry to `human_approval`. For a reviewer-agent caller on an `auto_approve` or `auto_merge_low_risk` project, the backend records the autonomy decision and only auto-transitions when the canary stage, allowlist, evidence gate and deterministic gates pass (`auto_approve`/`allow`); otherwise it returns 409 and leaves the ticket in review for human approval. Human callers and `off`/`shadow` projects keep the existing behavior.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Phase transitioned to human_approval
     * @throws ApiError
     */
    public static postTicketsReviewApprove(
        ticketId: NumericId,
        requestBody?: {
            attempt_id?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/review/approve',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `The agent caller omitted \`attempt_id\``,
                404: `Ticket not found`,
                409: `The ticket status or phase is not review, the attempt is not a completed approve, the traceability gate blocks, or a canary auto-approval gate blocked the agent transition (\`CANARY_NOT_ENABLED\`/\`AUTO_APPROVE_BLOCKED\`)`,
            },
        });
    }
    /**
     * Read the latest behavioral QA verification for a ticket
     * @param ticketId
     * @returns any Latest QA verification and evidence, or null
     * @throws ApiError
     */
    public static getTicketsQa(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/qa',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                403: `Not a member of the ticket project`,
                404: `Ticket not found`,
            },
        });
    }
    /**
     * Re-queue behavioral QA for the ticket's current PR head
     * @param ticketId
     * @returns any QA verification queued
     * @throws ApiError
     */
    public static postTicketsQaRerun(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/qa/rerun',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                403: `Ticket update permission or project membership required`,
                409: `No linked PR or QA is not enabled for the active profile`,
            },
        });
    }
    /**
     * Record a failed fix attempt
     * Requeues with backoff, or escalates at the attempt limit. FR10 no-progress failures (a moved remote, an empty publish or an identical verification failure twice) escalate immediately and set `noProgress`.
     *
     * @param ticketId
     * @param requestBody
     * @returns any Failure recorded, or an idempotent stale-attempt response
     * @throws ApiError
     */
    public static postTicketsFixFail(
        ticketId: NumericId,
        requestBody?: {
            request_id?: string;
            error?: string;
            /**
             * The attempt the caller started; a stale retry is idempotent and a future attempt is rejected
             */
            attempt?: number;
        },
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            attempts?: number;
            requeued?: boolean;
            escalated?: boolean;
            failed?: boolean;
            alreadyRecorded?: boolean;
            backoffSeconds?: number;
            reason?: string;
            noProgress?: string;
            request?: Record<string, any>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/fix/fail',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                409: `The request is not failable or the lease expired`,
            },
        });
    }
}
