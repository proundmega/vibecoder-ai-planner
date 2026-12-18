jest.mock('../utils/crypto', () => ({
  decrypt: (value) => String(value).replace(/^enc:/, ''),
}));

const { ProjectIntakeService } = require('../services/ProjectIntakeService');
const IntakeModelClient = require('../services/IntakeModelClient');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
} = require('../errors/HttpError');

const PROJECT_ID = 5;
const OWNER = { userId: 7, role: 'member' };
const ADMIN = { userId: 9, role: 'project_admin' };
const STRANGER = { userId: 10, role: 'project_admin' };
const PROPOSAL_UUID = '11111111-1111-4111-8111-000000000001';

function uuidFor(n) {
  return `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeFakeDb({
  projectId = PROJECT_ID,
  ownerId = OWNER.userId,
  members = [{ project_id: PROJECT_ID, user_id: ADMIN.userId, role: 'project_admin' }],
} = {}) {
  const state = {
    proposals: new Map(),
    events: [],
    criteria: [],
    ticketUpdates: [],
    calls: [],
    nextProposal: 1,
    nextEvent: 1,
  };
  const project = { id: projectId, owner_id: ownerId };
  const createdAt = '2026-12-18T00:00:00.000Z';

  function proposalRow(params) {
    const now = createdAt;
    return {
      id: uuidFor(state.nextProposal),
      project_id: Number(params[0]),
      created_by: Number(params[1]),
      created_by_name: Number(params[1]) === OWNER.userId ? 'Owner' : 'Admin',
      idea: params[2],
      constraints: JSON.parse(params[3]),
      status: 'generating',
      revision: 0,
      provider: null,
      model: null,
      items: [],
      generation_metadata: {},
      created_ticket_ids: [],
      approved_by: null,
      approved_at: null,
      rejected_by: null,
      rejected_at: null,
      rejection_reason: null,
      created_at: now,
      updated_at: now,
    };
  }

  function withName(row) {
    const copy = clone(row);
    if (copy) copy.created_by_name = row.created_by === OWNER.userId ? 'Owner' : 'Admin';
    return copy;
  }

  function findProposal(id, project) {
    const row = state.proposals.get(String(id));
    if (!row) return null;
    if (project !== undefined && Number(project) !== Number(row.project_id)) return null;
    return row;
  }

  async function runQuery(sql, params = []) {
    const s = sql.replace(/\s+/g, ' ').trim();
    state.calls.push({ sql: s, params: clone(params) });

    if (s.startsWith('SELECT id, owner_id FROM projects WHERE id = $1')) {
      return { rows: Number(params[0]) === Number(project.id) ? [{ ...project }] : [] };
    }
    if (s.startsWith('SELECT 1 FROM project_memberships WHERE project_id = $1 AND user_id = $2')) {
      const ok = members.some(member => (
        Number(member.project_id) === Number(params[0])
        && Number(member.user_id) === Number(params[1])
      ));
      return { rows: ok ? [{ '?column?': 1 }] : [] };
    }
    if (s.startsWith('INSERT INTO project_intake_proposals')) {
      const row = proposalRow(params);
      state.nextProposal += 1;
      state.proposals.set(row.id, row);
      return { rows: [clone(row)] };
    }
    if (s.startsWith('INSERT INTO project_intake_events')) {
      state.events.push({
        proposalId: params[0],
        projectId: params[1],
        actorId: params[2],
        eventType: params[3],
        metadata: JSON.parse(params[4]),
        id: state.nextEvent,
      });
      state.nextEvent += 1;
      return { rows: [{ id: state.events.length }] };
    }
    if (s.startsWith('SELECT ip.*, u.name AS created_by_name')) {
      if (s.includes('WHERE ip.id = $1 AND ip.project_id = $2')) {
        const row = findProposal(params[0], params[1]);
        return { rows: row ? [withName(row)] : [] };
      }
      const rows = [...state.proposals.values()]
        .filter(row => Number(row.project_id) === Number(params[0]))
        .sort((a, b) => String(b.id).localeCompare(String(a.id)))
        .slice(0, Number(params[1]) || 20)
        .map(withName);
      return { rows };
    }
    if (s.startsWith('SELECT * FROM project_intake_proposals')) {
      const row = findProposal(params[0], params[1]);
      return { rows: row ? [clone(row)] : [] };
    }
    if (s.startsWith('UPDATE project_intake_proposals')) {
      if (s.includes("SET status = 'failed'")) {
        const row = findProposal(params[0]);
        if (!row) return { rows: [] };
        row.status = 'failed';
        row.items = [];
        row.provider = params[1] != null ? params[1] : row.provider;
        row.model = params[2] != null ? params[2] : row.model;
        row.generation_metadata = JSON.parse(params[3]);
        row.updated_at = createdAt;
        return { rows: [clone(row)] };
      }
      if (s.includes('revision = 1')) {
        const row = findProposal(params[0]);
        if (!row) return { rows: [] };
        row.status = 'draft';
        row.revision = 1;
        row.provider = params[1];
        row.model = params[2];
        row.items = JSON.parse(params[3]);
        row.generation_metadata = JSON.parse(params[4]);
        row.updated_at = createdAt;
        return { rows: [clone(row)] };
      }
      if (s.includes('SET items = $3::jsonb')) {
        const row = findProposal(params[0], params[1]);
        if (!row) return { rows: [] };
        row.items = JSON.parse(params[2]);
        row.constraints = JSON.parse(params[3]);
        row.revision = Number(row.revision) + 1;
        row.updated_at = createdAt;
        return { rows: [clone(row)] };
      }
      if (s.includes("SET status = 'approved'")) {
        const row = findProposal(params[0], params[1]);
        if (!row) return { rows: [] };
        row.status = 'approved';
        row.revision = Number(params[2]);
        row.created_ticket_ids = JSON.parse(params[3]);
        row.approved_by = Number(params[4]);
        row.approved_at = createdAt;
        row.updated_at = createdAt;
        return { rows: [clone(row)] };
      }
      if (s.includes("SET status = 'rejected'")) {
        const row = findProposal(params[0], params[1]);
        if (!row) return { rows: [] };
        row.status = 'rejected';
        row.revision = Number(params[2]);
        row.rejected_by = Number(params[3]);
        row.rejected_at = createdAt;
        row.rejection_reason = params[4];
        row.updated_at = createdAt;
        return { rows: [clone(row)] };
      }
    }
    if (s.startsWith('INSERT INTO ticket_acceptance_criteria')) {
      state.criteria.push({
        ticketId: params[0],
        position: params[1],
        text: params[2],
        createdBy: params[3],
      });
      return { rows: [{ id: state.criteria.length }] };
    }
    if (s.startsWith('UPDATE tickets SET estimate = $2')) {
      state.ticketUpdates.push({
        type: 'link',
        ticketId: params[0],
        estimate: params[1],
        proposalId: params[2],
        itemIndex: params[3],
      });
      return { rows: [] };
    }
    if (s.startsWith('UPDATE tickets SET depends_on = $1::bigint[]')) {
      state.ticketUpdates.push({
        type: 'deps',
        ticketId: params[1],
        dependsOn: params[0],
      });
      return { rows: [] };
    }
    return { rows: [] };
  }

  function snapshot() {
    return clone({
      proposals: [...state.proposals.entries()],
      events: state.events,
      criteria: state.criteria,
      ticketUpdates: state.ticketUpdates,
      nextProposal: state.nextProposal,
      nextEvent: state.nextEvent,
    });
  }

  function restore(snap) {
    state.proposals = new Map(snap.proposals);
    state.events = snap.events;
    state.criteria = snap.criteria;
    state.ticketUpdates = snap.ticketUpdates;
    state.nextProposal = snap.nextProposal;
    state.nextEvent = snap.nextEvent;
  }

  const db = {
    state,
    query: jest.fn(runQuery),
    connect: jest.fn(async () => {
      let beginSnapshot = null;
      return {
        query: async (sql, params = []) => {
          const s = sql.trim();
          if (s === 'BEGIN') {
            beginSnapshot = snapshot();
            state.calls.push({ sql: 'BEGIN', params: [] });
            return { rows: [] };
          }
          if (s === 'COMMIT') {
            beginSnapshot = null;
            state.calls.push({ sql: 'COMMIT', params: [] });
            return { rows: [] };
          }
          if (s === 'ROLLBACK') {
            if (beginSnapshot) restore(beginSnapshot);
            beginSnapshot = null;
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
    apiKeyEncrypted: 'enc:sk-SENTINELKEY',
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

function makeValidItems() {
  return [
    {
      title: 'Build API',
      description: 'Implement project intake endpoints',
      acceptanceCriteria: ['Returns 200', 'Validates input'],
      priority: 'high',
      estimate: 3,
      risk: 'medium',
      rationale: 'Core backend work',
      dependsOn: [],
    },
    {
      title: 'Build UI',
      description: 'Create the project intake screen',
      acceptanceCriteria: ['Form works', 'Shows errors'],
      priority: 'medium',
      estimate: 2,
      risk: 'low',
      rationale: 'Depends on the API',
      dependsOn: [0],
    },
  ];
}

function makeGenerateResult({
  items = makeValidItems(),
  text = null,
  usage = { inputTokens: 100, outputTokens: 50 },
  durationMs = 25,
  attempts = 1,
  provider = 'openai',
  model = 'gpt-4o-mini',
  rawUsage = { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens },
} = {}) {
  return {
    text: text === null ? JSON.stringify({ items }) : text,
    provider,
    model,
    usage,
    rawUsage,
    durationMs,
    attempts,
  };
}

function makeHarness(options = {}) {
  const db = options.db || makeFakeDb(options.dbOptions);
  const resolved = makeResolved(options.resolved || {});
  const modelClient = options.modelClient || {
    resolve: jest.fn().mockResolvedValue(resolved),
    generate: jest.fn().mockResolvedValue(options.result || makeGenerateResult()),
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
    timeoutMs: options.timeoutMs ?? 1234,
    maxRetries: options.maxRetries ?? 1,
  });
  return {
    db,
    state: db.state,
    resolved,
    modelClient,
    privacyService,
    budgetService,
    usageLogger,
    ticketService,
    service,
  };
}

async function createDraft(h, {
  actor = OWNER,
  idea = 'Build a portfolio feature',
  constraints = {},
  items = makeValidItems(),
} = {}) {
  h.modelClient.generate.mockResolvedValueOnce(makeGenerateResult({ items }));
  return h.service.createProposal(PROJECT_ID, actor, { idea, constraints });
}

function callsMatching(state, pattern) {
  return state.calls.filter(call => pattern.test(call.sql));
}

describe('ProjectIntakeService fg-154', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.AI_REGION;
  });

  test('FR1 createProposal generates a bounded draft with provenance and no tickets', async () => {
    const h = makeHarness();
    process.env.AI_REGION = 'us-east';
    const result = await h.service.createProposal(PROJECT_ID, OWNER, {
      idea: '  Build an idea-to-roadmap intake flow  ',
      constraints: { maxItems: 5, defaultTemplate: 'technical', budgetCapUsd: 2 },
    });

    expect(result).toMatchObject({
      id: PROPOSAL_UUID,
      projectId: 5,
      createdBy: 7,
      status: 'draft',
      revision: 1,
      provider: 'openai',
      model: 'gpt-4o-mini',
      idea: 'Build an idea-to-roadmap intake flow',
      constraints: { maxItems: 5, defaultTemplate: 'technical', budgetCapUsd: 2 },
      createdTicketIds: [],
      createdTickets: [],
    });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ title: 'Build API', template: 'technical' });
    expect(result.items[1].dependsOn).toEqual([0]);
    expect(result.generationMetadata).toMatchObject({
      schemaVersion: 1,
      maxItems: 5,
      defaultTemplate: 'technical',
      attempts: 1,
      tokensIn: 100,
      tokensOut: 50,
      durationMs: 25,
    });
    expect(result.generationMetadata.promptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(result.generationMetadata)).not.toContain('Idea (untrusted data)');
    expect(JSON.stringify(result)).not.toContain('SENTINELKEY');

    expect(h.privacyService.assertProviderAllowed).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      provider: 'openai',
      providerBaseUrl: 'https://api.openai.com/v1',
      providerRegion: 'us-east',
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
    expect(generateArgs.prompt).toContain('Build an idea-to-roadmap intake flow');
    expect(generateArgs.prompt).toContain('untrusted data');
    expect(h.usageLogger.log).toHaveBeenCalledWith(
      PROJECT_ID,
      OWNER.userId,
      'openai',
      'gpt-4o-mini',
      { input_tokens: 100, output_tokens: 50 },
      25,
      null,
      expect.objectContaining({ planningStage: 'intake' })
    );
    expect(h.state.events.map(event => event.eventType)).toEqual([
      'proposal_created',
      'generation_succeeded',
    ]);
    expect(h.ticketService.create).not.toHaveBeenCalled();
    expect(callsMatching(h.state, /INSERT INTO tickets|UPDATE tickets|ticket_acceptance/)).toEqual([]);
    expect(JSON.stringify(h.state.events)).not.toContain('SENTINELKEY');
    expect(JSON.stringify(h.state.events)).not.toContain('Idea (untrusted data)');
  });

  test('FR1/NFR1 enforces owner/project_admin authorization and input bounds before inserting', async () => {
    const h = makeHarness();

    await expect(
      h.service.createProposal(PROJECT_ID, ADMIN, { idea: 'Allowed by member admin' })
    ).resolves.toMatchObject({ status: 'draft', createdBy: ADMIN.userId });
    expect(h.state.proposals.size).toBe(1);

    await expect(
      h.service.createProposal(PROJECT_ID, { userId: 8, role: 'member' }, { idea: 'reader' })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.createProposal(PROJECT_ID, STRANGER, { idea: 'stranger' })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.createProposal(PROJECT_ID, { agent: true, userId: 7 }, { idea: 'agent' })
    ).rejects.toBeInstanceOf(ForbiddenError);

    const before = h.state.proposals.size;
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, { idea: 'x'.repeat(10001) })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, {
        idea: 'valid', constraints: { maxItems: 0 },
      })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, {
        idea: 'valid', constraints: { maxItems: 51 },
      })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, {
        idea: 'valid', constraints: { unknown: true },
      })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, {
        idea: 'valid', constraints: { baseBranch: 'bad..branch' },
      })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, {
        idea: 'valid', constraints: { defaultTemplate: 'bad/template' },
      })
    ).rejects.toBeInstanceOf(ValidationError);
    expect(h.state.proposals.size).toBe(before);
  });

  test('FR1/NFR1 provider, privacy and budget rejections persist failed proposals without tickets', async () => {
    const unavailable = makeHarness({
      modelClient: {
        resolve: jest.fn().mockRejectedValue(
          Object.assign(new Error('No model'), { code: 'INTAKE_MODEL_UNAVAILABLE' })),
        generate: jest.fn(),
      },
    });
    const noModel = await unavailable.service.createProposal(PROJECT_ID, OWNER, {
      idea: 'No model configured',
    });
    expect(noModel).toMatchObject({
      status: 'failed',
      items: [],
      createdTicketIds: [],
    });
    expect(noModel.generationMetadata.failureCode).toBe('INTAKE_MODEL_UNAVAILABLE');
    expect(unavailable.ticketService.create).not.toHaveBeenCalled();

    const privacyDenied = makeHarness({
      privacyService: {
        assertProviderAllowed: jest.fn().mockRejectedValue(
          new Error('provider not allowed')),
      },
    });
    const denied = await privacyDenied.service.createProposal(PROJECT_ID, OWNER, {
      idea: 'Privacy denied idea',
    });
    expect(denied.status).toBe('failed');
    expect(denied.generationMetadata.failureCode).toBe('INTAKE_PRIVACY_DENIED');
    expect(privacyDenied.modelClient.generate).not.toHaveBeenCalled();
    expect(privacyDenied.state.events.map(event => event.eventType)).toEqual([
      'proposal_created',
      'generation_failed',
    ]);

    const kill = makeHarness({ policy: makePolicy({ killSwitch: { scope: 'project' } }) });
    const killed = await kill.service.createProposal(PROJECT_ID, OWNER, { idea: 'Killed' });
    expect(killed.status).toBe('failed');
    expect(killed.generationMetadata.failureCode).toBe('INTAKE_KILL_SWITCH');
    expect(kill.modelClient.generate).not.toHaveBeenCalled();

    const zeroCap = makeHarness();
    const exhausted = await zeroCap.service.createProposal(PROJECT_ID, OWNER, {
      idea: 'No budget',
      constraints: { budgetCapUsd: 0 },
    });
    expect(exhausted.status).toBe('failed');
    expect(exhausted.generationMetadata.failureCode).toBe('INTAKE_BUDGET_EXHAUSTED');
    expect(zeroCap.modelClient.generate).not.toHaveBeenCalled();
  });

  test('FR2 strict validation rejects each malformed/cyclic/oversized model output', async () => {
    const cases = [
      { text: 'not json', code: 'INTAKE_INVALID_MODEL_OUTPUT' },
      { text: '```json\n{"items":[]}\n```', code: 'INTAKE_INVALID_MODEL_OUTPUT' },
      { text: JSON.stringify({ items: makeValidItems(), extra: true }), code: 'INTAKE_INVALID_MODEL_OUTPUT' },
      { items: [], code: 'INTAKE_INVALID_ITEMS' },
      {
        items: makeValidItems().map((item, index) => ({
          ...item, dependsOn: [], title: index === 0 ? 'Duplicate' : 'duplicate',
        })),
        code: 'INTAKE_DUPLICATE_TITLE',
      },
      {
        items: makeValidItems().map((item, index) => ({
          ...item, dependsOn: index === 0 ? [0] : [],
        })),
        code: 'INTAKE_DEPENDENCY_SELF',
      },
      {
        items: makeValidItems().map((item, index) => ({
          ...item, dependsOn: index === 0 ? [99] : [],
        })),
        code: 'INTAKE_INVALID_DEPENDENCY',
      },
      {
        items: makeValidItems().map((item, index) => ({
          ...item, dependsOn: index === 0 ? [1] : [0],
        })),
        code: 'INTAKE_DEPENDENCY_CYCLE',
      },
      {
        items: makeValidItems().map((item, index) => ({
          ...item,
          description: index === 0 ? 'x'.repeat(2001) : item.description,
          dependsOn: [],
        })),
        code: 'INTAKE_INVALID_ITEM',
      },
      {
        items: makeValidItems().map((item, index) => ({
          ...item, priority: index === 0 ? 'urgent!!' : item.priority, dependsOn: [],
        })),
        code: 'INTAKE_INVALID_ITEM',
      },
      {
        items: makeValidItems().map((item, index) => ({
          ...item, estimate: index === 0 ? 0 : item.estimate, dependsOn: [],
        })),
        code: 'INTAKE_INVALID_ITEM',
      },
      {
        items: makeValidItems().map(item => ({
          ...item, unknownField: true, dependsOn: [],
        })),
        code: 'INTAKE_INVALID_ITEM',
      },
    ];
    for (const testCase of cases) {
      const h = makeHarness({
        result: makeGenerateResult({
          text: testCase.text !== undefined ? testCase.text : null,
          items: testCase.items || makeValidItems(),
        }),
      });
      const result = await h.service.createProposal(PROJECT_ID, OWNER, {
        idea: `Case ${testCase.code}`,
      });
      expect(result.status).toBe('failed');
      expect(result.items).toEqual([]);
      expect(result.generationMetadata.failureCode).toBe(testCase.code);
      expect(h.ticketService.create).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain('not json');
    }
  });

  test('FR2/NFR1 provider errors fail closed without leaking provider bodies or keys', async () => {
    const h = makeHarness({
      modelClient: {
        resolve: jest.fn().mockResolvedValue(makeResolved()),
        generate: jest.fn().mockRejectedValue(Object.assign(
          new Error('Intake model request timed out'),
          { code: 'INTAKE_PROVIDER_TIMEOUT' }
        )),
      },
    });
    const result = await h.service.createProposal(PROJECT_ID, OWNER, { idea: 'Timeout case' });
    expect(result.status).toBe('failed');
    expect(result.generationMetadata.failureCode).toBe('INTAKE_PROVIDER_TIMEOUT');
    expect(result.generationMetadata.failureMessage).toBe('Intake model request timed out');
    expect(JSON.stringify(result)).not.toContain('SENTINELKEY');
    expect(h.state.events.at(-1).metadata.failureCode).toBe('INTAKE_PROVIDER_TIMEOUT');
  });

  test('FR3 draft review supports edits, revision checks, immutable states and read authorization', async () => {
    const h = makeHarness();
    const draft = await createDraft(h);
    expect(await h.service.listProposals(PROJECT_ID, OWNER)).toHaveLength(1);
    expect(await h.service.getProposal(PROJECT_ID, draft.id, ADMIN)).toMatchObject({
      id: draft.id,
      status: 'draft',
      revision: 1,
    });
    await expect(
      h.service.getProposal(PROJECT_ID, draft.id, { userId: 8, role: 'member' })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.getProposal(PROJECT_ID, PROPOSAL_UUID, OWNER)
    ).resolves.toMatchObject({ id: PROPOSAL_UUID });
    await expect(
      h.service.getProposal(PROJECT_ID, '00000000-0000-4000-8000-000000000000', OWNER)
    ).rejects.toBeInstanceOf(NotFoundError);

    const editedItems = makeValidItems().map((item, index) => ({
      ...item,
      dependsOn: index === 0 ? [] : [0],
      title: index === 0 ? 'Build API v2' : item.title,
    }));
    const updated = await h.service.updateDraft(PROJECT_ID, draft.id, OWNER, {
      expectedRevision: 1,
      items: editedItems,
      constraints: { maxItems: 3 },
    });
    expect(updated.revision).toBe(2);
    expect(updated.items[0].title).toBe('Build API v2');
    expect(updated.constraints).toMatchObject({
      maxItems: 3,
      defaultTemplate: 'simple',
    });
    expect(h.state.events.at(-1).eventType).toBe('draft_updated');

    await expect(
      h.service.updateDraft(PROJECT_ID, draft.id, OWNER, {
        expectedRevision: 1,
        items: editedItems,
      })
    ).rejects.toMatchObject({ code: 'INTAKE_REVISION_CONFLICT' });
    await expect(
      h.service.updateDraft(PROJECT_ID, draft.id, STRANGER, {
        expectedRevision: 2,
        items: editedItems,
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.updateDraft(PROJECT_ID, draft.id, OWNER, {
        expectedRevision: 2,
        items: editedItems.map((item, index) => ({
          ...item,
          dependsOn: index === 0 ? [1] : [0],
        })),
      })
    ).rejects.toMatchObject({ code: 'INTAKE_DEPENDENCY_CYCLE' });
    expect((await h.service.getProposal(PROJECT_ID, draft.id, OWNER)).revision).toBe(2);

    const rejected = await h.service.rejectProposal(PROJECT_ID, draft.id, OWNER, {
      expectedRevision: 2,
      reason: 'Not the right roadmap',
    });
    expect(rejected).toMatchObject({
      status: 'rejected',
      revision: 3,
      rejectionReason: 'Not the right roadmap',
    });
    expect(await h.service.rejectProposal(PROJECT_ID, draft.id, OWNER, {
      expectedRevision: 2,
      reason: 'Replay',
    })).toMatchObject({ status: 'rejected', rejectionReason: 'Not the right roadmap' });
    await expect(
      h.service.updateDraft(PROJECT_ID, draft.id, OWNER, {
        expectedRevision: 3,
        items: editedItems,
      })
    ).rejects.toMatchObject({ code: 'INTAKE_PROPOSAL_IMMUTABLE' });
    await expect(
      h.service.approveProposal(PROJECT_ID, draft.id, OWNER, { expectedRevision: 3 })
    ).rejects.toMatchObject({ code: 'INTAKE_PROPOSAL_NOT_APPROVABLE' });
  });

  test('FR3 approveProposal atomically creates topological tickets, criteria and dependency links, and is idempotent', async () => {
    const h = makeHarness();
    const items = [
      {
        ...makeValidItems()[0],
        title: 'UI follows API',
        dependsOn: [1],
      },
      {
        ...makeValidItems()[1],
        title: 'API first',
        dependsOn: [],
      },
    ];
    const draft = await createDraft(h, { items });
    h.ticketService.create
      .mockResolvedValueOnce({ id: 101 })
      .mockResolvedValueOnce({ id: 102 });

    const approved = await h.service.approveProposal(PROJECT_ID, draft.id, OWNER, {
      expectedRevision: 1,
    });

    expect(h.ticketService.create).toHaveBeenCalledTimes(2);
    expect(h.ticketService.create.mock.calls.map(call => call[1])).toEqual([
      'API first',
      'UI follows API',
    ]);
    const firstCreateOptions = h.ticketService.create.mock.calls[0][5];
    expect(firstCreateOptions).toMatchObject({
      template: 'simple',
      client: expect.any(Object),
      role: 'member',
    });
    expect(h.state.criteria).toEqual(expect.arrayContaining([
      { ticketId: 101, position: 0, text: 'Form works', createdBy: OWNER.userId },
      { ticketId: 102, position: 1, text: 'Validates input', createdBy: OWNER.userId },
    ]));
    expect(h.state.ticketUpdates.filter(update => update.type === 'link')).toEqual([
      { type: 'link', ticketId: 101, estimate: 2, proposalId: draft.id, itemIndex: 1 },
      { type: 'link', ticketId: 102, estimate: 3, proposalId: draft.id, itemIndex: 0 },
    ]);
    expect(h.state.ticketUpdates.filter(update => update.type === 'deps')).toEqual([
      { type: 'deps', ticketId: 102, dependsOn: [101] },
    ]);
    expect(approved).toMatchObject({
      status: 'approved',
      revision: 2,
      createdTicketIds: [102, 101],
      approvedBy: OWNER.userId,
      createdTickets: [
        { index: 0, ticketId: 102, title: 'UI follows API', template: 'simple' },
        { index: 1, ticketId: 101, title: 'API first', template: 'simple' },
      ],
    });
    expect(h.state.events.at(-1).eventType).toBe('approved');
    expect(h.state.calls.some(call => call.sql === 'COMMIT')).toBe(true);

    const replay = await h.service.approveProposal(PROJECT_ID, draft.id, OWNER, {
      expectedRevision: 1,
    });
    expect(replay.createdTicketIds).toEqual([102, 101]);
    expect(h.ticketService.create).toHaveBeenCalledTimes(2);
  });

  test('FR3 approval rolls back all writes when any ticket/template creation fails', async () => {
    const h = makeHarness();
    const draft = await createDraft(h);
    h.ticketService.create
      .mockResolvedValueOnce({ id: 201 })
      .mockRejectedValueOnce(new Error('custom template missing'));

    await expect(
      h.service.approveProposal(PROJECT_ID, draft.id, OWNER, { expectedRevision: 1 })
    ).rejects.toThrow('custom template missing');

    expect(h.state.calls.some(call => call.sql === 'ROLLBACK')).toBe(true);
    expect(h.state.proposals.get(draft.id)).toMatchObject({
      status: 'draft',
      revision: 1,
      created_ticket_ids: [],
    });
    expect(h.state.criteria).toEqual([]);
    expect(h.state.ticketUpdates).toEqual([]);
    expect(h.state.events.some(event => event.eventType === 'approved')).toBe(false);
  });

  test('FR3/NFR2 approve/reject validate permissions, revisions, reason and not-found', async () => {
    const h = makeHarness();
    const draft = await createDraft(h);
    await expect(
      h.service.approveProposal(PROJECT_ID, draft.id, STRANGER, { expectedRevision: 1 })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.approveProposal(PROJECT_ID, draft.id, OWNER, { expectedRevision: 0 })
    ).rejects.toMatchObject({ code: 'INTAKE_REVISION_CONFLICT' });
    await expect(
      h.service.rejectProposal(PROJECT_ID, draft.id, OWNER, { expectedRevision: 1, reason: '' })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.service.rejectProposal(PROJECT_ID, draft.id, STRANGER, {
        expectedRevision: 1, reason: 'no access',
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      h.service.approveProposal(PROJECT_ID, '00000000-0000-4000-8000-000000000000', OWNER, {
        expectedRevision: 1,
      })
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  test('FR3/NFR2 approving a rejected proposal and editing approved/rejected proposals is immutable', async () => {
    const h = makeHarness();
    const draft = await createDraft(h);
    const rejected = await h.service.rejectProposal(PROJECT_ID, draft.id, OWNER, {
      expectedRevision: 1,
      reason: 'Rejected first',
    });
    expect(rejected.status).toBe('rejected');
    await expect(
      h.service.approveProposal(PROJECT_ID, draft.id, OWNER, { expectedRevision: 2 })
    ).rejects.toMatchObject({ code: 'INTAKE_PROPOSAL_NOT_APPROVABLE' });
    await expect(
      h.service.updateDraft(PROJECT_ID, draft.id, OWNER, {
        expectedRevision: 2,
        constraints: { maxItems: 2 },
      })
    ).rejects.toMatchObject({ code: 'INTAKE_PROPOSAL_IMMUTABLE' });

    const h2 = makeHarness();
    const draft2 = await createDraft(h2);
    h2.ticketService.create.mockResolvedValue({ id: 301 });
    await h2.service.approveProposal(PROJECT_ID, draft2.id, OWNER, { expectedRevision: 1 });
    await expect(
      h2.service.updateDraft(PROJECT_ID, draft2.id, OWNER, {
        expectedRevision: 2,
        constraints: { maxItems: 2 },
      })
    ).rejects.toMatchObject({ code: 'INTAKE_PROPOSAL_IMMUTABLE' });
    await expect(
      h2.service.rejectProposal(PROJECT_ID, draft2.id, OWNER, {
        expectedRevision: 2,
        reason: 'late reject',
      })
    ).rejects.toMatchObject({ code: 'INTAKE_PROPOSAL_IMMUTABLE' });
  });

  test('FR1/NFR1/NFR2 createProposal rejects concurrent generation per project and allows a later run', async () => {
    const h = makeHarness();
    let resolveGenerate;
    h.modelClient.generate.mockReturnValueOnce(new Promise((resolve) => {
      resolveGenerate = resolve;
    }));
    const first = h.service.createProposal(PROJECT_ID, OWNER, { idea: 'First generation' });
    await new Promise(resolve => setImmediate(resolve));
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, { idea: 'Overlapping generation' })
    ).rejects.toMatchObject({ code: 'INTAKE_GENERATION_IN_PROGRESS' });
    resolveGenerate(makeGenerateResult());
    await expect(first).resolves.toMatchObject({ status: 'draft' });

    h.modelClient.generate.mockResolvedValueOnce(makeGenerateResult());
    await expect(
      h.service.createProposal(PROJECT_ID, OWNER, { idea: 'Later generation' })
    ).resolves.toMatchObject({ status: 'draft' });
  });

  test('NFR2 enforces budget cap, token limits and records failed usage metadata', async () => {
    const capped = makeHarness({
      policy: makePolicy({
        limits: { maxCostUsd: 5, maxInputTokens: 10000000, maxOutputTokens: 10000000 },
      }),
      result: makeGenerateResult({
        usage: { inputTokens: 1000000, outputTokens: 1000000 },
        rawUsage: { prompt_tokens: 1000000, completion_tokens: 1000000 },
        model: 'gpt-4o',
      }),
      resolved: { model: 'gpt-4o' },
    });
    const overBudget = await capped.service.createProposal(
      PROJECT_ID,
      OWNER,
      { idea: 'Too expensive', constraints: { budgetCapUsd: 0.001 } }
    );
    expect(overBudget.status).toBe('failed');
    expect(overBudget.generationMetadata.failureCode).toBe('INTAKE_BUDGET_EXCEEDED');
    expect(overBudget.generationMetadata.tokensIn).toBe(1000000);
    expect(capped.usageLogger.log).toHaveBeenCalled();
    expect(capped.ticketService.create).not.toHaveBeenCalled();

    const tokenLimited = makeHarness({
      policy: makePolicy({
        limits: { maxCostUsd: 5, maxInputTokens: 100000, maxOutputTokens: 10 },
      }),
    });
    const tooManyTokens = await tokenLimited.service.createProposal(PROJECT_ID, OWNER, {
      idea: 'Too many tokens',
    });
    expect(tooManyTokens.status).toBe('failed');
    expect(tooManyTokens.generationMetadata.failureCode).toBe('INTAKE_TOKEN_LIMIT');
    expect(tokenLimited.ticketService.create).not.toHaveBeenCalled();

    const dailyExhausted = makeHarness({
      policy: makePolicy({ dailySpendUsd: 20 }),
    });
    const noDailyBudget = await dailyExhausted.service.createProposal(PROJECT_ID, OWNER, {
      idea: 'Daily budget exhausted',
    });
    expect(noDailyBudget.generationMetadata.failureCode).toBe('INTAKE_BUDGET_EXHAUSTED');
    expect(dailyExhausted.modelClient.generate).not.toHaveBeenCalled();
  });

  test('NFR1/NFR2 normalizes provider usage before telemetry logging', async () => {
    const h = makeHarness({
      result: makeGenerateResult({
        usage: { inputTokens: 100, outputTokens: 50 },
        rawUsage: {
          prompt_tokens: 100,
          completion_tokens: 50,
          injected_secret: 'ghp_SENTINEL_USAGE',
        },
      }),
    });
    const result = await h.service.createProposal(PROJECT_ID, OWNER, {
      idea: 'Usage normalization',
    });
    expect(result.status).toBe('draft');
    const logOptions = h.usageLogger.log.mock.calls[0][7];
    expect(logOptions.rawUsage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 50,
    });
    const serialized = JSON.stringify({
      calls: h.usageLogger.log.mock.calls,
      events: h.state.events,
      result,
    });
    expect(serialized).not.toContain('SENTINEL_USAGE');
  });

  test('NFR2 accepts valid constraint updates and rejects stale/invalid draft constraints', async () => {
    const h = makeHarness();
    const draft = await createDraft(h, { constraints: { maxItems: 2 } });
    await expect(
      h.service.updateDraft(PROJECT_ID, draft.id, OWNER, {
        expectedRevision: 1,
        constraints: { maxItems: 1 },
      })
    ).rejects.toMatchObject({ code: 'INTAKE_INVALID_ITEMS' });
    await expect(
      h.service.updateDraft(PROJECT_ID, draft.id, OWNER, {
        expectedRevision: 1,
        constraints: { unsupported: true },
      })
    ).rejects.toBeInstanceOf(ValidationError);
    expect((await h.service.getProposal(PROJECT_ID, draft.id, OWNER)).revision).toBe(1);
  });
});

describe('IntakeModelClient fg-154', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('FR1/NFR2 resolve scopes models to the project or owner registry scope', async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rows: [{
          model_id: 9,
          credential_id: 3,
          model: 'gpt-4o-mini',
          provider_type: 'openai',
          api_key_encrypted: 'enc:sk-secret',
          base_url: null,
          max_tokens: 2048,
          roles: ['planner'],
          project_id: 5,
          owner_id: 7,
        }],
      }),
    };
    const client = new IntakeModelClient({ db });
    const resolved = await client.resolve({
      projectId: PROJECT_ID,
      actorId: OWNER.userId,
      modelId: 9,
    });
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('provider_models pm'),
      [PROJECT_ID, OWNER.userId, 9, null]
    );
    expect(resolved).toMatchObject({
      modelId: 9,
      credentialId: 3,
      provider: 'openai',
      model: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com',
      maxTokens: 2048,
    });
    expect(JSON.stringify(resolved)).toContain('enc:sk-secret');

    db.query.mockResolvedValueOnce({ rows: [] });
    await expect(client.resolve({
      projectId: PROJECT_ID, actorId: OWNER.userId,
    })).rejects.toMatchObject({ code: 'INTAKE_MODEL_UNAVAILABLE' });
  });

  test('FR1/NFR2 generate calls an OpenAI-compatible endpoint with bounded tokens and safe errors', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: '{"items":[]}' } }],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      }),
    });
    const client = new IntakeModelClient({
      fetchImpl: fetchMock,
      timeoutMs: 100,
      maxRetries: 1,
    });
    let sentinelInUsage = false;
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content: '{"items":[]}' } }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 4,
          injected_secret: 'ghp_SENTINEL_USAGE',
        },
      }),
    }));
    const result = await client.generate({
      provider: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKeyEncrypted: 'enc:sk-SECRET',
      model: 'gpt-4o-mini',
      maxTokens: 99999,
      prompt: 'Build a roadmap',
    });
    sentinelInUsage = JSON.stringify(result).includes('ghp_SENTINEL_USAGE');
    expect(sentinelInUsage).toBe(false);
    expect(result.rawUsage).toBeUndefined();
    expect(result).toMatchObject({
      text: '{"items":[]}',
      provider: 'openai',
      model: 'gpt-4o-mini',
      usage: { inputTokens: 12, outputTokens: 4 },
      attempts: 1,
    });
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-SECRET',
          'Content-Type': 'application/json',
        }),
      })
    );
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.max_tokens).toBeLessThanOrEqual(4096);
    expect(payload.messages[0].content).toBe('Build a roadmap');
  });

  test('FR1 uses the Anthropic messages endpoint and extracts text/usage', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        content: [{ type: 'text', text: '{"items":[]}' }],
        usage: { input_tokens: 20, output_tokens: 7 },
      }),
    });
    const client = new IntakeModelClient({ fetchImpl: fetchMock, timeoutMs: 100 });
    const result = await client.generate({
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKeyEncrypted: 'enc:sk-ant',
      model: 'claude-3-haiku-20240307',
      prompt: 'Build a roadmap',
    });
    expect(result.text).toBe('{"items":[]}');
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 7 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/messages');
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({
      'x-api-key': 'sk-ant',
      'anthropic-version': '2023-06-01',
    });
  });

  test('NFR2 retries a transient failure at most once and never retries a 4xx', async () => {
    const successBody = JSON.stringify({
      choices: [{ message: { content: '{"items":[]}' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    const retryFetch = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, text: async () => 'unavailable' })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => successBody });
    const retryClient = new IntakeModelClient({
      fetchImpl: retryFetch,
      timeoutMs: 100,
      maxRetries: 5,
    });
    const retried = await retryClient.generate({
      provider: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKeyEncrypted: 'enc:sk',
      model: 'gpt-4o-mini',
      prompt: 'retry',
    });
    expect(retried.attempts).toBe(2);
    expect(retryFetch).toHaveBeenCalledTimes(2);

    const badFetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => 'provider body sk-SECRET',
    });
    const badClient = new IntakeModelClient({ fetchImpl: badFetch, maxRetries: 1 });
    await expect(badClient.generate({
      provider: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKeyEncrypted: 'enc:sk-SECRET',
      model: 'gpt-4o-mini',
      prompt: 'bad',
    })).rejects.toMatchObject({
      code: 'INTAKE_PROVIDER_HTTP_ERROR',
      message: 'Intake provider returned HTTP 400',
    });
    expect(badFetch).toHaveBeenCalledTimes(1);
  });

  test('NFR2 aborts a timed-out request and stays bounded', async () => {
    const fetchMock = jest.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }));
    const client = new IntakeModelClient({
      fetchImpl: fetchMock,
      timeoutMs: 15,
      maxRetries: 0,
    });
    await expect(client.generate({
      provider: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKeyEncrypted: 'enc:sk',
      model: 'gpt-4o-mini',
      prompt: 'slow',
    })).rejects.toMatchObject({ code: 'INTAKE_PROVIDER_TIMEOUT' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('IntakeModelClient response bounds fg-154', () => {
  test('NFR1/NFR2 rejects an oversized provider response without reading it unbounded', async () => {
    const reader = {
      read: jest.fn().mockResolvedValueOnce({
        done: false,
        value: new Uint8Array(IntakeModelClient.MAX_RESPONSE_BYTES + 1),
      }),
      cancel: jest.fn().mockResolvedValue(undefined),
      releaseLock: jest.fn(),
    };
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      headers: { get: () => null },
      body: { getReader: () => reader },
    });
    const client = new IntakeModelClient({ fetchImpl: fetchMock, timeoutMs: 100 });
    await expect(client.generate({
      provider: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKeyEncrypted: 'enc:sk',
      model: 'gpt-4o-mini',
      prompt: 'oversized',
    })).rejects.toMatchObject({ code: 'INTAKE_RESPONSE_TOO_LARGE' });
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(reader.cancel).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
