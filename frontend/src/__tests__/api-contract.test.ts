// fg-173 NFR2: WorkApproval contract coverage.
import { describe, it, expect } from 'vitest';
import { validateUser, validateProject, validateTicket, validateAgent, validateQuestion, validateNotification, validateGitWebhookDeliveryPage, validateProviderCredentialVersionList, validateWorkPlan, validateWorkTask, validateWorkHandoff, validateWorkApproval, validateFlowMetrics, validateQualityTrends, validateApiResponse, validateApiResponseStrict, validateSchema, validateAndExtract } from '../api/validator';

describe('API Response Contract Tests', () => {
  describe('validateFlowMetrics (fg-46 FR12)', () => {
    const fixture = {
      generatedAt: '2026-12-30T12:00:00.000Z',
      projectId: 5,
      scope: 'project',
      window: '7d',
      truncated: false,
      sampleSize: 2,
      truncatedAt: null,
      ageBasis: 'updated_at',
      ageApproximate: true,
      stages: [{
        stage: 'in_progress',
        count: 2,
        p50AgeSeconds: 60,
        p95AgeSeconds: 3600,
        oldest: { ticketId: '12', ageSeconds: 3600, updatedAt: '2026-12-30T11:00:00.000Z' },
      }],
      stageSubstates: { assigned: 1, fixing: 0, approvalRecorded: 0, merged: 0 },
      wip: 2,
      doneLast7d: 1,
      doneInWindow: 1,
      donePerDay: 0.14,
      doneApproximate: true,
      mergeKnown: false,
      merge: null,
      agents: { busy: 1, idle: 1, starting: 0, capacity: 2 },
      providers: {
        tokens: 100,
        inputTokens: 60,
        outputTokens: 40,
        costUsd: 0.25,
        requests: 2,
        latency: null,
        errors: null,
        models: [{
          model: 'model-a', requests: 2, inputTokens: 60, outputTokens: 40, costUsd: 0.25,
        }],
      },
      review: {
        rounds: 2,
        requestChanges: 1,
        requestChangesRate: 0.5,
        findings: 3,
        findingsBySeverity: { critical: 0, warning: 2, info: 1 },
        fixRounds: 1,
        escalations: 0,
      },
      harness: {
        runs: {
          total: 2,
          succeeded: 1,
          failed: 1,
          running: 0,
          successRate: 0.5,
          durationSeconds: { p50: 100, p95: 200 },
        },
        stepDurationSeconds: {
          claim: null,
          clone: { samples: 2, p50Seconds: 10, p95Seconds: 20 },
          prompt: null,
          verify: null,
          publish: null,
        },
      },
      qa: { total: 1, pending: 0, verdicts: { pass: 1, fail: 0, partial: 0, error: 0 } },
      judge: null,
      tasks: {
        total: 1,
        pending: 0,
        ready: 0,
        blocked: 0,
        claiming: 0,
        running: 0,
        awaitingApproval: 1,
        completed: 0,
        failed: 0,
        cancelled: 0,
        deadLetter: 0,
      },
      storage: { diskFreeBytes: 4096000, inodesFree: 500 },
      readiness: {
        blocked: 1,
        events: 2,
        topCodes: [{ code: 'DESCRIPTION_TOO_SHORT', count: 2 }],
      },
    };

    it('accepts a complete flow metrics payload including nullable sections', () => {
      expect(validateFlowMetrics(fixture)).toEqual([]);
    });

    it('rejects an unknown stage or missing required metric group', () => {
      const badStage = {
        ...fixture,
        stages: [{ ...fixture.stages[0], stage: 'mystery' }],
      };
      expect(validateFlowMetrics(badStage).length).toBeGreaterThan(0);
      const { stages: _stages, ...missingStages } = fixture;
      expect(validateFlowMetrics(missingStages)).toContain(
        'root.stages: required field missing'
      );
    });
  });

  describe('validateApiResponse', () => {
    it('should accept valid API response', () => {
      const validResponse = {
        success: true,
        data: { id: '123', name: 'Test' },
      };
      const errors = validateApiResponse(validResponse);
      expect(errors).toHaveLength(0);
    });

    it('should reject response without success field', () => {
      const invalidResponse = {
        data: { id: '123', name: 'Test' },
      };
      const errors = validateApiResponse(invalidResponse);
      expect(errors).toContain('root.success: required field missing');
    });

    it('should reject response without data field', () => {
      const invalidResponse = {
        success: true,
      };
      const errors = validateApiResponse(invalidResponse);
      expect(errors).toContain('root.data: required field missing');
    });
  });

  describe('validateUser', () => {
    it('should accept valid user object', () => {
      const validUser = {
        id: '1',
        name: 'John Doe',
        email: 'john@example.com',
        role: 'project_admin',
        isActive: true,
      };
      const errors = validateUser(validUser);
      expect(errors).toHaveLength(0);
    });

    it('should reject user without required fields', () => {
      const invalidUser = {
        name: 'John Doe',
        email: 'john@example.com',
      };
      const errors = validateUser(invalidUser);
      expect(errors).toContain('root.id: required field missing');
      expect(errors).toContain('root.role: required field missing');
      expect(errors).toContain('root.isActive: required field missing');
    });

    it('should reject user with invalid role', () => {
      const invalidUser = {
        id: '1',
        name: 'John Doe',
        email: 'john@example.com',
        role: 'invalid_role',
        isActive: true,
      };
      const errors = validateUser(invalidUser);
      expect(errors.length).toBeGreaterThan(0);
    });

    it('should accept a null name because users.name is nullable', () => {
      const user = {
        id: '1',
        name: null,
        email: 'john@example.com',
        role: 'user',
        isActive: true,
      };
      expect(validateUser(user)).toHaveLength(0);
    });

    it('should detect snake_case vs camelCase mismatch', () => {
      const snakeCaseUser = {
        id: '1',
        name: 'John Doe',
        email: 'john@example.com',
        role: 'project_admin',
        is_active: false, // This should be isActive
      };
      const errors = validateUser(snakeCaseUser);
      expect(errors).toContain('root.isActive: required field missing');
    });
  });

  describe('validateProject', () => {
    it('should accept valid project object', () => {
      const validProject = {
        id: '1',
        name: 'Test Project',
        ownerId: '2',
      };
      const errors = validateProject(validProject);
      expect(errors).toHaveLength(0);
    });

    it('should reject project without required fields', () => {
      const invalidProject = {
        name: 'Test Project',
      };
      const errors = validateProject(invalidProject);
      expect(errors).toContain('root.id: required field missing');
      expect(errors).toContain('root.ownerId: required field missing');
    });

    it('should reject the legacy snake_case owner_id (bp-124 O5)', () => {
      const snakeCaseProject = {
        id: '1',
        name: 'Test Project',
        owner_id: '2',
      };
      expect(validateProject(snakeCaseProject)).toContain('root.ownerId: required field missing');
    });

    it('should accept null description/ownerName because those columns are nullable', () => {
      const project = {
        id: '1',
        name: 'Test Project',
        description: null,
        ownerId: '2',
        ownerName: null,
      };
      expect(validateProject(project)).toHaveLength(0);
    });
  });

  describe('validateTicket', () => {
    it('should accept valid ticket object', () => {
      const validTicket = {
        id: '1',
        title: 'Test Ticket',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
      };
      const errors = validateTicket(validTicket);
      expect(errors).toHaveLength(0);
    });

    it('should accept the critical priority', () => {
      const validTicket = {
        id: '1',
        title: 'Test Ticket',
        status: 'backlog',
        priority: 'critical',
        ownerId: '2',
        projectId: '3',
      };
      expect(validateTicket(validTicket)).toHaveLength(0);
    });

    it('should reject ticket with invalid status', () => {
      const invalidTicket = {
        id: '1',
        title: 'Test Ticket',
        status: 'invalid_status',
        ownerId: '2',
        projectId: '3',
      };
      const errors = validateTicket(invalidTicket);
      expect(errors.length).toBeGreaterThan(0);
    });

    it('should reject an unknown priority', () => {
      const invalidTicket = {
        id: '1',
        title: 'Test Ticket',
        status: 'backlog',
        priority: 'blocker',
        ownerId: '2',
        projectId: '3',
      };
      expect(validateTicket(invalidTicket).length).toBeGreaterThan(0);
    });

    it('should accept a null description because tickets.description is nullable', () => {
      const ticket = {
        id: '1',
        title: 'Test Ticket',
        description: null,
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
      };
      expect(validateTicket(ticket)).toHaveLength(0);
    });

    it('should accept milestone fields with string dependsOn (bp-124 O1)', () => {
      const ticket = {
        id: '1',
        title: 'Test Ticket',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
        milestoneId: '123e4567-e89b-12d3-a456-426614174000',
        estimate: 3,
        dependsOn: ['46', '47'],
      };
      expect(validateTicket(ticket)).toHaveLength(0);
    });

    it('should reject numeric dependsOn because pg returns BIGINT[] as strings', () => {
      const ticket = {
        id: '1',
        title: 'Test Ticket',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
        dependsOn: [46],
      };
      expect(validateTicket(ticket)).toContain('root.dependsOn[0]: expected string, got number');
    });

    it('should reject a numeric BIGSERIAL id', () => {
      const ticket = {
        id: 60,
        title: 'Test Ticket',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
      };
      expect(validateTicket(ticket)).toContain('root.id: expected string, got number');
    });

    it('should reject a non-numeric BIGSERIAL id because int64 format is enforced', () => {
      const ticket = {
        id: 'abc',
        title: 'Test Ticket',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
      };
      expect(validateTicket(ticket)).toContain('root.id: does not match int64');
    });

    it('should reject an invalid milestone uuid', () => {
      const ticket = {
        id: '1',
        title: 'Test Ticket',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
        milestoneId: 'not-a-uuid',
      };
      expect(validateTicket(ticket)).toContain('root.milestoneId: does not match uuid');
    });

    it('should accept null or numeric-string assignee fields', () => {
      const ticket = {
        id: '1',
        title: 'Test Ticket',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
        assigneeId: null,
        assigneeName: null,
      };
      expect(validateTicket(ticket)).toHaveLength(0);

      const assigned = { ...ticket, assigneeId: '46', assigneeName: 'Ada' };
      expect(validateTicket(assigned)).toHaveLength(0);
    });
  });

  describe('validateAgent', () => {
    it('should accept valid agent object with string BIGSERIAL ids', () => {
      const validAgent = {
        id: '1',
        name: 'Test Agent',
        owner_id: '2',
      };
      const errors = validateAgent(validAgent);
      expect(errors).toHaveLength(0);
    });

    it('should reject agent without required fields', () => {
      const invalidAgent = {
        name: 'Test Agent',
      };
      const errors = validateAgent(invalidAgent);
      expect(errors).toContain('root.id: required field missing');
      expect(errors).toContain('root.owner_id: required field missing');
    });
  });

  describe('validateQuestion', () => {
    it('should accept a pending question row', () => {
      const question = {
        id: '7',
        run_id: '11111111-1111-4111-8111-111111111111',
        ticket_id: '42',
        project_id: '5',
        runtime_id: '3',
        kind: 'question',
        status: 'pending',
        prompt: 'Which helper?',
        answer: null,
      };
      expect(validateQuestion(question)).toHaveLength(0);
    });

    it('should reject an unknown kind or status', () => {
      const question = {
        id: '7',
        run_id: '11111111-1111-4111-8111-111111111111',
        ticket_id: '42',
        project_id: '5',
        kind: 'approval',
        status: 'waiting',
        prompt: 'x',
      };
      expect(validateQuestion(question).length).toBeGreaterThan(0);
    });
  });

  describe('validateNotification', () => {
    it('should accept a question notification', () => {
      const notification = {
        id: '1',
        user_id: '9',
        type: 'question',
        payload: { preview: 'Which helper?' },
        read_at: null,
      };
      expect(validateNotification(notification)).toHaveLength(0);
    });

    it('should accept a git_review notification', () => {
      const notification = {
        id: '2',
        user_id: '9',
        type: 'git_review',
        payload: {
          provider: 'forgejo',
          reviewUrl: 'https://git.example.test/team/app/pulls/5',
          state: 'changes_requested',
          action: 'submitted',
          reason: null,
        },
        read_at: null,
      };
      expect(validateNotification(notification)).toHaveLength(0);
    });

    it('should reject an unknown notification type', () => {
      const notification = {
        id: '1',
        user_id: '9',
        type: 'email',
        payload: {},
      };
      expect(validateNotification(notification).length).toBeGreaterThan(0);
    });
  });

  describe('validateApiResponseStrict', () => {    it('should not throw for valid API response', () => {
      const validResponse = {
        success: true,
        data: { id: '123', name: 'Test' },
      };
      expect(() => validateApiResponseStrict(validResponse)).not.toThrow();
    });

    it('should throw for response without success field', () => {
      const invalidResponse = {
        data: { id: '123', name: 'Test' },
      };
      expect(() => validateApiResponseStrict(invalidResponse)).toThrow('root.success: required field missing');
    });

    it('should throw for response without data field', () => {
      const invalidResponse = {
        success: true,
      };
      expect(() => validateApiResponseStrict(invalidResponse)).toThrow('root.data: required field missing');
    });

    it('should throw for non-object response', () => {
      expect(() => validateApiResponseStrict('string')).toThrow('root: response must be an object');
      expect(() => validateApiResponseStrict(null)).toThrow('root: response must be an object');
      expect(() => validateApiResponseStrict(123)).toThrow('root: response must be an object');
    });
  });

  describe('validateSchema', () => {
    it('should create a validator for User schema', () => {
      const validate = validateSchema('User');
      const validUser = {
        id: '1',
        name: 'John Doe',
        email: 'john@example.com',
        role: 'user',
        isActive: true,
      };
      expect(() => validate(validUser)).not.toThrow();
    });

    it('should throw for invalid User', () => {
      const validate = validateSchema('User');
      const invalidUser = { name: 'John' };
      expect(() => validate(invalidUser)).toThrow();
    });

    it('should create a validator for Ticket schema', () => {
      const validate = validateSchema('Ticket');
      const validTicket = {
        id: '1',
        title: 'Test',
        status: 'backlog',
        ownerId: '2',
        projectId: '3',
      };
      expect(() => validate(validTicket)).not.toThrow();
    });

    it('should throw for unknown schema', () => {
      expect(() => validateSchema('UnknownSchema')).toThrow('Unknown schema: UnknownSchema');
    });
  });

  describe('validateAndExtract', () => {
    it('should extract data when validation passes', () => {
      const data = { id: '1', name: 'Test', email: 'test@test.com', role: 'user', isActive: true };
      const result = validateAndExtract(data, validateUser, 'User');
      expect(result).toEqual(data);
    });

    it('should throw when validation fails', () => {
      const invalidData = { name: 'No ID' };
      expect(() => validateAndExtract(invalidData, validateUser, 'User')).toThrow();
    });
  });

  describe('validateGitWebhookDeliveryPage (fg-65)', () => {
    const page = {
      provider: 'forgejo',
      deliveries: [
        {
          id: '12',
          deliveryId: 'delivery-1',
          event: 'pull_request_review',
          action: 'submitted',
          outcome: 'applied',
          ticketId: '42',
          reviewNumber: 7,
          errorCode: null,
          eventAt: '2026-12-02T10:00:00.000Z',
          receivedAt: '2026-12-02T10:00:01.120Z',
          processedAt: null,
        },
      ],
      hasMore: false,
    };

    it('accepts a delivery page with nullable audit fields', () => {
      expect(validateGitWebhookDeliveryPage(page)).toEqual([]);
    });

    it('rejects an unknown outcome and a numeric delivery id', () => {
      const errors = validateGitWebhookDeliveryPage({
        ...page,
        deliveries: [{ ...page.deliveries[0], outcome: 'done', id: 12 }],
      });
      expect(errors.join('; ')).toContain('outcome');
      expect(errors.join('; ')).toContain('id');
    });
  });

  describe('validateWorkPlan / validateWorkTask / validateWorkHandoff (fg-40)', () => {
    it('accepts a bounded work plan and rejects unknown statuses', () => {
      const plan = {
        id: '11111111-1111-4111-8111-111111111111',
        project_id: '10',
        ticket_id: '42',
        version: 1,
        status: 'approved',
        checksum: 'a'.repeat(64),
        graph: { tasks: [] },
      };
      expect(validateWorkPlan(plan)).toHaveLength(0);
      expect(validateWorkPlan({ ...plan, status: 'weird' }).length).toBeGreaterThan(0);
      expect(validateWorkPlan({ ...plan, checksum: 'bad' }).length).toBeGreaterThan(0);
    });

    it('accepts a task row and rejects invalid roles/runtime roles', () => {
      const task = {
        id: '22222222-2222-4222-8222-222222222222',
        plan_id: '11111111-1111-4111-8111-111111111111',
        project_id: '10',
        ticket_id: '42',
        task_key: 't1',
        role: 'builder',
        runtime_role: 'worker',
        title: 'Build it',
        branch: 'vibecode/ticket-42/1/t1',
        status: 'running',
        attempts: 1,
        max_retries: 1,
        depends_on: [],
        write_scope: ['backend/**'],
        acceptance_checks: [],
      };
      expect(validateWorkTask(task)).toHaveLength(0);
      expect(validateWorkTask({ ...task, role: 'merger' }).length).toBeGreaterThan(0);
      expect(validateWorkTask({ ...task, runtime_role: 'merger' }).length).toBeGreaterThan(0);
      expect(validateWorkTask({ ...task, status: 'weird' }).length).toBeGreaterThan(0);
    });

    it('accepts a schema v1 handoff and rejects malformed fields', () => {
      const handoff = {
        schemaVersion: 1,
        taskId: '22222222-2222-4222-8222-222222222222',
        attempt: 1,
        role: 'builder',
        status: 'succeeded',
        planRef: { planId: '11111111-1111-4111-8111-111111111111', version: 1 },
        branch: 'vibecode/ticket-42/1/t1',
        headSha: 'abcdef1234567',
        diffSummary: { files: [] },
        verification: { passed: true, checks: [] },
        findings: [],
        decisions: [],
        residualRisks: [],
        openQuestions: [],
      };
      expect(validateWorkHandoff(handoff)).toHaveLength(0);
      expect(validateWorkHandoff({ ...handoff, schemaVersion: 2 }).length).toBeGreaterThan(0);
      expect(validateWorkHandoff({ ...handoff, role: 'merger' }).length).toBeGreaterThan(0);
      expect(validateWorkHandoff({ ...handoff, status: 'running' }).length).toBeGreaterThan(0);
    });

    it('fg-173 accepts bounded approval rows and rejects invalid scope/decision', () => {
      const approval = {
        id: '12',
        project_id: '10',
        ticket_id: '42',
        plan_id: '11111111-1111-4111-8111-111111111111',
        task_id: '22222222-2222-4222-8222-222222222222',
        plan_version: 1,
        attempt: 1,
        head_sha: 'abcdef1234567',
        scope_type: 'task',
        decision: 'approve',
        actor_id: '7',
        reason: 'reviewed head',
        checksum: 'a'.repeat(64),
        created_at: '2026-12-30T10:00:00.000Z',
      };
      expect(validateWorkApproval(approval)).toHaveLength(0);
      expect(validateWorkApproval({ ...approval, plan_id: null, task_id: null, head_sha: null, reason: null, created_at: null })).toHaveLength(0);
      expect(validateWorkApproval({ ...approval, scope_type: 'global' }).length).toBeGreaterThan(0);
      expect(validateWorkApproval({ ...approval, decision: 'maybe' }).length).toBeGreaterThan(0);
      expect(validateWorkApproval({ ...approval, actor_id: 7 }).length).toBeGreaterThan(0);
    });
  });

  describe('NFR1 validateQualityTrends (fg-171)', () => {
    const quality = {
      projectId: 5,
      generatedAt: '2026-12-30T00:00:00.000Z',
      range: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-30T00:00:00.000Z', days: 29 },
      filters: { limit: 50, profileId: null },
      evaluation: {
        instrumented: true, tableAvailable: true, totalRuns: 0,
        latest: null, runs: [], trend: [],
      },
      calibration: {
        instrumented: true, tableAvailable: true, runCount: 0,
        latest: null, latestMetrics: null, trend: [],
      },
      judge: {
        instrumented: false, tableAvailable: true, observed: 0,
        verdicts: { complete: null, incomplete: 0, failed: 0 },
        score: { samples: 0, average: null, min: null, max: null },
        phases: [], missingReasons: [], failureReasons: [], trend: [],
      },
      qa: {
        instrumented: true, tableAvailable: true, total: 0,
        verdicts: { pass: 0, fail: 0, partial: 0, error: 0 },
        rates: { pass: null, fail: null, partial: null, error: null },
        byProfile: [], byTicket: [], trend: [],
      },
    };

    it('accepts the quality trends contract and rejects malformed sections', () => {
      expect(validateQualityTrends(quality)).toHaveLength(0);
      const errors = validateQualityTrends({
        ...quality,
        evaluation: { ...quality.evaluation, runs: 'not-an-array' },
        qa: { ...quality.qa, total: 'zero' },
      });
      expect(errors.join('; ')).toContain('evaluation.runs');
      expect(errors.join('; ')).toContain('qa.total');
      expect(validateQualityTrends({ ...quality, judge: undefined }).join('; '))
        .toContain('judge');
    });
  });

  describe('validateProviderCredentialVersionList (fg-183)', () => {
    const version = {
      id: '11',
      credential_id: '1',
      version_number: 2,
      label: 'Rotated',
      provider_type: 'openai',
      base_url: null,
      api_key_masked: '***1234',
      model_info: [{ model: 'gpt-4o', display_name: 'GPT-4o' }],
      metadata: { action: 'rotated' },
      created_by: '7',
      actor_name: 'Owner',
      actor_email: 'owner@example.test',
      is_active: true,
      created_at: '2026-12-30T10:00:00.000Z',
    }

    it('accepts version metadata without secret fields', () => {
      expect(validateProviderCredentialVersionList([version])).toHaveLength(0);
    })

    it('rejects malformed rows and leaked secret fields', () => {
      expect(validateProviderCredentialVersionList({})).toContain(
        'root: expected array of credential versions'
      );
      const errors = validateProviderCredentialVersionList([
        { ...version, version_number: 'two', api_key_encrypted: 'ciphertext' },
      ]);
      expect(errors).toEqual(expect.arrayContaining([
        'versions[0].version_number: expected number, got string',
        'versions[0].api_key_encrypted: secret material must not be returned',
      ]));
    })
  });
});