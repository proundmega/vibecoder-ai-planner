/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from './NumericId';
export type ProjectCiWebhookSecret = {
    projectId?: NumericId;
    webhookConfigured?: boolean;
    /**
     * Revealed once on generation/rotation; never read back
     */
    secret?: string;
    createdAt?: string | null;
};

