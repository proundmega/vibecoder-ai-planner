/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { User } from '../models/User';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class AuthService {
    /**
     * List the signed-in user's personal API tokens
     * Returns metadata only. The raw token is shown once when created and only its SHA-256 hash is stored. API tokens cannot call this route.
     *
     * @returns any Token metadata list
     * @throws ApiError
     */
    public static getUserApiTokens(): CancelablePromise<{
        success: boolean;
        data: Array<{
            id: NumericId;
            name: string;
            prefix: string;
            scopes: Array<'read' | 'write'>;
            expiresAt: string | null;
            revokedAt: string | null;
            lastUsedAt: string | null;
            createdAt: string | null;
            active: boolean;
            rotatedFromId: NumericId | null;
            replacedByTokenId: NumericId | null;
        }>;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/user/api-tokens',
            errors: {
                401: `Unauthorized`,
                403: `Personal API tokens cannot manage API tokens`,
            },
        });
    }
    /**
     * Create a scoped, expiring personal API token
     * Token scopes: `read` allows GET/HEAD/OPTIONS; `write` allows mutating methods. Request both for read-write automation. Token management requires a login session JWT, not a personal API token.
     *
     * @param requestBody
     * @returns any Token created; raw token is returned once
     * @throws ApiError
     */
    public static postUserApiTokens(
        requestBody: {
            name: string;
            scopes?: Array<'read' | 'write'>;
            expiresInDays?: number;
        },
    ): CancelablePromise<{
        success: boolean;
        data: {
            token: string;
            apiToken: {
                id: NumericId;
                name: string;
                prefix: string;
                scopes: Array<'read' | 'write'>;
                expiresAt: string | null;
                revokedAt: string | null;
                lastUsedAt: string | null;
                createdAt: string | null;
                active: boolean;
                rotatedFromId: NumericId | null;
                replacedByTokenId: NumericId | null;
            };
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/user/api-tokens',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                403: `Personal API tokens cannot manage API tokens`,
            },
        });
    }
    /**
     * Rotate a personal API token
     * Atomically creates a replacement token with the same scopes and a renewed bounded expiry, then revokes the old token. The raw replacement token is returned once; the old token is unusable immediately. Only an active token owned by the signed-in user can be rotated. Requires a login session JWT, never a personal API token.
     *
     * @param tokenId
     * @param requestBody
     * @returns any Replacement token created and old token revoked
     * @throws ApiError
     */
    public static postUserApiTokensRotate(
        tokenId: NumericId,
        requestBody?: {
            expiresInDays?: number;
        },
    ): CancelablePromise<{
        success: boolean;
        data: {
            token: string;
            apiToken: {
                id: NumericId;
                name: string;
                prefix: string;
                scopes: Array<'read' | 'write'>;
                expiresAt: string | null;
                revokedAt: string | null;
                lastUsedAt: string | null;
                createdAt: string | null;
                active: boolean;
                rotatedFromId: NumericId | null;
                replacedByTokenId: NumericId | null;
            };
            replacedToken: {
                id: NumericId;
                name: string;
                prefix: string;
                scopes: Array<'read' | 'write'>;
                expiresAt: string | null;
                revokedAt: string | null;
                lastUsedAt: string | null;
                createdAt: string | null;
                active: boolean;
                rotatedFromId: NumericId | null;
                replacedByTokenId: NumericId | null;
            };
        };
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/user/api-tokens/{tokenId}/rotate',
            path: {
                'tokenId': tokenId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error`,
                403: `Personal API tokens cannot manage API tokens`,
                404: `Token not found or not owned by the caller`,
                409: `Token was already revoked/rotated or has expired`,
            },
        });
    }
    /**
     * Revoke a personal API token
     * Idempotently revokes a token owned by the signed-in user.
     * @param tokenId
     * @returns any Token revoked
     * @throws ApiError
     */
    public static deleteUserApiTokens(
        tokenId: NumericId,
    ): CancelablePromise<{
        success: boolean;
        data: {
            id: NumericId;
            name: string;
            prefix: string;
            scopes: Array<'read' | 'write'>;
            expiresAt: string | null;
            revokedAt: string | null;
            lastUsedAt: string | null;
            createdAt: string | null;
            active: boolean;
            rotatedFromId: NumericId | null;
            replacedByTokenId: NumericId | null;
        };
    }> {
        return __request(OpenAPI, {
            method: 'DELETE',
            url: '/user/api-tokens/{tokenId}',
            path: {
                'tokenId': tokenId,
            },
            errors: {
                404: `Token not found`,
            },
        });
    }
    /**
     * Register a new user
     * @param requestBody
     * @returns any User registered successfully
     * @throws ApiError
     */
    public static postAuthRegister(
        requestBody: {
            name: string;
            email: string;
            password: string;
            role?: 'user' | 'member' | 'project_admin' | 'super_admin';
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/auth/register',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Validation error or user already exists`,
            },
        });
    }
    /**
     * Login and get JWT token
     * @param requestBody
     * @returns any Login successful
     * @throws ApiError
     */
    public static postAuthLogin(
        requestBody: {
            email: string;
            password: string;
        },
    ): CancelablePromise<{
        message?: string;
        token?: string;
        user?: User;
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/auth/login',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                401: `Invalid credentials`,
            },
        });
    }
    /**
     * Get current user info
     * @returns any Current user information
     * @throws ApiError
     */
    public static getAuthMe(): CancelablePromise<{
        user?: User;
        authenticated?: boolean;
    }> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/auth/me',
            errors: {
                401: `Unauthorized`,
            },
        });
    }
}
