/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { FlowMetrics } from '../models/FlowMetrics';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class MetricsService {
    /**
     * Read-only flow and harness observability metrics
     * Project-scoped (or super_admin global) flow metrics. Stage counts use
     * the canonical deriveStage precedence in JavaScript; optional sources
     * degrade to null instead of fabricating zero. Requires a user JWT with
     * DASHBOARD_READ and project membership; METRICS_TOKEN is rejected here
     * and remains scoped to the Prometheus /metrics scrape.
     *
     * @param projectId
     * @param window
     * @returns any Flow metrics payload
     * @throws ApiError
     */
    public static getMetricsFlow(
        projectId?: number,
        window: '24h' | '7d' | '30d' | '90d' = '7d',
    ): CancelablePromise<{
        success: boolean;
        data: FlowMetrics;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/metrics/flow',
            query: {
                'projectId': projectId,
                'window': window,
            },
            errors: {
                400: `Invalid query parameters`,
                401: `Missing or invalid user JWT (METRICS_TOKEN is not accepted)`,
                403: `Missing DASHBOARD_READ, non-member project access or non-super_admin global view`,
                404: `Project not found`,
            },
        });
    }
}
