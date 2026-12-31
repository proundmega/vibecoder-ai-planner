interface SchemaDefinition {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null';
  format?: string;
  pattern?: string;
  nullable?: boolean;
  enum?: string[];
  properties?: Record<string, SchemaDefinition>;
  items?: SchemaDefinition;
  required?: string[];
}

const FORMAT_PATTERNS: Record<string, RegExp> = {
  int64: /^[0-9]+$/,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
};

const gitWebhookDeliverySchema: SchemaDefinition = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'int64' },
    deliveryId: { type: 'string' },
    event: { type: 'string' },
    action: { type: 'string', nullable: true },
    outcome: { type: 'string', enum: ['received', 'applied', 'ignored', 'failed'] },
    ticketId: { type: 'string', format: 'int64', nullable: true },
    reviewNumber: { type: 'number', nullable: true },
    errorCode: { type: 'string', nullable: true },
    eventAt: { type: 'string', format: 'date-time', nullable: true },
    receivedAt: { type: 'string', format: 'date-time' },
    processedAt: { type: 'string', format: 'date-time', nullable: true },
  },
  required: ['id', 'deliveryId', 'event', 'outcome', 'receivedAt'],
};

const workPlanSchema: SchemaDefinition = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    project_id: { type: 'string', format: 'int64' },
    ticket_id: { type: 'string', format: 'int64' },
    version: { type: 'number' },
    status: {
      type: 'string',
      enum: [
        'pending_approval', 'approved', 'running', 'integrating',
        'completed', 'failed', 'cancelled', 'rejected',
      ],
    },
    checksum: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    base_branch: { type: 'string', nullable: true },
    integration_branch: { type: 'string', nullable: true },
    graph: { type: 'object', nullable: true },
  },
  required: ['id', 'project_id', 'ticket_id', 'version', 'status', 'checksum'],
};

const workTaskSchema: SchemaDefinition = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    plan_id: { type: 'string', format: 'uuid' },
    project_id: { type: 'string', format: 'int64' },
    ticket_id: { type: 'string', format: 'int64' },
    task_key: { type: 'string' },
    role: { type: 'string', enum: ['architect', 'builder', 'fixer', 'reviewer'] },
    runtime_role: { type: 'string', enum: ['planner', 'worker', 'reviewer'] },
    title: { type: 'string' },
    branch: { type: 'string' },
    status: {
      type: 'string',
      enum: [
        'pending', 'ready', 'blocked', 'claiming', 'running',
        'awaiting_approval', 'completed', 'failed', 'cancelled', 'dead_letter',
      ],
    },
    attempts: { type: 'number' },
    max_retries: { type: 'number' },
    depends_on: { type: 'array', items: { type: 'string' } },
    write_scope: { type: 'array', items: { type: 'string' } },
    acceptance_checks: { type: 'array' },
    error_code: { type: 'string', nullable: true },
  },
  required: ['id', 'plan_id', 'project_id', 'ticket_id', 'task_key', 'role', 'runtime_role', 'title', 'branch', 'status'],
};

const workHandoffSchema: SchemaDefinition = {
  type: 'object',
  properties: {
    schemaVersion: { type: 'number', enum: ['1'] },
    taskId: { type: 'string' },
    attempt: { type: 'number' },
    role: { type: 'string', enum: ['architect', 'builder', 'fixer', 'reviewer'] },
    status: { type: 'string', enum: ['succeeded', 'failed', 'blocked'] },
    planRef: { type: 'object' },
    branch: { type: 'string' },
    headSha: { type: 'string' },
    diffSummary: { type: 'object' },
    verification: { type: 'object' },
    findings: { type: 'array', items: { type: 'object' } },
    decisions: { type: 'array', items: { type: 'string' } },
    residualRisks: { type: 'array', items: { type: 'string' } },
    openQuestions: { type: 'array', items: { type: 'string' } },
  },
  required: ['schemaVersion', 'taskId', 'attempt', 'role', 'status', 'planRef', 'branch', 'headSha', 'verification', 'findings'],
};

const flowStageSchema: SchemaDefinition = {
  type: 'object',
  properties: {
    stage: {
      type: 'string',
      enum: ['backlog', 'planning', 'ready', 'in_progress', 'review', 'human_approval', 'done'],
    },
    count: { type: 'number' },
    p50AgeSeconds: { type: 'number', nullable: true },
    p95AgeSeconds: { type: 'number', nullable: true },
    oldest: {
      type: 'object',
      nullable: true,
      properties: {
        ticketId: { type: 'string' },
        ageSeconds: { type: 'number' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
      required: ['ticketId', 'ageSeconds', 'updatedAt'],
    },
  },
  required: ['stage', 'count', 'p50AgeSeconds', 'p95AgeSeconds', 'oldest'],
};

const flowMetricsSchema: SchemaDefinition = {
  type: 'object',
  properties: {
    generatedAt: { type: 'string', format: 'date-time' },
    projectId: { type: 'number', nullable: true },
    scope: { type: 'string', enum: ['project', 'global'] },
    window: { type: 'string', enum: ['24h', '7d', '30d', '90d'] },
    truncated: { type: 'boolean' },
    sampleSize: { type: 'number' },
    truncatedAt: { type: 'string', nullable: true },
    ageBasis: { type: 'string' },
    ageApproximate: { type: 'boolean' },
    stages: { type: 'array', items: flowStageSchema },
    stageSubstates: {
      type: 'object',
      properties: {
        assigned: { type: 'number' },
        fixing: { type: 'number' },
        approvalRecorded: { type: 'number' },
        merged: { type: 'number' },
      },
      required: ['assigned', 'fixing', 'approvalRecorded', 'merged'],
    },
    wip: { type: 'number' },
    doneLast7d: { type: 'number' },
    doneInWindow: { type: 'number' },
    donePerDay: { type: 'number' },
    doneApproximate: { type: 'boolean' },
    mergeKnown: { type: 'boolean' },
    merge: {
      type: 'object',
      nullable: true,
      properties: {
        mergedCount: { type: 'number', nullable: true },
        avgMergeTimeSeconds: { type: 'number', nullable: true },
        conflictCount: { type: 'number', nullable: true },
        conflictRate: { type: 'number', nullable: true },
        stalePrs: { type: 'number', nullable: true },
        staleQueued: { type: 'number', nullable: true },
        timeToApprovalSeconds: { type: 'number', nullable: true },
      },
    },
    agents: {
      type: 'object',
      properties: {
        busy: { type: 'number', nullable: true },
        idle: { type: 'number', nullable: true },
        starting: { type: 'number', nullable: true },
        capacity: { type: 'number', nullable: true },
      },
    },
    providers: {
      type: 'object',
      properties: {
        tokens: { type: 'number', nullable: true },
        inputTokens: { type: 'number', nullable: true },
        outputTokens: { type: 'number', nullable: true },
        costUsd: { type: 'number', nullable: true },
        requests: { type: 'number', nullable: true },
        latency: { type: 'number', nullable: true },
        errors: { type: 'number', nullable: true },
        models: {
          type: 'array',
          nullable: true,
          items: {
            type: 'object',
            properties: {
              model: { type: 'string' },
              requests: { type: 'number' },
              inputTokens: { type: 'number' },
              outputTokens: { type: 'number' },
              costUsd: { type: 'number' },
            },
            required: ['model', 'requests', 'inputTokens', 'outputTokens', 'costUsd'],
          },
        },
      },
    },
    review: {
      type: 'object',
      properties: {
        rounds: { type: 'number', nullable: true },
        requestChanges: { type: 'number', nullable: true },
        requestChangesRate: { type: 'number', nullable: true },
        findings: { type: 'number', nullable: true },
        findingsBySeverity: {
          type: 'object',
          nullable: true,
          properties: {
            critical: { type: 'number' },
            warning: { type: 'number' },
            info: { type: 'number' },
          },
        },
        fixRounds: { type: 'number', nullable: true },
        escalations: { type: 'number', nullable: true },
      },
    },
    harness: {
      type: 'object',
      nullable: true,
      properties: {
        runs: {
          type: 'object',
          properties: {
            total: { type: 'number' },
            succeeded: { type: 'number' },
            failed: { type: 'number' },
            running: { type: 'number' },
            successRate: { type: 'number', nullable: true },
            durationSeconds: {
              type: 'object',
              properties: {
                p50: { type: 'number', nullable: true },
                p95: { type: 'number', nullable: true },
              },
            },
          },
        },
        stepDurationSeconds: {
          type: 'object',
          properties: {
            claim: { type: 'object', nullable: true },
            clone: { type: 'object', nullable: true },
            prompt: { type: 'object', nullable: true },
            verify: { type: 'object', nullable: true },
            publish: { type: 'object', nullable: true },
          },
        },
      },
    },
    qa: {
      type: 'object',
      nullable: true,
      properties: {
        total: { type: 'number' },
        pending: { type: 'number' },
        verdicts: {
          type: 'object',
          properties: {
            pass: { type: 'number' },
            fail: { type: 'number' },
            partial: { type: 'number' },
            error: { type: 'number' },
          },
        },
      },
    },
    judge: { type: 'object', nullable: true },
    tasks: {
      type: 'object',
      nullable: true,
      properties: {
        total: { type: 'number' },
        pending: { type: 'number' },
        ready: { type: 'number' },
        blocked: { type: 'number' },
        claiming: { type: 'number' },
        running: { type: 'number' },
        awaitingApproval: { type: 'number' },
        completed: { type: 'number' },
        failed: { type: 'number' },
        cancelled: { type: 'number' },
        deadLetter: { type: 'number' },
      },
    },
    storage: {
      type: 'object',
      nullable: true,
      properties: {
        diskFreeBytes: { type: 'number' },
        inodesFree: { type: 'number' },
      },
    },
    readiness: {
      type: 'object',
      nullable: true,
      properties: {
        blocked: { type: 'number' },
        events: { type: 'number' },
        topCodes: {
          type: 'array',
          nullable: true,
          items: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              count: { type: 'number' },
            },
            required: ['code', 'count'],
          },
        },
      },
    },
  },
  required: [
    'generatedAt', 'projectId', 'scope', 'window', 'truncated', 'sampleSize',
    'truncatedAt', 'ageBasis', 'ageApproximate', 'stages', 'stageSubstates',
    'wip', 'doneLast7d', 'doneInWindow', 'donePerDay', 'doneApproximate',
    'mergeKnown', 'merge', 'agents', 'providers', 'review', 'harness', 'qa',
    'judge', 'tasks', 'storage', 'readiness',
  ],
};

const workApprovalSchema: SchemaDefinition = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'int64' },
    project_id: { type: 'string', format: 'int64' },
    ticket_id: { type: 'string', format: 'int64' },
    plan_id: { type: 'string', format: 'uuid', nullable: true },
    task_id: { type: 'string', format: 'uuid', nullable: true },
    plan_version: { type: 'number', nullable: true },
    attempt: { type: 'number', nullable: true },
    head_sha: { type: 'string', nullable: true },
    scope_type: { type: 'string', enum: ['plan', 'task', 'integration'] },
    decision: { type: 'string', enum: ['approve', 'reject'] },
    actor_id: { type: 'string', format: 'int64' },
    reason: { type: 'string', nullable: true },
    checksum: { type: 'string' },
    created_at: { type: 'string', format: 'date-time', nullable: true },
  },
  required: ['id', 'ticket_id', 'scope_type', 'decision', 'actor_id', 'checksum'],
};

const providerCredentialVersionSchema: SchemaDefinition = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    credential_id: { type: 'string' },
    version_number: { type: 'number' },
    label: { type: 'string', nullable: true },
    provider_type: { type: 'string', nullable: true },
    base_url: { type: 'string', nullable: true },
    api_key_masked: { type: 'string' },
    model_info: { type: 'array', items: { type: 'object' } },
    metadata: { type: 'object' },
    created_by: { type: 'string', nullable: true },
    actor_name: { type: 'string', nullable: true },
    actor_email: { type: 'string', nullable: true },
    is_active: { type: 'boolean' },
    created_at: { type: 'string', format: 'date-time' },
  },
  required: ['id', 'credential_id', 'version_number', 'api_key_masked', 'is_active', 'created_at'],
};

const schemas: Record<string, SchemaDefinition> = {
  WorkPlan: workPlanSchema,
  WorkTask: workTaskSchema,
  WorkHandoff: workHandoffSchema,
  WorkApproval: workApprovalSchema,
  User: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'int64' },
      name: { type: 'string', nullable: true },
      email: { type: 'string', format: 'email' },
      role: { type: 'string', enum: ['user', 'member', 'project_admin', 'super_admin'] },
      isActive: { type: 'boolean' },
      currentPlan: { type: 'string' },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'name', 'email', 'role', 'isActive'],
  },
  Project: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'int64' },
      name: { type: 'string' },
      description: { type: 'string', nullable: true },
      ownerId: { type: 'string', format: 'int64' },
      ownerName: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'name', 'ownerId'],
  },
  Ticket: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'int64' },
      title: { type: 'string' },
      description: { type: 'string', nullable: true },
      status: { type: 'string', enum: ['backlog', 'in_progress', 'review', 'done'] },
      priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical', 'urgent'] },
      ownerId: { type: 'string', format: 'int64' },
      projectId: { type: 'string', format: 'int64' },
      assigneeId: { type: 'string', format: 'int64', nullable: true },
      assigneeName: { type: 'string', nullable: true },
      milestoneId: { type: 'string', format: 'uuid', nullable: true },
      estimate: { type: 'number', nullable: true },
      // BIGINT[] from pg: each element is a decimal string.
      dependsOn: { type: 'array', items: { type: 'string', format: 'int64' } },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'title', 'status', 'ownerId', 'projectId'],
  },
  // AgentService.list() returns raw DB rows, so this contract is snake_case.
  Agent: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'int64' },
      name: { type: 'string' },
      owner_id: { type: 'string', format: 'int64' },
      rate_limit: { type: 'number' },
      max_actions_per_day: { type: 'number' },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'name', 'owner_id'],
  },
  // fg-55: services return raw DB rows, so question/notification contracts are
  // snake_case. `answer` and timestamps are nullable while pending.
  Question: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'int64' },
      run_id: { type: 'string', format: 'uuid' },
      ticket_id: { type: 'string', format: 'int64' },
      project_id: { type: 'string', format: 'int64' },
      runtime_id: { type: 'string', format: 'int64' },
      kind: { type: 'string', enum: ['question', 'permission', 'doom_loop'] },
      status: { type: 'string', enum: ['pending', 'answered', 'expired', 'cancelled'] },
      prompt: { type: 'string' },
      answer: { type: 'string', nullable: true },
      answered_at: { type: 'string', format: 'date-time', nullable: true },
      expires_at: { type: 'string', format: 'date-time', nullable: true },
      created_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'run_id', 'ticket_id', 'project_id', 'kind', 'status', 'prompt'],
  },
  Notification: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'int64' },
      user_id: { type: 'string', format: 'int64' },
      project_id: { type: 'string', format: 'int64', nullable: true },
      ticket_id: { type: 'string', format: 'int64', nullable: true },
      run_id: { type: 'string', format: 'uuid', nullable: true },
      question_id: { type: 'string', format: 'int64', nullable: true },
      type: {
        type: 'string',
        enum: [
          'question',
          'run_succeeded',
          'run_failed',
          'budget_exceeded',
          'merge_verification_failed',
          'merge_rollback_requested',
          'git_review',
        ],
      },
      payload: { type: 'object' },
      read_at: { type: 'string', format: 'date-time', nullable: true },
      created_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'user_id', 'type', 'payload'],
  },
  FlowMetrics: flowMetricsSchema,
  GitWebhookDelivery: gitWebhookDeliverySchema,
  GitWebhookDeliveryPage: {
    type: 'object',
    properties: {
      provider: { type: 'string' },
      deliveries: { type: 'array', items: gitWebhookDeliverySchema },
      hasMore: { type: 'boolean' },
    },
    required: ['provider', 'deliveries', 'hasMore'],
  },
  // fg-171: bounded project-scoped quality trends (eval/calibration/judge/QA).
  QualityTrends: {
    type: 'object',
    properties: {
      projectId: { type: 'number' },
      generatedAt: { type: 'string' },
      range: {
        type: 'object',
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
          days: { type: 'number' },
        },
        required: ['from', 'to', 'days'],
      },
      filters: {
        type: 'object',
        properties: {
          limit: { type: 'number' },
          profileId: { type: 'string', nullable: true },
        },
        required: ['limit', 'profileId'],
      },
      evaluation: {
        type: 'object',
        properties: {
          instrumented: { type: 'boolean' },
          tableAvailable: { type: 'boolean' },
          totalRuns: { type: 'number' },
          latest: { type: 'object', nullable: true },
          runs: { type: 'array', items: { type: 'object' } },
          trend: { type: 'array', items: { type: 'object' } },
        },
        required: ['instrumented', 'tableAvailable', 'totalRuns', 'runs', 'trend'],
      },
      calibration: {
        type: 'object',
        properties: {
          instrumented: { type: 'boolean' },
          tableAvailable: { type: 'boolean' },
          runCount: { type: 'number' },
          latest: { type: 'object', nullable: true },
          latestMetrics: { type: 'object', nullable: true },
          trend: { type: 'array', items: { type: 'object' } },
        },
        required: ['instrumented', 'tableAvailable', 'runCount', 'trend'],
      },
      judge: {
        type: 'object',
        properties: {
          instrumented: { type: 'boolean' },
          tableAvailable: { type: 'boolean' },
          observed: { type: 'number' },
          verdicts: { type: 'object' },
          score: { type: 'object' },
          phases: { type: 'array', items: { type: 'object' } },
          missingReasons: { type: 'array', items: { type: 'object' } },
          failureReasons: { type: 'array', items: { type: 'object' } },
          trend: { type: 'array', items: { type: 'object' } },
        },
        required: ['instrumented', 'tableAvailable', 'observed', 'verdicts', 'trend'],
      },
      qa: {
        type: 'object',
        properties: {
          instrumented: { type: 'boolean' },
          tableAvailable: { type: 'boolean' },
          total: { type: 'number' },
          verdicts: { type: 'object' },
          rates: { type: 'object' },
          byProfile: { type: 'array', items: { type: 'object' } },
          byTicket: { type: 'array', items: { type: 'object' } },
          trend: { type: 'array', items: { type: 'object' } },
        },
        required: ['instrumented', 'tableAvailable', 'total', 'rates', 'byProfile', 'byTicket', 'trend'],
      },
    },
    required: [
      'projectId', 'generatedAt', 'range', 'filters',
      'evaluation', 'calibration', 'judge', 'qa',
    ],
  },
};

function validateValue(value: unknown, schema: SchemaDefinition, path: string = 'root'): string[] {
  const errors: string[] = [];

  if (schema.nullable && value === null) {
    return errors;
  }

  if (schema.type === 'object') {
    if (schema.nullable && value === null) {
      return errors;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push(`${path}: expected object, got ${typeof value}`);
      return errors;
    }

    const required = schema.required || [];
    for (const field of required) {
      if (!(field in (value as object))) {
        errors.push(`${path}.${field}: required field missing`);
      }
    }

    const properties = schema.properties || {};
    for (const [key, propSchema] of Object.entries(properties)) {
      if (key in (value as object)) {
        const childErrors = validateValue((value as Record<string, unknown>)[key], propSchema, `${path}.${key}`);
        errors.push(...childErrors);
      }
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(`${path}: expected array, got ${typeof value}`);
      return errors;
    }
    const itemsSchema = schema.items;
    if (itemsSchema) {
      for (let i = 0; i < value.length; i++) {
        errors.push(...validateValue(value[i], itemsSchema, `${path}[${i}]`));
      }
    }
  } else {
    if (schema.nullable && value === null) {
      return errors;
    }
    const actualType = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (schema.type !== actualType) {
      errors.push(`${path}: expected ${schema.type}, got ${actualType}`);
      return errors;
    }
    if (schema.enum && !schema.enum.includes(String(value))) {
      errors.push(`${path}: expected one of ${schema.enum.join(', ')}, got ${value}`);
    }
    const pattern = schema.pattern
      ? new RegExp(schema.pattern)
      : (schema.format ? FORMAT_PATTERNS[schema.format] : undefined);
    if (pattern && typeof value === 'string' && !pattern.test(value)) {
      errors.push(`${path}: does not match ${schema.pattern || schema.format}`);
    }
  }

  return errors;
}

export function validateWorkPlan(data: unknown): string[] {
  return validateValue(data, schemas.WorkPlan);
}

export function validateWorkTask(data: unknown): string[] {
  return validateValue(data, schemas.WorkTask);
}

export function validateWorkHandoff(data: unknown): string[] {
  return validateValue(data, schemas.WorkHandoff);
}

export function validateWorkApproval(data: unknown): string[] {
  return validateValue(data, schemas.WorkApproval);
}

export function validateUser(data: unknown): string[] {
  return validateValue(data, schemas.User);
}

export function validateProject(data: unknown): string[] {
  return validateValue(data, schemas.Project);
}

export function validateTicket(data: unknown): string[] {
  return validateValue(data, schemas.Ticket);
}

export function validateAgent(data: unknown): string[] {
  return validateValue(data, schemas.Agent);
}

export function validateQuestion(data: unknown): string[] {
  return validateValue(data, schemas.Question);
}

export function validateNotification(data: unknown): string[] {
  return validateValue(data, schemas.Notification);
}

export function validateGitWebhookDeliveryPage(data: unknown): string[] {
  return validateValue(data, schemas.GitWebhookDeliveryPage);
}

export function validateFlowMetrics(data: unknown): string[] {
  return validateValue(data, schemas.FlowMetrics);
}

export function validateQualityTrends(data: unknown): string[] {
  return validateValue(data, schemas.QualityTrends);
}

export function validateProviderCredentialVersionList(data: unknown): string[] {
  if (!Array.isArray(data)) return ['root: expected array of credential versions'];
  const errors: string[] = [];
  data.forEach((item, index) => {
    errors.push(...validateValue(item, providerCredentialVersionSchema, `versions[${index}]`));
    if (item && typeof item === 'object') {
      for (const secretField of ['api_key_encrypted', 'api_key']) {
        if (secretField in (item as Record<string, unknown>)) {
          errors.push(`versions[${index}].${secretField}: secret material must not be returned`);
        }
      }
    }
  });
  return errors;
}

export function validateApiResponse(data: unknown): string[] {
  const errors: string[] = [];
  if (typeof data !== 'object' || data === null) {
    errors.push('root: response must be an object');
    return errors;
  }

  const obj = data as Record<string, unknown>;
  if (!('success' in obj)) {
    errors.push('root.success: required field missing');
  } else if (typeof obj.success !== 'boolean') {
    errors.push('root.success: must be boolean');
  }

  if (!('data' in obj)) {
    errors.push('root.data: required field missing');
  }

  return errors;
}

export function validateApiResponseStrict(data: unknown): void {
  const errors = validateApiResponse(data);
  if (errors.length > 0) {
    throw new Error(`API response validation failed: ${errors.join('; ')}`);
  }
}

export function validateSchema(schemaName: string) {
  const schema = schemas[schemaName];
  if (!schema) {
    throw new Error(`Unknown schema: ${schemaName}`);
  }
  return (data: unknown): void => {
    const errors = validateValue(data, schema, schemaName);
    if (errors.length > 0) {
      throw new Error(`${schemaName} validation failed: ${errors.join('; ')}`);
    }
  };
}

export function validateAndExtract<T>(data: unknown, validator: (data: unknown) => string[], expectedType: string): T {
  const errors = validator(data);
  if (errors.length > 0) {
    const errorMsg = `API response validation failed for ${expectedType}: ${errors.join('; ')}`;
    throw new Error(errorMsg);
  }
  return data as T;
}
