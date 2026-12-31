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
     * Authenticated Server-Sent Events stream of permission-scoped attention updates
     * Emits `retry`, `snapshot` and `attention` SSE events carrying curated attention items for the authenticated user's visible projects, plus heartbeat comments. Bounded per user and globally; no tokens or raw logs are included in events. Authentication uses the standard Bearer header (tokens are never placed in the stream URL).
     * @param projectId
     * @param type
     * @param severity
     * @param state
     * @returns any text/event-stream of snapshot, attention and heartbeat frames
     * @throws ApiError
     */
    public static getPortfolioAttentionStream(
        projectId?: number,
        type?: string,
        severity?: 'critical' | 'high' | 'normal' | 'info',
        state?: 'active' | 'unread' | 'read' | 'dismissed' | 'all',
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/portfolio/attention/stream',
            query: {
                'projectId': projectId,
                'type': type,
                'severity': severity,
                'state': state,
            },
            errors: {
                400: `Invalid filter bounds`,
                401: `Authentication required`,
                403: `Project is not visible or human user required`,
                429: `Too many open portfolio streams`,
            },
        });
    }
    /**
     * List the current user's attention presentation state rows
     * @param projectId
     * @returns any Bounded per-user attention state rows
     * @throws ApiError
     */
    public static getPortfolioAttentionState(
        projectId?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/portfolio/attention/state',
            query: {
                'projectId': projectId,
            },
            errors: {
                400: `Invalid project id`,
                401: `Authentication required`,
                403: `Project is not visible or human user required`,
            },
        });
    }
    /**
     * Idempotently set unread, read or dismissed state for one attention item
     * @param requestBody
     * @returns any Updated presentation state
     * @throws ApiError
     */
    public static putPortfolioAttentionState(
        requestBody: {
            itemId: string;
            projectId: number;
            state: 'unread' | 'read' | 'dismissed';
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/portfolio/attention/state',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid state mutation`,
                401: `Authentication required`,
                403: `Project is not visible or human user required`,
            },
        });
    }
    /**
     * Permission-scoped unified attention feed across visible projects
     * @param projectId
     * @param type
     * @param severity
     * @param state
     * @param limit
     * @param cursor
     * @returns any Ranked attention items with pagination and per-user state
     * @throws ApiError
     */
    public static getPortfolioAttention(
        projectId?: number,
        type?: string,
        severity?: 'critical' | 'high' | 'normal' | 'info',
        state?: 'active' | 'unread' | 'read' | 'dismissed' | 'all',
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
                'state': state,
                'limit': limit,
                'cursor': cursor,
            },
            errors: {
                401: `Authentication required`,
                403: `Project is not visible or human user required`,
            },
        });
    }
    /**
     * List the current user's bounded saved attention views
     * @returns any Saved views owned by the authenticated user
     * @throws ApiError
     */
    public static getPortfolioViews(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/portfolio/views',
            errors: {
                401: `Authentication required`,
                403: `Human user required`,
            },
        });
    }
    /**
     * Idempotently save or replace a named attention view for the current user
     * @param requestBody
     * @returns any Saved view
     * @throws ApiError
     */
    public static putPortfolioViews(
        requestBody: {
            name: string;
            filters: {
                projectId?: number | null;
                type?: string | null;
                severity?: string | null;
                state?: 'active' | 'unread' | 'read' | 'dismissed' | 'all';
            };
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/portfolio/views',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid name or filters`,
                401: `Authentication required`,
                403: `Project is not visible or human user required`,
                409: `Saved view limit reached`,
            },
        });
    }
    /**
     * Delete one saved attention view owned by the current user
     * @param id
     * @returns any Deleted flag for the idempotent delete
     * @throws ApiError
     */
    public static deletePortfolioViews(
        id: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/portfolio/views/{id}',
            path: {
                'id': id,
            },
            errors: {
                400: `Invalid view id`,
                401: `Authentication required`,
                403: `Human user required`,
            },
        });
    }
}
