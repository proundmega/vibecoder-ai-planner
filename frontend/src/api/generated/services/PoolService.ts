/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class PoolService {
    /**
     * Lease-scoped bootstrap context for the ephemeral pool worker
     * @returns any The single project/ticket/role bound to the presented lease token
     * @throws ApiError
     */
    public static getPoolLeasesCurrent(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/pool/leases/current',
            errors: {
                401: `Missing, invalid, expired or revoked lease token`,
                403: `Lease blocked by current project policy`,
            },
        });
    }
    /**
     * Extend the ephemeral pool lease heartbeat/expiry
     * @returns any Lease heartbeat recorded
     * @throws ApiError
     */
    public static postPoolLeasesCurrentHeartbeat(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/pool/leases/current/heartbeat',
            errors: {
                401: `Lease token is no longer active`,
            },
        });
    }
    /**
     * Report the single-ticket pool worker terminal result
     * @param requestBody
     * @returns any Result recorded; lease enters cleanup and the token is revoked
     * @throws ApiError
     */
    public static postPoolLeasesCurrentResult(
        requestBody: {
            state?: 'succeeded' | 'failed';
            errorCode?: string | null;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/pool/leases/current/result',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid result payload`,
                409: `Lease is no longer active`,
            },
        });
    }
    /**
     * Decrypted provider config for the lease's ephemeral runtime
     * @returns any Per-run provider config (no-store)
     * @throws ApiError
     */
    public static getPoolLeasesCurrentProviderConfig(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/pool/leases/current/provider-config',
            errors: {
                401: `Lease token is inactive`,
                404: `Runtime/provider config is unavailable`,
            },
        });
    }
    /**
     * Pool scheduler status and bounded recent lease inventory
     * @param projectId
     * @param limit
     * @returns any Redacted pool scheduler configuration, state counts and leases
     * @throws ApiError
     */
    public static getPoolStatus(
        projectId?: number,
        limit?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/pool/status',
            query: {
                'projectId': projectId,
                'limit': limit,
            },
            errors: {
                403: `Project membership or platform admin required`,
            },
        });
    }
    /**
     * Redacted audit events for one pool lease
     * @param leaseId
     * @param limit
     * @returns any Append-only lease lifecycle/audit events without secrets
     * @throws ApiError
     */
    public static getPoolLeasesEvents(
        leaseId: string,
        limit?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/pool/leases/{leaseId}/events',
            path: {
                'leaseId': leaseId,
            },
            query: {
                'limit': limit,
            },
            errors: {
                400: `Invalid lease id`,
                403: `Project membership or platform admin required`,
                404: `Lease not found`,
            },
        });
    }
}
