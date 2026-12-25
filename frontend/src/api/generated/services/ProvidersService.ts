/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from '../models/NumericId';
import type { ResolvedProviderConfig } from '../models/ResolvedProviderConfig';
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class ProvidersService {
    /**
     * Resolve provider for a ticket
     * Selects a verified registry model by role or phase. Legacy labels/priority routing is not used.
     * @param requestBody
     * @returns any Resolved provider config
     * @throws ApiError
     */
    public static postProvidersResolve(
        requestBody?: {
            /**
             * Ticket phase used to pick the role when `role` is omitted
             */
            phase?: string;
            role?: 'worker' | 'reviewer' | 'planner';
            /**
             * Optional project scope; must be owned by or visible to the caller
             */
            project_id?: (NumericId | number);
        },
    ): CancelablePromise<{
        success: boolean;
        data: ResolvedProviderConfig;
    }> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/providers/resolve',
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid project id or request`,
                401: `Authentication required`,
                403: `Caller cannot access the requested project`,
                500: `No active verified provider configuration could be resolved`,
            },
        });
    }
}
