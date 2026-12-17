/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from './NumericId';
export type CiBuild = {
    id?: string;
    projectId?: NumericId;
    ticketId?: NumericId;
    provider?: CiBuild.provider;
    jobPath?: string;
    checkName?: string;
    headSha?: string;
    refName?: string | null;
    queueId?: number | null;
    buildNumber?: number | null;
    buildUrl?: string | null;
    status?: CiBuild.status;
    errorCode?: string | null;
    errorMessage?: string | null;
    createdAt?: string | null;
    updatedAt?: string | null;
    startedAt?: string | null;
    finishedAt?: string | null;
};
export namespace CiBuild {
    export enum provider {
        JENKINS = 'jenkins',
    }
    export enum status {
        QUEUED = 'queued',
        RUNNING = 'running',
        SUCCESS = 'success',
        FAILURE = 'failure',
        UNSTABLE = 'unstable',
        ABORTED = 'aborted',
        ERROR = 'error',
    }
}

