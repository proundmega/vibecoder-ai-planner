/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class ProviderCredentialsService {
    /**
     * List credential secret versions (metadata only, never secrets)
     * @param id
     * @returns any Bounded newest-first credential version metadata
     * @throws ApiError
     */
    public static getV1ProviderCredentialsVersions(
        id: NumericId,
    ): CancelablePromise<{
        success: boolean;
        data: Array<{
            id: NumericId;
            credential_id: NumericId;
            version_number: number;
            label?: string | null;
            provider_type?: string | null;
            base_url?: string | null;
            api_key_masked: string;
            model_info?: Array<{
                model?: string;
                display_name?: string | null;
            }>;
            metadata?: Record<string, any>;
            created_by?: NumericId | null;
            actor_name?: string | null;
            actor_email?: string | null;
            is_active: boolean;
            created_at: string;
        }>;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/v1/provider-credentials/{id}/versions',
            path: {
                'id': id,
            },
            errors: {
                401: `Authentication required`,
                404: `Credential not found or not visible to the caller`,
            },
        });
    }
    /**
     * Atomically roll back a credential to an earlier secret version
     * @param id
     * @param versionId
     * @returns any Prior version activated (or already active); history preserved
     * @throws ApiError
     */
    public static postV1ProviderCredentialsVersionsRollback(
        id: NumericId,
        versionId: NumericId,
    ): CancelablePromise<{
        success: boolean;
        data: {
            changed: boolean;
            credential: Record<string, any>;
            version: Record<string, any>;
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/v1/provider-credentials/{id}/versions/{versionId}/rollback',
            path: {
                'id': id,
                'versionId': versionId,
            },
            errors: {
                401: `Authentication required`,
                404: `Credential or version not found for this owner/project`,
            },
        });
    }
}
