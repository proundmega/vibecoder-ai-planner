/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class CredentialsService {
    /**
     * List credentials for project
     * @param projectId
     * @returns any List of credentials
     * @throws ApiError
     */
    public static getCredentialsCredentials(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/credentials/{projectId}/credentials',
            path: {
                'projectId': projectId,
            },
            errors: {
                403: `Caller is not a member of the project`,
                404: `Project not found`,
            },
        });
    }
    /**
     * Add credential to project
     * @param projectId
     * @param requestBody
     * @returns any Credential added
     * @throws ApiError
     */
    public static postCredentialsCredentials(
        projectId: NumericId,
        requestBody?: {
            name?: string;
            credential?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/credentials/{projectId}/credentials',
            path: {
                'projectId': projectId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Update credential
     * @param projectId
     * @param credentialId
     * @param requestBody
     * @returns any Credential updated
     * @throws ApiError
     */
    public static patchCredentialsCredentials(
        projectId: NumericId,
        credentialId: NumericId,
        requestBody?: {
            name?: string;
            credential?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PATCH',
            url: '/credentials/{projectId}/credentials/{credentialId}',
            path: {
                'projectId': projectId,
                'credentialId': credentialId,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Delete (deactivate) credential
     * @param projectId
     * @param credentialId
     * @returns any Credential deleted
     * @throws ApiError
     */
    public static deleteCredentialsCredentials(
        projectId: NumericId,
        credentialId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/credentials/{projectId}/credentials/{credentialId}',
            path: {
                'projectId': projectId,
                'credentialId': credentialId,
            },
        });
    }
    /**
     * Rotate credential
     * @param projectId
     * @param credentialId
     * @returns any Credential rotated
     * @throws ApiError
     */
    public static postCredentialsCredentialsRotate(
        projectId: NumericId,
        credentialId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/credentials/{projectId}/credentials/{credentialId}/rotate',
            path: {
                'projectId': projectId,
                'credentialId': credentialId,
            },
        });
    }
    /**
     * Get decrypted key for agent use
     * @param projectId
     * @returns any Decrypted key (project owner/member or super admin only)
     * @throws ApiError
     */
    public static getCredentialsCredentialsDecrypt(
        projectId: NumericId,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/credentials/{projectId}/credentials/decrypt',
            path: {
                'projectId': projectId,
            },
            errors: {
                400: `Missing credential type`,
                403: `Caller is not a member of the project, or used an agent credential`,
                404: `Project or active credential not found`,
            },
        });
    }
}
