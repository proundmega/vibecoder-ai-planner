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
}
