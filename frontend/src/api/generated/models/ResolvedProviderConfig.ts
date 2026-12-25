/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type ResolvedProviderConfig = {
    /**
     * Registered provider type (for example openai, anthropic or opencode-go)
     */
    provider: string;
    /**
     * Resolved inference endpoint; null when the provider has no configured/default endpoint
     */
    endpoint_url: string | null;
    /**
     * Verified registry model selected for the requested role or phase
     */
    model: string;
    /**
     * Decrypted provider credential for the authorized caller; never log or persist it
     */
    api_key: string;
    max_tokens: number;
    temperature: number;
    is_fallback: boolean;
};

