jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
  },
}));

jest.mock('../services/ReadinessMetrics', () => ({
  increment: jest.fn(),
  observe: jest.fn(),
}));

const { pool } = require('../db');
const ReadinessEvaluator = require('../services/ReadinessEvaluator');
const TicketReadinessService = require('../services/TicketReadinessService');

const READY_DESCRIPTION = 'In scope: update the widget. Out of scope: billing. '
  + 'No material assumptions — deterministic readiness fixture for projection testing.';

function ticketRow(id, overrides = {}) {
  return {
    id,
    project_id: 1,
    title: `Ready ticket ${id}`,
    description: READY_DESCRIPTION,
    status: 'backlog',
    phase: 'assigned',
    priority: 'medium',
    template_schema: null,
    planning_status: 'completed',
    plan_approved_at: '2026-12-01T00:00:00.000Z',
    plan_approved_by: 1,
    ready_at: '2026-12-01T00:00:00.000Z',
    ready_by: 1,
    small_fix_at: '2026-12-01T00:00:00.000Z',
    small_fix_by: 1,
    small_fix_reason: 'Tiny deterministic fixture reason',
    readiness_override_at: null,
    readiness_override_by: null,
    readiness_override_reason: null,
    readiness_waived_codes: [],
    readiness_override_expires_at: null,
    readiness_grandfathered_at: null,
    readiness_requirement_ids: [],
    created_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function installDb({ tickets, planning = [], criteria = [], templates = [] }) {
  pool.query.mockImplementation(async (sql, params) => {
    const ids = (params?.[0] || []).map(String);
    if (String(sql).includes('SELECT * FROM tickets')) {
      return { rows: tickets.filter(row => ids.includes(String(row.id))) };
    }
    if (String(sql).includes('FROM ticket_planning')) {
      return {
        rows: planning.filter(row => ids.includes(String(row.ticket_id))),
      };
    }
    if (String(sql).includes('FROM ticket_acceptance_criteria')) {
      return {
        rows: criteria.filter(row => ids.includes(String(row.ticket_id))),
      };
    }
    if (String(sql).includes('FROM project_templates')) {
      return {
        rows: templates.filter(row => ids.includes(String(row.project_id))),
      };
    }
    return { rows: [] };
  });
}

const criteriaFor = ids => ids.map(id => ({ ticket_id: id, text: `Criterion ${id}` }));

describe('fg-175 FR3 readiness backlog projection', () => {
  const tickets = [
    ticketRow(1),
    ticketRow(2, {
      description: 'short',
      plan_approved_at: null,
      small_fix_reason: null,
      small_fix_at: null,
    }),
    ticketRow(3, {
      description: 'short',
      readiness_waived_codes: [
        'DESCRIPTION_TOO_SHORT', 'MISSING_SCOPE', 'MISSING_ASSUMPTIONS',
      ],
      readiness_override_expires_at: '2099-01-01T00:00:00.000Z',
    }),
    ticketRow(4, {
      description: 'short',
      readiness_waived_codes: [
        'DESCRIPTION_TOO_SHORT', 'MISSING_SCOPE', 'MISSING_ASSUMPTIONS',
      ],
      readiness_override_expires_at: '2020-01-01T00:00:00.000Z',
    }),
    ticketRow(5, {
      description: 'short',
      plan_approved_at: null,
      small_fix_reason: null,
      small_fix_at: null,
      readiness_grandfathered_at: '2026-11-01T00:00:00.000Z',
    }),
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
    installDb({ tickets, criteria: criteriaFor([1, 2, 3, 4, 5]) });
  });

  test('matches single-ticket eligibility incl. waivers, expiry and grandfathering', async () => {
    const batch = await TicketReadinessService.filterReadyForExecution([1, 2, 3, 4, 5]);
    expect(batch).toEqual([1, 3, 5]);

    for (const [id, expected] of [[1, true], [2, false], [3, true], [4, false], [5, true]]) {
      await expect(TicketReadinessService.isReadyForExecution(id)).resolves.toBe(expected);
    }

    const missing = await TicketReadinessService.filterReadyForExecution([1, 999]);
    expect(missing).toEqual([1]);
    await expect(TicketReadinessService.isReadyForExecution(999)).resolves.toBe(false);
  });

  test('preserves input ordering and skips evaluation for grandfathered tickets', async () => {
    const evaluateSpy = jest.spyOn(ReadinessEvaluator, 'evaluate');

    const ready = await TicketReadinessService.filterReadyForExecution([5, 1, 3]);

    expect(ready).toEqual([5, 1, 3]);
    expect(evaluateSpy).toHaveBeenCalledTimes(2);
    evaluateSpy.mockRestore();
  });

  test('uses a bounded query count independent of backlog size', async () => {
    await TicketReadinessService.filterReadyForExecution([1, 2, 3, 4, 5]);
    const manyQueries = pool.query.mock.calls.length;

    pool.query.mockClear();
    await TicketReadinessService.filterReadyForExecution([1]);
    const oneQueries = pool.query.mock.calls.length;

    expect(manyQueries).toBe(3);
    expect(oneQueries).toBe(3);
    const sqls = pool.query.mock.calls.map(([sql]) => String(sql));
    expect(sqls.every(sql => sql.includes('ANY($1::bigint[])'))).toBe(true);
    expect(sqls.some(sql => sql.includes('ticket_id = $1'))).toBe(false);
  });

  test('resolves custom templates in one bounded query and preserves file checks', async () => {
    const custom = ticketRow(6, {
      template_schema: 'custom',
      small_fix_reason: null,
      small_fix_at: null,
    });
    installDb({
      tickets: [custom],
      planning: [],
      criteria: criteriaFor([6]),
      templates: [{
        project_id: 1,
        name: 'custom',
        file_definitions: JSON.stringify([
          { key: '01_SPEC.md', required: true, requiredSections: [] },
        ]),
      }],
    });

    await expect(TicketReadinessService.filterReadyForExecution([6])).resolves.toEqual([]);
    expect(pool.query.mock.calls.length).toBe(4);

    installDb({
      tickets: [custom],
      planning: [{ ticket_id: 6, file_key: '01_SPEC.md', content: '# Spec' }],
      criteria: criteriaFor([6]),
      templates: [{
        project_id: 1,
        name: 'custom',
        file_definitions: JSON.stringify([
          { key: '01_SPEC.md', required: true, requiredSections: [] },
        ]),
      }],
    });

    await expect(TicketReadinessService.filterReadyForExecution([6])).resolves.toEqual([6]);
  });
});
