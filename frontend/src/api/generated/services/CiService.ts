/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CiBuild } from '../models/CiBuild';
import type { CiBuildList } from '../models/CiBuildList';
import type { CiBuildLogs } from '../models/CiBuildLogs';
import type { CiTriggerRequest } from '../models/CiTriggerRequest';
import type { CiWebhookAck } from '../models/CiWebhookAck';
import type { NumericId } from '../models/NumericId';
import type { ProjectCiConfig } from '../models/ProjectCiConfig';
import type { ProjectCiConfigUpdate } from '../models/ProjectCiConfigUpdate';
import type { ProjectCiTestResult } from '../models/ProjectCiTestResult';
import type { ProjectCiWebhookSecret } from '../models/ProjectCiWebhookSecret';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class CiService {
    /**
     * Read the project Jenkins CI configuration (secrets masked)
     * @param projectId
     * @returns any Masked Jenkins configuration
     * @throws ApiError
     */
    public static getProjectCiConfig(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: ProjectCiConfig;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/ci-config',
            path: {
                'projectId': projectId,
            },
            errors: {
                401: `Authentication required`,
                403: `Project membership required`,
                404: `Project not found`,
            },
        });
    }
    /**
     * Create or update the project Jenkins CI configuration
     * @param projectId
     * @param requestBody
     * @returns any Saved masked Jenkins configuration
     * @throws ApiError
     */
    public static updateProjectCiConfig(
        projectId: NumericId,
        requestBody: ProjectCiConfigUpdate,
    ): CancelablePromise<{
        success?: boolean;
        data?: ProjectCiConfig;
    }> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/projects/{projectId}/ci-config',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid configuration`,
                401: `Authentication required`,
                403: `Project owner or administrator membership required`,
                404: `Project not found`,
            },
        });
    }
    /**
     * Delete the project Jenkins CI configuration
     * @param projectId
     * @returns any Deleted CI configuration state
     * @throws ApiError
     */
    public static deleteProjectCiConfig(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: ProjectCiConfig;
    }> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/projects/{projectId}/ci-config',
            path: {
                'projectId': projectId,
            },
            errors: {
                401: `Authentication required`,
                403: `Project owner or administrator membership required`,
                404: `Project not found`,
            },
        });
    }
    /**
     * Test the configured Jenkins connection and default job
     * @param projectId
     * @param requestBody
     * @returns any Connection test result
     * @throws ApiError
     */
    public static testProjectCiConfig(
        projectId: NumericId,
        requestBody?: ProjectCiConfigUpdate,
    ): CancelablePromise<{
        success?: boolean;
        data?: ProjectCiTestResult;
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/ci-config/test',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Missing or invalid candidate configuration`,
                401: `Authentication required`,
                403: `Project owner or administrator membership required`,
                404: `Project not found`,
                502: `Jenkins connection test failed`,
            },
        });
    }
    /**
     * Generate or rotate the project Jenkins webhook secret (revealed once)
     * @param projectId
     * @returns any New one-time webhook secret
     * @throws ApiError
     */
    public static generateProjectCiWebhookSecret(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: ProjectCiWebhookSecret;
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/ci-config/webhook-secret',
            path: {
                'projectId': projectId,
            },
            errors: {
                401: `Authentication required`,
                403: `Project owner or administrator membership required`,
                404: `CI configuration not found`,
            },
        });
    }
    /**
     * Clear the project Jenkins webhook secret
     * @param projectId
     * @returns any Webhook secret cleared
     * @throws ApiError
     */
    public static clearProjectCiWebhookSecret(
        projectId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: ProjectCiWebhookSecret;
    }> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/projects/{projectId}/ci-config/webhook-secret',
            path: {
                'projectId': projectId,
            },
            errors: {
                401: `Authentication required`,
                403: `Project owner or administrator membership required`,
                404: `CI configuration not found`,
            },
        });
    }
    /**
     * Trigger an allowlisted Jenkins build for the ticket head SHA
     * @param ticketId
     * @param requestBody
     * @returns any Created or reused idempotent CI build
     * @throws ApiError
     */
    public static triggerTicketCiBuild(
        ticketId: NumericId,
        requestBody?: CiTriggerRequest,
    ): CancelablePromise<{
        success?: boolean;
        data?: CiBuild;
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/ci/builds',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid job or SHA`,
                401: `Authentication required`,
                403: `Running worker runtime and ticket grant required`,
                404: `Ticket or project not found`,
                409: `CI disabled or build conflict`,
                502: `Jenkins trigger failed`,
            },
        });
    }
    /**
     * List Jenkins builds linked to the ticket
     * @param ticketId
     * @param limit
     * @param offset
     * @returns any Paginated ticket CI builds
     * @throws ApiError
     */
    public static listTicketCiBuilds(
        ticketId: NumericId,
        limit: number = 20,
        offset?: number,
    ): CancelablePromise<{
        success?: boolean;
        data?: CiBuildList;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/ci/builds',
            path: {
                'ticketId': ticketId,
            },
            query: {
                'limit': limit,
                'offset': offset,
            },
            errors: {
                401: `Authentication required`,
                403: `Worker/reviewer runtime grant or project membership required`,
                404: `Ticket not found`,
            },
        });
    }
    /**
     * Read a linked Jenkins build status
     * @param ticketId
     * @param buildId
     * @returns any Normalized build status
     * @throws ApiError
     */
    public static getTicketCiBuild(
        ticketId: NumericId,
        buildId: string,
    ): CancelablePromise<{
        success?: boolean;
        data?: CiBuild;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/ci/builds/{buildId}',
            path: {
                'ticketId': ticketId,
                'buildId': buildId,
            },
            errors: {
                401: `Authentication required`,
                403: `Worker/reviewer runtime grant or project membership required`,
                404: `Ticket or build not found`,
            },
        });
    }
    /**
     * Read a bounded redacted chunk of Jenkins build logs
     * @param ticketId
     * @param buildId
     * @param offset
     * @param limit
     * @returns any Bounded redacted log chunk
     * @throws ApiError
     */
    public static getTicketCiBuildLogs(
        ticketId: NumericId,
        buildId: string,
        offset?: number,
        limit: number = 32768,
    ): CancelablePromise<{
        success?: boolean;
        data?: CiBuildLogs;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/ci/builds/{buildId}/logs',
            path: {
                'ticketId': ticketId,
                'buildId': buildId,
            },
            query: {
                'offset': offset,
                'limit': limit,
            },
            errors: {
                400: `Invalid offset/limit`,
                401: `Authentication required`,
                403: `Worker/reviewer runtime grant or project membership required`,
                404: `Ticket`,
                409: `Build has not started yet`,
                502: `Jenkins log fetch failed`,
            },
        });
    }
    /**
     * Receive a signed Jenkins build-status webhook
     * Verifies the HMAC signature over the raw request body using the project's one-time-configured webhook secret before validating and persisting delivery idempotency.
     *
     * @param projectId
     * @param xVibecodeSignature
     * @param xVibecodeDelivery
     * @param requestBody
     * @returns any Webhook accepted, applied, ignored or duplicate no-op
     * @throws ApiError
     */
    public static receiveCiJenkinsWebhook(
        projectId: NumericId,
        xVibecodeSignature: string,
        xVibecodeDelivery: string,
        requestBody: {
            jobPath?: string;
            job_path?: string;
            buildNumber?: number;
            build_number?: number;
            queueId?: number;
            queue_id?: number;
            headSha?: string;
            head_sha?: string;
            status?: 'queued' | 'running' | 'success' | 'failure' | 'unstable' | 'aborted' | 'error';
            result?: 'success' | 'failure' | 'unstable' | 'aborted' | 'not_built';
            building?: boolean;
            errorCode?: string;
            error_code?: string;
            errorMessage?: string;
            error_message?: string;
        },
    ): CancelablePromise<{
        success?: boolean;
        data?: CiWebhookAck;
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/ci/jenkins/webhook/{projectId}',
            path: {
                'projectId': projectId,
            },
            headers: {
                'X-Vibecode-Signature': xVibecodeSignature,
                'X-Vibecode-Delivery': xVibecodeDelivery,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid JSON`,
                401: `Missing or invalid signature`,
                404: `Project or configured webhook not found`,
            },
        });
    }
}
