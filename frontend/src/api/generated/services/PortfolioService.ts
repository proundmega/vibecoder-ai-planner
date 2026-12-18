/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class PortfolioService {
    /**
     * Permission-scoped health overview across visible projects
     * @param limit
     * @param cursor
     * @returns any Visible project health overview with pagination
     * @throws ApiError
     */
    public static getPortfolioOverview(
        limit?: number,
        cursor?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/portfolio/overview',
            query: {
                'limit': limit,
                'cursor': cursor,
            },
            errors: {
                401: `Authentication required`,
                403: `Human user required`,
            },
        });
    }
    /**
     * Permission-scoped unified attention feed across visible projects
     * @param projectId
     * @param type
     * @param severity
     * @param limit
     * @param cursor
     * @returns any Ranked attention items with pagination
     * @throws ApiError
     */
    public static getPortfolioAttention(
        projectId?: number,
        type?: string,
        severity?: 'critical' | 'high' | 'normal' | 'info',
        limit?: number,
        cursor?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/portfolio/attention',
            query: {
                'projectId': projectId,
                'type': type,
                'severity': severity,
                'limit': limit,
                'cursor': cursor,
            },
            errors: {
                401: `Authentication required`,
                403: `Project is not visible or human user required`,
            },
        });
    }
}
