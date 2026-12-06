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
     * Null when no current secret is stored; false when it cannot be decrypted
     */
    currentSecretUsable: boolean | null;
    /**
     * Null when no previous secret is stored; false when it cannot be decrypted
     */
    previousSecretUsable: boolean | null;
    /**
     * Active previous-secret grace expiry; null when none or revoked
     */
    previousSecretExpiresAt: string | null;
};

