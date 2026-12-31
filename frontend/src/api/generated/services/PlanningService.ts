/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CancelablePromise } from '../core/CancelablePromise';
import { OpenAPI } from '../core/OpenAPI';
import { request as __request } from '../core/request';
export class PlanningService {
    /**
     * List planning files for a ticket
     * @param id
     * @returns any Planning files list
     * @throws ApiError
     */
    public static getTicketsPlanning(
        id: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{id}/planning',
            path: {
                'id': id,
            },
        });
    }
    /**
     * Get a specific planning file
     * @param id
     * @param fileKey
     * @returns any Planning file content
     * @throws ApiError
     */
    public static getTicketsPlanning1(
        id: string,
        fileKey: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{id}/planning/{fileKey}',
            path: {
                'id': id,
                'fileKey': fileKey,
            },
        });
    }
    /**
     * Create or update a planning file
     * @param id
     * @param fileKey
     * @param requestBody
     * @returns any Planning file updated
     * @throws ApiError
     */
    public static putTicketsPlanning(
        id: string,
        fileKey: string,
        requestBody: {
            content: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PUT',
            url: '/tickets/{id}/planning/{fileKey}',
            path: {
                'id': id,
                'fileKey': fileKey,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Apply a template to create initial planning files
     * @param id
     * @param requestBody
     * @returns any Template applied
     * @throws ApiError
     */
    public static postTicketsPlanningApplyTemplate(
        id: string,
        requestBody: {
            templateName: 'architecture' | 'technical' | 'simple' | 'specification';
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{id}/planning/apply-template',
            path: {
                'id': id,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Update planning status
     * @param id
     * @param requestBody
     * @returns any Status updated
     * @throws ApiError
     */
    public static patchTicketsPlanningStatus(
        id: string,
        requestBody: {
            status: 'not_started' | 'template_selected' | 'in_progress' | 'review' | 'completed';
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'PATCH',
            url: '/tickets/{id}/planning/status',
            path: {
                'id': id,
            },
            body: requestBody,
            mediaType: 'application/json',
        });
    }
    /**
     * Generate a bounded AI planning-document draft for preview (never writes planning files)
     * @param ticketId
     * @param requestBody
     * @returns any Draft preview with diff and provenance; planning files untouched
     * @throws ApiError
     */
    public static postTicketsPlanningDrafts(
        ticketId: number,
        requestBody: {
            fileKey: string;
            templateName?: string;
            guidance?: string;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/planning/drafts',
            path: {
                'ticketId': ticketId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid input`,
                403: `Project membership required`,
                404: `Ticket or template file not found`,
                409: `Drafting disabled or provider policy/budget denial`,
                502: `Planning provider error or invalid model output`,
                504: `Planning provider request timed out`,
            },
        });
    }
    /**
     * Fetch a stored planning draft for preview
     * @param ticketId
     * @param draftId
     * @returns any Planning draft preview
     * @throws ApiError
     */
    public static getTicketsPlanningDrafts(
        ticketId: number,
        draftId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'GET',
            url: '/tickets/{ticketId}/planning/drafts/{draftId}',
            path: {
                'ticketId': ticketId,
                'draftId': draftId,
            },
            errors: {
                403: `Project membership required`,
                404: `Draft not found`,
            },
        });
    }
    /**
     * Explicitly save a planning draft as the next planning file version
     * @param ticketId
     * @param draftId
     * @param requestBody
     * @returns any Draft applied with the new planning file version
     * @throws ApiError
     */
    public static postTicketsPlanningDraftsApply(
        ticketId: number,
        draftId: string,
        requestBody: {
            expectedVersion: number;
        },
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/planning/drafts/{draftId}/apply',
            path: {
                'ticketId': ticketId,
                'draftId': draftId,
            },
            body: requestBody,
            mediaType: 'application/json',
            errors: {
                400: `Invalid input`,
                403: `Project membership required`,
                404: `Draft not found`,
                409: `Stale draft, drafting disabled or draft not applicable`,
            },
        });
    }
    /**
     * Discard a planning draft without writing planning files
     * @param ticketId
     * @param draftId
     * @returns any Discarded draft
     * @throws ApiError
     */
    public static postTicketsPlanningDraftsDiscard(
        ticketId: number,
        draftId: string,
    ): CancelablePromise<any> {
        return __request(OpenAPI, {
            method: 'POST',
            url: '/tickets/{ticketId}/planning/drafts/{draftId}/discard',
            path: {
                'ticketId': ticketId,
                'draftId': draftId,
            },
            errors: {
                403: `Project membership required`,
                404: `Draft not found`,
                409: `Draft was already applied`,
            },
        });
    }
}
