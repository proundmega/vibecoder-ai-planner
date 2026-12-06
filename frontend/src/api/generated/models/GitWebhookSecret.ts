/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type GitWebhookSecret = {
    provider: string;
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
    /**
     * Returned once on rotation; never read back
     */
    secret: string;
};

