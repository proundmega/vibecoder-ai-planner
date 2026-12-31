/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { NumericId } from './NumericId';
export type WorkApproval = {
    id: NumericId;
    project_id?: NumericId;
    ticket_id: NumericId;
    plan_id?: string | null;
    task_id?: string | null;
    plan_version?: number | null;
    attempt?: number | null;
    head_sha?: string | null;
    scope_type: WorkApproval.scope_type;
    decision: WorkApproval.decision;
    actor_id: NumericId;
    reason?: string | null;
    checksum: string;
    created_at?: string | null;
};
export namespace WorkApproval {
    export enum scope_type {
        PLAN = 'plan',
        TASK = 'task',
        INTEGRATION = 'integration',
    }
    export enum decision {
        APPROVE = 'approve',
        REJECT = 'reject',
    }
}

