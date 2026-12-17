/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type ProjectCiConfigUpdate = {
    baseUrl?: string;
    username?: string;
    /**
     * Jenkins API token; accepted as input only and never returned
     */
    apiToken?: string;
    allowedJobs?: Array<string>;
    defaultJob?: string;
    checkName?: string;
    requiredCheck?: boolean;
    enabled?: boolean;
};

