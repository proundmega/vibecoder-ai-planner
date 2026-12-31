/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class EvalService {
    /**
     * Project-scoped quality trends (eval, calibration, judge, QA)
     * Read-only aggregate over existing eval_runs, harness_runs and qa_verifications rows for a bounded time window. Missing tables and empty windows return null/empty values, never fabricated scores, and all labels/reasons are bounded and redacted. Composite completion-judge complete/score values are null because current stored data only records incomplete/failed outcomes.
     *
     * @param projectId
     * @param from
     * @param to
     * @param days
     * @param limit
     * @param profileId
     * @returns any Bounded quality trends payload
     * @throws ApiError
     */
    public static getProjectsQualityTrends(
        projectId: NumericId,
        from?: string,
        to?: string,
        days: number = 30,
        limit: number = 50,
        profileId?: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/quality/trends',
            path: {
                'projectId': projectId,
            },
            query: {
                'from': from,
                'to': to,
                'days': days,
                'limit': limit,
                'profileId': profileId,
            },
            errors: {
                400: `Invalid query or date range`,
                403: `Not a project member or missing DASHBOARD_READ`,
                404: `Project not found`,
            },
        });
    }
    /**
     * Ingest or replay a project-scoped evaluation run
     * Persists a project-scoped run and its task rows. Retrying the same project runKey with an identical payload returns 200 and the existing run with replayed=true; a changed payload under the same key returns 409 IDEMPOTENCY_CONFLICT.
     *
     * @param projectId
     * @param requestBody
     * @returns any Existing run replayed for an identical runKey payload
     * @throws ApiError
     */
    public static postProjectsEvalRuns(
        projectId: NumericId,
        requestBody: {
            runKey: string;
            kind?: 'coding' | 'adversarial' | 'calibration';
            configHash: string;
            model?: string | null;
            provider?: string | null;
            promptVersion?: string | null;
            startedAt: string;
            finishedAt?: string | null;
            passRate?: number | null;
            verifyPassRate?: number | null;
            avgCostUsd?: number | null;
            avgTokens?: number | null;
            avgDurationMs?: number | null;
            metadata?: Record<string, any>;
            tasks: Array<{
                taskId: string;
                passed: boolean;
                guardBlocked?: boolean | null;
                verifyPassed?: boolean | null;
                costUsd?: number | null;
                tokens?: number | null;
                durationMs?: number | null;
                diff?: Record<string, any>;
                failureReasons?: Array<string>;
                logsPath?: string | null;
            }>;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/projects/{projectId}/eval/runs',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                401: `Missing authentication`,
                403: `Agent runtime, project scope or project grant denied`,
                409: `Run-key payload conflict or duplicate task id`,
            },
        });
    }
    /**
     * List project-scoped evaluation runs
     * @param projectId
     * @param kind
     * @param limit
     * @param offset
     * @returns any Project-scoped runs ordered newest first
     * @throws ApiError
     */
    public static getProjectsEvalRuns(
        projectId: NumericId,
        kind?: 'coding' | 'adversarial' | 'calibration',
        limit: number = 20,
        offset?: number,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/eval/runs',
            path: {
                'projectId': projectId,
            },
            query: {
                'kind': kind,
                'limit': limit,
                'offset': offset,
            },
            errors: {
                400: `Invalid query`,
                403: `Not a project member or operator`,
            },
        });
    }
    /**
     * Read one evaluation run with task rows and JSON/Markdown report
     * @param projectId
     * @param id
     * @returns any Run, ordered tasks and bounded/redacted report
     * @throws ApiError
     */
    public static getProjectsEvalRuns1(
        projectId: NumericId,
        id: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/eval/runs/{id}',
            path: {
                'projectId': projectId,
                'id': id,
            },
            errors: {
                400: `Invalid path parameters`,
                403: `Not a project member or operator`,
                404: `Run not found in this project`,
            },
        });
    }
    /**
     * Read the project evaluation metric trend series
     * Returns up to limit most recent matching runs in chronological order by completion time (oldest to newest) for charting.
     *
     * @param projectId
     * @param kind
     * @param limit
     * @returns any Ordered trend points (empty array when no runs exist)
     * @throws ApiError
     */
    public static getProjectsEvalTrends(
        projectId: NumericId,
        kind?: 'coding' | 'adversarial' | 'calibration',
        limit: number = 20,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/projects/{projectId}/eval/trends',
            path: {
                'projectId': projectId,
            },
            query: {
                'kind': kind,
                'limit': limit,
            },
            errors: {
                400: `Invalid query`,
                403: `Not a project member or operator`,
            },
        });
    }
}
