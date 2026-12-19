/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class AutonomyService {
    /**
     * Read the platform-global autonomy kill switch
     * @returns any Global control
     * @throws ApiError
     */
    public static getAutonomyGlobalControl(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/autonomy/global-control',
        });
    }
    /**
     * Update the platform-global kill switch or rollout stage (super_admin only)
     * @param requestBody
     * @returns any Updated global control
     * @throws ApiError
     */
    public static putAutonomyGlobalControl(
        requestBody: {
            killSwitch?: boolean;
            rolloutStage?: 'off' | 'auto_approve' | 'low_risk';
            reason?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/autonomy/global-control',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                409: `Canary evidence is missing or expired`,
            },
        });
    }
    /**
     * List projects on the auto-merge canary allowlist (super_admin only)
     * @returns any Canary projects
     * @throws ApiError
     */
    public static getAutonomyCanaryProjects(): CancelablePromise<{
        success?: boolean;
        data?: Array<{
            projectId?: number;
            projectName?: string | null;
            enabledBy?: number | null;
            createdAt?: string;
        }>;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/autonomy/canary-projects',
        });
    }
    /**
     * Add or remove a project from the canary allowlist (super_admin only)
     * Adding a project requires current shadow-smoke, calibration and security-review evidence. Removing it is immediate.
     *
     * @param projectId
     * @param requestBody
     * @returns any Updated canary membership
     * @throws ApiError
     */
    public static putAutonomyCanaryProjects(
        projectId: NumericId,
        requestBody: {
            enabled: boolean;
            reason?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/autonomy/canary-projects/{projectId}',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                409: `Canary evidence is missing or expired`,
            },
        });
    }
    /**
     * List platform-wide canary evidence (super_admin only)
     * @returns any Evidence rows and the completeness gate
     * @throws ApiError
     */
    public static getAutonomyCanaryEvidence(): CancelablePromise<{
        success?: boolean;
        data?: {
            evidence?: Array<Record<string, any>>;
            gate?: Record<string, any>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/autonomy/canary-evidence',
        });
    }
    /**
     * Record platform-wide canary evidence (super_admin only)
     * @param requestBody
     * @returns any Evidence recorded
     * @throws ApiError
     */
    public static postAutonomyCanaryEvidence(
        requestBody: {
            projectId?: number | null;
            kind: 'shadow_smoke' | 'calibration' | 'security_review';
            evidence: Record<string, any>;
            expiresAt: string;
            reason?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/autonomy/canary-evidence',
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Read the current spec review, assessment and decisions
     * @param ticketId
     * @returns any Autonomy state
     * @throws ApiError
     */
    public static getTicketsAutonomy(
        ticketId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            specRevision?: string | null;
            review?: {
                id?: string;
                spec_revision?: string;
                round?: number;
                verdict?: 'approve' | 'request_changes';
                findings?: Array<Record<string, any>>;
                reviewer_agent?: string | null;
                reviewer_model?: string | null;
                created_at?: string;
            } | null;
            assessment?: {
                id?: string;
                spec_revision?: string;
                effort?: number;
                risk?: number;
                /**
                 * Normalized to a number by the API
                 */
                confidence?: number;
                band?: 'low' | 'medium' | 'high';
                signals?: Record<string, any>;
                missing_info?: Array<string>;
                rationale?: string;
                estimator_agent?: string | null;
                estimator_model?: string | null;
                created_at?: string;
            } | null;
            /**
             * Effective project autonomy policy
             */
            policy?: Record<string, any>;
            /**
             * Effective kill switch. `active` is the OR of the environment, platform-global and project switches.
             *
             */
            killSwitch?: {
                active?: boolean;
                env?: boolean;
                global?: boolean;
                project?: boolean;
            };
            decisions?: Array<Record<string, any>>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/autonomy',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                404: `Ticket not found`,
            },
        });
    }
    /**
     * Record a structured spec review for the current revision
     * @returns any Review recorded
     * @throws ApiError
     */
    public static postTicketsAutonomySpecReviews(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/spec-reviews',
        });
    }
    /**
     * Record an effort/risk/confidence assessment for the current spec
     * @returns any Assessment recorded
     * @throws ApiError
     */
    public static postTicketsAutonomyAssessments(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/assessments',
        });
    }
    /**
     * Evaluate the deterministic gates and record a shadow decision
     * @returns any Decision
     * @throws ApiError
     */
    public static postTicketsAutonomyDecide(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/decide',
        });
    }
    /**
     * Re-score the actual diff before merge (D11)
     * Re-reads the provider diff, compares its file and line size with the assessment estimate signals, and records a final shadow decision. A larger diff or an unscored estimate downgrades to human; sensitive categories are still enforced by the unconditional baseline.
     *
     * @param ticketId
     * @returns any Final-diff decision
     * @throws ApiError
     */
    public static postTicketsAutonomyFinalDiff(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/final-diff',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                404: `Ticket not found`,
            },
        });
    }
    /**
     * Veto autonomy for a ticket (human)
     * @returns any Veto recorded
     * @throws ApiError
     */
    public static postTicketsAutonomyVeto(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/veto',
        });
    }
    /**
     * Read the effective risk template and bounded limits
     * Returns the effective policy template (conservative/standard/high_throughput), the project opt-in state, explainable limits and the sample rate. Templates never relax the fixed security baseline or fg-139 canary keys.
     *
     * @param projectId
     * @returns any Effective template and explanation defaults
     * @throws ApiError
     */
    public static getProjectsAutonomyTemplate(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            projectId?: number;
            policyTemplate?: 'conservative' | 'standard' | 'high_throughput';
            templateEnabled?: boolean;
            sampleRate?: number;
            template?: Record<string, any>;
            tiers?: Array<string>;
            actions?: Array<string>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy/template',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * Bounded outcome, sampling and escaped-defect metrics
     * @param projectId
     * @param from
     * @param to
     * @param tier
     * @param template
     * @param model
     * @returns any Project autonomy metrics
     * @throws ApiError
     */
    public static getProjectsAutonomyMetrics(
        projectId: NumericId,
        from?: string,
        to?: string,
        tier?: 'low' | 'medium' | 'high' | 'critical',
        template?: 'conservative' | 'standard' | 'high_throughput',
        model?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy/metrics',
            path: {
                'projectId': projectId,
            },
            query: {
                'from': from,
                'to': to,
                'tier': tier,
                'template': template,
                'model': model,
            },
            errors: {
                400: `Invalid date range or metric filter`,
            },
        });
    }
    /**
     * Read effective cohort stage, pause markers and triggers for a project
     * @param projectId
     * @returns any Effective rollout state
     * @throws ApiError
     */
    public static getProjectsAutonomyRollout(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            projectId?: number;
            rolloutStage?: 'off' | 'auto_approve' | 'low_risk';
            allowlisted?: boolean;
            paused?: boolean;
            cohort?: Record<string, any> | null;
            pauseReasons?: Array<Record<string, any>>;
            triggers?: Array<Record<string, any>>;
            keysAllowed?: Record<string, any>;
            allowed?: Record<string, any>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy/rollout',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * List deterministic human audit samples for a project
     * @param projectId
     * @param status
     * @param limit
     * @returns any Sample review rows (token-free evidence packets)
     * @throws ApiError
     */
    public static getProjectsAutonomySamples(
        projectId: NumericId,
        status?: 'pending' | 'confirmed' | 'vetoed' | 'expired',
        limit?: number,
    ): CancelablePromise<{
        success?: boolean;
        data?: Array<Record<string, any>>;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy/samples',
            path: {
                'projectId': projectId,
            },
            query: {
                'status': status,
                'limit': limit,
            },
        });
    }
    /**
     * Read one audit sample with its curated evidence packet
     * @param projectId
     * @param sampleId
     * @returns any Sample review row
     * @throws ApiError
     */
    public static getProjectsAutonomySamples1(
        projectId: NumericId,
        sampleId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy/samples/{sampleId}',
            path: {
                'projectId': projectId,
                'sampleId': sampleId,
            },
            errors: {
                404: `Sample not found in the project`,
            },
        });
    }
    /**
     * Confirm or veto a pending audit sample with a required rationale
     * @param projectId
     * @param sampleId
     * @param requestBody
     * @returns any Sample transitioned (or idempotent replay)
     * @throws ApiError
     */
    public static postProjectsAutonomySamplesRespond(
        projectId: NumericId,
        sampleId: string,
        requestBody: {
            action: 'confirm' | 'veto';
            rationale: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/autonomy/samples/{sampleId}/respond',
            path: {
                'projectId': projectId,
                'sampleId': sampleId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Missing/oversized rationale or invalid action`,
                403: `Project owner or super_admin required`,
                409: `Sample already resolved, expired or conflicted`,
            },
        });
    }
    /**
     * Confirm a pending audit sample (owner or super_admin)
     * @param projectId
     * @param sampleId
     * @param requestBody
     * @returns any Sample confirmed (or idempotent replay)
     * @throws ApiError
     */
    public static postProjectsAutonomySamplesConfirm(
        projectId: NumericId,
        sampleId: string,
        requestBody: {
            rationale: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/autonomy/samples/{sampleId}/confirm',
            path: {
                'projectId': projectId,
                'sampleId': sampleId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Missing or oversized rationale`,
                403: `Project owner or super_admin required`,
                409: `Sample already resolved`,
            },
        });
    }
    /**
     * Veto a pending audit sample and open an incident/rollback handoff
     * @param projectId
     * @param sampleId
     * @param requestBody
     * @returns any Sample vetoed with incident handoff (or idempotent replay)
     * @throws ApiError
     */
    public static postProjectsAutonomySamplesVeto(
        projectId: NumericId,
        sampleId: string,
        requestBody: {
            rationale: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/autonomy/samples/{sampleId}/veto',
            path: {
                'projectId': projectId,
                'sampleId': sampleId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Missing or oversized rationale`,
                403: `Project owner or super_admin required`,
                409: `Sample already resolved`,
            },
        });
    }
    /**
     * List rollout cohorts (super_admin only)
     * @returns any Ordered cohorts with explicit project membership
     * @throws ApiError
     */
    public static getAutonomyRolloutCohorts(): CancelablePromise<{
        success?: boolean;
        data?: Array<Record<string, any>>;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/autonomy/rollout/cohorts',
        });
    }
    /**
     * Create a rollout cohort (super_admin only, audited)
     * @param requestBody
     * @returns any Cohort created
     * @throws ApiError
     */
    public static postAutonomyRolloutCohorts(
        requestBody: {
            name: string;
            stage: 'off' | 'auto_approve' | 'low_risk';
            percentage?: number;
            rolloutEpoch?: number;
            position?: number;
            active?: boolean;
            projectIds?: Array<number>;
            reason?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/autonomy/rollout/cohorts',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid cohort payload`,
                403: `super_admin required`,
            },
        });
    }
    /**
     * Update a rollout cohort (super_admin only, audited)
     * @param cohortId
     * @param requestBody
     * @returns any Cohort updated
     * @throws ApiError
     */
    public static putAutonomyRolloutCohorts(
        cohortId: string,
        requestBody: {
            name: string;
            stage: 'off' | 'auto_approve' | 'low_risk';
            percentage?: number;
            rolloutEpoch?: number;
            position?: number;
            active?: boolean;
            projectIds?: Array<number>;
            reason?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/autonomy/rollout/cohorts/{cohortId}',
            path: {
                'cohortId': cohortId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid cohort payload`,
                403: `super_admin required`,
            },
        });
    }
    /**
     * Remove a rollout cohort immediately (super_admin only, audited)
     * @param cohortId
     * @returns any Cohort removed
     * @throws ApiError
     */
    public static deleteAutonomyRolloutCohorts(
        cohortId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/autonomy/rollout/cohorts/{cohortId}',
            path: {
                'cohortId': cohortId,
            },
            errors: {
                403: `super_admin required`,
            },
        });
    }
    /**
     * List active rollout pause markers (super_admin only)
     * @param activeOnly
     * @param projectId
     * @returns any Pause markers
     * @throws ApiError
     */
    public static getAutonomyRolloutPauses(
        activeOnly: boolean = true,
        projectId?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/autonomy/rollout/pauses',
            query: {
                'activeOnly': activeOnly,
                'projectId': projectId,
            },
            errors: {
                403: `super_admin required`,
            },
        });
    }
    /**
     * Create a manual rollout pause marker (super_admin only, audited)
     * @param requestBody
     * @returns any Pause marker created
     * @throws ApiError
     */
    public static postAutonomyRolloutPauses(
        requestBody: {
            scope: 'global' | 'cohort' | 'project';
            projectId?: number | null;
            cohortId?: string | null;
            triggerCode?: string | null;
            reason: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/autonomy/rollout/pauses',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid pause payload`,
                403: `super_admin required`,
            },
        });
    }
    /**
     * Resume a rollout pause after fresh evidence is verified (super_admin only)
     * @param pauseId
     * @param requestBody
     * @returns any Pause resumed
     * @throws ApiError
     */
    public static postAutonomyRolloutPausesResume(
        pauseId: string,
        requestBody?: {
            reason?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/autonomy/rollout/pauses/{pauseId}/resume',
            path: {
                'pauseId': pauseId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                403: `super_admin required`,
                409: `Canary evidence is missing or expired`,
            },
        });
    }
    /**
     * Evaluate rollout triggers for one project or a bounded batch (super_admin only)
     * @param requestBody
     * @returns any Effective rollout state or bounded evaluation summary
     * @throws ApiError
     */
    public static postAutonomyRolloutEvaluate(
        requestBody?: {
            projectId?: number;
            limit?: number;
            recordPause?: boolean;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/autonomy/rollout/evaluate',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                403: `super_admin required`,
            },
        });
    }
}
