/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { WorkApproval } from '../models/WorkApproval';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class WorkService {
    /**
     * Read work orchestration status for a ticket
     * @param ticketId
     * @returns any Work plan/tasks status
     * @throws ApiError
     */
    public static getTicketsWorkStatus(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/work/status',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * List versioned work plans for a ticket
     * @param ticketId
     * @returns any Work plans
     * @throws ApiError
     */
    public static getTicketsWorkPlans(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/work/plans',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Create a new pending work plan version (human project member)
     * @param ticketId
     * @param requestBody
     * @returns any Work plan created
     * @throws ApiError
     */
    public static postTicketsWorkPlans(
        ticketId: NumericId,
        requestBody: Record<string, any>,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/plans',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Approve a pending work plan (human project member)
     * @param ticketId
     * @param planId
     * @returns any Work plan approved
     * @throws ApiError
     */
    public static postTicketsWorkPlansApprove(
        ticketId: NumericId,
        planId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/plans/{planId}/approve',
            path: {
                'ticketId': ticketId,
                'planId': planId,
            },
        });
    }
    /**
     * Reject a pending or approved work plan (human project member)
     * @param ticketId
     * @returns any Reject a pending or approved work plan (human project member)
     * @throws ApiError
     */
    public static postTicketsWorkPlansReject(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/plans/{planId}/reject',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Cancel a non-terminal work plan (human project member)
     * @param ticketId
     * @returns any Cancel a non-terminal work plan (human project member)
     * @throws ApiError
     */
    public static postTicketsWorkPlansCancel(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/plans/{planId}/cancel',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Create a new work plan version without mutating approved history
     * @param ticketId
     * @returns any Create a new work plan version without mutating approved history
     * @throws ApiError
     */
    public static postTicketsWorkPlansRevise(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/plans/{planId}/revise',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * List work tasks for a ticket
     * @param ticketId
     * @returns any Work tasks
     * @throws ApiError
     */
    public static getTicketsWorkTasks(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/work/tasks',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Record a validated append-only task handoff artifact
     * @param ticketId
     * @param taskId
     * @param requestBody
     * @returns any Handoff recorded
     * @throws ApiError
     */
    public static postTicketsWorkTasksHandoff(
        ticketId: NumericId,
        taskId: string,
        requestBody: Record<string, any>,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/tasks/{taskId}/handoff',
            path: {
                'ticketId': ticketId,
                'taskId': taskId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Start a durable task run on the claimed task's fresh lease
     * @param ticketId
     * @param taskId
     * @param requestBody
     * @returns any Task harness run created
     * @throws ApiError
     */
    public static postTicketsWorkTasksRun(
        ticketId: NumericId,
        taskId: string,
        requestBody?: Record<string, any>,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/tasks/{taskId}/run',
            path: {
                'ticketId': ticketId,
                'taskId': taskId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Renew a task-bound run lease and heartbeat (task runtime)
     * @param ticketId
     * @returns any Renew a task-bound run lease and heartbeat (task runtime)
     * @throws ApiError
     */
    public static postTicketsWorkTasksHeartbeat(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/tasks/{taskId}/heartbeat',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Claim a ready task through fg-155 admission (human project member)
     * @param ticketId
     * @returns any Claim a ready task through fg-155 admission (human project member)
     * @throws ApiError
     */
    public static postTicketsWorkTasksClaim(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/tasks/{taskId}/claim',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Run deterministic backend task integration and combined verification
     * @param ticketId
     * @returns any Run deterministic backend task integration and combined verification
     * @throws ApiError
     */
    public static postTicketsWorkPlansIntegrate(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/plans/{planId}/integrate',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * List bounded work plan/task/integration approval records for a ticket
     * @param ticketId
     * @param limit
     * @param taskId
     * @returns any Bounded work plan/task/integration approval rows
     * @throws ApiError
     */
    public static getTicketsWorkApprovals(
        ticketId: NumericId,
        limit?: number,
        taskId?: string,
    ): CancelablePromise<{
        success?: boolean;
        data?: Array<WorkApproval>;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/work/approvals',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'limit': limit,
                'taskId': taskId,
            },
        });
    }
    /**
     * Record a human task head-SHA approval or rejection
     * @param ticketId
     * @returns any Record a human task head-SHA approval or rejection
     * @throws ApiError
     */
    public static postTicketsWorkTasksApprovals(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/tasks/{taskId}/approvals',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Record a human integration head-SHA approval or rejection
     * @param ticketId
     * @returns any Record a human integration head-SHA approval or rejection
     * @throws ApiError
     */
    public static postTicketsWorkIntegrationApprovals(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/integration/approvals',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * Retry a failed/blocked work task (human project member)
     * @param ticketId
     * @returns any Retry a failed/blocked work task (human project member)
     * @throws ApiError
     */
    public static postTicketsWorkTasksRetry(
        ticketId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/work/tasks/{taskId}/retry',
            path: {
                'ticketId': ticketId,
            },
        });
    }
    /**
     * List work plans for a project
     * @param projectId
     * @returns any List work plans for a project
     * @throws ApiError
     */
    public static getProjectsWorkPlans(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/work/plans',
            path: {
                'projectId': projectId,
            },
        });
    }
    /**
     * Read work orchestration status for a project
     * @param projectId
     * @returns any Read work orchestration status for a project
     * @throws ApiError
     */
    public static getProjectsWorkStatus(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/work/status',
            path: {
                'projectId': projectId,
            },
        });
    }
}
