jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

const { pool } = require('../db');
const PortfolioService = require('../services/PortfolioService');
const { encodeCursor } = require('../services/PortfolioService');
const { ValidationError, ForbiddenError } = require('../errors/HttpError');

const OWNER = { userId: 7, role: 'member' };
const SUPER_ADMIN = { userId: 1, role: 'super_admin' };
const ORIGINAL_AUTONOMY_KILL_SWITCH = process.env.AUTONOMY_GLOBAL_KILL_SWITCH;

afterAll(() => {
  if (ORIGINAL_AUTONOMY_KILL_SWITCH === undefined) {
    delete process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
  } else {
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = ORIGINAL_AUTONOMY_KILL_SWITCH;
  }
});

function projectRow(overrides = {}) {
  return {
    id: 1,
    name: 'Alpha',
    description: 'Alpha project',
    owner_id: 7,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

function overviewRows() {
  return {
    projects: [projectRow()],
    tickets: [{
      project_id: 1,
      total: 5,
      backlog: 1,
      in_progress: 2,
      review: 1,
      done: 1,
      blocked: 1,
      human_approval: 1,
      last_activity_at: '2026-12-03T00:00:00.000Z',
    }],
    runs: [{
      project_id: 1,
      active: 2,
      stale: 1,
      last_activity_at: '2026-12-04T00:00:00.000Z',
    }],
    approvals: [{
      project_id: 1,
      approvals: 1,
      last_activity_at: '2026-12-05T00:00:00.000Z',
    }],
    questions: [{
      project_id: 1,
      questions: 2,
      last_activity_at: '2026-12-06T00:00:00.000Z',
    }],
    merge: [{ project_id: 1, active: 1, failed: 1, last_activity_at: '2026-12-07T00:00:00.000Z' }],
    ci: [{
      project_id: 1,
      recent_failures: 1,
      last_failure_at: '2026-12-08T00:00:00.000Z',
      last_activity_at: '2026-12-08T00:00:00.000Z',
    }],
    budget: [{ project_id: 1, spend_usd: '5.5', cap_usd: '20', warn_ratio: 0.8 }],
    autonomy: [{
      project_id: 1,
      mode: 'shadow',
      project_kill_switch: false,
      global_kill_switch: false,
      harness_global_kill_switch: false,
      harness_project_kill_switch: false,
      rollout_stage: 'auto_approve',
      canary_project: true,
      evidence_kinds: 3,
    }],
    repo: [{ project_id: 1, connected: true, provider: 'github', ci_configured: true }],
    pool: [{
      project_id: 1,
      active: 1,
      queued: 1,
      cleanup: 0,
      recent_failed: 2,
      last_activity_at: '2026-12-09T00:00:00.000Z',
    }],
  };
}

function mockOverviewDb(rows) {
  pool.query.mockImplementation((sql, params = []) => {
    if (sql.includes('ORDER BY COALESCE(p.updated_at, p.created_at) DESC, p.id DESC')) {
      const limit = Number(params[2] || rows.projects.length);
      const offset = Number(params[3] || 0);
      return Promise.resolve({ rows: rows.projects.slice(offset, offset + limit) });
    }
    if (sql.includes('COUNT(*)::int AS total')) {
      return Promise.resolve({ rows: rows.tickets });
    }
    if (sql.includes('MAX(r.heartbeat_at)')) {
      return Promise.resolve({ rows: rows.runs });
    }
    if (sql.includes('COUNT(*)::int AS approvals')) {
      return Promise.resolve({ rows: rows.approvals });
    }
    if (sql.includes('COUNT(*)::int AS questions')) {
      return Promise.resolve({ rows: rows.questions });
    }
    if (sql.includes('FROM merge_queue m')) {
      return Promise.resolve({ rows: rows.merge });
    }
    if (sql.includes('recent_failures')) {
      return Promise.resolve({ rows: rows.ci });
    }
    if (sql.includes('bp.daily_cost_usd AS cap_usd')) {
      return Promise.resolve({ rows: rows.budget });
    }
    if (sql.includes('AS evidence_kinds')) {
      return Promise.resolve({ rows: rows.autonomy });
    }
    if (sql.includes('AS ci_configured')) {
      return Promise.resolve({ rows: rows.repo });
    }
    if (sql.includes('FROM pool_leases')) {
      return Promise.resolve({ rows: rows.pool || [] });
    }
    return Promise.resolve({ rows: [] });
  });
}

function attentionRows() {
  return {
    approvals: [{
      approval_id: 10,
      created_at: '2026-12-10T10:00:00.000Z',
      ticket_id: 42,
      ticket_title: 'Add filtering',
      project_id: 1,
      project_name: 'Alpha',
      api_token_encrypted: 'ghp_SENTINELTOKEN1234567890SENTINEL',
    }],
    questions: [{
      question_id: 7,
      kind: 'permission',
      run_id: '11111111-1111-4111-8111-111111111111',
      created_at: '2026-12-10T11:00:00.000Z',
      ticket_id: 42,
      project_id: 1,
      ticket_title: 'Add filtering',
      project_name: 'Alpha',
      prompt: 'ghp_SENTINELTOKEN1234567890SENTINEL',
    }],
    blocked: [{
      ticket_id: 43,
      project_id: 1,
      ticket_title: 'Blocked work',
      updated_at: '2026-12-10T12:00:00.000Z',
      project_name: 'Alpha',
    }],
    staleTickets: [{
      ticket_id: 44,
      project_id: 1,
      ticket_title: 'Slow work',
      updated_at: '2026-12-09T12:00:00.000Z',
      project_name: 'Alpha',
    }],
    ci: [{
      build_id: '22222222-2222-4222-8222-222222222222',
      project_id: 1,
      ticket_id: 42,
      check_name: 'jenkins',
      status: 'failure',
      updated_at: '2026-12-10T13:00:00.000Z',
      ticket_title: 'Add filtering',
      project_name: 'Alpha',
      required_check: false,
    }, {
      build_id: '22222222-2222-4222-8222-222222222223',
      project_id: 1,
      ticket_id: 48,
      check_name: 'jenkins-required',
      status: 'failure',
      updated_at: '2026-12-10T13:30:00.000Z',
      ticket_title: 'Required CI ticket',
      project_name: 'Alpha',
      required_check: true,
    }],
    merge: [
      {
        queue_id: '33333333-3333-4333-8333-333333333333',
        project_id: 1,
        ticket_id: 45,
        status: 'failed',
        error_code: 'MERGE_CONFLICT',
        checks: null,
        updated_at: '2026-12-10T14:00:00.000Z',
        ticket_title: 'Conflict work',
        project_name: 'Alpha',
        error: 'ghp_SENTINELTOKEN1234567890SENTINEL',
      },
      {
        queue_id: '44444444-4444-4444-8444-444444444444',
        project_id: 1,
        ticket_id: 46,
        status: 'failed',
        error_code: 'MERGE_FAILED',
        checks: null,
        updated_at: '2026-12-10T14:30:00.000Z',
        ticket_title: 'Failed merge',
        project_name: 'Alpha',
      },
      {
        queue_id: '33333333-3333-4333-8333-333333333335',
        project_id: 1,
        ticket_id: 49,
        status: 'queued',
        error_code: null,
        checks: null,
        next_attempt_at: '2026-12-10T15:10:00.000Z',
        enqueued_at: '2026-12-09T15:10:00.000Z',
        updated_at: '2026-12-10T15:10:00.000Z',
        ticket_title: 'Stale queue work',
        project_name: 'Alpha',
      },
      {
        queue_id: '33333333-3333-4333-8333-333333333336',
        project_id: 1,
        ticket_id: 50,
        status: 'failed',
        error_code: 'CONFLICT',
        checks: {
          reason: 'required_check_failed',
          state: 'failure',
          missing: ['jenkins-required'],
          checks: [],
        },
        updated_at: '2026-12-10T15:15:00.000Z',
        ticket_title: 'Required gate work',
        project_name: 'Alpha',
      },
    ],
    external: [{
      ticket_id: 47,
      project_id: 1,
      ticket_title: 'External work',
      updated_at: '2026-12-10T15:00:00.000Z',
      project_name: 'Alpha',
    }],
    staleRuns: [{
      run_id: '55555555-5555-4555-8555-555555555555',
      ticket_id: 42,
      project_id: 1,
      status: 'running',
      heartbeat_at: '2026-12-10T15:30:00.000Z',
      ticket_title: 'Add filtering',
      project_name: 'Alpha',
    }],
    errorRuns: [{
      run_id: '66666666-6666-4666-8666-666666666666',
      ticket_id: 42,
      project_id: 1,
      status: 'failed',
      updated_at: '2026-12-10T16:00:00.000Z',
      ticket_title: 'Add filtering',
      project_name: 'Alpha',
    }],
    budgets: [{
      project_id: 1,
      project_name: 'Alpha',
      spend_usd: '21',
      cap_usd: '20',
      warn_ratio: 0.8,
      created_at: '2026-12-10T17:00:00.000Z',
    }],
    autonomy: [{
      project_id: 1,
      project_name: 'Alpha',
      mode: 'auto_merge_low_risk',
      project_kill_switch: true,
      global_kill_switch: false,
      harness_global_kill_switch: false,
      harness_project_kill_switch: true,
      rollout_stage: 'off',
      canary_project: false,
      evidence_kinds: 1,
      created_at: '2026-12-10T18:00:00.000Z',
    }],
  };
}

function emptyAttentionRows() {
  const rows = attentionRows();
  for (const key of Object.keys(rows)) rows[key] = [];
  return rows;
}

function mockAttentionDb(rows, { projectVisible = true } = {}) {
  pool.query.mockImplementation((sql) => {
    if (sql.includes('SELECT 1 FROM projects p')) {
      return Promise.resolve({ rows: projectVisible ? [{ '?column?': 1 }] : [] });
    }
    if (sql.includes('FROM autonomy_sample_reviews s')) {
      return Promise.resolve({ rows: rows.samples || [] });
    }
    if (sql.includes('FROM approval_requests a')) {
      return Promise.resolve({ rows: rows.approvals });
    }
    if (sql.includes('FROM ticket_questions q')) {
      return Promise.resolve({ rows: rows.questions });
    }
    if (sql.includes('t.phase = \'blocked\'')) {
      return Promise.resolve({ rows: rows.blocked });
    }
    if (sql.includes('t.phase IN (\'in_progress\', \'review\')')) {
      return Promise.resolve({ rows: rows.staleTickets });
    }
    if (sql.includes('FROM ci_builds b')) {
      return Promise.resolve({ rows: rows.ci });
    }
    if (sql.includes('FROM merge_queue m')) {
      return Promise.resolve({ rows: rows.merge });
    }
    if (sql.includes('t.external_merge = TRUE')) {
      return Promise.resolve({ rows: rows.external });
    }
    if (sql.includes('r.status = \'running\'')) {
      return Promise.resolve({ rows: rows.staleRuns });
    }
    if (sql.includes('r.status IN (\'failed\', \'dead_letter\', \'budget_exceeded\')')) {
      return Promise.resolve({ rows: rows.errorRuns });
    }
    if (sql.includes('COALESCE(bp.daily_cost_usd, $6) AS cap_usd')) {
      return Promise.resolve({ rows: rows.budgets });
    }
    if (sql.includes('AS evidence_kinds')) {
      return Promise.resolve({ rows: rows.autonomy });
    }
    return Promise.resolve({ rows: [] });
  });
}

describe('PortfolioService fg-153', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
  });

  test('FR1/NFR1 overview scopes visible projects by owner, membership or super_admin', async () => {
    const rows = overviewRows();
    mockOverviewDb(rows);

    const result = await PortfolioService.getOverview(OWNER, { limit: 50 });
    expect(result.projects).toHaveLength(1);
    expect(result.projects[0].id).toBe(1);
    expect(result.page).toEqual({ limit: 50, hasMore: false, nextCursor: null });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('p.deleted_at IS NULL');
    expect(sql).toContain('project_memberships pm');
    expect(params).toEqual([false, 7, 51, 0]);

    pool.query.mockClear();
    mockOverviewDb(rows);
    await PortfolioService.getOverview(SUPER_ADMIN, { limit: 50 });
    expect(pool.query.mock.calls[0][1]).toEqual([true, 1, 51, 0]);
  });

  test('FR1/FR4 overview maps bounded health metrics and ignores secret columns', async () => {
    const rows = overviewRows();
    rows.projects[0].api_token_encrypted = 'ghp_SENTINELTOKEN1234567890SENTINEL';
    rows.projects[0].raw_prompt = 'ghp_SENTINELTOKEN1234567890SENTINEL';
    mockOverviewDb(rows);

    const result = await PortfolioService.getOverview(OWNER);
    expect(result.projects[0]).toEqual({
      id: 1,
      name: 'Alpha',
      description: 'Alpha project',
      lastActivityAt: '2026-12-09T00:00:00.000Z',
      ticketCounts: {
        total: 5,
        backlog: 1,
        inProgress: 2,
        review: 1,
        done: 1,
        blocked: 1,
        humanApproval: 1,
      },
      runs: { active: 2, stale: 1 },
      pendingActions: { approvals: 1, questions: 2 },
      mergeQueue: { active: 1, failed: 1 },
      ci: { recentFailures: 1, lastFailureAt: '2026-12-08T00:00:00.000Z' },
      budget: { spendUsd: 5.5, capUsd: 20, utilization: 0.275 },
      autonomy: {
        mode: 'shadow',
        rolloutStage: 'auto_approve',
        canaryReady: true,
        killSwitch: false,
        killSwitchSources: [],
      },
      repo: { connected: true, provider: 'github', ciConfigured: true },
      pool: { active: 1, queued: 1, cleanup: 0, recentFailed: 2 },
    });
    expect(JSON.stringify(result)).not.toContain('SENTINELTOKEN');
    expect(JSON.stringify(result)).not.toContain('raw_prompt');
  });

  test('FR1/NFR2 overview returns an empty state without grouped scans and paginates by cursor', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    const empty = await PortfolioService.getOverview(OWNER);
    expect(empty).toEqual({
      projects: [],
      page: { limit: 50, hasMore: false, nextCursor: null },
    });
    expect(pool.query).toHaveBeenCalledTimes(1);

    pool.query.mockClear();
    const rows = overviewRows();
    rows.projects = [projectRow({ id: 2, name: 'Second' }), projectRow({ id: 1, name: 'First' })];
    mockOverviewDb({
      ...rows,
      tickets: [], runs: [], approvals: [], questions: [], merge: [], ci: [],
      budget: [], autonomy: [], repo: [], pool: [],
    });

    const first = await PortfolioService.getOverview(OWNER, { limit: 1 });
    expect(first.projects).toHaveLength(1);
    expect(first.projects[0].id).toBe(2);
    expect(first.page.hasMore).toBe(true);
    expect(first.page.nextCursor).toEqual(expect.any(String));

    const second = await PortfolioService.getOverview(OWNER, {
      limit: 1,
      cursor: first.page.nextCursor,
    });
    expect(second.projects[0].id).toBe(1);
    const lastCall = pool.query.mock.calls
      .filter(([sql]) => sql.includes('ORDER BY COALESCE(p.updated_at, p.created_at) DESC, p.id DESC'))
      .at(-1);
    expect(lastCall[1]).toEqual([false, 7, 2, 1]);
  });

  test('FR1/NFR2 overview uses a constant number of bounded grouped queries', async () => {
    const rows = overviewRows();
    rows.projects = [projectRow({ id: 1 }), projectRow({ id: 2 }), projectRow({ id: 3 })];
    mockOverviewDb(rows);

    await PortfolioService.getOverview(OWNER);
    expect(pool.query).toHaveBeenCalledTimes(11);
    for (const [, params] of pool.query.mock.calls.slice(1)) {
      expect(params.length).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(params[0])).toBe(true);
      expect(params[0]).toEqual([1, 2, 3]);
    }
  });

  test('FR2 attention composes every source, orders deterministically and omits prompts/logs/secrets', async () => {
    const rows = attentionRows();
    mockAttentionDb(rows);

    const result = await PortfolioService.getAttention(OWNER, { limit: 100 });
    const types = new Set(result.items.map(item => item.type));
    for (const type of [
      'approval_pending',
      'question_pending',
      'ticket_blocked',
      'ticket_stale',
      'ci_failure',
      'merge_conflict',
      'merge_queue_failed',
      'external_merge_reconciled',
      'run_stale',
      'run_error',
      'budget_alert',
      'kill_switch',
      'canary_not_ready',
    ]) {
      expect(types.has(type)).toBe(true);
    }

    const rank = { critical: 4, high: 3, normal: 2, info: 1 };
    for (let i = 1; i < result.items.length; i += 1) {
      const prev = result.items[i - 1];
      const current = result.items[i];
      expect(rank[prev.severity]).toBeGreaterThanOrEqual(rank[current.severity]);
      if (rank[prev.severity] === rank[current.severity]) {
        expect(Date.parse(prev.createdAt)).toBeGreaterThanOrEqual(Date.parse(current.createdAt));
      }
    }

    const approval = result.items.find(item => item.type === 'approval_pending');
    expect(approval).toMatchObject({
      id: 'approval:10',
      projectId: 1,
      ticketId: 42,
      approvalId: 10,
      severity: 'high',
      link: '/projects/1/tickets/42',
      action: { type: 'approval', actions: ['approve', 'reject'] },
    });
    const question = result.items.find(item => item.type === 'question_pending');
    expect(question).toMatchObject({
      id: 'question:7',
      questionId: 7,
      runId: '11111111-1111-4111-8111-111111111111',
      action: { type: 'question', questionKind: 'permission', actions: ['allow', 'always', 'reject'] },
    });
    expect(result.items.find(item => item.type === 'merge_conflict').severity).toBe('high');
    expect(result.items.find(item => item.type === 'budget_alert').severity).toBe('critical');
    expect(result.items.find(item => item.type === 'external_merge_reconciled').severity).toBe('info');
    const staleQueue = result.items.find(item => item.id === 'merge_queue:33333333-3333-4333-8333-333333333335');
    expect(staleQueue).toMatchObject({ type: 'merge_queue_failed', title: 'Merge queue entry stale' });
    const checkGate = result.items.find(item => item.id === 'merge_queue:33333333-3333-4333-8333-333333333336');
    expect(checkGate).toMatchObject({ type: 'check_failure', title: 'Required check failed' });
    const requiredCi = result.items.find(item => item.id === 'ci:22222222-2222-4222-8222-222222222223');
    expect(requiredCi).toMatchObject({ type: 'check_failure', title: 'Required check failed' });
    const killSwitch = result.items.find(item => item.type === 'kill_switch');
    expect(killSwitch.summary).toContain('autonomy_project');
    expect(killSwitch.summary).toContain('harness_project');

    for (const item of result.items) {
      expect(item.title.length).toBeLessThanOrEqual(120);
      expect(item.summary.length).toBeLessThanOrEqual(220);
      expect(item.link.startsWith('/projects/')).toBe(true);
    }
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SENTINELTOKEN');
    expect(serialized).not.toContain('Add filtering prompt');
    expect(serialized).not.toContain('raw_error');
  });

  test('FR2 attention filters by type/severity, deduplicates and paginates with cursor', async () => {
    const rows = attentionRows();
    mockAttentionDb(rows);
    const human = await PortfolioService.getAttention(OWNER, { severity: 'normal' });
    expect(human.items.length).toBeGreaterThan(0);
    expect(human.items.every(item => item.severity === 'normal')).toBe(true);

    const approvals = await PortfolioService.getAttention(OWNER, { type: 'approval_pending' });
    expect(approvals.items.map(item => item.type)).toEqual(['approval_pending']);

    pool.query.mockClear();
    mockAttentionDb({
      ...rows,
      approvals: [
        { ...rows.approvals[0], approval_id: 11, created_at: '2026-12-11T10:00:00.000Z' },
        rows.approvals[0],
        rows.approvals[0],
      ],
      questions: [], blocked: [], staleTickets: [], ci: [], merge: [], external: [],
      staleRuns: [], errorRuns: [], budgets: [], autonomy: [],
    });
    const first = await PortfolioService.getAttention(OWNER, {
      type: 'approval_pending',
      limit: 1,
    });
    expect(first.items).toHaveLength(1);
    expect(first.items[0].id).toBe('approval:11');
    expect(first.page.hasMore).toBe(true);

    const second = await PortfolioService.getAttention(OWNER, {
      type: 'approval_pending',
      limit: 1,
      cursor: first.page.nextCursor,
    });
    expect(second.items.map(item => item.id)).toEqual(['approval:10']);
    expect(second.page.hasMore).toBe(false);
    expect(second.page.nextCursor).toBeNull();
  });

  test('FR2/NFR1 attention rejects a forged cross-project filter and does not mutate rows', async () => {
    mockAttentionDb(attentionRows(), { projectVisible: false });
    await expect(
      PortfolioService.getAttention(OWNER, { projectId: 99 })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(pool.query).toHaveBeenCalledTimes(1);

    pool.query.mockClear();
    mockAttentionDb(attentionRows());
    const reads = [];
    pool.query.mockImplementation((sql, _params) => {
      reads.push(sql.trim());
      if (sql.includes('SELECT 1 FROM projects p')) return Promise.resolve({ rows: [{ ok: 1 }] });
      if (sql.includes('FROM approval_requests a')) return Promise.resolve({ rows: attentionRows().approvals });
      return Promise.resolve({ rows: [] });
    });
    const first = await PortfolioService.getAttention(OWNER, { projectId: 1 });
    const second = await PortfolioService.getAttention(OWNER, { projectId: 1 });
    expect(second.items).toEqual(first.items);
    expect(reads.every(sql => /^SELECT\b/i.test(sql))).toBe(true);
    expect(reads.some(sql => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(false);
  });

  test('NFR1/NFR2 rejects agent/non-human actors, invalid limits and malformed/out-of-bounds cursors', async () => {
    await expect(
      PortfolioService.getOverview({ agent: true, userId: 7 })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      PortfolioService.getAttention({ userId: 'agent-1', role: 'agent' })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      PortfolioService.getOverview(OWNER, { limit: 101 })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      PortfolioService.getAttention(OWNER, { limit: 101 })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      PortfolioService.getAttention(OWNER, { cursor: 'not-a-cursor!' })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      PortfolioService.getAttention(OWNER, { type: 'bogus' })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      PortfolioService.getAttention(OWNER, { severity: 'bogus' })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      PortfolioService.getAttention(OWNER, { cursor: encodeCursor(1001) })
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test('FR2 budget alerts use the default daily cap when no policy row exists and treat 0 as disabled', async () => {
    const rows = emptyAttentionRows();
    rows.budgets = [{
      project_id: 1,
      project_name: 'Alpha',
      spend_usd: '21',
      cap_usd: null,
      warn_ratio: 0.8,
      created_at: '2026-12-10T17:00:00.000Z',
    }];
    mockAttentionDb(rows);
    const critical = await PortfolioService.getAttention(OWNER);
    expect(critical.items).toHaveLength(1);
    expect(critical.items[0]).toMatchObject({
      type: 'budget_alert',
      severity: 'critical',
    });
    expect(critical.items[0].summary).toContain('$21.00 of $20.00');

    const disabledRows = emptyAttentionRows();
    disabledRows.budgets = [{
      project_id: 1,
      project_name: 'Alpha',
      spend_usd: '500',
      cap_usd: 0,
      warn_ratio: 0.8,
      created_at: '2026-12-10T17:00:00.000Z',
    }];
    mockAttentionDb(disabledRows);
    const disabled = await PortfolioService.getAttention(OWNER);
    expect(disabled.items).toHaveLength(0);
  });

  test('FR2/NFR1 canary readiness includes rollout stage and all kill-switch sources', async () => {
    delete process.env.AUTONOMY_GLOBAL_KILL_SWITCH;
    const overview = overviewRows();
    overview.autonomy = [{
      ...overview.autonomy[0],
      mode: 'auto_approve',
      rollout_stage: 'off',
      canary_project: true,
      evidence_kinds: 3,
      harness_project_kill_switch: true,
    }];
    mockOverviewDb(overview);
    const overviewResult = await PortfolioService.getOverview(OWNER);
    expect(overviewResult.projects[0].autonomy).toMatchObject({
      canaryReady: false,
      killSwitch: true,
    });
    expect(overviewResult.projects[0].autonomy.killSwitchSources)
      .toEqual(expect.arrayContaining(['env', 'harness_project']));

    const rows = emptyAttentionRows();
    rows.autonomy = [
      {
        project_id: 1,
        project_name: 'Alpha',
        mode: 'auto_approve',
        rollout_stage: 'off',
        project_kill_switch: false,
        global_kill_switch: false,
        harness_global_kill_switch: false,
        harness_project_kill_switch: true,
        canary_project: true,
        evidence_kinds: 3,
        created_at: '2026-12-10T18:00:00.000Z',
      },
      {
        project_id: 2,
        project_name: 'Beta',
        mode: 'auto_merge_low_risk',
        rollout_stage: 'low_risk',
        project_kill_switch: false,
        global_kill_switch: false,
        harness_global_kill_switch: false,
        harness_project_kill_switch: false,
        canary_project: true,
        evidence_kinds: 3,
        created_at: '2026-12-10T18:05:00.000Z',
      },
    ];
    mockAttentionDb(rows);
    const attention = await PortfolioService.getAttention(OWNER, { limit: 100 });
    expect(attention.items.some(item => (
      item.type === 'canary_not_ready' && item.projectId === 1
    ))).toBe(true);
    expect(attention.items.some(item => (
      item.type === 'canary_not_ready' && item.projectId === 2
    ))).toBe(false);
    const killed = attention.items.find(item => item.type === 'kill_switch' && item.projectId === 1);
    expect(killed.summary).toContain('env');
    expect(killed.summary).toContain('harness_project');
  });

  test('NFR2 bounds attention scans and query count for one project', async () => {
    mockAttentionDb(attentionRows());
    await PortfolioService.getAttention(OWNER, { limit: 1 });
    expect(pool.query).toHaveBeenCalledTimes(13);
    for (const [sql, params] of pool.query.mock.calls) {
      expect(sql.trim().startsWith('SELECT')).toBe(true);
      if (params[3] !== undefined) {
        expect(params[3]).toBeLessThanOrEqual(500);
      }
    }
  });

  test('fg-156 FR3 attention includes pending autonomy samples with confirm/veto action', async () => {
    const rows = emptyAttentionRows();
    rows.samples = [{
      sample_id: '77777777-7777-4777-8777-777777777777',
      project_id: 1,
      ticket_id: 42,
      risk_tier: 'low',
      policy_template: 'standard',
      selected_at: '2026-12-10T16:00:00.000Z',
      expires_at: '2026-12-24T16:00:00.000Z',
      ticket_title: 'Add filtering',
      project_name: 'Alpha',
      project_owner_id: 7,
      evidence: {
        riskTier: 'low',
        template: 'standard',
        mode: 'auto_merge_low_risk',
        decision: 'merged',
        reviewedSha: 'a'.repeat(40),
        reasons: [{ code: 'risk_low', message: 'safe' }],
        assessment: {
          effort: 8, risk: 10, confidence: 0.95, band: 'low',
          estimatorModel: 'model-ghp_SENTINELTOKEN1234567890SENTINEL',
        },
        attestation: {
          state: 'approved', approved: true, reason: 'ok', reviewedSha: 'a'.repeat(40),
          attemptId: 'attempt-1',
        },
        checks: { state: 'success', headSha: 'a'.repeat(40), requiredChecksOk: true },
        diff: {
          changedFiles: 2, changedLines: 20, testsChanged: true,
          paths: ['backend/src/services/Foo.js', 'ghp_SENTINELTOKEN1234567890SENTINEL'],
        },
        merge: {
          queueId: 'q1', mergeCommitSha: 'c'.repeat(40), provider: 'github',
          reviewedSha: 'a'.repeat(40),
        },
        verification: { status: 'passed', errorCode: null },
        prompt: 'ghp_SENTINELTOKEN1234567890SENTINEL',
      },
    }];
    mockAttentionDb(rows);
    const result = await PortfolioService.getAttention(OWNER, { type: 'autonomy_sample_pending' });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: 'autonomy_sample:77777777-7777-4777-8777-777777777777',
      type: 'autonomy_sample_pending',
      projectId: 1,
      ticketId: 42,
      sampleId: '77777777-7777-4777-8777-777777777777',
      action: {
        type: 'autonomy_sample',
        sampleId: '77777777-7777-4777-8777-777777777777',
        actions: ['confirm', 'veto'],
      },
      evidence: {
        riskTier: 'low',
        template: 'standard',
        reasons: [{ code: 'risk_low', message: 'safe' }],
        assessment: expect.objectContaining({ effort: 8, risk: 10, confidence: 0.95 }),
        attestation: expect.objectContaining({ approved: true, state: 'approved' }),
        checks: expect.objectContaining({ state: 'success', requiredChecksOk: true }),
        diff: expect.objectContaining({
          changedFiles: 2, changedLines: 20, testsChanged: true,
        }),
        merge: expect.objectContaining({ mergeCommitSha: 'c'.repeat(40), provider: 'github' }),
        verification: expect.objectContaining({ status: 'passed' }),
      },
    });
    expect(JSON.stringify(result)).not.toContain('SENTINELTOKEN');
    expect(result.items[0].evidence.assessment.estimatorModel).toContain('[REDACTED]');
    expect(result.items[0]).not.toHaveProperty('prompt');
  });

  test('fg-156 FR3 sample review actions are owner or super_admin scoped', async () => {
    const makeRows = (owner) => {
      const rows = emptyAttentionRows();
      rows.samples = [{
        sample_id: '77777777-7777-4777-8777-777777777777',
        project_id: 1,
        ticket_id: 42,
        risk_tier: 'low',
        policy_template: 'standard',
        selected_at: '2026-12-10T16:00:00.000Z',
        expires_at: '2026-12-24T16:00:00.000Z',
        ticket_title: 'Add filtering',
        project_name: 'Alpha',
        project_owner_id: owner,
        evidence: {},
      }];
      return rows;
    };
    mockAttentionDb(makeRows(99));
    const member = await PortfolioService.getAttention(OWNER, { type: 'autonomy_sample_pending' });
    expect(member.items[0].action.actions).toEqual([]);

    mockAttentionDb(makeRows(1));
    const admin = await PortfolioService.getAttention(SUPER_ADMIN, { type: 'autonomy_sample_pending' });
    expect(admin.items[0].action.actions).toEqual(['confirm', 'veto']);
  });
});
