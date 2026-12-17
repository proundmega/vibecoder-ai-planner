/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from './NumericId';
export type ProjectCiConfig = {
    projectId?: NumericId;
    provider?: ProjectCiConfig.provider;
    configured?: boolean;
    enabled?: boolean;
    requiredCheck?: boolean;
    tokenConfigured?: boolean;
    webhookConfigured?: boolean;
    allowedJobs?: Array<string>;
    defaultJob?: string;
    checkName?: string;
    baseUrl?: string | null;
    username?: string | null;
};
export namespace ProjectCiConfig {
    export enum provider {
        JENKINS = 'jenkins',
    }
}

