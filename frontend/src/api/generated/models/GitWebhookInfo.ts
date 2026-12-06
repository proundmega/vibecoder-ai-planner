/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type GitWebhookInfo = {
    provider: string;
    configured: boolean;
    webhookUrl: string | null;
    createdAt: string | null;
    /**
     * False when the stored current secret cannot be decrypted
     */
    currentSecretUsable: boolean;
    /**
     * Active previous-secret grace expiry; null when none or revoked
     */
    previousSecretExpiresAt: string | null;
};

