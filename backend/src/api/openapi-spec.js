const swaggerJsdoc = require('swagger-jsdoc');

const options = {
  definition: {
    openapi: '3.0.3',
    info: {
      title: 'Vibecode AI Planner API',
      version: '1.0.0',
      description: 'API documentation for Vibecode AI Planner - project and ticket management with agent orchestration',
    },
    servers: [
      {
        url: '/api',
        description: 'Development server',
      },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'JWT token obtained from /api/auth/login',
        },
        ApiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'Agent API key for agent authentication',
        },
      },
      schemas: {
        // BIGSERIAL/BIGINT columns are returned by pg as decimal strings, not numbers.
        NumericId: {
          type: 'string',
          pattern: '^[0-9]+$',
          description: 'BIGSERIAL/BIGINT identifier serialized as a decimal string',
        },
        User: {
          type: 'object',
          properties: {
            id: { $ref: '#/components/schemas/NumericId' },
            name: { type: 'string', nullable: true },
            email: { type: 'string', format: 'email' },
            role: { type: 'string', enum: ['user', 'member', 'project_admin', 'super_admin'] },
            isActive: { type: 'boolean' },
            currentPlan: { type: 'string' },
            // User.toJSON() serializes these camelCase fields; user_created_by
            // is a nullable BIGINT returned as a decimal string.
            userCreatedBy: { type: 'string', pattern: '^[0-9]+$', nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
            lockedUntil: { type: 'string', format: 'date-time', nullable: true },
            loginAttempts: { type: 'integer' },
          },
        },
        Project: {
          type: 'object',
          properties: {
            id: { $ref: '#/components/schemas/NumericId' },
            name: { type: 'string' },
            description: { type: 'string', nullable: true },
            ownerId: { $ref: '#/components/schemas/NumericId' },
            ownerName: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Ticket: {
          type: 'object',
          properties: {
            id: { $ref: '#/components/schemas/NumericId' },
            title: { type: 'string' },
            description: { type: 'string', nullable: true },
            status: { type: 'string', enum: ['backlog', 'in_progress', 'review', 'done'] },
            priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical', 'urgent'] },
            ownerId: { $ref: '#/components/schemas/NumericId' },
            projectId: { $ref: '#/components/schemas/NumericId' },
            assigneeId: { type: 'string', pattern: '^[0-9]+$', nullable: true },
            assigneeName: { type: 'string', nullable: true },
            milestoneId: { type: 'string', format: 'uuid', nullable: true },
            estimate: { type: 'integer', minimum: 1, nullable: true },
            // tickets.depends_on is BIGINT[]; pg serializes int8 elements as strings.
            dependsOn: { type: 'array', items: { type: 'string', pattern: '^[0-9]+$' } },
            isBugFix: { type: 'boolean', nullable: true },
            ready: { type: 'boolean' },
            blockedBy: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', pattern: '^[0-9]+$', nullable: true },
                  title: { type: 'string', nullable: true },
                  status: { type: 'string', nullable: true },
                  phase: { type: 'string', nullable: true },
                  reason: {
                    type: 'string',
                    enum: [
                      'not_done',
                      'dependency_reopened',
                      'missing',
                      'deleted',
                      'self',
                      'cross_project',
                      'unreadable',
                    ],
                  },
                },
              },
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        FlowMetrics: {
          type: 'object',
          required: [
            'generatedAt', 'projectId', 'scope', 'window', 'truncated', 'sampleSize',
            'truncatedAt', 'ageBasis', 'ageApproximate', 'stages', 'stageSubstates',
            'wip', 'doneLast7d', 'doneInWindow', 'donePerDay', 'doneApproximate',
            'mergeKnown', 'merge', 'agents', 'providers', 'review', 'harness', 'qa',
            'judge', 'tasks', 'storage', 'readiness',
          ],
          properties: {
            generatedAt: { type: 'string', format: 'date-time' },
            projectId: { type: 'integer', nullable: true },
            scope: { type: 'string', enum: ['project', 'global'] },
            window: { type: 'string', enum: ['24h', '7d', '30d', '90d'] },
            truncated: { type: 'boolean' },
            sampleSize: { type: 'integer' },
            truncatedAt: { type: 'string', nullable: true },
            ageBasis: { type: 'string' },
            ageApproximate: { type: 'boolean' },
            stages: {
              type: 'array',
              items: {
                type: 'object',
                required: ['stage', 'count', 'p50AgeSeconds', 'p95AgeSeconds', 'oldest'],
                properties: {
                  stage: {
                    type: 'string',
                    enum: ['backlog', 'planning', 'ready', 'in_progress', 'review', 'human_approval', 'done'],
                  },
                  count: { type: 'integer' },
                  p50AgeSeconds: { type: 'integer', nullable: true },
                  p95AgeSeconds: { type: 'integer', nullable: true },
                  oldest: {
                    type: 'object',
                    nullable: true,
                    properties: {
                      ticketId: { type: 'string' },
                      ageSeconds: { type: 'integer' },
                      updatedAt: { type: 'string', format: 'date-time' },
                    },
                  },
                },
              },
            },
            stageSubstates: {
              type: 'object',
              properties: {
                assigned: { type: 'integer' },
                fixing: { type: 'integer' },
                approvalRecorded: { type: 'integer' },
                merged: { type: 'integer' },
              },
            },
            wip: { type: 'integer' },
            doneLast7d: { type: 'integer' },
            doneInWindow: { type: 'integer' },
            donePerDay: { type: 'number' },
            doneApproximate: { type: 'boolean' },
            mergeKnown: { type: 'boolean' },
            merge: {
              type: 'object',
              nullable: true,
              properties: {
                mergedCount: { type: 'integer', nullable: true },
                avgMergeTimeSeconds: { type: 'integer', nullable: true },
                conflictCount: { type: 'integer', nullable: true },
                conflictRate: { type: 'number', nullable: true },
                stalePrs: { type: 'integer', nullable: true },
                staleQueued: { type: 'integer', nullable: true },
                timeToApprovalSeconds: { type: 'integer', nullable: true },
              },
            },
            agents: {
              type: 'object',
              properties: {
                busy: { type: 'integer', nullable: true },
                idle: { type: 'integer', nullable: true },
                starting: { type: 'integer', nullable: true },
                capacity: { type: 'integer', nullable: true },
              },
            },
            providers: {
              type: 'object',
              properties: {
                tokens: { type: 'integer', nullable: true },
                inputTokens: { type: 'integer', nullable: true },
                outputTokens: { type: 'integer', nullable: true },
                costUsd: { type: 'number', nullable: true },
                requests: { type: 'integer', nullable: true },
                latency: { type: 'number', nullable: true },
                errors: { type: 'integer', nullable: true },
                models: {
                  type: 'array',
                  nullable: true,
                  items: {
                    type: 'object',
                    properties: {
                      model: { type: 'string' },
                      requests: { type: 'integer' },
                      inputTokens: { type: 'integer' },
                      outputTokens: { type: 'integer' },
                      costUsd: { type: 'number' },
                    },
                  },
                },
              },
            },
            review: {
              type: 'object',
              properties: {
                rounds: { type: 'integer', nullable: true },
                requestChanges: { type: 'integer', nullable: true },
                requestChangesRate: { type: 'number', nullable: true },
                findings: { type: 'integer', nullable: true },
                findingsBySeverity: {
                  type: 'object',
                  nullable: true,
                  properties: {
                    critical: { type: 'integer' },
                    warning: { type: 'integer' },
                    info: { type: 'integer' },
                  },
                },
                fixRounds: { type: 'integer', nullable: true },
                escalations: { type: 'integer', nullable: true },
              },
            },
            harness: {
              type: 'object',
              nullable: true,
              properties: {
                runs: {
                  type: 'object',
                  properties: {
                    total: { type: 'integer' },
                    succeeded: { type: 'integer' },
                    failed: { type: 'integer' },
                    running: { type: 'integer' },
                    successRate: { type: 'number', nullable: true },
                    durationSeconds: {
                      type: 'object',
                      properties: {
                        p50: { type: 'integer', nullable: true },
                        p95: { type: 'integer', nullable: true },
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
                total: { type: 'integer' },
                pending: { type: 'integer' },
                verdicts: {
                  type: 'object',
                  properties: {
                    pass: { type: 'integer' },
                    fail: { type: 'integer' },
                    partial: { type: 'integer' },
                    error: { type: 'integer' },
                  },
                },
              },
            },
            judge: { type: 'object', nullable: true, description: 'Null until structured judge events exist (fg-161 D1)' },
            tasks: {
              type: 'object',
              nullable: true,
              properties: {
                total: { type: 'integer' },
                pending: { type: 'integer' },
                ready: { type: 'integer' },
                blocked: { type: 'integer' },
                claiming: { type: 'integer' },
                running: { type: 'integer' },
                awaitingApproval: { type: 'integer' },
                completed: { type: 'integer' },
                failed: { type: 'integer' },
                cancelled: { type: 'integer' },
                deadLetter: { type: 'integer' },
              },
            },
            storage: {
              type: 'object',
              nullable: true,
              properties: {
                diskFreeBytes: { type: 'integer' },
                inodesFree: { type: 'integer' },
              },
            },
            readiness: {
              type: 'object',
              nullable: true,
              properties: {
                blocked: { type: 'integer' },
                events: { type: 'integer' },
                topCodes: {
                  type: 'array',
                  nullable: true,
                  items: {
                    type: 'object',
                    properties: {
                      code: { type: 'string' },
                      count: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
        // fg-173: bounded, allowlisted work_task_approvals row. No actor name,
        // payload or extra columns are exposed.
        WorkApproval: {
          type: 'object',
          required: ['id', 'ticket_id', 'scope_type', 'decision', 'actor_id', 'checksum'],
          properties: {
            id: { $ref: '#/components/schemas/NumericId' },
            project_id: { $ref: '#/components/schemas/NumericId' },
            ticket_id: { $ref: '#/components/schemas/NumericId' },
            plan_id: { type: 'string', format: 'uuid', nullable: true },
            task_id: { type: 'string', format: 'uuid', nullable: true },
            plan_version: { type: 'integer', nullable: true },
            attempt: { type: 'integer', nullable: true },
            head_sha: { type: 'string', nullable: true },
            scope_type: { type: 'string', enum: ['plan', 'task', 'integration'] },
            decision: { type: 'string', enum: ['approve', 'reject'] },
            actor_id: { $ref: '#/components/schemas/NumericId' },
            reason: { type: 'string', nullable: true },
            checksum: { type: 'string' },
            created_at: { type: 'string', format: 'date-time', nullable: true },
          },
        },
        ErrorDetailsObject: {
          type: 'object',
          additionalProperties: true,
        },
        ErrorDetailsArray: {
          type: 'array',
          items: {},
        },
        Error: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            details: {
              oneOf: [
                { $ref: '#/components/schemas/ErrorDetailsObject' },
                { $ref: '#/components/schemas/ErrorDetailsArray' },
              ],
            },
          },
        },
        ApiResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: { type: 'object' },
            error: { $ref: '#/components/schemas/Error' },
            message: { type: 'string' },
          },
        },
        // fg-65 slice C: owner delivery audit. Audit fields only; no payload hash/body.
        GitWebhookDelivery: {
          type: 'object',
          properties: {
            id: { $ref: '#/components/schemas/NumericId' },
            deliveryId: { type: 'string' },
            event: { type: 'string' },
            action: { type: 'string', nullable: true },
            outcome: { type: 'string', enum: ['received', 'applied', 'ignored', 'failed'] },
            ticketId: { type: 'string', pattern: '^[0-9]+$', nullable: true },
            reviewNumber: { type: 'integer', nullable: true },
            errorCode: { type: 'string', nullable: true },
            eventAt: { type: 'string', format: 'date-time', nullable: true },
            receivedAt: { type: 'string', format: 'date-time' },
            processedAt: { type: 'string', format: 'date-time', nullable: true },
          },
        },
        GitWebhookDeliveryPage: {
          type: 'object',
          properties: {
            provider: { type: 'string' },
            deliveries: {
              type: 'array',
              items: { $ref: '#/components/schemas/GitWebhookDelivery' },
            },
            hasMore: { type: 'boolean' },
          },
        },
        GitWebhookInfo: {
          type: 'object',
          required: ['provider', 'configured', 'webhookUrl', 'createdAt', 'currentSecretUsable', 'previousSecretUsable', 'previousSecretExpiresAt'],
          properties: {
            provider: { type: 'string' },
            configured: { type: 'boolean' },
            webhookUrl: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time', nullable: true },
            currentSecretUsable: {
              type: 'boolean',
              nullable: true,
              description: 'Null when no current secret is stored; false when it cannot be decrypted',
            },
            previousSecretUsable: {
              type: 'boolean',
              nullable: true,
              description: 'Null when no previous secret is stored; false when it cannot be decrypted',
            },
            previousSecretExpiresAt: {
              type: 'string',
              format: 'date-time',
              nullable: true,
              description: 'Active previous-secret grace expiry; null when none or revoked',
            },
          },
        },
        GitWebhookSecret: {
          type: 'object',
          required: [
            'provider', 'webhookUrl', 'createdAt',
            'currentSecretUsable', 'previousSecretUsable', 'previousSecretExpiresAt',
            'secret',
          ],
          properties: {
            provider: { type: 'string' },
            webhookUrl: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time', nullable: true },
            currentSecretUsable: {
              type: 'boolean',
              nullable: true,
              description: 'Null when no current secret is stored; false when it cannot be decrypted',
            },
            previousSecretUsable: {
              type: 'boolean',
              nullable: true,
              description: 'Null when no previous secret is stored; false when it cannot be decrypted',
            },
            previousSecretExpiresAt: {
              type: 'string',
              format: 'date-time',
              nullable: true,
              description: 'Active previous-secret grace expiry; null when none or revoked',
            },
            secret: {
              type: 'string',
              description: 'Returned once on rotation; never read back',
            },
          },
        },
        ProjectCiConfig: {
          type: 'object',
          properties: {
            projectId: { $ref: '#/components/schemas/NumericId' },
            provider: { type: 'string', enum: ['jenkins'] },
            configured: { type: 'boolean' },
            enabled: { type: 'boolean' },
            requiredCheck: { type: 'boolean' },
            tokenConfigured: { type: 'boolean' },
            webhookConfigured: { type: 'boolean' },
            allowedJobs: { type: 'array', items: { type: 'string' } },
            defaultJob: { type: 'string' },
            checkName: { type: 'string' },
            baseUrl: { type: 'string', nullable: true },
            username: { type: 'string', nullable: true },
          },
        },
        ProjectCiConfigUpdate: {
          type: 'object',
          properties: {
            baseUrl: { type: 'string', format: 'uri' },
            username: { type: 'string' },
            apiToken: {
              type: 'string',
              writeOnly: true,
              description: 'Jenkins API token; accepted as input only and never returned',
            },
            allowedJobs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
            defaultJob: { type: 'string' },
            checkName: { type: 'string' },
            requiredCheck: { type: 'boolean' },
            enabled: { type: 'boolean' },
          },
        },
        ProjectCiTestResult: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            message: { type: 'string' },
          },
        },
        ProjectCiWebhookSecret: {
          type: 'object',
          properties: {
            projectId: { $ref: '#/components/schemas/NumericId' },
            webhookConfigured: { type: 'boolean' },
            secret: {
              type: 'string',
              writeOnly: true,
              description: 'Revealed once on generation/rotation; never read back',
            },
            createdAt: { type: 'string', format: 'date-time', nullable: true },
          },
        },
        CiTriggerRequest: {
          type: 'object',
          properties: {
            job: { type: 'string', description: 'Optional allowlisted Jenkins job path' },
            sha: { type: 'string', description: 'Optional full ticket head commit SHA' },
          },
        },
        CiBuild: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            projectId: { $ref: '#/components/schemas/NumericId' },
            ticketId: { $ref: '#/components/schemas/NumericId' },
            provider: { type: 'string', enum: ['jenkins'] },
            jobPath: { type: 'string' },
            checkName: { type: 'string' },
            headSha: { type: 'string' },
            refName: { type: 'string', nullable: true },
            queueId: { type: 'integer', nullable: true },
            buildNumber: { type: 'integer', nullable: true },
            buildUrl: { type: 'string', nullable: true },
            status: {
              type: 'string',
              enum: ['queued', 'running', 'success', 'failure', 'unstable', 'aborted', 'error'],
            },
            errorCode: { type: 'string', nullable: true },
            errorMessage: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time', nullable: true },
            updatedAt: { type: 'string', format: 'date-time', nullable: true },
            startedAt: { type: 'string', format: 'date-time', nullable: true },
            finishedAt: { type: 'string', format: 'date-time', nullable: true },
          },
        },
        CiBuildList: {
          type: 'object',
          properties: {
            configured: { type: 'boolean' },
            enabled: { type: 'boolean' },
            builds: { type: 'array', items: { $ref: '#/components/schemas/CiBuild' } },
            limit: { type: 'integer' },
            offset: { type: 'integer' },
          },
        },
        CiBuildLogs: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            nextOffset: { type: 'integer' },
            truncated: { type: 'boolean' },
          },
        },
        CiWebhookAck: {
          type: 'object',
          properties: {
            accepted: { type: 'boolean' },
            duplicate: { type: 'boolean' },
            outcome: { type: 'string' },
          },
        },
      },
    },
    security: [{ BearerAuth: [] }],
  },
  apis: ['./src/api/*.js', './src/api/routes.js', './src/api/openapi-metrics.js'],
};

const specs = swaggerJsdoc(options);
module.exports = specs;
