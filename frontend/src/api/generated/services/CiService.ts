/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class CiService {
    /**
     * Read the project Jenkins CI configuration (secrets masked)
     * @throws ApiError
     */
    public static getProjectsCiConfig(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/ci-config',
        });
    }
    /**
     * Create or update the project Jenkins CI configuration
     * @throws ApiError
     */
    public static putProjectsCiConfig(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/projects/{projectId}/ci-config',
        });
    }
    /**
     * Test the configured Jenkins connection and default job
     * @throws ApiError
     */
    public static postProjectsCiConfigTest(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/ci-config/test',
        });
    }
    /**
     * Generate or rotate the project Jenkins webhook secret (revealed once)
     * @throws ApiError
     */
    public static postProjectsCiConfigWebhookSecret(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/ci-config/webhook-secret',
        });
    }
    /**
     * Clear the project Jenkins webhook secret
     * @throws ApiError
     */
    public static deleteProjectsCiConfigWebhookSecret(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/projects/{projectId}/ci-config/webhook-secret',
        });
    }
    /**
     * Trigger an allowlisted Jenkins build for the ticket head SHA
     * @throws ApiError
     */
    public static postTicketsCiBuilds(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/ci/builds',
        });
    }
    /**
     * List Jenkins builds linked to the ticket
     * @throws ApiError
     */
    public static getTicketsCiBuilds(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/ci/builds',
        });
    }
    /**
     * Read a linked Jenkins build status
     * @throws ApiError
     */
    public static getTicketsCiBuilds1(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/ci/builds/{buildId}',
        });
    }
    /**
     * Read a bounded redacted chunk of Jenkins build logs
     * @throws ApiError
     */
    public static getTicketsCiBuildsLogs(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/ci/builds/{buildId}/logs',
        });
    }
    /**
     * Receive a signed Jenkins build-status webhook
     * @throws ApiError
     */
    public static postCiJenkinsWebhook(): CancelablePromise<void> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/ci/jenkins/webhook/{projectId}',
        });
    }
}
