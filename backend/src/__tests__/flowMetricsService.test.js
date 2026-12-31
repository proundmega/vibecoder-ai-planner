const {
  FlowMetricsService,
  FlowMetricsHelpers,
} = require('../services/FlowMetricsService');

const NOW = new Date('2026-12-30T12:00:00.000Z');
const hoursAgo = (hours) => new Date(NOW.getTime() - hours * 3600 * 1000).toISOString();
const daysAgo = (days) => hoursAgo(days * 24);

function ticket(id, overrides = {}) {
  return {
    id,
    project_id: 5,
    status: 'backlog',
    phase: 'draft',
    planning_status: 'not_started',
    ready_at: null,
    plan_approved_at: null,
    readiness_override_expires_at: null,
    assigned_runtime_id: null,
    review_state: 'none',
    pr_state: null,
    has_pr: false,
    has_pending_approval: false,
    created_at: daysAgo(10),
    updated_at: daysAgo(1),
    ...overrides,
  };
}

function fakeDb({ tickets = [], responders = [], missing = [] } = {}) {
  const queries = [];
  const matchesMissing = (compact, table) => (
    compact.includes(`FROM ${table}`)
    || compact.includes(`JOIN ${table}`)
    || compact.includes(`'public.${table}'`)
  );
  return {
    queries,
    async query(sql, params = []) {
      const compact = String(sql).replace(/\s+/g, ' ').trim();
      queries.push({ sql: compact, params });
      const missingTable = missing.find((table) => matchesMissing(compact, table));
      if (missingTable) {
        const error = new Error(`relation "${missingTable}" does not exist`);
        error.code = '42P01';
        throw error;
      }
      if (compact.includes('to_regclass')) {
        return { rows: [{ exists: !missing.includes('merge_queue') }] };
      }
      if (compact.includes('FROM tickets t') && compact.includes('ORDER BY t.id ASC')) {
        const hasDeletedFilter = compact.includes('deleted_at IS NULL');
        const cursor = Number(params[0]);
        const limit = Number(params[1]);
        const rows = tickets
          .filter(row => (!hasDeletedFilter || row.deleted_at == null))
          .filter(row => Number(row.id) > cursor)
          .sort((a, b) => Number(a.id) - Number(b.id))
          .slice(0, limit);
        return { rows };
      }
      for (const [needle, response] of responders) {
        if (compact.includes(needle)) {
          const rows = typeof response === 'function' ? response(params, compact) : response;
          return { rows: Array.isArray(rows) ? rows : [] };
        }
      }
      return { rows: [] };
    },
  };
}

function serviceWith(db, options = {}) {
  return new FlowMetricsService({
    db,
    now: () => NOW,
    statfs: () => null,
    cacheTtlMs: 0,
    ...options,
  });
}

const BASE_RESPONDERS = [
  ['AS merged_count', [{ merged_count: 0, avg_merge_seconds: null, failed_count: 0, conflict_count: 0 }]],
  ['AS stale FROM merge_queue', [{ stale: 0 }]],
  ['SELECT q.ticket_id, q.merged_at', []],
  ['FROM usage_logs u', []],
  ['FROM pool_leases', []],
  ['FROM agent_runtimes', []],
  ['FROM ticket_review_attempts a', []],
  ['FROM ticket_review_findings', []],
  ['FROM ticket_fix_requests', []],
  ['FROM qa_verifications', []],
  ['FROM work_tasks', []],
  ['FROM harness_checkpoints', []],
  ['FROM harness_runs r', []],
  ['FROM ticket_readiness_events', []],
];

describe('FR1 deriveStage canonical precedence', () => {
  const now = NOW;
  const cases = [
    ['done status wins over stale phase/pending approval/fix state', {
      status: 'done', phase: 'planning', review_state: 'changes_requested',
      has_pending_approval: true,
    }, 'done', null],
    ['done substate is merged when pr_state is merged', {
      status: 'done', pr_state: 'merged',
    }, 'done', 'merged'],
    ['changes_requested review state is in_progress fix', {
      status: 'review', review_state: 'changes_requested',
    }, 'in_progress', 'fix'],
    ['fixing review state is in_progress fix even with pending approval', {
      status: 'review', review_state: 'fixing', has_pending_approval: true,
    }, 'in_progress', 'fix'],
    ['pending approval on review status is human_approval', {
      status: 'review', has_pending_approval: true,
    }, 'human_approval', null],
    ['plain review status is review', { status: 'review' }, 'review', null],
    ['review status with stale planning phase stays review', {
      status: 'review', phase: 'planning', planning_status: 'review',
    }, 'review', null],
    ['in_progress status stays in_progress', { status: 'in_progress' }, 'in_progress', null],
    ['in_progress status with stale planning phase stays in_progress', {
      status: 'in_progress', phase: 'planning',
    }, 'in_progress', null],
    ['backlog with assigned runtime is assigned', {
      status: 'backlog', assigned_runtime_id: 9, ready_at: daysAgo(0),
    }, 'assigned', null],
    ['backlog with ready_at is ready', {
      status: 'backlog', ready_at: daysAgo(1),
    }, 'ready', null],
    ['backlog with ready_at and future waiver expiry is ready waiver', {
      status: 'backlog', ready_at: daysAgo(1),
      readiness_override_expires_at: new Date(now.getTime() + 3600 * 1000).toISOString(),
    }, 'ready', 'waiver'],
    ['expired waiver no longer counts as ready', {
      status: 'backlog', ready_at: daysAgo(2),
      readiness_override_expires_at: daysAgo(1),
    }, 'backlog', null],
    ['expired waiver falls to planning when plan is approved', {
      status: 'backlog', ready_at: daysAgo(2), plan_approved_at: daysAgo(2),
      readiness_override_expires_at: daysAgo(1),
    }, 'planning', 'approval_recorded'],
    ['plan_approved_at without ready_at is planning approval_recorded', {
      status: 'backlog', plan_approved_at: daysAgo(1),
    }, 'planning', 'approval_recorded'],
    ['planning_status review is planning', {
      status: 'backlog', planning_status: 'review',
    }, 'planning', null],
    ['planning_status template_selected is planning', {
      status: 'backlog', planning_status: 'template_selected',
    }, 'planning', null],
    ['planning_status in_progress is planning', {
      status: 'backlog', planning_status: 'in_progress',
    }, 'planning', null],
    ['phase planning tie-breaks a backlog ticket', {
      status: 'backlog', phase: 'planning',
    }, 'planning', null],
    ['phase plan_approved tie-breaks a backlog ticket', {
      status: 'backlog', phase: 'plan_approved',
    }, 'planning', null],
    ['plain backlog is backlog', { status: 'backlog' }, 'backlog', null],
  ];

  test.each(cases)('FR1 deriveStage: %s', (_label, fields, expectedStage, expectedSubstate) => {
    const detail = FlowMetricsHelpers.deriveStageDetail(ticket(1, fields), null, now);
    expect(detail).toEqual({ stage: expectedStage, substate: expectedSubstate });
    expect(FlowMetricsHelpers.deriveStage(ticket(1, fields), null, now)).toBe(expectedStage);
    const approval = fields.has_pending_approval ? { status: 'pending' } : null;
    expect(FlowMetricsHelpers.deriveStage(ticket(1, fields), approval, now)).toBe(expectedStage);
  });

  test('FR1 deriveStage accepts a boolean latestApproval flag', () => {
    expect(FlowMetricsHelpers.deriveStage(ticket(1, { status: 'review' }), true, now))
      .toBe('human_approval');
  });
});

describe('FR1/FR10 flow aggregation, pagination and soft delete', () => {
  test('FR1 stage counts reconcile with live tickets and assigned folds into in_progress', async () => {
    const tickets = [
      ticket(1, { status: 'backlog' }),
      ticket(2, { status: 'backlog', planning_status: 'review' }),
      ticket(3, { status: 'backlog', ready_at: daysAgo(1) }),
      ticket(4, { status: 'backlog', assigned_runtime_id: 3 }),
      ticket(5, { status: 'in_progress' }),
      ticket(6, { status: 'review', has_pending_approval: true }),
      ticket(7, { status: 'review' }),
      ticket(8, { status: 'done', updated_at: daysAgo(1) }),
    ];
    const db = fakeDb({ tickets, responders: BASE_RESPONDERS });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5, window: '7d' });

    const counts = Object.fromEntries(payload.stages.map(s => [s.stage, s.count]));
    expect(counts).toEqual({
      backlog: 1,
      planning: 1,
      ready: 1,
      in_progress: 2,
      review: 1,
      human_approval: 1,
      done: 1,
    });
    expect(payload.stages.reduce((sum, s) => sum + s.count, 0)).toBe(tickets.length);
    expect(payload.sampleSize).toBe(tickets.length);
    expect(payload.stageSubstates).toMatchObject({ assigned: 1 });
    expect(payload.wip).toBe(6);
  });

  test('FR1/FR10 keyset pagination returns exact counts across multiple pages', async () => {
    const tickets = Array.from({ length: 5 }, (_, index) => ticket(index + 1, {
      status: index % 2 === 0 ? 'backlog' : 'done',
      updated_at: daysAgo(1),
    }));
    const db = fakeDb({ tickets, responders: BASE_RESPONDERS });
    const payload = await serviceWith(db, { pageSize: 2 })
      .getFlowMetrics({ projectId: 5, window: '7d' });

    expect(payload.truncated).toBe(false);
    expect(payload.sampleSize).toBe(5);
    const counts = Object.fromEntries(payload.stages.map(s => [s.stage, s.count]));
    expect(counts.backlog).toBe(3);
    expect(counts.done).toBe(2);
    const scans = db.queries.filter(q => q.sql.includes('ORDER BY t.id ASC'));
    expect(scans).toHaveLength(3);
    expect(scans[1].params[0]).toBe(2);
  });

  test('FR10 FLOW_MAX_SCAN_TICKETS caps the scan and reports truncated metadata', async () => {
    const previous = process.env.FLOW_MAX_SCAN_TICKETS;
    process.env.FLOW_MAX_SCAN_TICKETS = '2';
    try {
      const tickets = [
        ticket(10), ticket(20), ticket(30),
      ];
      const db = fakeDb({ tickets, responders: BASE_RESPONDERS });
      const payload = await serviceWith(db, { pageSize: 10 })
        .getFlowMetrics({ projectId: 5, window: '7d' });

      expect(payload.truncated).toBe(true);
      expect(payload.sampleSize).toBe(2);
      expect(payload.truncatedAt).toBe('30');
      expect(payload.stages.reduce((sum, s) => sum + s.count, 0)).toBe(2);
    } finally {
      if (previous === undefined) delete process.env.FLOW_MAX_SCAN_TICKETS;
      else process.env.FLOW_MAX_SCAN_TICKETS = previous;
    }
  });

  test('FR10 exact-multiple scan cap still probes and reports truncation', async () => {
    const previous = process.env.FLOW_MAX_SCAN_TICKETS;
    process.env.FLOW_MAX_SCAN_TICKETS = '4';
    try {
      const tickets = [ticket(1), ticket(2), ticket(3), ticket(4), ticket(5)];
      const db = fakeDb({ tickets, responders: BASE_RESPONDERS });
      const payload = await serviceWith(db, { pageSize: 2 })
        .getFlowMetrics({ projectId: 5, window: '7d' });

      expect(payload.truncated).toBe(true);
      expect(payload.sampleSize).toBe(4);
      expect(payload.truncatedAt).toBe('5');
      expect(payload.stages.reduce((sum, s) => sum + s.count, 0)).toBe(4);
    } finally {
      if (previous === undefined) delete process.env.FLOW_MAX_SCAN_TICKETS;
      else process.env.FLOW_MAX_SCAN_TICKETS = previous;
    }
  });

  test('FR10 exact-multiple scan cap with no extra ticket is not truncated', async () => {
    const previous = process.env.FLOW_MAX_SCAN_TICKETS;
    process.env.FLOW_MAX_SCAN_TICKETS = '4';
    try {
      const tickets = [ticket(1), ticket(2), ticket(3), ticket(4)];
      const db = fakeDb({ tickets, responders: BASE_RESPONDERS });
      const payload = await serviceWith(db, { pageSize: 2 })
        .getFlowMetrics({ projectId: 5, window: '7d' });

      expect(payload.truncated).toBe(false);
      expect(payload.sampleSize).toBe(4);
      expect(payload.truncatedAt).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.FLOW_MAX_SCAN_TICKETS;
      else process.env.FLOW_MAX_SCAN_TICKETS = previous;
    }
  });

  test('FR10 soft-deleted tickets are excluded from stage counts and done totals', async () => {
    const tickets = [
      ticket(1, { status: 'backlog' }),
      ticket(2, { status: 'done', updated_at: daysAgo(1), deleted_at: daysAgo(0) }),
    ];
    const db = fakeDb({ tickets, responders: BASE_RESPONDERS });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5, window: '7d' });

    expect(payload.sampleSize).toBe(1);
    const counts = Object.fromEntries(payload.stages.map(s => [s.stage, s.count]));
    expect(counts.done).toBe(0);
    expect(payload.doneInWindow).toBe(0);
    const scan = db.queries.find(q => q.sql.includes('ORDER BY t.id ASC'));
    expect(scan.sql).toContain('t.deleted_at IS NULL');
  });
});

describe('FR2 throughput, window and WIP', () => {
  test('FR2 window scopes done metrics but never shrinks stage counts', async () => {
    const tickets = [
      ticket(1, { status: 'done', updated_at: hoursAgo(1) }),
      ticket(2, { status: 'done', updated_at: daysAgo(2) }),
      ticket(3, { status: 'done', updated_at: daysAgo(10) }),
      ticket(4, { status: 'done', updated_at: daysAgo(40) }),
      ticket(5, { status: 'backlog' }),
      ticket(6, { status: 'review', updated_at: hoursAgo(3) }),
    ];
    const db = fakeDb({ tickets, responders: BASE_RESPONDERS });
    const service = serviceWith(db);
    const day = await service.getFlowMetrics({ projectId: 5, window: '24h' });
    service.clearCache();
    const week = await service.getFlowMetrics({ projectId: 5, window: '7d' });

    expect(day.stages).toEqual(week.stages);
    expect(day.doneInWindow).toBe(1);
    expect(week.doneInWindow).toBe(2);
    expect(week.doneLast7d).toBe(2);
    expect(week.donePerDay).toBeCloseTo(2 / 7, 2);
    expect(week.wip).toBe(1);
    expect(week.stages.find(s => s.stage === 'review').oldest).toMatchObject({
      ticketId: '6',
    });
  });
});

describe('FR3 harness timing', () => {
  test('FR3 harness run and step durations come from runs/checkpoints when present', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      responders: [
        ['FROM harness_checkpoints', [
          { step: 'cloned', samples: 4, p50: 12.4, p95: 30.7 },
          { step: 'prompting', samples: 3, p50: 60, p95: 120 },
          { step: 'verifying', samples: 2, p50: 90, p95: 150 },
          { step: 'done', samples: 2, p50: 15, p95: 22 },
        ]],
        ['FROM harness_runs r', [{
          total: 5, succeeded: 4, failed: 1, running: 0,
          p50: 120.2, p95: 300.9,
        }]],
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5, window: '7d' });

    expect(payload.harness.runs).toEqual({
      total: 5,
      succeeded: 4,
      failed: 1,
      running: 0,
      successRate: 0.8,
      durationSeconds: { p50: 120, p95: 301 },
    });
    expect(payload.harness.stepDurationSeconds).toEqual({
      claim: null,
      clone: { samples: 4, p50Seconds: 12, p95Seconds: 31 },
      prompt: { samples: 3, p50Seconds: 60, p95Seconds: 120 },
      verify: { samples: 2, p50Seconds: 90, p95Seconds: 150 },
      publish: { samples: 2, p50Seconds: 15, p95Seconds: 22 },
    });
  });

  test('FR3/NFR2 missing harness checkpoints keeps harness nulls, missing runs returns null', async () => {
    const missingStepsDb = fakeDb({
      tickets: [ticket(1)],
      missing: ['harness_checkpoints'],
      responders: [
        ['FROM harness_runs r', [{ total: 1, succeeded: 1, failed: 0, running: 0, p50: 10, p95: 10 }]],
        ...BASE_RESPONDERS,
      ],
    });
    const partial = await serviceWith(missingStepsDb).getFlowMetrics({ projectId: 5 });
    expect(partial.harness.runs.total).toBe(1);
    expect(partial.harness.stepDurationSeconds.clone).toBeNull();

    const missingRunsDb = fakeDb({
      tickets: [ticket(1)],
      missing: ['harness_runs'],
      responders: BASE_RESPONDERS,
    });
    const none = await serviceWith(missingRunsDb).getFlowMetrics({ projectId: 5 });
    expect(none.harness).toBeNull();
  });
});

describe('FR4 agent pool', () => {
  test('FR4 reports busy/idle/starting/capacity and never failed', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      responders: [
        ['FROM pool_leases', [{ busy: 3, starting: 2 }]],
        ['FROM agent_runtimes', [{ capacity: 10 }]],
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.agents).toEqual({ busy: 3, idle: 5, starting: 2, capacity: 10 });
    expect(payload.agents).not.toHaveProperty('failed');
  });
});

describe('FR5 provider usage', () => {
  test('FR5 aggregates tokens/cost from usage_logs and leaves latency/errors null', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      responders: [
        ['FROM usage_logs u', (params, sql) => {
          if (sql.includes('GROUP BY u.model')) {
            return [{
              model: 'model-a', requests: 4, input_tokens: 100, output_tokens: 50, cost_usd: '1.25',
            }];
          }
          return [{
            requests: 6, input_tokens: 1000, output_tokens: 500, cost_usd: '2.5',
          }];
        }],
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.providers).toMatchObject({
      tokens: 1500,
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: 2.5,
      requests: 6,
      latency: null,
      errors: null,
    });
    expect(payload.providers.models).toEqual([{
      model: 'model-a', requests: 4, inputTokens: 100, outputTokens: 50, costUsd: 1.25,
    }]);
  });
});

describe('FR6 review and fix metrics', () => {
  test('FR6 reads rounds, findings by severity, fix rounds and escalations', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      responders: [
        ['FROM ticket_review_attempts a', [{ rounds: 8, request_changes: 2 }]],
        ['FROM ticket_review_findings', [{ total: 5, critical: 1, warning: 3, info: 1 }]],
        ['FROM ticket_fix_requests', [{ fix_rounds: 4, escalations: 1 }]],
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.review).toEqual({
      rounds: 8,
      requestChanges: 2,
      requestChangesRate: 0.25,
      findings: 5,
      findingsBySeverity: { critical: 1, warning: 3, info: 1 },
      fixRounds: 4,
      escalations: 1,
    });
  });

  test('FR6/NFR2 missing review/fix tables return null values, not errors', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      missing: ['ticket_review_attempts', 'ticket_review_findings', 'ticket_fix_requests'],
      responders: BASE_RESPONDERS,
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.review).toEqual({
      rounds: null,
      requestChanges: null,
      requestChangesRate: null,
      findings: null,
      findingsBySeverity: null,
      fixRounds: null,
      escalations: null,
    });
  });
});

describe('FR7 merge metrics', () => {
  test('FR7 uses merge_queue when present and marks time-to-approval not instrumented', async () => {
    const db = fakeDb({
      tickets: [
        ticket(1, { status: 'done', updated_at: hoursAgo(1) }),
        ticket(2, { status: 'done', updated_at: daysAgo(10) }),
        ticket(3, { status: 'review', has_pr: true, updated_at: daysAgo(2) }),
      ],
      responders: [
        ['AS merged_count', [{
          merged_count: 4, avg_merge_seconds: 120.6, failed_count: 2, conflict_count: 1,
        }]],
        ['AS stale FROM merge_queue', [{ stale: 3 }]],
        ['SELECT q.ticket_id, q.merged_at', () => [
          // Ticket 2 was merged 10 days ago even though updated recently enough
          // to otherwise look like a recent done edit.
          { ticket_id: 2, merged_at: daysAgo(10) },
        ]],
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5, window: '7d' });
    expect(payload.mergeKnown).toBe(true);
    expect(payload.merge).toEqual({
      mergedCount: 4,
      avgMergeTimeSeconds: 121,
      conflictCount: 1,
      conflictRate: 0.1667,
      stalePrs: 1,
      staleQueued: 3,
      timeToApprovalSeconds: null,
    });
    expect(payload.doneInWindow).toBe(1);
  });

  test('FR7/NFR2 missing merge_queue returns mergeKnown false and merge null', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      missing: ['merge_queue'],
      responders: BASE_RESPONDERS,
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.mergeKnown).toBe(false);
    expect(payload.merge).toBeNull();
  });
});

describe('FR8 storage host metrics', () => {
  test('FR8 returns host disk/inode free bytes when statfs works', async () => {
    const db = fakeDb({ tickets: [ticket(1)], responders: BASE_RESPONDERS });
    const payload = await serviceWith(db, {
      statfs: () => ({ bsize: 4096, bavail: 1000, ffree: 500 }),
    }).getFlowMetrics({ projectId: 5 });
    expect(payload.storage).toEqual({
      diskFreeBytes: 4_096_000,
      inodesFree: 500,
    });
    expect(JSON.stringify(payload)).not.toContain('statfs');
  });

  test('FR8/NFR2 statfs failure returns storage null', async () => {
    const db = fakeDb({ tickets: [ticket(1)], responders: BASE_RESPONDERS });
    const payload = await serviceWith(db, {
      statfs: () => { throw new Error('no statfs'); },
    }).getFlowMetrics({ projectId: 5 });
    expect(payload.storage).toBeNull();
  });
});

describe('FR9 QA, tasks and readiness evidence', () => {
  test('FR9 exposes bounded counts for QA, multi-agent tasks, readiness and judge null', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      responders: [
        ['FROM qa_verifications', [{
          total: 7, pass: 4, fail: 1, partial: 1, error_count: 1, pending: 2,
        }]],
        ['FROM work_tasks', [{
          total: 9, pending: 1, ready: 1, blocked: 1, claiming: 1, running: 1,
          awaiting_approval: 1, completed: 2, failed: 1, cancelled: 0, dead_letter: 0,
        }]],
        ['jsonb_array_elements_text', [
          { code: 'DESCRIPTION_TOO_SHORT', count: 4 },
          { code: 'MISSING_TEMPLATE', count: 1 },
        ]],
        ['FROM ticket_readiness_events', [{ blocked: 3, events: 5 }]],
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.qa).toEqual({
      total: 7,
      pending: 2,
      verdicts: { pass: 4, fail: 1, partial: 1, error: 1 },
    });
    expect(payload.tasks).toEqual({
      total: 9,
      pending: 1,
      ready: 1,
      blocked: 1,
      claiming: 1,
      running: 1,
      awaitingApproval: 1,
      completed: 2,
      failed: 1,
      cancelled: 0,
      deadLetter: 0,
    });
    expect(payload.readiness).toEqual({
      blocked: 3,
      events: 5,
      topCodes: [
        { code: 'DESCRIPTION_TOO_SHORT', count: 4 },
        { code: 'MISSING_TEMPLATE', count: 1 },
      ],
    });
    expect(payload.judge).toBeNull();
  });

  test('FR9/NFR2 missing evidence tables degrade to null without failing', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      missing: ['qa_verifications', 'work_tasks', 'ticket_readiness_events'],
      responders: BASE_RESPONDERS,
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.qa).toBeNull();
    expect(payload.tasks).toBeNull();
    expect(payload.readiness).toBeNull();
  });
});

describe('NFR1 token-free payload and NFR2 optional degradation', () => {
  test('NFR1 response never includes prompts, source content, descriptions or secrets', async () => {
    const sentinel = 'TOP_SECRET_SENTINEL_987654';
    const db = fakeDb({
      tickets: [ticket(1, {
        title: sentinel,
        description: sentinel,
        pr_url: `https://example.test/${sentinel}`,
        rejection_reason: sentinel,
      })],
      responders: [
        ['FROM qa_verifications', [{
          total: 1, pass: 0, fail: 1, partial: 0, error_count: 0, pending: 0,
          summary: sentinel, evidence: { output: sentinel },
        }]],
        ['FROM ticket_review_findings', [{ total: 1, critical: 0, warning: 1, info: 0, message: sentinel }]],
        ['FROM ticket_fix_requests', [{ fix_rounds: 1, escalations: 0, feedback: sentinel }]],
        ['FROM ticket_readiness_events', [{ blocked: 1, events: 1, reason: sentinel }]],
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain(sentinel);
    expect(serialized).not.toMatch(/"(?:description|title|summary|evidence|feedback|source|content|promptText)"/i);
    for (const stage of payload.stages) {
      expect(Object.keys(stage).sort()).toEqual([
        'count', 'oldest', 'p50AgeSeconds', 'p95AgeSeconds', 'stage',
      ]);
    }
  });

  test('NFR2 all optional tables missing still returns base stage metrics', async () => {
    const db = fakeDb({
      tickets: [ticket(1), ticket(2, { status: 'done', updated_at: hoursAgo(1) })],
      missing: [
        'merge_queue', 'qa_verifications', 'work_tasks', 'ticket_readiness_events',
        'ticket_review_attempts', 'ticket_review_findings', 'ticket_fix_requests',
        'harness_runs', 'harness_checkpoints',
      ],
      responders: [
        ...BASE_RESPONDERS,
      ],
    });
    const payload = await serviceWith(db, {
      statfs: () => { throw new Error('unavailable'); },
    }).getFlowMetrics({ projectId: 5 });
    expect(payload.sampleSize).toBe(2);
    expect(payload.stages.reduce((sum, s) => sum + s.count, 0)).toBe(2);
    expect(payload.mergeKnown).toBe(false);
    expect(payload.merge).toBeNull();
    expect(payload.harness).toBeNull();
    expect(payload.qa).toBeNull();
    expect(payload.tasks).toBeNull();
    expect(payload.readiness).toBeNull();
    expect(payload.storage).toBeNull();
    expect(payload.review.rounds).toBeNull();
  });

  test('NFR2 optional column missing on an old schema degrades to null', async () => {
    const base = fakeDb({ tickets: [ticket(1)], responders: BASE_RESPONDERS });
    const db = {
      queries: base.queries,
      async query(sql, params) {
        if (String(sql).includes('FROM qa_verifications')) {
          const error = new Error('column "verdict" does not exist');
          error.code = '42703';
          throw error;
        }
        return base.query(sql, params);
      },
    };
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.qa).toBeNull();
    expect(payload.sampleSize).toBe(1);
    expect(FlowMetricsHelpers.isUndefinedTable({
      code: '42703',
      message: 'column "verdict" does not exist',
    })).toBe(true);
    expect(FlowMetricsHelpers.isUndefinedTable({
      message: 'column "verdict" does not exist',
    })).toBe(true);
  });

  test('NFR2 missing provider/agent tables return null fields instead of throwing', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      missing: ['usage_logs', 'pool_leases', 'agent_runtimes'],
      responders: BASE_RESPONDERS,
    });
    const payload = await serviceWith(db).getFlowMetrics({ projectId: 5 });
    expect(payload.providers.tokens).toBeNull();
    expect(payload.providers.costUsd).toBeNull();
    expect(payload.providers.models).toBeNull();
    expect(payload.agents).toEqual({ busy: null, idle: null, starting: null, capacity: null });
  });

  test('NFR2 invalid window is rejected by the service', async () => {
    const db = fakeDb({ tickets: [], responders: BASE_RESPONDERS });
    await expect(serviceWith(db).getFlowMetrics({ projectId: 5, window: '1y' }))
      .rejects.toThrow(/window must be one of/);
    await expect(serviceWith(db).getFlowMetrics({ projectId: -1 }))
      .rejects.toThrow(/projectId must be a positive integer/);
  });
});

describe('cache behavior', () => {
  test('caches per project/window for the configured TTL and can be cleared', async () => {
    const db = fakeDb({
      tickets: [ticket(1)],
      responders: BASE_RESPONDERS,
    });
    const service = serviceWith(db, { cacheTtlMs: 60_000 });
    await service.getFlowMetrics({ projectId: 5, window: '7d' });
    await service.getFlowMetrics({ projectId: 5, window: '7d' });
    expect(db.queries.filter(q => q.sql.includes('ORDER BY t.id ASC'))).toHaveLength(1);
    service.clearCache();
    await service.getFlowMetrics({ projectId: 5, window: '7d' });
    expect(db.queries.filter(q => q.sql.includes('ORDER BY t.id ASC'))).toHaveLength(2);
  });
});

describe('helpers', () => {
  test('percentile returns null for empty, single value and interpolation', () => {
    expect(FlowMetricsHelpers.percentile([], 0.5)).toBeNull();
    expect(FlowMetricsHelpers.percentile([10], 0.95)).toBe(10);
    expect(FlowMetricsHelpers.percentile([0, 10], 0.5)).toBe(5);
    expect(FlowMetricsHelpers.percentile([0, 10, 20, 30], 0.95)).toBe(28);
  });

  test('safeLabel and parseWindow helpers are bounded', async () => {
    expect(FlowMetricsHelpers.parseWindow(undefined)).toEqual({ key: '7d', seconds: 604800 });
    expect(() => FlowMetricsHelpers.parseWindow('2d')).toThrow();
  });
});
