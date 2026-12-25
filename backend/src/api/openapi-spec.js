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
        ResolvedProviderConfig: {
          type: 'object',
          required: [
            'provider', 'endpoint_url', 'model', 'api_key',
            'max_tokens', 'temperature', 'is_fallback',
          ],
          properties: {
            provider: {
              type: 'string',
              description: 'Registered provider type (for example openai, anthropic or opencode-go)',
            },
            endpoint_url: {
              type: 'string',
              nullable: true,
              description: 'Resolved inference endpoint; null when the provider has no configured/default endpoint',
            },
            model: {
              type: 'string',
              description: 'Verified registry model selected for the requested role or phase',
            },
            api_key: {
              type: 'string',
              description: 'Decrypted provider credential for the authorized caller; never log or persist it',
            },
            max_tokens: {
              type: 'integer',
              minimum: 1,
            },
            temperature: {
              type: 'number',
              minimum: 0,
            },
            is_fallback: {
              type: 'boolean',
            },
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
