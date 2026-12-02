/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from './NumericId';
export type GitWebhookDelivery = {
    id?: NumericId;
    deliveryId?: string;
    event?: string;
    action?: string | null;
    outcome?: GitWebhookDelivery.outcome;
    ticketId?: string | null;
    reviewNumber?: number | null;
    errorCode?: string | null;
    eventAt?: string | null;
    receivedAt?: string;
    processedAt?: string | null;
};
export namespace GitWebhookDelivery {
    export enum outcome {
        RECEIVED = 'received',
        APPLIED = 'applied',
        IGNORED = 'ignored',
        FAILED = 'failed',
    }
}

