jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn().mockReturnValue({
      query: jest.fn(),
      release: jest.fn(),
    }),
  },
}));

jest.mock('../services/DependencyService', () => ({
  assertReady: jest.fn().mockResolvedValue({ ready: true }),
}));

jest.mock('../services/TicketReadinessService', () => ({
  assertReadyForExecution: jest.fn().mockResolvedValue({ ready: true }),
  emitBlocked: jest.fn().mockResolvedValue(undefined),
  refreshReadyState: jest.fn().mockResolvedValue(undefined),
  seedCriteriaFromPlanning: jest.fn().mockResolvedValue([]),
}));

jest.mock('../services/FixDispatchService', () => ({
  prepareManual: jest.fn().mockResolvedValue(null),
}));

jest.mock('../services/FixRequestService', () => ({
  createOrEnsureWithClient: jest.fn(),
}));

jest.mock('../services/RequirementTraceService', () => ({
  assertGate: jest.fn().mockResolvedValue({ allowed: true }),
}));

jest.mock('../services/TicketCompletionService', () => ({
  assertCanComplete: jest.fn().mockResolvedValue({ allowed: true }),
}));

jest.mock('../services/TicketPlanningService', () => ({
  applyTemplate: jest.fn().mockResolvedValue([]),
  upsertWithClient: jest.fn().mockResolvedValue(1),
  list: jest.fn().mockResolvedValue([]),
}));

const phaseService = require('../services/PhaseService');
const DependencyService = require('../services/DependencyService');
const TicketReadinessService = require('../services/TicketReadinessService');
const FixDispatchService = require('../services/FixDispatchService');
const FixRequestService = require('../services/FixRequestService');
const RequirementTraceService = require('../services/RequirementTraceService');
const TicketCompletionService = require('../services/TicketCompletionService');
const TicketPlanningService = require('../services/TicketPlanningService');
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  TraceabilityGateError,
  CompletionApprovalRequiredError,
} = require('../errors/HttpError');

describe('PhaseService', () => {
  const mockPool = require('../db').pool;

  beforeEach(() => {
    jest.clearAllMocks();
    FixDispatchService.prepareManual.mockResolvedValue(null);
    TicketCompletionService.assertCanComplete.mockResolvedValue({ allowed: true });
    TicketPlanningService.applyTemplate.mockResolvedValue([]);
    TicketPlanningService.upsertWithClient.mockResolvedValue(1);
    TicketPlanningService.list.mockResolvedValue([]);
    TicketReadinessService.seedCriteriaFromPlanning.mockResolvedValue([]);
    TicketReadinessService.refreshReadyState.mockResolvedValue(undefined);
  });

  describe('ALLOWED_TRANSITIONS', () => {
    test('should have all expected phases', () => {
      const expectedPhases = [
        'draft', 'planning', 'plan_approved', 'assigned',
        'in_progress', 'blocked', 'review', 'human_approval', 'done', 'deployed'
      ];
      for (const phase of expectedPhases) {
        expect(phaseService.ALLOWED_TRANSITIONS).toHaveProperty(phase);
      }
    });

    test('draft should only allow planning', () => {
      expect(phaseService.ALLOWED_TRANSITIONS.draft).toEqual(['planning']);
    });

    test('shares the canonical phase set with the API validator', () => {
      const { TICKET_PHASES } = require('../constants/ticketPhases');
      expect(Object.keys(phaseService.ALLOWED_TRANSITIONS)).toEqual([...TICKET_PHASES]);
    });

    test('only advertises canonical phase targets', () => {
      const { TICKET_PHASES } = require('../constants/ticketPhases');
      const targets = Object.values(phaseService.ALLOWED_TRANSITIONS).flat();
      expect(targets.filter((phase) => !TICKET_PHASES.includes(phase))).toEqual([]);
    });

    test('done should allow deployed and in_progress', () => {
      expect(phaseService.ALLOWED_TRANSITIONS.done).toEqual(['deployed', 'in_progress']);
    });

    test('deployed should only allow done', () => {
      expect(phaseService.ALLOWED_TRANSITIONS.deployed).toEqual(['done']);
    });
  });

  describe('getCurrentPhase', () => {
    test('should return current phase for existing ticket', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [{ phase: 'in_progress' }]
      });

      const phase = await phaseService.getCurrentPhase('ticket-123');
      expect(phase).toBe('in_progress');
      expect(mockPool.query).toHaveBeenCalledWith(
        'SELECT phase FROM tickets WHERE id = $1 AND deleted_at IS NULL',
        ['ticket-123']
      );
    });

    test('should default to draft when phase is null', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [{ phase: null }]
      });

      const phase = await phaseService.getCurrentPhase('ticket-456');
      expect(phase).toBe('draft');
    });

    test('should throw NotFoundError for non-existent ticket', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [] });

      await expect(phaseService.getCurrentPhase('nonexistent')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getAllowedNextPhases', () => {
    test('should return allowed next phases for current phase', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [{ phase: 'draft' }]
      });

      const allowed = await phaseService.getAllowedNextPhases('ticket-123');
      expect(allowed).toEqual(['planning']);
    });

    test('should return allowed next phases for in_progress', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [{ phase: 'in_progress' }]
      });

      const allowed = await phaseService.getAllowedNextPhases('ticket-123');
      expect(allowed).toContain('review');
      expect(allowed).toContain('blocked');
      expect(allowed).not.toContain('backlog');
    });

    test('should not advertise the status-only backlog target from review', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [{ phase: 'review' }]
      });

      const allowed = await phaseService.getAllowedNextPhases('ticket-123');
      expect(allowed).toEqual(['human_approval', 'in_progress']);
    });

    test('should throw NotFoundError for non-existent ticket', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [] });

      await expect(phaseService.getAllowedNextPhases('nonexistent')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getPhaseHistory', () => {
    test('should return phase history for ticket', async () => {
      const mockHistory = [
        { from_phase: null, to_phase: 'draft', actor_type: 'system', created_at: new Date() },
        { from_phase: 'draft', to_phase: 'planning', actor_type: 'human', created_at: new Date() },
        { from_phase: 'planning', to_phase: 'plan_approved', actor_type: 'human', created_at: new Date() },
      ];
      mockPool.query.mockResolvedValueOnce({ rows: mockHistory });

      const history = await phaseService.getPhaseHistory('ticket-123');
      expect(history).toHaveLength(3);
      expect(history[0].to_phase).toBe('draft');
      expect(history[2].to_phase).toBe('plan_approved');
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('FROM ticket_phases'),
        ['ticket-123']
      );
    });

    test('should return empty array when no history exists', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [] });

      const history = await phaseService.getPhaseHistory('ticket-999');
      expect(history).toEqual([]);
    });
  });

  describe('reconcileToReview', () => {
    test('moves a status=review ticket from draft to review and records the actor', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', status: 'review', phase: 'draft' }] })
          .mockResolvedValueOnce({}) // UPDATE
          .mockResolvedValueOnce({}) // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.reconcileToReview('ticket-1', 'agent', 3);

      expect(result).toEqual({
        ticketId: 'ticket-1',
        fromPhase: 'draft',
        toPhase: 'review',
        status: 'review',
        idempotent: false,
      });
      const updateCall = mockClient.query.mock.calls.find(call =>
        call[0].includes('UPDATE tickets SET phase'));
      expect(updateCall[1]).toEqual(['review', 'ticket-1']);
      const insertCall = mockClient.query.mock.calls.find(call =>
        call[0].includes('INSERT INTO ticket_phases'));
      expect(insertCall[1].slice(0, 4)).toEqual(['ticket-1', 'draft', 'agent', '3']);
      expect(JSON.parse(insertCall[1][4])).toEqual({ source: 'reviewer_reconcile' });
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    });

    test('is idempotent when the phase is already review', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', status: 'review', phase: 'review' }] })
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.reconcileToReview('ticket-1');

      expect(result).toMatchObject({
        fromPhase: 'review',
        toPhase: 'review',
        idempotent: true,
      });
      expect(mockClient.query.mock.calls.some(call =>
        String(call[0]).includes('INSERT INTO ticket_phases'))).toBe(false);
    });

    test('refuses a ticket whose status is not review', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', status: 'in_progress', phase: 'draft' }] }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      await expect(phaseService.reconcileToReview('ticket-1'))
        .rejects.toThrow(ConflictError);
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });

    test('refuses approval and terminal phases', async () => {
      for (const phase of ['human_approval', 'done', 'deployed', 'blocked']) {
        const mockClient = {
          query: jest.fn()
            .mockResolvedValueOnce({}) // BEGIN
            .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', status: 'review', phase }] }),
          release: jest.fn(),
        };
        mockPool.connect.mockReturnValue(mockClient);

        await expect(phaseService.reconcileToReview('ticket-1'))
          .rejects.toThrow(ConflictError);
      }
    });

    test('throws NotFoundError for a missing ticket', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [] }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      await expect(phaseService.reconcileToReview('missing'))
        .rejects.toThrow(NotFoundError);
    });
  });

  describe('reconcileMerged (fg-151 FR4)', () => {
    it.each(['review', 'in_progress'])('moves a provider-merged ticket from %s to done with prior phase history', async (phase) => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', status: 'review', phase }] })
          .mockResolvedValueOnce({}) // UPDATE
          .mockResolvedValueOnce({}) // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.reconcileMerged('ticket-1', {
        actorType: 'human',
        actorId: 7,
        metadata: { source: 'external_merge_reconcile', externalMerge: true },
      });

      expect(result).toEqual({
        ticketId: 'ticket-1',
        fromPhase: phase,
        toPhase: 'done',
        status: 'done',
        idempotent: false,
      });
      const updateCall = mockClient.query.mock.calls.find(call =>
        String(call[0]).includes("UPDATE tickets SET phase = 'done'"));
      expect(updateCall[1]).toEqual(['ticket-1']);
      const insertCall = mockClient.query.mock.calls.find(call =>
        call[0].includes('INSERT INTO ticket_phases'));
      expect(insertCall[1].slice(0, 4)).toEqual(['ticket-1', phase, 'human', '7']);
      expect(JSON.parse(insertCall[1][4])).toMatchObject({
        source: 'external_merge_reconcile',
        externalMerge: true,
      });
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    });

    it('is idempotent when the ticket is already done', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', status: 'done', phase: 'done' }] })
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      await expect(phaseService.reconcileMerged('ticket-1')).resolves.toMatchObject({
        fromPhase: 'done',
        toPhase: 'done',
        idempotent: true,
      });
      expect(mockClient.query.mock.calls.some(call =>
        String(call[0]).includes('INSERT INTO ticket_phases'))).toBe(false);
    });
  });

  describe('transition', () => {
    test('should successfully transition from draft to planning', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'draft' }] })
          .mockResolvedValueOnce({})  // UPDATE
          .mockResolvedValueOnce({})  // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition('ticket-1', 'planning', 'human', 'user-1', { reason: 'starting planning' });

      expect(result).toEqual({
        ticketId: 'ticket-1',
        fromPhase: 'draft',
        toPhase: 'planning',
        status: 'backlog',
      });
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    });

    test('should update status when phase changes', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'assigned' }] })
          .mockResolvedValueOnce({})  // UPDATE
          .mockResolvedValueOnce({})  // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      await phaseService.transition('ticket-1', 'in_progress', 'human', 'user-1');

      const updateCall = mockClient.query.mock.calls.find(call =>
        call[0].includes('UPDATE tickets SET phase')
      );
      expect(updateCall[1]).toEqual(['in_progress', 'in_progress', 'ticket-1']);
    });

    test('should have PHASE_TO_STATUS mapping', () => {
      const mapping = phaseService.getPhaseToStatus();
      expect(mapping.draft).toBe('backlog');
      expect(mapping.in_progress).toBe('in_progress');
      expect(mapping.review).toBe('review');
      expect(mapping.done).toBe('done');
      expect(mapping.deployed).toBe('done');
    });

    test('should throw ValidationError for invalid transition', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'draft' }] }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      await expect(
        phaseService.transition('ticket-1', 'review', 'human', 'user-1')
      ).rejects.toThrow(ValidationError);
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });

    test('should throw NotFoundError when ticket does not exist', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [] }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      await expect(
        phaseService.transition('nonexistent', 'planning', 'human', 'user-1')
      ).rejects.toThrow(NotFoundError);
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });

    test('should log transition with metadata', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'in_progress' }] })
          .mockResolvedValueOnce({})  // UPDATE
          .mockResolvedValueOnce({})  // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const metadata = { reason: 'code review requested', reviewer: 'admin-1' };
      await phaseService.transition('ticket-1', 'review', 'agent', 'agent-1', metadata);

      const insertCall = mockClient.query.mock.calls.find(call =>
        call[0].includes('INSERT INTO ticket_phases')
      );
      expect(insertCall).toBeDefined();
      expect(insertCall[1][4]).toBe('agent-1');
    });

    test('should handle blocked phase transition', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'in_progress' }] })
          .mockResolvedValueOnce({})  // UPDATE
          .mockResolvedValueOnce({})  // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition('ticket-1', 'blocked', 'agent', 'agent-1');
      expect(result.toPhase).toBe('blocked');
      expect(DependencyService.assertReady).toHaveBeenCalledWith('ticket-1', {
        client: mockClient,
        lock: true,
        action: 'phase_transition:blocked',
      });
      expect(TicketReadinessService.assertReadyForExecution).toHaveBeenCalledWith(
        'ticket-1',
        expect.objectContaining({ toStatus: 'in_progress', toPhase: 'blocked' })
      );
    });

    test('should handle legacy deployed -> done without gating because status is already done', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'deployed', status: 'done' }] })
          .mockResolvedValueOnce({})  // UPDATE
          .mockResolvedValueOnce({})  // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition('ticket-1', 'done', 'human', 'user-1');
      expect(result.toPhase).toBe('done');
      expect(TicketCompletionService.assertCanComplete).not.toHaveBeenCalled();
    });

    test('gates human_approval -> done on the completion service and rolls back', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [{ id: 'ticket-1', phase: 'human_approval', status: 'review' }],
          })
          .mockResolvedValueOnce({}), // ROLLBACK
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);
      TicketCompletionService.assertCanComplete.mockRejectedValueOnce(
        new CompletionApprovalRequiredError({})
      );

      await expect(
        phaseService.transition('ticket-1', 'done', 'human', 'user-1')
      ).rejects.toBeInstanceOf(CompletionApprovalRequiredError);

      expect(TicketCompletionService.assertCanComplete).toHaveBeenCalledWith(
        'ticket-1', { db: mockClient }
      );
      expect(mockClient.query.mock.calls.some(
        ([sql]) => String(sql).includes('UPDATE tickets') || String(sql).includes('INSERT INTO ticket_phases')
      )).toBe(false);
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });

    test('allows the merge path to skip the completion gate explicitly', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({
            rows: [{ id: 'ticket-1', phase: 'human_approval', status: 'review' }],
          })
          .mockResolvedValueOnce({}) // UPDATE
          .mockResolvedValueOnce({}) // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      await phaseService.transition(
        'ticket-1', 'done', 'human', 'user-1', { mergeCommitSha: 'abc' },
        { skipCompletionGate: true }
      );

      expect(TicketCompletionService.assertCanComplete).not.toHaveBeenCalled();
    });

    test('persists draft title, description and priority metadata on draft -> planning', async () => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          if (String(sql).includes('SELECT * FROM tickets')) {
            return { rows: [{ id: 'ticket-1', phase: 'draft', status: 'backlog' }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition(
        'ticket-1',
        'planning',
        'human',
        'user-1',
        { title: ' Updated title ', description: 'Updated description', priority: 'high' }
      );

      expect(result).toMatchObject({ fromPhase: 'draft', toPhase: 'planning', status: 'backlog' });
      const update = mockClient.query.mock.calls.find(([sql]) =>
        String(sql).includes('UPDATE tickets SET title = $1'));
      expect(update[1]).toEqual(['Updated title', 'Updated description', 'high', 'ticket-1']);
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    });

    test('applies template and saves content metadata on planning -> plan_approved', async () => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          if (String(sql).includes('SELECT * FROM tickets')) {
            return { rows: [{ id: 'ticket-1', phase: 'planning', status: 'backlog' }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);
      mockPool.query.mockResolvedValueOnce({ rows: [{ role: 'super_admin' }] });

      const result = await phaseService.transition(
        'ticket-1',
        'plan_approved',
        'human',
        'user-1',
        { template: 'simple', content: '# Plan Notes' }
      );

      expect(result).toMatchObject({ fromPhase: 'planning', toPhase: 'plan_approved' });
      expect(TicketPlanningService.applyTemplate).toHaveBeenCalledWith(
        'ticket-1', 'simple', 'user-1', 'member', { client: mockClient }
      );
      expect(TicketPlanningService.upsertWithClient).toHaveBeenCalledWith(
        mockClient, 'ticket-1', 'planning.md', '# Plan Notes', 'user-1'
      );
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockPool.query).toHaveBeenCalledWith(
        'SELECT role FROM users WHERE id = $1', ['user-1']
      );
      expect(TicketPlanningService.list).toHaveBeenCalledWith('ticket-1', 'user-1');
      expect(TicketReadinessService.seedCriteriaFromPlanning).toHaveBeenCalledWith(
        'ticket-1', {}, expect.objectContaining({
          type: 'user', userId: 'user-1', role: 'super_admin',
        })
      );
      expect(TicketReadinessService.refreshReadyState).toHaveBeenCalledWith(
        'ticket-1', expect.objectContaining({
          type: 'user', userId: 'user-1', role: 'super_admin',
        })
      );
      expect(mockClient.release.mock.invocationCallOrder[0])
        .toBeLessThan(TicketPlanningService.list.mock.invocationCallOrder[0]);
    });

    test('ignores draft metadata edits from agent callers', async () => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          if (String(sql).includes('SELECT * FROM tickets')) {
            return { rows: [{ id: 'ticket-1', phase: 'draft', status: 'backlog' }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition(
        'ticket-1', 'planning', 'agent', 'agent-1', { title: 'Spoofed title' }
      );

      expect(result.toPhase).toBe('planning');
      expect(mockClient.query.mock.calls.some(([sql]) =>
        String(sql).includes('UPDATE tickets SET title'))).toBe(false);
    });

    test('ignores template/content metadata edits from agent callers', async () => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          if (String(sql).includes('SELECT * FROM tickets')) {
            return { rows: [{ id: 'ticket-1', phase: 'planning', status: 'backlog' }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition(
        'ticket-1', 'plan_approved', 'agent', 'agent-1',
        { template: 'simple', content: '# Spoofed notes' }
      );

      expect(result.toPhase).toBe('plan_approved');
      expect(TicketPlanningService.applyTemplate).not.toHaveBeenCalled();
      expect(TicketPlanningService.upsertWithClient).not.toHaveBeenCalled();
      expect(TicketPlanningService.list).not.toHaveBeenCalled();
    });

    test('rolls back the phase transition when template application fails', async () => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          if (String(sql).includes('SELECT * FROM tickets')) {
            return { rows: [{ id: 'ticket-1', phase: 'planning', status: 'backlog' }] };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);
      TicketPlanningService.applyTemplate.mockRejectedValueOnce(new Error('template missing'));

      await expect(
        phaseService.transition('ticket-1', 'plan_approved', 'human', 'user-1', { template: 'missing' })
      ).rejects.toThrow('template missing');

      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.query.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO ticket_phases'))).toBe(false);
    });

    test('manual request-changes hands the transition to the fix service', async () => {
      const branchResolution = {
        branch: 'feat/fix', reviewedSha: 'a'.repeat(40), round: 1,
      };
      FixDispatchService.prepareManual.mockResolvedValueOnce({
        feedback: 'fix the empty state',
        branchResolution,
      });
      const request = { id: 'req-1', state: 'queued' };
      FixRequestService.createOrEnsureWithClient.mockResolvedValueOnce({
        request, created: true,
      });
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 42, phase: 'review' }] })
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition(
        42,
        'in_progress',
        'human',
        'user-1',
        { action: 'changes_requested', reason: 'fix the empty state' }
      );

      const metadata = { action: 'changes_requested', reason: 'fix the empty state' };
      expect(FixRequestService.createOrEnsureWithClient).toHaveBeenCalledWith(
        mockClient,
        42,
        { feedback: 'fix the empty state' },
        {
          db: mockClient,
          actorId: 'user-1',
          branchResolution,
          phaseMetadata: metadata,
        }
      );
      expect(result).toEqual({
        ticketId: 42,
        fromPhase: 'review',
        toPhase: 'in_progress',
        status: 'in_progress',
        fixRequest: request,
        created: true,
      });
      expect(mockClient.query.mock.calls.some(
        ([sql]) => String(sql).includes('UPDATE tickets SET phase'))).toBe(false);
    });

    test('surfaces an already-queued request without duplicating it', async () => {
      const existing = { id: 'req-9', state: 'queued' };
      FixDispatchService.prepareManual.mockResolvedValueOnce({
        feedback: 'fix it', existing,
      });
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 42, phase: 'review' }] })
          .mockResolvedValueOnce({}) // UPDATE
          .mockResolvedValueOnce({}) // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition(
        42, 'in_progress', 'human', 'user-1', { reason: 'retry' });

      expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
      expect(result.fixRequest).toEqual(existing);
      expect(result.created).toBe(false);
    });

    test('keeps the plain transition when dispatch is off', async () => {
      // prepareManual is null in beforeEach, i.e. `off` or no feedback.
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({}) // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 42, phase: 'review' }] })
          .mockResolvedValueOnce({}) // UPDATE
          .mockResolvedValueOnce({}) // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition(
        42, 'in_progress', 'human', 'user-1', { reason: 'legacy request changes' });

      expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('fixRequest');
    });

    test('should handle reopen from done to in_progress', async () => {
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce({})  // BEGIN
          .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'done' }] })
          .mockResolvedValueOnce({})  // UPDATE
          .mockResolvedValueOnce({})  // INSERT
          .mockResolvedValueOnce({}), // COMMIT
        release: jest.fn(),
      };
      mockPool.connect.mockReturnValue(mockClient);

      const result = await phaseService.transition('ticket-1', 'in_progress', 'human', 'user-1');
      expect(result.toPhase).toBe('in_progress');
      expect(DependencyService.assertReady).toHaveBeenCalledWith('ticket-1', {
        client: mockClient,
        lock: true,
        action: 'phase_transition:in_progress',
      });
    });
  });

  describe('removed dead gate helpers (FLOW-8)', () => {
    test('getGateStatus and isBacklogCompatible stay removed', () => {
      expect(phaseService.getGateStatus).toBeUndefined();
      expect(phaseService.isBacklogCompatible).toBeUndefined();
      expect(phaseService.BACKLOG_COMPATIBLE_PHASES).toBeUndefined();
    });
  });

  describe('applyTransition (fg-32d2a)', () => {
    test('applies a transition with the caller transaction and history row', async () => {
      const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };

      const result = await phaseService.applyTransition(
        client,
        { id: 'ticket-1', phase: 'in_progress' },
        'review',
        { actorType: 'agent', actorId: '3', metadata: { reason: 'fix_completed' } }
      );

      expect(result).toEqual({
        fromPhase: 'in_progress',
        toPhase: 'review',
        status: 'review',
      });
      const update = client.query.mock.calls.find(call =>
        String(call[0]).includes('UPDATE tickets'));
      expect(update[1]).toEqual(['review', 'review', 'ticket-1']);
      expect(String(update[0])).not.toContain('reviewed_sha');
      const history = client.query.mock.calls.find(call =>
        String(call[0]).includes('INSERT INTO ticket_phases'));
      expect(history[1].slice(0, 3)).toEqual(['ticket-1', 'in_progress', 'review']);
      expect(history[1][4]).toBe('3');
      expect(JSON.parse(history[1][5])).toEqual({ reason: 'fix_completed' });
    });

    test('refuses to enter execution without the readiness gate', async () => {
      const client = { query: jest.fn() };

      await expect(phaseService.applyTransition(
        client,
        { id: 'ticket-1', phase: 'assigned' },
        'in_progress'
      )).rejects.toThrow(ValidationError);
      expect(client.query).not.toHaveBeenCalled();
    });

    test('refuses a transition the phase does not allow', async () => {
      const client = { query: jest.fn() };

      await expect(phaseService.applyTransition(
        client,
        { id: 'ticket-1', phase: 'draft' },
        'review'
      )).rejects.toThrow(ValidationError);
      expect(client.query).not.toHaveBeenCalled();
    });

    test('gates direct applyTransition callers entering done after validating the transition', async () => {
      const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
      TicketCompletionService.assertCanComplete.mockRejectedValueOnce(
        new CompletionApprovalRequiredError({})
      );

      await expect(phaseService.applyTransition(
        client,
        { id: 'ticket-1', phase: 'human_approval', status: 'review' },
        'done'
      )).rejects.toBeInstanceOf(CompletionApprovalRequiredError);
      expect(TicketCompletionService.assertCanComplete).toHaveBeenCalledWith(
        'ticket-1', { db: client }
      );
      expect(client.query).not.toHaveBeenCalled();

      TicketCompletionService.assertCanComplete.mockClear();
      await expect(phaseService.applyTransition(
        client,
        { id: 'ticket-1', phase: 'draft', status: 'backlog' },
        'done'
      )).rejects.toThrow(ValidationError);
      expect(TicketCompletionService.assertCanComplete).not.toHaveBeenCalled();
    });

    test('legacy deployed -> done skips the completion gate in applyTransition when status is done', async () => {
      const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };

      const result = await phaseService.applyTransition(
        client,
        { id: 'ticket-1', phase: 'deployed', status: 'done' },
        'done'
      );

      expect(result).toMatchObject({ fromPhase: 'deployed', toPhase: 'done', status: 'done' });
      expect(TicketCompletionService.assertCanComplete).not.toHaveBeenCalled();
    });
  });
});

describe('fg-51 requirement trace gate', () => {
  const tracePool = require('../db').pool;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('review -> human_approval checks the snapshot at the reviewed SHA', async () => {
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'review', reviewed_sha: 'abc123', status: 'review' }] })
        .mockResolvedValueOnce({}) // UPDATE
        .mockResolvedValueOnce({}) // INSERT
        .mockResolvedValueOnce({}), // COMMIT
      release: jest.fn(),
    };
    tracePool.connect.mockReturnValue(mockClient);

    await phaseService.transition('ticket-1', 'human_approval', 'human', 'user-1');

    expect(RequirementTraceService.assertGate).toHaveBeenCalledTimes(1);
    expect(RequirementTraceService.assertGate).toHaveBeenCalledWith('ticket-1', expect.objectContaining({
      sha: 'abc123',
      actor: expect.objectContaining({ type: 'user', userId: 'user-1' }),
      db: mockClient,
    }));
  });

  test('applyTransition gates human_approval for callers outside transition()', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };

    await phaseService.applyTransition(
      client,
      { id: 'ticket-1', phase: 'review', reviewed_sha: 'abc123' },
      'human_approval',
      { actorType: 'agent', actorId: '3' }
    );

    expect(RequirementTraceService.assertGate).toHaveBeenCalledTimes(1);
    expect(RequirementTraceService.assertGate).toHaveBeenCalledWith('ticket-1', expect.objectContaining({
      sha: 'abc123',
      actor: expect.objectContaining({ type: 'agent', agentId: '3' }),
      db: client,
    }));
  });

  test('a first review falls back to the latest completed approving primary attempt SHA', async () => {
    const client = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ reviewed_sha: 'def4567' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] }),
    };

    await phaseService.applyTransition(
      client,
      { id: 'ticket-1', phase: 'review', reviewed_sha: null },
      'human_approval',
      { actorType: 'human', actorId: 'user-1' }
    );

    expect(RequirementTraceService.assertGate).toHaveBeenCalledWith('ticket-1', expect.objectContaining({
      sha: 'def4567',
    }));
    const attemptQuery = client.query.mock.calls[0][0];
    expect(attemptQuery).toContain("verdict = 'approve'");
    expect(attemptQuery).toContain("review_pass = 'primary'");
    const update = client.query.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE tickets'));
    expect(update[1]).toEqual(['human_approval', 'review', 'def4567', 'ticket-1']);
  });

  test('uses an explicit approved attempt SHA ahead of a stale ticket snapshot', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const explicitSha = 'b'.repeat(40);

    await phaseService.applyTransition(
      client,
      { id: 'ticket-1', phase: 'review', reviewed_sha: 'a'.repeat(40) },
      'human_approval',
      { actorType: 'agent', actorId: '3', reviewedSha: explicitSha }
    );

    expect(RequirementTraceService.assertGate).toHaveBeenCalledWith(
      'ticket-1',
      expect.objectContaining({ sha: explicitSha })
    );
    expect(client.query.mock.calls.some(([sql]) =>
      String(sql).includes('FROM ticket_review_attempts'))).toBe(false);
    const update = client.query.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE tickets'));
    expect(update[1]).toEqual(['human_approval', 'review', explicitSha, 'ticket-1']);
  });

  test('an enforce rejection aborts the transition and rolls back', async () => {
    const blocked = new TraceabilityGateError('gaps', { gaps: 2 });
    RequirementTraceService.assertGate.mockRejectedValueOnce(blocked);
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'review', reviewed_sha: 'abc123' }] })
        .mockResolvedValueOnce({}), // ROLLBACK
      release: jest.fn(),
    };
    tracePool.connect.mockReturnValue(mockClient);

    await expect(phaseService.transition('ticket-1', 'human_approval', 'human', 'user-1')).rejects.toBe(blocked);
    expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClient.query).not.toHaveBeenCalledWith('COMMIT');
  });
});

describe('PhaseService archived ticket guard (UX-3 review)', () => {
  const mockPool = require('../db').pool;

  beforeEach(() => {
    jest.clearAllMocks();
    FixDispatchService.prepareManual.mockResolvedValue(null);
  });

  test('transition refuses an archived ticket and rolls back before writing', async () => {
    const client = {
      query: jest.fn(async (sql) => {
        if (String(sql) === 'BEGIN') return {};
        if (String(sql).includes('SELECT * FROM tickets')) {
          return { rows: [{ id: 'ticket-1', phase: 'done', status: 'done', archived_at: new Date() }] };
        }
        if (String(sql) === 'ROLLBACK') return {};
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    mockPool.connect.mockReturnValue(client);

    await expect(
      phaseService.transition('ticket-1', 'in_progress', 'human', 'user-1')
    ).rejects.toThrow('Archived tickets must be restored before changing phase');

    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(client.query.mock.calls.some(([sql]) =>
      String(sql).includes('INSERT INTO ticket_phases'))).toBe(false);
    expect(TicketCompletionService.assertCanComplete).not.toHaveBeenCalled();
  });

  test('applyTransition refuses an archived locked row', async () => {
    const client = { query: jest.fn() };
    const ticket = {
      id: 'ticket-1',
      phase: 'done',
      status: 'done',
      archived_at: new Date(),
    };

    await expect(
      phaseService.applyTransition(client, ticket, 'in_progress', {
        actorType: 'human',
        actorId: 'user-1',
      })
    ).rejects.toThrow('Archived tickets must be restored before changing phase');

    expect(client.query).not.toHaveBeenCalled();
  });
});

describe('fg-159 QA lifecycle hooks', () => {
  const QaVerificationService = require('../services/QaVerificationService');

  test('enqueues QA when a phase transition enters review', async () => {
    const enqueue = jest.spyOn(QaVerificationService, 'enqueueForTicket')
      .mockResolvedValue(null);
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'in_progress', status: 'in_progress' }] })
        .mockResolvedValueOnce({}) // UPDATE
        .mockResolvedValueOnce({}) // INSERT
        .mockResolvedValueOnce({}), // COMMIT
      release: jest.fn(),
    };
    require('../db').pool.connect.mockReturnValueOnce(mockClient);

    await phaseService.transition('ticket-1', 'review', 'agent', 'agent-1');

    expect(enqueue).toHaveBeenCalledWith('ticket-1');
    enqueue.mockRestore();
  });

  test('enqueues QA when the reviewer reconciles phase to review', async () => {
    const enqueue = jest.spyOn(QaVerificationService, 'enqueueForTicket')
      .mockResolvedValue(null);
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'draft', status: 'review' }] })
        .mockResolvedValueOnce({}) // UPDATE
        .mockResolvedValueOnce({}) // INSERT
        .mockResolvedValueOnce({}), // COMMIT
      release: jest.fn(),
    };
    require('../db').pool.connect.mockReturnValueOnce(mockClient);

    await phaseService.reconcileToReview('ticket-1', 'agent', 'agent-1');

    expect(enqueue).toHaveBeenCalledWith('ticket-1');
    enqueue.mockRestore();
  });

  test('enqueues QA on an idempotent already-review reconciliation', async () => {
    const enqueue = jest.spyOn(QaVerificationService, 'enqueueForTicket')
      .mockResolvedValue(null);
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'review', status: 'review' }] })
        .mockResolvedValueOnce({}), // COMMIT
      release: jest.fn(),
    };
    require('../db').pool.connect.mockReturnValueOnce(mockClient);

    const result = await phaseService.reconcileToReview('ticket-1', 'agent', 'agent-1');

    expect(result).toMatchObject({ toPhase: 'review', idempotent: true });
    expect(enqueue).toHaveBeenCalledWith('ticket-1');
    enqueue.mockRestore();
  });

  test('cancels queued QA when a ticket leaves review for human approval', async () => {
    const cancel = jest.spyOn(QaVerificationService, 'cancelForTicket')
      .mockResolvedValue([]);
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'ticket-1', phase: 'review', status: 'review' }] })
        .mockResolvedValueOnce({}) // UPDATE
        .mockResolvedValueOnce({}) // INSERT
        .mockResolvedValueOnce({}), // COMMIT
      release: jest.fn(),
    };
    require('../db').pool.connect.mockReturnValueOnce(mockClient);

    await phaseService.transition('ticket-1', 'human_approval', 'reviewer', 'agent-1', null, {
      reviewedSha: 'a'.repeat(40),
    });

    expect(cancel).toHaveBeenCalledWith('ticket-1', 'ticket_not_review');
    cancel.mockRestore();
  });
});
