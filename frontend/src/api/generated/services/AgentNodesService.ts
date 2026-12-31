/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class AgentNodesService {
    /**
     * Issue or rotate a per-runtime credential (secret returned once)
     * Node-credential-only control-plane route. Revokes the previous active credential for the runtime in the same transaction and returns the new bearer token once; only its SHA-256 hash and prefix are stored. The response is no-store and the secret is never logged or audited.
     *
     * @param id
     * @param runtimeId
     * @returns any Issued runtime credential (plaintext token returned once)
     * @throws ApiError
     */
    public static postAgentNodesRuntimesCredential(
        id: NumericId,
        runtimeId: NumericId,
    ): CancelablePromise<{
        success: boolean;
        data: {
            id: number;
            runtime_id: number;
            /**
             * One-time secret (`rt_…`); never returned again
             */
            token: string;
            token_prefix: string;
            expires_at: string;
            rotated: boolean;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/agent-nodes/{id}/runtimes/{runtimeId}/credential',
            path: {
                'id': id,
                'runtimeId': runtimeId,
            },
            errors: {
                401: `Missing/invalid node credential`,
                404: `Runtime does not belong to the node`,
                409: `Node revoked or runtime stopped`,
            },
        });
    }
    /**
     * Revoke the active per-runtime credential
     * @param id
     * @param runtimeId
     * @returns any Active credential(s) revoked
     * @throws ApiError
     */
    public static deleteAgentNodesRuntimesCredential(
        id: NumericId,
        runtimeId: NumericId,
    ): CancelablePromise<{
        success?: boolean;
        data?: {
            runtime_id?: number;
            revoked?: number;
        };
    }> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/agent-nodes/{id}/runtimes/{runtimeId}/credential',
            path: {
                'id': id,
                'runtimeId': runtimeId,
            },
            errors: {
                401: `Missing/invalid node credential`,
                404: `Runtime does not belong to the node`,
            },
        });
    }
    /**
     * Report runtime heartbeat
     * Accepts a per-runtime credential (`rt_…`) or, unless runtime credential enforcement is enabled, a node credential plus matching `X-Agent-Runtime`. The credential runtime must match the path id.
     *
     * @param id
     * @param requestBody
     * @returns any Heartbeat recorded
     * @throws ApiError
     */
    public static postAgentRuntimesHeartbeat(
        id: NumericId,
        requestBody?: {
            status?: 'pending' | 'running' | 'draining' | 'stopped';
            currentProjectId?: NumericId;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/agent-runtimes/{id}/heartbeat',
            path: {
                'id': id,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Missing runtime identity`,
                401: `Invalid, expired or revoked credential`,
                403: `RUNTIME_MISMATCH or RUNTIME_CREDENTIAL_REQUIRED`,
                404: `Runtime not found`,
            },
        });
    }
}
