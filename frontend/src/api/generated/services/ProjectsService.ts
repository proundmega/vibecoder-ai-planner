/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { Project } from '../models/Project';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class ProjectsService {
    /**
     * List projects for current user
     * @returns any List of projects
     * @throws ApiError
     */
    public static getProjects(): CancelablePromise<{
        success?: boolean;
        data?: Array<Project>;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects',
        });
    }
    /**
     * Create a new project
     * @param requestBody
     * @returns any Project created
     * @throws ApiError
     */
    public static postProjects(
        requestBody: {
            name: string;
            description?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
            },
        });
    }
    /**
     * Get project details
     * @param id
     * @returns any Project details with ticket info
     * @throws ApiError
     */
    public static getProjects1(
        id: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{id}',
            path: {
                'id': id,
            },
            errors: {
                404: `Project not found`,
            },
        });
    }
    /**
     * Update project
     * @param id
     * @param requestBody
     * @returns any Project updated
     * @throws ApiError
     */
    public static putProjects(
        id: NumericId,
        requestBody?: {
            name?: string;
            description?: string;
            /**
             * Optional project base-branch override; '' clears it
             */
            baseBranch?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/projects/{id}',
            path: {
                'id': id,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                404: `Project not found`,
            },
        });
    }
    /**
     * Delete project
     * @param id
     * @returns any Project deleted
     * @throws ApiError
     */
    public static deleteProjects(
        id: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/projects/{id}',
            path: {
                'id': id,
            },
            errors: {
                404: `Project not found`,
            },
        });
    }
    /**
     * Get all tickets for a project
     * @param id
     * @param archived When `true`, list archived tickets instead of active tickets.
     * @returns any List of tickets
     * @throws ApiError
     */
    public static getProjectsTickets(
        id: NumericId,
        archived?: boolean,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{id}/tickets',
            path: {
                'id': id,
            },
            query: {
                'archived': archived,
            },
        });
    }
    /**
     * Create ticket in project
     * @param id
     * @param requestBody
     * @returns any Ticket created
     * @throws ApiError
     */
    public static postProjectsTickets(
        id: NumericId,
        requestBody: {
            title: string;
            description?: string;
            priority?: 'low' | 'medium' | 'high' | 'critical' | 'urgent';
            isBugFix?: boolean | null;
            is_bug_fix?: boolean | null;
            bug_fix?: boolean | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{id}/tickets',
            path: {
                'id': id,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Get tickets by status
     * @param id
     * @param status
     * @returns any Filtered tickets
     * @throws ApiError
     */
    public static getProjectsTicketsStatus(
        id: NumericId,
        status: 'backlog' | 'in_progress' | 'review' | 'done',
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{id}/tickets/status/{status}',
            path: {
                'id': id,
                'status': status,
            },
        });
    }
    /**
     * Get project members
     * @param id
     * @returns any List of project members
     * @throws ApiError
     */
    public static getProjectsMembers(
        id: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{id}/members',
            path: {
                'id': id,
            },
        });
    }
    /**
     * Get users who can be assigned to tickets
     * @param id
     * @returns any List of assignable users
     * @throws ApiError
     */
    public static getProjectsUsers(
        id: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{id}/users',
            path: {
                'id': id,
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
    public static putProjectsTickets(
        ticketId: NumericId,
        requestBody?: {
            title?: string;
            description?: string;
            status?: string;
            priority?: string;
            assigneeId?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/projects/tickets/{ticketId}',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Delete ticket
     * @param ticketId
     * @returns any Ticket deleted
     * @throws ApiError
     */
    public static deleteProjectsTickets(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/projects/tickets/{ticketId}',
            path: {
                'ticketId': ticketId,
            },
            errors: {
                409: `Ticket is in progress and must be moved to backlog before deletion`,
            },
        });
    }
    /**
     * Update ticket status
     * @param id
     * @param ticketId
     * @param requestBody
     * @returns any Status updated
     * @throws ApiError
     */
    public static postProjectsTicketsStatus(
        id: NumericId,
        ticketId: NumericId,
        requestBody?: {
            status?: 'backlog' | 'in_progress' | 'review' | 'done';
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{id}/tickets/{ticketId}/status',
            path: {
                'id': id,
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Generate a bounded draft roadmap proposal from an idea
     * @param projectId
     * @param requestBody
     * @returns any Proposal record (draft or failed generation; never creates tickets)
     * @throws ApiError
     */
    public static postProjectsIntakeProposals(
        projectId: NumericId,
        requestBody: {
            idea: string;
            constraints?: {
                maxItems?: number;
                defaultTemplate?: string;
                baseBranch?: string;
                budgetCapUsd?: number;
                modelId?: number;
                credentialId?: number;
            };
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/intake/proposals',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid input`,
                403: `Project admin required`,
            },
        });
    }
    /**
     * List recent intake proposals for a project
     * @param projectId
     * @param limit
     * @returns any Recent bounded proposal records
     * @throws ApiError
     */
    public static getProjectsIntakeProposals(
        projectId: NumericId,
        limit: number = 20,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/intake/proposals',
            path: {
                'projectId': projectId,
            },
            query: {
                'limit': limit,
            },
            errors: {
                403: `Project membership required`,
            },
        });
    }
    /**
     * Fetch an intake proposal with its draft items
     * @param projectId
     * @param proposalId
     * @returns any Proposal record
     * @throws ApiError
     */
    public static getProjectsIntakeProposals1(
        projectId: NumericId,
        proposalId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/intake/proposals/{proposalId}',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
            },
            errors: {
                403: `Project membership required`,
                404: `Proposal not found`,
            },
        });
    }
    /**
     * Edit draft proposal items or constraints with revision check
     * @param projectId
     * @param proposalId
     * @param requestBody
     * @returns any Updated draft proposal
     * @throws ApiError
     */
    public static patchProjectsIntakeProposals(
        projectId: NumericId,
        proposalId: string,
        requestBody: {
            expectedRevision: number;
            items?: any[];
            constraints?: Record<string, any>;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PATCH',
            url: '/projects/{projectId}/intake/proposals/{proposalId}',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid draft`,
                403: `Project admin required`,
                404: `Proposal not found`,
                409: `Stale revision or immutable proposal`,
            },
        });
    }
    /**
     * Approve a draft proposal and atomically create its tickets
     * @param projectId
     * @param proposalId
     * @param requestBody
     * @returns any Approved proposal with created ticket links (idempotent replay)
     * @throws ApiError
     */
    public static postProjectsIntakeProposalsApprove(
        projectId: NumericId,
        proposalId: string,
        requestBody: {
            expectedRevision: number;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/intake/proposals/{proposalId}/approve',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid approval request`,
                403: `Project admin required`,
                404: `Proposal not found`,
                409: `Stale revision or proposal not draft`,
            },
        });
    }
    /**
     * Reject a draft proposal with a recorded reason
     * @param projectId
     * @param proposalId
     * @param requestBody
     * @returns any Rejected proposal record
     * @throws ApiError
     */
    public static postProjectsIntakeProposalsReject(
        projectId: NumericId,
        proposalId: string,
        requestBody: {
            expectedRevision: number;
            reason: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/intake/proposals/{proposalId}/reject',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid rejection request`,
                403: `Project admin required`,
                404: `Proposal not found`,
                409: `Stale revision or immutable proposal`,
            },
        });
    }
    /**
     * Produce a bounded critique and revised proposal from human feedback (draft only)
     * @param projectId
     * @param proposalId
     * @param requestBody
     * @returns any Refinement turn with critique, proposed items/diff and provenance (never applies or creates tickets)
     * @throws ApiError
     */
    public static postProjectsIntakeProposalsRefine(
        projectId: NumericId,
        proposalId: string,
        requestBody: {
            expectedRevision: number;
            feedback: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/intake/proposals/{proposalId}/refine',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid input`,
                403: `Project admin required`,
                404: `Proposal not found`,
                409: `Stale revision, non-draft proposal, turn limit or in-progress refinement`,
            },
        });
    }
    /**
     * List refinement turns for an intake proposal
     * @param projectId
     * @param proposalId
     * @param limit
     * @returns any Chronological refinement turn history
     * @throws ApiError
     */
    public static getProjectsIntakeProposalsRefinements(
        projectId: NumericId,
        proposalId: string,
        limit: number = 20,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/intake/proposals/{proposalId}/refinements',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
            },
            query: {
                'limit': limit,
            },
            errors: {
                403: `Project membership required`,
                404: `Proposal not found`,
            },
        });
    }
    /**
     * Explicitly apply a proposed refinement as the next draft revision
     * @param projectId
     * @param proposalId
     * @param refinementId
     * @param requestBody
     * @returns any Updated draft proposal and applied refinement (never creates tickets)
     * @throws ApiError
     */
    public static postProjectsIntakeProposalsRefinementsApply(
        projectId: NumericId,
        proposalId: string,
        refinementId: string,
        requestBody: {
            expectedRevision: number;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/intake/proposals/{proposalId}/refinements/{refinementId}/apply',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
                'refinementId': refinementId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid input`,
                403: `Project admin required`,
                404: `Proposal or refinement not found`,
                409: `Stale revision/refinement or refinement not applicable`,
            },
        });
    }
    /**
     * Discard a proposed refinement turn without changing the draft
     * @param projectId
     * @param proposalId
     * @param refinementId
     * @returns any Discarded refinement turn
     * @throws ApiError
     */
    public static postProjectsIntakeProposalsRefinementsDiscard(
        projectId: NumericId,
        proposalId: string,
        refinementId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/intake/proposals/{proposalId}/refinements/{refinementId}/discard',
            path: {
                'projectId': projectId,
                'proposalId': proposalId,
                'refinementId': refinementId,
            },
            errors: {
                403: `Project admin required`,
                404: `Proposal or refinement not found`,
                409: `Refinement is not discardable`,
            },
        });
    }
    /**
     * Read the project autonomy policy
     * @returns any Policy
     * @throws ApiError
     */
    public static getProjectsAutonomyPolicy(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy-policy',
        });
    }
    /**
     * Update the project autonomy policy (audited)
     * @returns any Updated policy
     * @throws ApiError
     */
    public static putProjectsAutonomyPolicy(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/projects/{projectId}/autonomy-policy',
        });
    }
    /**
     * Read the project's canary stage, allowlist and evidence readiness
     * @param projectId
     * @returns any Canary readiness including the effective kill switch
     * @throws ApiError
     */
    public static getProjectsAutonomyCanary(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            projectId?: number;
            rolloutStage?: 'off' | 'auto_approve' | 'low_risk';
            allowlisted?: boolean;
            killSwitch?: boolean;
            evidence?: Record<string, any>;
            missingEvidence?: Array<string>;
            keysAllowed?: {
                auto_approve?: boolean;
                auto_merge_low_risk?: boolean;
            };
            allowed?: {
                auto_approve?: boolean;
                auto_merge_low_risk?: boolean;
            };
        };
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy/canary',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * List a project's canary evidence and completeness gate
     * @param projectId
     * @returns any Evidence rows and the gate
     * @throws ApiError
     */
    public static getProjectsAutonomyCanaryEvidence(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            evidence?: Array<Record<string, any>>;
            gate?: Record<string, any>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/autonomy/canary-evidence',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * Record canary evidence for a project (human-recorded summary)
     * Evidence is a human-recorded summary of the shadow smoke, calibration or security review. Evidence is append-only and expires; a canary tier cannot be enabled without one current row of each kind. A security_review requires a super_admin approver.
     *
     * @param projectId
     * @param requestBody
     * @returns any Evidence recorded
     * @throws ApiError
     */
    public static postProjectsAutonomyCanaryEvidence(
        projectId: NumericId,
        requestBody: {
            kind: 'shadow_smoke' | 'calibration' | 'security_review';
            evidence: Record<string, any>;
            expiresAt: string;
            reason?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/autonomy/canary-evidence',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                403: `security_review requires a super_admin approver`,
            },
        });
    }
}
