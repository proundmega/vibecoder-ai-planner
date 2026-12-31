/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type FlowMetrics = {
    generatedAt: string;
    projectId: number | null;
    scope: FlowMetrics.scope;
    window: FlowMetrics.window;
    truncated: boolean;
    sampleSize: number;
    truncatedAt: string | null;
    ageBasis: string;
    ageApproximate: boolean;
    stages: Array<{
        stage: 'backlog' | 'planning' | 'ready' | 'in_progress' | 'review' | 'human_approval' | 'done';
        count: number;
        p50AgeSeconds: number | null;
        p95AgeSeconds: number | null;
        oldest: {
            ticketId?: string;
            ageSeconds?: number;
            updatedAt?: string;
        } | null;
    }>;
    stageSubstates: {
        assigned?: number;
        fixing?: number;
        approvalRecorded?: number;
        merged?: number;
    };
    wip: number;
    doneLast7d: number;
    doneInWindow: number;
    donePerDay: number;
    doneApproximate: boolean;
    mergeKnown: boolean;
    merge: {
        mergedCount?: number | null;
        avgMergeTimeSeconds?: number | null;
        conflictCount?: number | null;
        conflictRate?: number | null;
        stalePrs?: number | null;
        staleQueued?: number | null;
        timeToApprovalSeconds?: number | null;
    } | null;
    agents: {
        busy?: number | null;
        idle?: number | null;
        starting?: number | null;
        capacity?: number | null;
    };
    providers: {
        tokens?: number | null;
        inputTokens?: number | null;
        outputTokens?: number | null;
        costUsd?: number | null;
        requests?: number | null;
        latency?: number | null;
        errors?: number | null;
        models?: Array<{
            model?: string;
            requests?: number;
            inputTokens?: number;
            outputTokens?: number;
            costUsd?: number;
        }> | null;
    };
    review: {
        rounds?: number | null;
        requestChanges?: number | null;
        requestChangesRate?: number | null;
        findings?: number | null;
        findingsBySeverity?: {
            critical?: number;
            warning?: number;
            info?: number;
        } | null;
        fixRounds?: number | null;
        escalations?: number | null;
    };
    harness: {
        runs?: {
            total?: number;
            succeeded?: number;
            failed?: number;
            running?: number;
            successRate?: number | null;
            durationSeconds?: {
                p50?: number | null;
                p95?: number | null;
            };
        };
        stepDurationSeconds?: {
            claim?: Record<string, any> | null;
            clone?: Record<string, any> | null;
            prompt?: Record<string, any> | null;
            verify?: Record<string, any> | null;
            publish?: Record<string, any> | null;
        };
    } | null;
    qa: {
        total?: number;
        pending?: number;
        verdicts?: {
            pass?: number;
            fail?: number;
            partial?: number;
            error?: number;
        };
    } | null;
    /**
     * Null until structured judge events exist (fg-161 D1)
     */
    judge: Record<string, any> | null;
    tasks: {
        total?: number;
        pending?: number;
        ready?: number;
        blocked?: number;
        claiming?: number;
        running?: number;
        awaitingApproval?: number;
        completed?: number;
        failed?: number;
        cancelled?: number;
        deadLetter?: number;
    } | null;
    storage: {
        diskFreeBytes?: number;
        inodesFree?: number;
    } | null;
    readiness: {
        blocked?: number;
        events?: number;
        topCodes?: Array<{
            code?: string;
            count?: number;
        }> | null;
    } | null;
};
export namespace FlowMetrics {
    export enum scope {
        PROJECT = 'project',
        GLOBAL = 'global',
    }
    export enum window {
        _24H = '24h',
        _7D = '7d',
        _30D = '30d',
        _90D = '90d',
    }
}

