/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class AutonomyService {
    /**
     * Read the platform-global autonomy kill switch
     * @returns any Global control
     * @throws ApiError
     */
    public static getAutonomyGlobalControl(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/autonomy/global-control',
        });
    }
    /**
     * Update the platform-global kill switch (super_admin only)
     * @returns any Updated global control
     * @throws ApiError
     */
    public static putAutonomyGlobalControl(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/autonomy/global-control',
        });
    }
    /**
     * Read the current spec review, assessment and decisions
     * @returns any Autonomy state
     * @throws ApiError
     */
    public static getTicketsAutonomy(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/autonomy',
        });
    }
    /**
     * Record a structured spec review for the current revision
     * @returns any Review recorded
     * @throws ApiError
     */
    public static postTicketsAutonomySpecReviews(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/spec-reviews',
        });
    }
    /**
     * Record an effort/risk/confidence assessment for the current spec
     * @returns any Assessment recorded
     * @throws ApiError
     */
    public static postTicketsAutonomyAssessments(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/assessments',
        });
    }
    /**
     * Evaluate the deterministic gates and record a shadow decision
     * @returns any Decision
     * @throws ApiError
     */
    public static postTicketsAutonomyDecide(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/decide',
        });
    }
    /**
     * Veto autonomy for a ticket (human)
     * @returns any Veto recorded
     * @throws ApiError
     */
    public static postTicketsAutonomyVeto(): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/autonomy/veto',
        });
    }
}
