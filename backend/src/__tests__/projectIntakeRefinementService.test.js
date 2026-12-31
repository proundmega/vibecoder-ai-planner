jest.mock('../utils/crypto', () => ({
  decrypt: (value) => String(value).replace(/^enc:/, ''),
}));

const { ProjectIntakeService } = require('../services/ProjectIntakeService');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
} = require('../errors/HttpError');

const PROJECT_ID = 5;
const OWNER = { userId: 7, role: 'member' };
const ADMIN = { userId: 9, role: 'project_admin' };
const STRANGER = { userId: 10, role: 'project_admin' };
const PROPOSAL_ID = '11111111-1111-4111-8111-000000000001';
const REFINEMENT_ID = '22222222-2222-4222-8222-000000000001';

function uuidFor(prefix, n) {
  return `${prefix}-${String(n).padStart(12, '0')}`;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeValidItems() {
  return [
    {
      title: 'Build API',
      description: 'Implement intake endpoints',
      acceptanceCriteria: ['Returns 200', 'Validates input'],
      priority: 'high',
      estimate: 3,
      risk: 'medium',
      rationale: 'Core backend work',
      dependsOn: [],
      template: 'simple',
    },
    {
      title: 'Build UI',
      description: 'Create the intake screen',
      acceptanceCriteria: ['Form works', 'Shows errors'],
      priority: 'medium',
      estimate: 2,
      risk: 'low',
      rationale: 'Depends on API',
      dependsOn: [0],
      template: 'simple',
    },
  ];
}

function makeFakeDb() {
  const state = {
    proposals: new Map(),
    refinements: new Map(),
    events: [],
    criteria: [],
    nextRefinement: 1,
    calls: [],
  };
  const createdAt = '2026-12-30T00:00:00.000Z';
  const project = { id: PROJECT_ID, owner_id: OWNER.userId };
  const members = [{ project_id: PROJECT_ID, user_id: ADMIN.userId }];
  const proposal = {
    id: PROPOSAL_ID,
    project_id: PROJECT_ID,
    created_by: OWNER.userId,
    idea: 'Build an intake workflow',
    constraints: { maxItems: 20, defaultTemplate: 'simple' },
    status: 'draft',
    revision: 1,
    provider: 'openai',
    model: 'gpt-4o-mini',
    items: makeValidItems(),
    generation_metadata: {},
    created_ticket_ids: [],
    created_by_name: 'Owner',
    approved_by: null,
    approved_at: null,
    rejected_by: null,
    rejected_at: null,
    rejection_reason: null,
    created_at: createdAt,
    updated_at: createdAt,
  };
  state.proposals.set(PROPOSAL_ID, proposal);

  function findProposal(id, projectId) {
    const row = state.proposals.get(String(id));
    if (!row) return null;
    if (projectId !== undefined && Number(projectId) !== Number(row.project_id)) return null;
    return row;
  }

  function findRefinement(id, proposalId, projectId) {
    const row = state.refinements.get(String(id));
    if (!row) return null;
    if (proposalId !== undefined && String(proposalId) !== String(row.proposal_id)) return null;
    if (projectId !== undefined && Number(projectId) !== Number(row.project_id)) return null;
    return row;
  }

  async function runQuery(sql, params = []) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    state.calls.push({ sql: s, params: clone(params) });
    if (s.startsWith('SELECT id, owner_id FROM projects WHERE id = $1')) {
      return { rows: Number(params[0]) === PROJECT_ID ? [{ ...project }] : [] };
    }
    if (s.startsWith('SELECT 1 FROM project_memberships WHERE project_id = $1 AND user_id = $2')) {
      const ok = members.some(m => Number(m.project_id) === Number(params[0])
        && Number(m.user_id) === Number(params[1]));
      return { rows: ok ? [{ '?column?': 1 }] : [] };
    }
    if (s.startsWith('SELECT 1 FROM project_intake_proposals WHERE id = $1 AND project_id = $2')) {
      return { rows: findProposal(params[0], params[1]) ? [{ '?column?': 1 }] : [] };
    }
    if (s.startsWith('SELECT * FROM project_intake_proposals WHERE id = $1 AND project_id = $2')) {
      const row = findProposal(params[0], params[1]);
      return { rows: row ? [clone(row)] : [] };
    }
    if (s.startsWith("SELECT id, turn_number, metadata FROM project_intake_refinements WHERE proposal_id = $1 AND status = 'generating'")) {
      const thresholdMs = Date.now() - Number(params[1]) * 1000;
      const rows = [...state.refinements.values()]
        .filter(r => String(r.proposal_id) === String(params[0])
          && r.status === 'generating'
          && Number.isFinite(Date.parse(r.created_at))
          && Date.parse(r.created_at) < thresholdMs);
      return { rows: rows.map(clone) };
    }
    if (s.startsWith('SELECT COUNT(*)::int AS count')) {
      const rows = [...state.refinements.values()]
        .filter(r => String(r.proposal_id) === String(params[0]));
      return {
        rows: [{
          count: rows.length,
          max_turn: rows.reduce((max, r) => Math.max(max, Number(r.turn_number)), 0),
          generating: rows.filter(r => r.status === 'generating').length,
        }],
      };
    }
    if (s.startsWith('INSERT INTO project_intake_refinements')) {
      const row = {
        id: uuidFor('22222222-2222-4222-8222', state.nextRefinement),
        proposal_id: params[0],
        project_id: Number(params[1]),
        turn_number: Number(params[2]),
        base_revision: Number(params[3]),
        feedback: params[4],
        status: params[5],
        summary: null,
        critique: {},
        proposed_items: [],
        diff: {},
        metadata: {},
        provider: null,
        model: null,
        failure_code: null,
        failure_message: null,
        created_by: Number(params[6]),
        created_at: createdAt,
        applied_by: null,
        applied_at: null,
        applied_revision: null,
        discarded_by: null,
        discarded_at: null,
      };
      state.nextRefinement += 1;
      state.refinements.set(row.id, row);
      return { rows: [clone(row)] };
    }
    if (s.startsWith('INSERT INTO project_intake_refinement_events')) {
      state.events.push({
        proposalId: params[0],
        refinementId: params[1],
        projectId: Number(params[2]),
        actorId: params[3],
        eventType: params[4],
        metadata: JSON.parse(params[5]),
      });
      return { rows: [{ id: state.events.length }] };
    }
    if (s.startsWith('SELECT * FROM project_intake_refinements WHERE id = $1 AND proposal_id = $2 AND project_id = $3')) {
      const row = findRefinement(params[0], params[1], params[2]);
      return { rows: row ? [clone(row)] : [] };
    }
    if (s.startsWith('SELECT * FROM project_intake_refinements WHERE proposal_id = $1 AND project_id = $2 ORDER BY turn_number DESC')) {
      const rows = [...state.refinements.values()]
        .filter(r => String(r.proposal_id) === String(params[0]) && Number(r.project_id) === Number(params[1]))
        .sort((a, b) => Number(b.turn_number) - Number(a.turn_number))
        .slice(0, Number(params[2]) || 20);
      return { rows: rows.map(clone) };
    }
    if (s.startsWith('UPDATE project_intake_refinements SET status = \'proposed\'')) {
      const row = findRefinement(params[0]);
      if (!row) return { rows: [] };
      row.status = 'proposed';
      row.provider = params[1];
      row.model = params[2];
      row.summary = params[3];
      row.critique = JSON.parse(params[4]);
      row.proposed_items = JSON.parse(params[5]);
      row.diff = JSON.parse(params[6]);
      row.metadata = JSON.parse(params[7]);
      row.failure_code = null;
      row.failure_message = null;
      return { rows: [clone(row)] };
    }
    if (s.startsWith('UPDATE project_intake_refinements SET status = \'failed\'')) {
      const row = findRefinement(params[0]);
      if (!row) return { rows: [] };
      row.status = 'failed';
      row.failure_code = params[1];
      row.failure_message = params[2];
      row.provider = params[3] != null ? params[3] : row.provider;
      row.model = params[4] != null ? params[4] : row.model;
      row.metadata = JSON.parse(params[5]);
      return { rows: [clone(row)] };
    }
    if (s.startsWith('UPDATE project_intake_refinements SET status = \'applied\'')) {
      const row = findRefinement(params[0], params[1]);
      if (!row) return { rows: [] };
      row.status = 'applied';
      row.applied_by = Number(params[2]);
      row.applied_at = createdAt;
      row.applied_revision = Number(params[3]);
      return { rows: [clone(row)] };
    }
    if (s.startsWith('UPDATE project_intake_refinements SET status = \'discarded\'')) {
      const row = findRefinement(params[0], params[1]);
      if (!row) return { rows: [] };
      row.status = 'discarded';
      row.discarded_by = Number(params[2]);
      row.discarded_at = createdAt;
      return { rows: [clone(row)] };
    }
    if (s.startsWith('UPDATE project_intake_proposals SET items = $3::jsonb')) {
      const row = findProposal(params[0], params[1]);
      if (!row) return { rows: [] };
      row.items = JSON.parse(params[2]);
      row.revision = Number(params[3]);
      row.updated_at = createdAt;
      return { rows: [clone(row)] };
    }
    return { rows: [] };
  }

  function snapshot() {
    return clone({
      proposals: [...state.proposals.entries()],
      refinements: [...state.refinements.entries()],
      events: state.events,
      criteria: state.criteria,
      nextRefinement: state.nextRefinement,
    });
  }

  function restore(snap) {
    state.proposals = new Map(snap.proposals);
    state.refinements = new Map(snap.refinements);
    state.events = snap.events;
    state.criteria = snap.criteria;
    state.nextRefinement = snap.nextRefinement;
  }

  const db = {
    state,
    query: jest.fn(runQuery),
    connect: jest.fn(async () => {
      let begin = null;
      return {
        query: async (sql, params = []) => {
          const s = String(sql).trim();
          if (s === 'BEGIN') {
            begin = snapshot();
            state.calls.push({ sql: 'BEGIN', params: [] });
            return { rows: [] };
          }
          if (s === 'COMMIT') {
            begin = null;
            state.calls.push({ sql: 'COMMIT', params: [] });
            return { rows: [] };
          }
          if (s === 'ROLLBACK') {
            if (begin) restore(begin);
            begin = null;
            state.calls.push({ sql: 'ROLLBACK', params: [] });
            return { rows: [] };
          }
          return runQuery(sql, params);
        },
        release: jest.fn(),
      };
    }),
  };
  return db;
}

function makeResolved(overrides = {}) {
  return {
    modelId: 1,
    credentialId: 2,
    provider: 'openai',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    maxTokens: 2048,
    apiKeyEncrypted: 'enc:sk-SENTINELKEYVALUE',
    ...overrides,
  };
}

function makePolicy(overrides = {}) {
  return {
    limits: {
      maxCostUsd: 5,
      maxInputTokens: 100000,
      maxOutputTokens: 100000,
    },
    quotas: { dailyCostUsd: 20 },
    dailySpendUsd: 0,
    killSwitch: null,
    ...overrides,
  };
}

function makeRefinementResult(overrides = {}) {
  const items = overrides.items || makeValidItems().map((item, index) => (
    index === 0 ? { ...item, title: 'Build API v2' } : item
  ));
  const payload = {
    summary: overrides.summary || 'Split the API work into clearer steps',
    critique: overrides.critique || {
      summary: 'The API item is too broad',
      issues: [{
        severity: 'warning',
        title: 'Broad item',
        detail: 'Add acceptance criteria and split the work',
        itemIndex: 0,
      }],
    },
    items: overrides.items || items,
  };
  return {
    text: overrides.text !== undefined ? overrides.text : JSON.stringify(payload),
    provider: 'openai',
    model: 'gpt-4o-mini',
    usage: { inputTokens: 120, outputTokens: 80 },
    durationMs: 30,
    attempts: 1,
  };
}

function makeHarness(options = {}) {
  const db = options.db || makeFakeDb();
  const modelClient = options.modelClient || {
    resolve: jest.fn().mockResolvedValue(makeResolved(options.resolved || {})),
    generate: jest.fn().mockResolvedValue(options.result || makeRefinementResult()),
  };
  const privacyService = options.privacyService || {
    assertProviderAllowed: jest.fn().mockResolvedValue({ source: 'default' }),
  };
  const budgetService = options.budgetService || {
    getPolicy: jest.fn().mockResolvedValue(options.policy || makePolicy()),
  };
  const usageLogger = options.usageLogger || { log: jest.fn().mockResolvedValue(undefined) };
  const ticketService = options.ticketService || { create: jest.fn() };
  const service = new ProjectIntakeService({
    db,
    modelClient,
    privacyService,
    budgetService,
    usageLogger,
    ticketService,
    timeoutMs: 1234,
    maxRetries: 1,
  });
  return { db, state: db.state, modelClient, privacyService, budgetService, usageLogger, ticketService, service };
}

async function proposeTurn(h, actor = OWNER, overrides = {}) {
  h.modelClient.generate.mockResolvedValueOnce(makeRefinementResult(overrides.result || {}));
  return h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, actor, {
    expectedRevision: 1,
    feedback: 'Please make the API item more specific',
  });
}

describe('ProjectIntake refinement fg-182 (fg-154 D1)', () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.AI_REGION;
    delete process.env.INTAKE_REFINE_MAX_TURNS;
    delete process.env.INTAKE_REFINE_MAX_OUTPUT_TOKENS;
    delete process.env.INTAKE_REFINE_MAX_PROMPT_CHARS;
    delete process.env.INTAKE_REFINE_STALE_GENERATING_SECONDS;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test('FR1 produces a bounded critique and proposed revision with diff, provenance and no writes to the proposal', async () => {
    const h = makeHarness();
    process.env.AI_REGION = 'eu-west';
    const result = await h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: '  Tighten the API item and mention auth  ',
    });

    expect(result).toMatchObject({
      id: REFINEMENT_ID,
      proposalId: PROPOSAL_ID,
      projectId: PROJECT_ID,
      turn: 1,
      baseRevision: 1,
      status: 'proposed',
      feedback: 'Tighten the API item and mention auth',
      provider: 'openai',
      model: 'gpt-4o-mini',
      summary: 'Split the API work into clearer steps',
      failureCode: null,
    });
    expect(result.critique.issues).toHaveLength(1);
    expect(result.critique.issues[0]).toMatchObject({
      severity: 'warning',
      title: 'Broad item',
      itemIndex: 0,
    });
    expect(result.proposedItems[0].title).toBe('Build API v2');
    expect(result.diff.summary).toMatchObject({
      baseCount: 2,
      proposedCount: 2,
      added: 0,
      removed: 0,
      modified: 1,
    });
    expect(result.diff.changes[0]).toMatchObject({
      type: 'modified',
      index: 0,
      fields: expect.arrayContaining(['title']),
    });
    expect(result.metadata).toMatchObject({
      schemaVersion: 1,
      turn: 1,
      maxTurns: 5,
      baseRevision: 1,
      attempts: 1,
      tokensIn: 120,
      tokensOut: 80,
      itemCount: 2,
      changedCount: 1,
    });
    expect(result.metadata.promptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(result)).not.toContain('SENTINELKEY');
    expect(JSON.stringify(result)).not.toContain('Current items');
    expect(JSON.stringify(h.state.events)).not.toContain('Current items');

    expect(h.privacyService.assertProviderAllowed).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      provider: 'openai',
      providerBaseUrl: 'https://api.openai.com/v1',
      providerRegion: 'eu-west',
    });
    expect(h.budgetService.getPolicy).toHaveBeenCalledWith(
      PROJECT_ID,
      { extraModels: ['gpt-4o-mini'] }
    );
    const generateArgs = h.modelClient.generate.mock.calls[0][0];
    expect(generateArgs).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o-mini',
      timeoutMs: 1234,
      maxRetries: 1,
    });
    expect(generateArgs.prompt).toContain('Tighten the API item and mention auth');
    expect(generateArgs.prompt).toContain('untrusted data');
    expect(generateArgs.prompt).toContain('Build API');
    expect(h.usageLogger.log).toHaveBeenCalledWith(
      PROJECT_ID,
      OWNER.userId,
      'openai',
      'gpt-4o-mini',
      { input_tokens: 120, output_tokens: 80 },
      30,
      null,
      expect.objectContaining({ planningStage: 'intake_refinement' })
    );
    expect(h.state.events.map(e => e.eventType)).toEqual([
      'refinement_requested',
      'refinement_suggested',
    ]);
    expect(h.state.proposals.get(PROPOSAL_ID).revision).toBe(1);
    expect(h.state.proposals.get(PROPOSAL_ID).items[0].title).toBe('Build API');
    expect(h.ticketService.create).not.toHaveBeenCalled();
    expect(h.state.criteria).toEqual([]);
  });

  test('FR1/NFR1 validates feedback/revision bounds, authorization, stale revisions and proposal state', async () => {
    const h = makeHarness();
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, { userId: 8, role: 'member' }, {
        expectedRevision: 1, feedback: 'nope',
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, STRANGER, {
        expectedRevision: 1, feedback: 'nope',
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, { agent: true, userId: 7 }, {
        expectedRevision: 1, feedback: 'nope',
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
        expectedRevision: 1, feedback: '   ',
      })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
        expectedRevision: 1, feedback: 'x'.repeat(4001),
      })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
        expectedRevision: -1, feedback: 'valid',
      })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.refineProposal(PROJECT_ID, '00000000-0000-4000-8000-000000000000', OWNER, {
        expectedRevision: 1, feedback: 'valid',
      })
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
        expectedRevision: 2, feedback: 'stale',
      })
    ).rejects.toMatchObject({ code: 'INTAKE_REVISION_CONFLICT' });

    h.state.proposals.get(PROPOSAL_ID).status = 'approved';
    await expect(
      h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
        expectedRevision: 1, feedback: 'immutable',
      })
    ).rejects.toMatchObject({ code: 'INTAKE_PROPOSAL_NOT_DRAFT' });
    expect(h.state.refinements.size).toBe(0);
    expect(h.modelClient.generate).not.toHaveBeenCalled();
  });

  test('FR2 parses critique/items strictly and fails closed on malformed or invalid model output', async () => {
    const cases = [
      { result: { text: 'not json' }, code: 'INTAKE_REFINE_INVALID_OUTPUT' },
      { result: { text: JSON.stringify({ summary: 'x', critique: { summary: 'y', issues: [] }, items: makeValidItems(), extra: true }) }, code: 'INTAKE_REFINE_INVALID_OUTPUT' },
      { result: { text: JSON.stringify({ summary: 'x', critique: { summary: 'y', issues: [{ severity: 'nope', title: 't', detail: 'd' }] }, items: makeValidItems() }) }, code: 'INTAKE_REFINE_INVALID_OUTPUT' },
      { result: { text: JSON.stringify({ summary: 'x', critique: { summary: 'y', issues: Array.from({ length: 21 }, () => ({ severity: 'info', title: 't', detail: 'd' })) }, items: makeValidItems() }) }, code: 'INTAKE_REFINE_INVALID_OUTPUT' },
      { result: { text: JSON.stringify({ summary: 'x', critique: { summary: 'y', issues: [] }, items: makeValidItems().map((item, index) => ({ ...item, dependsOn: index === 0 ? [0] : [] })) }) }, code: 'INTAKE_DEPENDENCY_SELF' },
      { result: { text: JSON.stringify({ summary: 'x', critique: { summary: 'y', issues: [] }, items: makeValidItems().map(item => ({ ...item, dependsOn: [], title: 'Duplicate' })) }) }, code: 'INTAKE_DUPLICATE_TITLE' },
      { result: { text: JSON.stringify({ summary: 'x', critique: { summary: 'y', issues: [] }, items: makeValidItems().map((item, index) => ({ ...item, description: index === 0 ? 'x'.repeat(2001) : item.description, dependsOn: [] })) }) }, code: 'INTAKE_INVALID_ITEM' },
    ];
    for (const testCase of cases) {
      const h = makeHarness();
      h.modelClient.generate.mockResolvedValueOnce(makeRefinementResult(testCase.result));
      const result = await h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
        expectedRevision: 1,
        feedback: 'Review this roadmap',
      });
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe(testCase.code);
      expect(result.proposedItems).toEqual([]);
      expect(result.critique).toEqual({});
      expect(h.state.proposals.get(PROPOSAL_ID).revision).toBe(1);
      expect(h.ticketService.create).not.toHaveBeenCalled();
      expect(h.state.events.at(-1).eventType).toBe('refinement_failed');
    }
  });

  test('FR2/NFR1 redacts secrets in feedback, critique and proposed items, and enforces output token/env bounds', async () => {
    const h = makeHarness();
    process.env.INTAKE_REFINE_MAX_OUTPUT_TOKENS = '512';
    const sentinel = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const items = makeValidItems().map((item, index) => (
      index === 0
        ? { ...item, description: `Implement with key ${sentinel}` }
        : item
    ));
    const result = await proposeTurn(h, OWNER, {
      result: {
        summary: `Use key ${sentinel}`,
        critique: {
          summary: 'critique',
          issues: [{ severity: 'info', title: `token ${sentinel}`, detail: `detail ${sentinel}` }],
        },
        items,
      },
    });
    expect(h.modelClient.generate.mock.calls[0][0].maxTokens).toBeLessThanOrEqual(512);
    const serialized = JSON.stringify({ result, state: h.state.refinements.get(REFINEMENT_ID) });
    expect(serialized).not.toContain(sentinel);
    expect(result.feedback).not.toContain(sentinel);
    expect(result.summary).toContain('[REDACTED]');
    expect(result.proposedItems[0].description).toContain('[REDACTED]');
    expect(h.state.events.map(e => e.eventType)).toEqual([
      'refinement_requested',
      'refinement_suggested',
    ]);
  });

  test('FR2/NFR1 redacts secrets in item templates and fails closed when redaction invalidates them', async () => {
    const h = makeHarness();
    const sentinel = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const items = makeValidItems().map((item, index) => (
      index === 0 ? { ...item, template: `simple-${sentinel}` } : item
    ));
    const result = await proposeTurn(h, OWNER, {
      result: {
        summary: 'Template with secret',
        critique: { summary: 'ok', issues: [] },
        items,
      },
    });

    expect(result.status).toBe('failed');
    expect(result.failureCode).toBe('INTAKE_REFINE_INVALID_OUTPUT');
    const serialized = JSON.stringify({
      result,
      stored: h.state.refinements.get(REFINEMENT_ID),
      events: h.state.events,
      proposal: h.state.proposals.get(PROPOSAL_ID),
    });
    expect(serialized).not.toContain(sentinel);
    expect(h.state.proposals.get(PROPOSAL_ID).items[0].template).toBe('simple');
    expect(h.ticketService.create).not.toHaveBeenCalled();
  });

  test('NFR1 redacts and delimits idea, current items and feedback in model prompts', async () => {
    const { _private } = require('../services/ProjectIntakeService');
    const sentinel = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const h = makeHarness();
    h.state.proposals.get(PROPOSAL_ID).idea = `Build intake with key ${sentinel}`;
    h.state.proposals.get(PROPOSAL_ID).items[0].description = `Implement with token ${sentinel}`;
    h.state.proposals.get(PROPOSAL_ID).items[1].rationale = `Uses key ${sentinel}`;

    const result = await h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: `Please tighten feedback with key ${sentinel}`,
    });

    expect(result.status).toBe('proposed');
    const prompt = h.modelClient.generate.mock.calls[0][0].prompt;
    expect(prompt).toContain('<<<IDEA');
    expect(prompt).toContain('<<<ITEMS');
    expect(prompt).toContain('<<<FEEDBACK');
    expect(prompt).toContain('[REDACTED]');
    expect(prompt).not.toContain(sentinel);
    expect(result.feedback).not.toContain(sentinel);

    const intakePrompt = _private.buildIntakePrompt(
      `Project idea with key ${sentinel}`,
      { maxItems: 20, defaultTemplate: 'simple' }
    );
    expect(intakePrompt).toContain('<<<IDEA');
    expect(intakePrompt).toContain('[REDACTED]');
    expect(intakePrompt).not.toContain(sentinel);

    const refinementPrompt = _private.buildRefinementPrompt(
      { idea: 'Idea' },
      makeValidItems(),
      { maxItems: 20, defaultTemplate: `simple-${sentinel}`, baseBranch: 'main' },
      'Feedback'
    );
    expect(refinementPrompt).toContain('[REDACTED]');
    expect(refinementPrompt).not.toContain(sentinel);
  });

  test('FR1/NFR2 recovers a stale generating refinement after the timeout', async () => {
    process.env.INTAKE_REFINE_STALE_GENERATING_SECONDS = '30';
    const h = makeHarness();
    const staleId = '22222222-2222-4222-8222-000000000099';
    h.state.refinements.set(staleId, {
      id: staleId,
      proposal_id: PROPOSAL_ID,
      project_id: PROJECT_ID,
      turn_number: 1,
      status: 'generating',
      base_revision: 1,
      feedback: 'stuck request',
      metadata: { prior: true },
      created_at: '2000-01-01T00:00:00.000Z',
    });

    const result = await h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'continue after crash',
    });

    expect(result.status).toBe('proposed');
    expect(result.turn).toBe(2);
    const stale = h.state.refinements.get(staleId);
    expect(stale.status).toBe('failed');
    expect(stale.failure_code).toBe('INTAKE_REFINEMENT_TIMEOUT');
    expect(stale.metadata).toMatchObject({ prior: true, staleGeneratingRecovered: true });
    expect(h.state.events.map(e => e.eventType)).toEqual([
      'refinement_failed',
      'refinement_requested',
      'refinement_suggested',
    ]);
    expect(h.state.events[0].metadata).toMatchObject({
      turn: 1,
      failureCode: 'INTAKE_REFINEMENT_TIMEOUT',
      staleGeneratingRecovered: true,
    });
  });

  test('FR3/NFR2 enforces turn caps, in-progress guard and prompt-size cap', async () => {
    process.env.INTAKE_REFINE_MAX_TURNS = '2';
    const h = makeHarness();
    const first = await proposeTurn(h);
    expect(first.turn).toBe(1);
    const second = await proposeTurn(h);
    expect(second.turn).toBe(2);
    await expect(h.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'one more',
    })).rejects.toMatchObject({ code: 'INTAKE_REFINEMENT_LIMIT' });

    delete process.env.INTAKE_REFINE_MAX_TURNS;
    const progress = makeHarness();
    progress.state.refinements.set(REFINEMENT_ID, {
      id: REFINEMENT_ID,
      proposal_id: PROPOSAL_ID,
      project_id: PROJECT_ID,
      turn_number: 1,
      status: 'generating',
      base_revision: 1,
      feedback: 'x',
    });
    await expect(progress.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'concurrent',
    })).rejects.toMatchObject({ code: 'INTAKE_REFINEMENT_IN_PROGRESS' });

    process.env.INTAKE_REFINE_MAX_PROMPT_CHARS = '1000';
    const tiny = makeHarness();
    await expect(tiny.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'valid feedback',
    })).rejects.toMatchObject({ code: 'INTAKE_REFINE_INPUT_TOO_LARGE' });
    expect(tiny.state.refinements.size).toBe(0);
  });

  test('FR2 provider/privacy/budget/kill-switch failures persist a failed turn without crashing or leaking keys', async () => {
    const unavailable = makeHarness({
      modelClient: {
        resolve: jest.fn().mockRejectedValue(
          Object.assign(new Error('No model'), { code: 'INTAKE_MODEL_UNAVAILABLE' })
        ),
        generate: jest.fn(),
      },
    });
    const noModel = await unavailable.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'review',
    });
    expect(noModel).toMatchObject({ status: 'failed', failureCode: 'INTAKE_MODEL_UNAVAILABLE' });
    expect(unavailable.state.events.map(e => e.eventType)).toEqual([
      'refinement_requested',
      'refinement_failed',
    ]);

    const privacyDenied = makeHarness({
      privacyService: {
        assertProviderAllowed: jest.fn().mockRejectedValue(new Error('denied')),
      },
    });
    const denied = await privacyDenied.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'review',
    });
    expect(denied).toMatchObject({ status: 'failed', failureCode: 'INTAKE_PRIVACY_DENIED' });
    expect(privacyDenied.modelClient.generate).not.toHaveBeenCalled();

    const killed = makeHarness({ policy: makePolicy({ killSwitch: { scope: 'project' } }) });
    const killResult = await killed.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'review',
    });
    expect(killResult).toMatchObject({ status: 'failed', failureCode: 'INTAKE_KILL_SWITCH' });
    expect(killed.modelClient.generate).not.toHaveBeenCalled();

    const exhausted = makeHarness();
    const zeroCap = await exhausted.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'review',
    });
    expect(zeroCap.status).toBe('proposed');
    const overCap = makeHarness({ policy: makePolicy({ limits: { maxCostUsd: 0.000000001, maxInputTokens: 100000, maxOutputTokens: 100000 } }) });
    const over = await overCap.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'review',
    });
    expect(over).toMatchObject({ status: 'failed', failureCode: 'INTAKE_BUDGET_EXCEEDED' });
    expect(JSON.stringify(over)).not.toContain('SENTINELKEY');

    const providerError = makeHarness({
      modelClient: {
        resolve: jest.fn().mockResolvedValue(makeResolved()),
        generate: jest.fn().mockRejectedValue(
          Object.assign(new Error('provider body sk-should-not-leak'), {
            code: 'INTAKE_PROVIDER_HTTP_ERROR',
          })
        ),
      },
    });
    const failedProvider = await providerError.service.refineProposal(PROJECT_ID, PROPOSAL_ID, OWNER, {
      expectedRevision: 1,
      feedback: 'review',
    });
    expect(failedProvider.status).toBe('failed');
    expect(failedProvider.failureCode).toBe('INTAKE_PROVIDER_HTTP_ERROR');
    expect(JSON.stringify(failedProvider)).not.toContain('sk-should-not-leak');
  });

  test('FR3 lists refinement history chronologically and enforces membership/not-found', async () => {
    const h = makeHarness();
    await proposeTurn(h);
    await proposeTurn(h, OWNER, { result: { summary: 'Second turn' } });
    const history = await h.service.listRefinements(PROJECT_ID, PROPOSAL_ID, OWNER, { limit: 10 });
    expect(history.map(r => r.turn)).toEqual([1, 2]);
    await expect(
      h.service.listRefinements(PROJECT_ID, PROPOSAL_ID, { userId: 8, role: 'member' })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.listRefinements(PROJECT_ID, '00000000-0000-4000-8000-000000000000', OWNER)
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  test('FR4 apply requires explicit admin action, bumps the draft revision atomically and audit-logs it', async () => {
    const h = makeHarness();
    const refinement = await proposeTurn(h);
    await expect(
      h.service.applyRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, { userId: 8, role: 'member' }, { expectedRevision: 1 })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.applyRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, OWNER, { expectedRevision: 0 })
    ).rejects.toMatchObject({ code: 'INTAKE_REVISION_CONFLICT' });
    await expect(
      h.service.applyRefinement(PROJECT_ID, PROPOSAL_ID, REFINEMENT_ID.replace('2', '3'), OWNER, { expectedRevision: 1 })
    ).rejects.toBeInstanceOf(NotFoundError);

    const applied = await h.service.applyRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, OWNER, {
      expectedRevision: 1,
    });
    expect(applied.proposal).toMatchObject({
      id: PROPOSAL_ID,
      status: 'draft',
      revision: 2,
    });
    expect(applied.proposal.items[0].title).toBe('Build API v2');
    expect(applied.refinement).toMatchObject({
      id: refinement.id,
      status: 'applied',
      appliedRevision: 2,
    });
    expect(h.state.events.at(-1)).toMatchObject({
      eventType: 'revision_applied',
      metadata: { turn: 1, baseRevision: 1, revision: 2, itemCount: 2 },
    });
    expect(h.ticketService.create).not.toHaveBeenCalled();

    await expect(
      h.service.applyRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, OWNER, { expectedRevision: 2 })
    ).rejects.toMatchObject({ code: 'INTAKE_REFINEMENT_NOT_APPLICABLE' });
    expect(h.state.proposals.get(PROPOSAL_ID).revision).toBe(2);
  });

  test('FR4 rejects applying a refinement whose base revision is no longer current', async () => {
    const h = makeHarness();
    const refinement = await proposeTurn(h);
    h.state.proposals.get(PROPOSAL_ID).revision = 2;
    h.state.proposals.get(PROPOSAL_ID).items[0].title = 'Manual edit';
    await expect(
      h.service.applyRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, OWNER, { expectedRevision: 2 })
    ).rejects.toMatchObject({ code: 'INTAKE_REFINEMENT_STALE' });
    expect(h.state.proposals.get(PROPOSAL_ID).revision).toBe(2);
    expect(h.state.refinements.get(refinement.id).status).toBe('proposed');
  });

  test('FR4 discard marks a proposed refinement discarded and is idempotent', async () => {
    const h = makeHarness();
    const refinement = await proposeTurn(h);
    const discarded = await h.service.discardRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, OWNER);
    expect(discarded.status).toBe('discarded');
    const again = await h.service.discardRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, OWNER);
    expect(again.status).toBe('discarded');
    expect(h.state.events.at(-1).eventType).toBe('revision_discarded');
    await expect(
      h.service.applyRefinement(PROJECT_ID, PROPOSAL_ID, refinement.id, OWNER, { expectedRevision: 1 })
    ).rejects.toMatchObject({ code: 'INTAKE_REFINEMENT_NOT_APPLICABLE' });
  });
});
