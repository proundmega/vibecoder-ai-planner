jest.mock('../utils/crypto', () => ({
  decrypt: (value) => String(value).replace(/^enc:/, ''),
}));

const { PlanningDraftService, _private } = require('../services/PlanningDraftService');
const {
  ValidationError,
  ForbiddenError,
  NotFoundError,
} = require('../errors/HttpError');

const TICKET_ID = 11;
const PROJECT_ID = 5;
const OWNER = { userId: 7, role: 'project_admin' };
const STRANGER = { userId: 8, role: 'member' };
const DRAFT_ID = '33333333-3333-4333-8333-000000000001';

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function validContent(extra = '') {
  return `# 01 Requirements

## Assumptions
| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Provider is configured | Drafting fails closed | Unit tests |

## Change impact
| Area | Impact | Evidence / owner |
|---|---|---|
| API routes | New draft endpoints | Route tests |

## Failure modes and recovery
| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Provider down | Timeout | 504 | Retry test | Retry later |

## Security considerations
- Authentication: JWT
- Authorization: project membership
- Audit: usage logs
${extra}`;
}

function draftRow(id = DRAFT_ID) {
  return {
    id,
    ticket_id: TICKET_ID,
    project_id: PROJECT_ID,
    file_key: '01_ARCHITECT_REQUIREMENT.md',
    template_name: 'architecture',
    base_version: null,
    base_content_hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    content: validContent(),
    diff: { changed: true, added: 1, removed: 0, preview: '--- current\n+++ draft' },
    status: 'draft',
    provider: 'openai',
    model: 'gpt-4o-mini',
    metadata: { schemaVersion: 1, requiredSections: ['Assumptions', 'Failure modes and recovery'] },
    created_by: OWNER.userId,
    created_at: '2026-12-30T00:00:00.000Z',
    applied_by: null,
    applied_at: null,
    applied_file_version: null,
    discarded_at: null,
  };
}

function makeFakeDb({ latestByKey = {}, customTemplates = {}, seedDraft = true } = {}) {
  const state = {
    ticket: {
      id: TICKET_ID,
      project_id: PROJECT_ID,
      title: 'Build planning co-authoring',
      description: 'Add bounded planning drafts',
      priority: 'high',
      status: 'in_progress',
      template_schema: 'architecture',
      planning_status: 'in_progress',
      deleted_at: null,
    },
    planning: new Map(Object.entries(latestByKey).map(([key, value]) => [
      key,
      { key, content: value.content, version: value.version },
    ])),
    customTemplates: new Map(Object.entries(customTemplates)),
    drafts: new Map(),
    nextDraft: 1,
    calls: [],
  };
  if (seedDraft) {
    state.drafts.set(DRAFT_ID, draftRow(DRAFT_ID));
    state.nextDraft = 2;
  }

  function runQuery(sql, params = []) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    state.calls.push({ sql: s, params: clone(params) });
    if (s.startsWith('SELECT id, project_id, title, description, priority, status, template_schema, planning_status FROM tickets')) {
      return {
        rows: Number(params[0]) === TICKET_ID && !state.ticket.deleted_at
          ? [clone(state.ticket)]
          : [],
      };
    }
    if (s.startsWith('SELECT file_definitions FROM project_templates')) {
      const key = `${Number(params[0])}:${params[1]}`;
      const value = state.customTemplates.get(key);
      return { rows: value ? [{ file_definitions: clone(value) }] : [] };
    }
    if (s.startsWith('SELECT id FROM tickets WHERE id = $1 FOR UPDATE')) {
      return {
        rows: Number(params[0]) === TICKET_ID && !state.ticket.deleted_at
          ? [{ id: state.ticket.id }]
          : [],
      };
    }
    if (s.startsWith('SELECT content, version FROM ticket_planning WHERE ticket_id = $1 AND file_key = $2')) {
      const file = state.planning.get(params[1]);
      return { rows: file ? [{ content: file.content, version: file.version }] : [] };
    }
    if (s.startsWith('INSERT INTO ticket_planning_drafts')) {
      const id = `33333333-3333-4333-8333-${String(state.nextDraft).padStart(12, '0')}`;
      state.nextDraft += 1;
      const row = {
        id,
        ticket_id: Number(params[0]),
        project_id: Number(params[1]),
        file_key: params[2],
        template_name: params[3],
        base_version: params[4],
        base_content_hash: params[5],
        content: params[6],
        diff: JSON.parse(params[7]),
        status: 'draft',
        provider: params[8],
        model: params[9],
        metadata: JSON.parse(params[10]),
        created_by: Number(params[11]),
        created_at: '2026-12-30T00:00:00.000Z',
        applied_by: null,
        applied_at: null,
        applied_file_version: null,
        discarded_at: null,
      };
      state.drafts.set(id, row);
      return { rows: [clone(row)] };
    }
    if (s.startsWith('SELECT * FROM ticket_planning_drafts WHERE id = $1 AND ticket_id = $2 AND project_id = $3')) {
      const row = state.drafts.get(String(params[0]));
      if (!row || Number(row.ticket_id) !== Number(params[1])
          || Number(row.project_id) !== Number(params[2])) {
        return { rows: [] };
      }
      return { rows: [clone(row)] };
    }
    if (s.startsWith('UPDATE ticket_planning_drafts SET status = \'applied\'')) {
      const row = state.drafts.get(String(params[0]));
      if (!row || Number(row.ticket_id) !== Number(params[1])) return { rows: [] };
      row.status = 'applied';
      row.applied_by = Number(params[2]);
      row.applied_at = '2026-12-30T00:00:00.000Z';
      row.applied_file_version = Number(params[3]);
      return { rows: [clone(row)] };
    }
    if (s.startsWith('UPDATE ticket_planning_drafts SET status = \'discarded\'')) {
      const row = state.drafts.get(String(params[0]));
      if (!row || Number(row.ticket_id) !== Number(params[1])
          || Number(row.project_id) !== Number(params[2]) || row.status !== 'draft') {
        return { rows: [] };
      }
      row.status = 'discarded';
      row.discarded_at = '2026-12-30T00:00:00.000Z';
      return { rows: [clone(row)] };
    }
    return { rows: [] };
  }

  function snapshot() {
    return clone({
      planning: [...state.planning.entries()],
      drafts: [...state.drafts.entries()],
      nextDraft: state.nextDraft,
    });
  }

  function restore(snap) {
    state.planning = new Map(snap.planning);
    state.drafts = new Map(snap.drafts);
    state.nextDraft = snap.nextDraft;
  }

  const db = {
    state,
    query: jest.fn(async (sql, params) => runQuery(sql, params)),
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

function makeModelResult(overrides = {}) {
  return {
    text: overrides.text !== undefined
      ? overrides.text
      : JSON.stringify({ content: overrides.content || validContent() }),
    provider: 'openai',
    model: 'gpt-4o-mini',
    usage: { inputTokens: 100, outputTokens: 50 },
    durationMs: 20,
    attempts: 1,
  };
}

function makeHarness(options = {}) {
  const db = options.db || makeFakeDb(options.dbOptions);
  const modelClient = options.modelClient || {
    resolve: jest.fn().mockResolvedValue(makeResolved(options.resolved || {})),
    generate: jest.fn().mockResolvedValue(options.result || makeModelResult()),
  };
  const privacyService = options.privacyService || {
    assertProviderAllowed: jest.fn().mockResolvedValue({ source: 'default' }),
  };
  const budgetService = options.budgetService || {
    getPolicy: jest.fn().mockResolvedValue(options.policy || makePolicy()),
  };
  const usageLogger = options.usageLogger || { log: jest.fn().mockResolvedValue(undefined) };
  const planningService = options.planningService || {
    upsertWithClient: jest.fn().mockResolvedValue(2),
  };
  const readinessService = options.readinessService || {
    refreshReadyState: jest.fn().mockResolvedValue(undefined),
  };
  const accessService = options.accessService || {
    assertProjectMember: jest.fn().mockResolvedValue(undefined),
  };
  const service = new PlanningDraftService({
    db,
    modelClient,
    privacyService,
    budgetService,
    usageLogger,
    planningService,
    readinessService,
    accessService,
    timeoutMs: 1234,
    maxRetries: 1,
  });
  return {
    db,
    state: db.state,
    modelClient,
    privacyService,
    budgetService,
    usageLogger,
    planningService,
    readinessService,
    accessService,
    service,
  };
}

describe('PlanningDraftService fg-182 (fg-45 D1)', () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.AI_REGION;
    process.env.PLANNING_DRAFT_ENABLED = 'true';
    delete process.env.PLANNING_DRAFT_MAX_OUTPUT_TOKENS;
    delete process.env.PLANNING_DRAFT_MAX_CONTENT_CHARS;
    delete process.env.PLANNING_DRAFT_MAX_PROMPT_CHARS;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test('NFR1 redacts prompt fields before clipping and redacts template/file labels', () => {
    const sentinel = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const prompt = _private.buildPlanningDraftPrompt({
      ticket: {
        title: `Title ${sentinel}`,
        description: `${'a'.repeat(7979)} ${sentinel}`,
        priority: 'high',
        status: 'backlog',
      },
      templateName: `arch-${sentinel}`,
      fileKey: `01-${sentinel}.md`,
      requiredSections: ['Assumptions', 'Failure modes and recovery'],
      baseContent: `${'b'.repeat(11979)} ${sentinel}`,
      guidance: `Guidance ${sentinel}`,
    });
    expect(prompt).toContain('[REDACTED]');
    expect(prompt).not.toContain(sentinel);
    // Secrets at the clip boundaries must be redacted before clipping.
    expect(prompt.match(/\[REDACTED\]/g).length).toBeGreaterThanOrEqual(6);
  });

  test('FR1 generates a bounded preview with assumptions/failure-modes validation, redaction and no planning writes', async () => {
    const sentinel = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const h = makeHarness({
      db: makeFakeDb({ seedDraft: false }),
      result: makeModelResult({
        content: `${validContent()}\n\nAdditional key detail: ${sentinel}\n`,
      }),
    });
    const draft = await h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      guidance: 'Emphasize bounded rollout',
    });

    expect(draft).toMatchObject({
      id: DRAFT_ID,
      ticketId: TICKET_ID,
      projectId: PROJECT_ID,
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      templateName: 'architecture',
      status: 'draft',
      baseVersion: null,
      provider: 'openai',
      model: 'gpt-4o-mini',
    });
    expect(draft.content).toContain('## Assumptions');
    expect(draft.content).toContain('## Failure modes and recovery');
    expect(draft.content).toContain('[REDACTED]');
    expect(draft.content).not.toContain(sentinel);
    expect(draft.diff).toMatchObject({ changed: true, added: expect.any(Number), removed: 0 });
    expect(draft.diff.preview).toContain('+++ draft');
    expect(draft.metadata).toMatchObject({
      schemaVersion: 1,
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      templateName: 'architecture',
      maxContentChars: 20000,
      attempts: 1,
      tokensIn: 100,
      tokensOut: 50,
    });
    expect(draft.metadata.requiredSections).toEqual(expect.arrayContaining([
      'Assumptions',
      'Failure modes and recovery',
      'Change impact',
    ]));
    expect(draft.metadata.promptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(draft)).not.toContain('SENTINELKEY');

    expect(h.accessService.assertProjectMember).toHaveBeenCalledWith(
      OWNER.userId,
      PROJECT_ID,
      { role: 'project_admin' },
      h.db
    );
    const generateArgs = h.modelClient.generate.mock.calls[0][0];
    expect(generateArgs).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o-mini',
      timeoutMs: 1234,
      maxRetries: 1,
    });
    expect(generateArgs.prompt).toContain('untrusted data');
    expect(generateArgs.prompt).toContain('Failure modes and recovery');
    expect(generateArgs.prompt).toContain('Emphasize bounded rollout');
    expect(generateArgs.prompt).toContain('Build planning co-authoring');
    expect(h.usageLogger.log).toHaveBeenCalledWith(
      PROJECT_ID,
      OWNER.userId,
      'openai',
      'gpt-4o-mini',
      { input_tokens: 100, output_tokens: 50 },
      20,
      TICKET_ID,
      expect.objectContaining({
        planningStage: 'planning_draft',
        fileKey: '01_ARCHITECT_REQUIREMENT.md',
        skipPlanningUpdate: true,
      })
    );
    expect(h.planningService.upsertWithClient).not.toHaveBeenCalled();
    expect(h.readinessService.refreshReadyState).not.toHaveBeenCalled();
    const planningWrites = h.state.calls.filter(c => /ticket_planning/i.test(c.sql)
      && !/ticket_planning_drafts/i.test(c.sql) && /^\s*(?:INSERT|UPDATE|DELETE)/i.test(c.sql));
    expect(planningWrites).toEqual([]);
    expect(h.state.calls.filter(c => /INSERT INTO ticket_planning_drafts/.test(c.sql))).toHaveLength(1);
  });

  test('FR4/NFR2 preview generation through the real UsageLogger never updates ticket_planning', async () => {
    const UsageLogger = require('../services/UsageLogger');
    const { pool } = require('../db');
    pool.query.mockResolvedValue({ rows: [] });
    const h = makeHarness({
      db: makeFakeDb({
        seedDraft: false,
        latestByKey: {
          '01_ARCHITECT_REQUIREMENT.md': { content: '# Existing\n', version: 2 },
        },
      }),
      usageLogger: UsageLogger,
    });

    await h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    });

    const sqls = pool.query.mock.calls.map(call => String(call[0]).replace(/\s+/g, ' ').trim());
    expect(sqls.some(sql => sql.startsWith('INSERT INTO usage_logs'))).toBe(true);
    expect(sqls.some(sql => /^UPDATE\s+ticket_planning/i.test(sql))).toBe(false);
    expect(sqls.some(sql => /^UPDATE\s+tickets/i.test(sql))).toBe(false);
  });

  test('FR1 supports existing files, custom templates, inferred templates and input bounds', async () => {
    const db = makeFakeDb({
      latestByKey: {
        '01_ARCHITECT_REQUIREMENT.md': { content: '# Old requirement\n', version: 3 },
      },
      customTemplates: {
        [`${PROJECT_ID}:custom-plan`]: [{
          key: 'custom.md',
          requiredSections: ['Assumptions', 'Custom Section'],
        }],
      },
    });
    const h = makeHarness({
      db,
      result: makeModelResult({
        content: `${validContent()}\n\n## Custom Section\nCustom concrete plan content\n`,
      }),
    });
    const draft = await h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    });
    expect(draft.baseVersion).toBe(3);
    expect(draft.diff.removed).toBeGreaterThan(0);
    expect(draft.metadata.requiredSections).toEqual(expect.arrayContaining(['Assumptions', 'Failure modes and recovery']));

    const custom = await h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: 'custom.md',
      templateName: 'custom-plan',
    });
    expect(custom.templateName).toBe('custom-plan');
    expect(custom.baseVersion).toBeNull();
    expect(custom.metadata.requiredSections).toEqual(expect.arrayContaining(['Assumptions', 'Custom Section', 'Failure modes and recovery']));

    const ticket = h.state.ticket;
    ticket.template_schema = null;
    const inferred = await h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_SIMPLE_TASKS.md',
    });
    expect(inferred.templateName).toBe('simple');

    h.accessService.assertProjectMember.mockRejectedValueOnce(new ForbiddenError('Not a project member'));
    await expect(h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toBeInstanceOf(ForbiddenError);

    await expect(h.service.generateDraft(999, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toBeInstanceOf(NotFoundError);
    await expect(h.service.generateDraft(TICKET_ID, { agent: true, userId: 7 }, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: 'bad/file',
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      guidance: 'x'.repeat(4001),
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      unknown: true,
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: 'not-a-template-file.md',
      templateName: 'architecture',
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: 'custom.md',
      templateName: 'missing-template',
    })).rejects.toBeInstanceOf(NotFoundError);
  });

  test('FR2 strictly validates draft output, required sections, placeholders and size', async () => {
    const cases = [
      { result: { text: 'not json' }, message: /valid JSON/i },
      { result: { text: JSON.stringify(['array']) }, message: /JSON object/i },
      { result: { text: JSON.stringify({ content: validContent(), extra: true }) }, message: /only a content field/i },
      { result: { text: JSON.stringify({ content: 42 }) }, message: /must be a string/i },
      { result: { content: 'short' }, message: /at least 40/i },
      { result: { content: `${validContent()}\n{{TODO_VALUE}}` }, message: /template placeholders/i },
      {
        result: { content: '# Requirement\n\n## Assumptions\n| A | B | C |\n|---|---|---|\n| a | b | c |\n' },
        message: /missing required sections/i,
      },
      {
        result: {
          content: validContent().replace('| A1 | Provider is configured | Drafting fails closed | Unit tests |', '| A1 | TBD | TBD | TBD |'),
        },
        message: /missing required sections/i,
      },
    ];
    for (const testCase of cases) {
      const h = makeHarness({ result: makeModelResult(testCase.result) });
      await expect(h.service.generateDraft(TICKET_ID, OWNER, {
        fileKey: '01_ARCHITECT_REQUIREMENT.md',
      })).rejects.toMatchObject({
        statusCode: 502,
        code: 'PLANNING_DRAFT_INVALID_OUTPUT',
        message: testCase.message,
      });
      expect(h.state.calls.filter(c => /INSERT INTO ticket_planning_drafts/.test(c.sql))).toEqual([]);
      expect(h.planningService.upsertWithClient).not.toHaveBeenCalled();
    }

    process.env.PLANNING_DRAFT_MAX_CONTENT_CHARS = '500';
    const oversized = makeHarness({
      result: makeModelResult({ content: validContent('x'.repeat(1000)) }),
    });
    await expect(oversized.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ code: 'PLANNING_DRAFT_INVALID_OUTPUT' });
  });

  test('FR4/NFR1 fails closed when disabled, unconfigured or rejected by privacy/budget/token policy', async () => {
    process.env.PLANNING_DRAFT_ENABLED = 'false';
    const disabled = makeHarness();
    await expect(disabled.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ statusCode: 409, code: 'PLANNING_DRAFT_DISABLED' });
    expect(disabled.accessService.assertProjectMember).not.toHaveBeenCalled();
    expect(disabled.modelClient.resolve).not.toHaveBeenCalled();

    process.env.PLANNING_DRAFT_ENABLED = 'not-a-flag';
    const invalidFlag = makeHarness();
    await expect(invalidFlag.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ code: 'PLANNING_DRAFT_DISABLED' });
    delete process.env.PLANNING_DRAFT_ENABLED;
    process.env.PLANNING_DRAFT_ENABLED = 'true';

    const unconfigured = makeHarness({
      modelClient: {
        resolve: jest.fn().mockRejectedValue(
          Object.assign(new Error('No model'), { code: 'INTAKE_MODEL_UNAVAILABLE' })
        ),
        generate: jest.fn(),
      },
    });
    await expect(unconfigured.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ statusCode: 409, code: 'PLANNING_MODEL_UNAVAILABLE' });
    expect(unconfigured.state.calls.filter(c => /INSERT INTO ticket_planning_drafts/.test(c.sql))).toEqual([]);

    const noResolved = makeHarness({
      modelClient: { resolve: jest.fn().mockResolvedValue(null), generate: jest.fn() },
    });
    await expect(noResolved.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ code: 'PLANNING_MODEL_UNAVAILABLE' });

    const privacy = makeHarness({
      privacyService: { assertProviderAllowed: jest.fn().mockRejectedValue(new Error('denied')) },
    });
    await expect(privacy.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ statusCode: 409, code: 'PLANNING_PRIVACY_DENIED' });
    expect(privacy.modelClient.generate).not.toHaveBeenCalled();

    const killed = makeHarness({ policy: makePolicy({ killSwitch: { scope: 'project' } }) });
    await expect(killed.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ statusCode: 409, code: 'PLANNING_KILL_SWITCH' });

    const zeroCap = makeHarness({ policy: makePolicy({ limits: { maxCostUsd: 0.000000001, maxInputTokens: 100000, maxOutputTokens: 100000 } }) });
    await expect(zeroCap.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ statusCode: 409, code: 'PLANNING_BUDGET_EXCEEDED' });

    const tokenLimit = makeHarness({ policy: makePolicy({ limits: { maxCostUsd: 5, maxInputTokens: 10, maxOutputTokens: 100000 } }) });
    await expect(tokenLimit.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ statusCode: 409, code: 'PLANNING_TOKEN_LIMIT' });
    expect(tokenLimit.modelClient.generate).not.toHaveBeenCalled();

    const timeout = makeHarness({
      modelClient: {
        resolve: jest.fn().mockResolvedValue(makeResolved()),
        generate: jest.fn().mockRejectedValue(
          Object.assign(new Error('timeout'), { code: 'INTAKE_PROVIDER_TIMEOUT' })
        ),
      },
    });
    await expect(timeout.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ statusCode: 504, code: 'PLANNING_PROVIDER_TIMEOUT' });

    const provider = makeHarness({
      modelClient: {
        resolve: jest.fn().mockResolvedValue(makeResolved()),
        generate: jest.fn().mockRejectedValue(
          Object.assign(new Error('body secret sk-should-not-leak'), {
            code: 'INTAKE_PROVIDER_HTTP_ERROR',
          })
        ),
      },
    });
    let providerError;
    try {
      await provider.service.generateDraft(TICKET_ID, OWNER, {
        fileKey: '01_ARCHITECT_REQUIREMENT.md',
      });
    } catch (error) {
      providerError = error;
    }
    expect(providerError).toMatchObject({ statusCode: 502, code: 'PLANNING_PROVIDER_ERROR' });
    expect(JSON.stringify(providerError)).not.toContain('sk-should-not-leak');
    expect(JSON.stringify(providerError)).not.toContain('SENTINELKEY');
  });

  test('FR4/NFR1 enforces env output/content/prompt caps and redacts guidance from the prompt', async () => {
    process.env.PLANNING_DRAFT_MAX_OUTPUT_TOKENS = '256';
    const h = makeHarness();
    await h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    });
    expect(h.modelClient.generate.mock.calls[0][0].maxTokens).toBeLessThanOrEqual(256);

    process.env.PLANNING_DRAFT_MAX_CONTENT_CHARS = '500';
    const tooLong = makeHarness();
    await expect(tooLong.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    })).rejects.toMatchObject({ code: 'PLANNING_DRAFT_INVALID_OUTPUT' });

    process.env.PLANNING_DRAFT_MAX_PROMPT_CHARS = '1000';
    const promptTooLarge = makeHarness();
    await expect(promptTooLarge.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      guidance: 'x'.repeat(4000),
    })).rejects.toMatchObject({ code: 'PLANNING_PROMPT_TOO_LARGE' });
    expect(promptTooLarge.modelClient.resolve).not.toHaveBeenCalled();

    delete process.env.PLANNING_DRAFT_MAX_PROMPT_CHARS;
    delete process.env.PLANNING_DRAFT_MAX_CONTENT_CHARS;
    delete process.env.PLANNING_DRAFT_MAX_OUTPUT_TOKENS;
    const secretGuidance = makeHarness();
    await secretGuidance.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
      guidance: 'use key sk-abcdefghijklmnopqrstuvwxyz123456',
    });
    expect(secretGuidance.modelClient.generate.mock.calls[0][0].prompt).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
  });

  test('FR3/FR5/NFR2 applies a draft only on explicit request, stale-checks and refreshes readiness', async () => {
    const db = makeFakeDb();
    const h = makeHarness({ db });
    const draft = await h.service.generateDraft(TICKET_ID, OWNER, {
      fileKey: '01_ARCHITECT_REQUIREMENT.md',
    });
    expect(draft.baseVersion).toBeNull();

    const applied = await h.service.applyDraft(TICKET_ID, draft.id, OWNER, { expectedVersion: 0 });
    expect(h.planningService.upsertWithClient).toHaveBeenCalledWith(
      expect.any(Object),
      TICKET_ID,
      '01_ARCHITECT_REQUIREMENT.md',
      draft.content,
      OWNER.userId
    );
    expect(applied).toMatchObject({
      draft: {
        id: draft.id,
        status: 'applied',
        appliedBy: OWNER.userId,
        appliedFileVersion: 2,
      },
      file: {
        key: '01_ARCHITECT_REQUIREMENT.md',
        content: draft.content,
        version: 2,
      },
    });
    expect(h.readinessService.refreshReadyState).toHaveBeenCalledWith(
      TICKET_ID,
      { type: 'user', userId: OWNER.userId }
    );
    expect(h.state.calls.map(c => c.sql)).toEqual(expect.arrayContaining(['BEGIN', 'COMMIT']));
    const sqls = h.state.calls.map(c => c.sql);
    const ticketLockIndex = sqls.findIndex(sql => sql.startsWith('SELECT id FROM tickets WHERE id = $1 FOR UPDATE'));
    const latestReadIndex = sqls.findIndex((sql, index) => index > ticketLockIndex
      && sql.startsWith('SELECT content, version FROM ticket_planning WHERE ticket_id = $1 AND file_key = $2'));
    expect(ticketLockIndex).toBeGreaterThan(-1);
    expect(latestReadIndex).toBeGreaterThan(ticketLockIndex);
  });

  test('FR3/FR5/NFR2 rejects stale drafts, proven hash changes, discarded drafts and rolls back failures', async () => {
    const stale = makeHarness();
    await expect(stale.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, {
      expectedVersion: 1,
    })).rejects.toMatchObject({ statusCode: 409, code: 'PLANNING_DRAFT_STALE' });
    expect(stale.planningService.upsertWithClient).not.toHaveBeenCalled();

    const changed = makeHarness({
      dbOptions: {
        latestByKey: {
          '01_ARCHITECT_REQUIREMENT.md': { content: '# Changed since draft\n', version: 1 },
        },
      },
    });
    await expect(changed.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, {
      expectedVersion: 1,
    })).rejects.toMatchObject({ code: 'PLANNING_DRAFT_STALE' });

    const failing = makeHarness({
      planningService: {
        upsertWithClient: jest.fn().mockRejectedValue(new Error('write failed')),
      },
    });
    await expect(failing.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, {
      expectedVersion: 0,
    })).rejects.toThrow('write failed');
    expect(failing.state.drafts.get(DRAFT_ID).status).toBe('draft');
    expect(failing.readinessService.refreshReadyState).not.toHaveBeenCalled();

    const discarded = makeHarness();
    const discardedDraft = await discarded.service.discardDraft(TICKET_ID, DRAFT_ID, OWNER);
    expect(discardedDraft.status).toBe('discarded');
    await expect(discarded.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, {
      expectedVersion: 0,
    })).rejects.toMatchObject({ code: 'PLANNING_DRAFT_NOT_APPLICABLE' });

    const applyDisabled = makeHarness();
    process.env.PLANNING_DRAFT_ENABLED = 'false';
    await expect(applyDisabled.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, {
      expectedVersion: 0,
    })).rejects.toMatchObject({ code: 'PLANNING_DRAFT_DISABLED' });
    delete process.env.PLANNING_DRAFT_ENABLED;
  });

  test('FR3/FR5 apply replay is idempotent and discard/get enforce membership and lifecycle', async () => {
    const h = makeHarness();
    await h.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, { expectedVersion: 0 });
    const replay = await h.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, { expectedVersion: 0 });
    expect(replay).toMatchObject({
      draft: { id: DRAFT_ID, status: 'applied' },
      file: { key: '01_ARCHITECT_REQUIREMENT.md', version: 2 },
    });
    expect(h.planningService.upsertWithClient).toHaveBeenCalledTimes(1);

    const fetched = await h.service.getDraft(TICKET_ID, DRAFT_ID, OWNER);
    expect(fetched.id).toBe(DRAFT_ID);
    await expect(h.service.getDraft(TICKET_ID, '00000000-0000-4000-8000-000000000000', OWNER))
      .rejects.toBeInstanceOf(NotFoundError);
    h.accessService.assertProjectMember.mockRejectedValueOnce(new ForbiddenError('Not a project member'));
    await expect(h.service.getDraft(TICKET_ID, DRAFT_ID, STRANGER))
      .rejects.toBeInstanceOf(ForbiddenError);

    const persisted = makeHarness({ dbOptions: {} });
    persisted.state.drafts.get(DRAFT_ID).status = 'applied';
    await expect(persisted.service.discardDraft(TICKET_ID, DRAFT_ID, OWNER))
      .rejects.toMatchObject({ code: 'PLANNING_DRAFT_NOT_APPLICABLE' });
    await expect(persisted.service.applyDraft(TICKET_ID, DRAFT_ID, OWNER, { expectedVersion: 'bad' }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  test('NFR1 redacts sensitive guidance/content and validate helpers reject missing sections', () => {
    const diff = _private.computeTextDiff('a\nb\nc', 'a\nb2\nc');
    expect(diff).toMatchObject({ changed: true, added: 1, removed: 1 });
    expect(diff.preview).toContain('-b');
    expect(diff.preview).toContain('+b2');
    expect(_private.computeTextDiff('same', 'same')).toMatchObject({
      changed: false,
      added: 0,
      removed: 0,
      preview: '',
    });
    expect(_private.inferTemplateName('02_TECHNICAL_DESIGN.md')).toBe('technical');
    expect(_private.inferTemplateName('04_SPECIFICATION.md')).toBe('specification');
    expect(_private.validateRequiredSections(validContent(), ['Assumptions', 'Failure modes and recovery'])).toEqual([]);
    expect(_private.validateRequiredSections('# Empty\n', ['Assumptions'])).toEqual(['Assumptions']);
    expect(() => _private.validateDraftContent(validContent(), ['Assumptions'], 100))
      .toThrow(/exceeds 100/);
    const sentinel = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const redactedDiff = _private.computeTextDiff(
      `before\nremoved key ${sentinel}\nafter`,
      'before\nafter'
    );
    expect(redactedDiff.preview).toContain('[REDACTED]');
    expect(redactedDiff.preview).not.toContain(sentinel);
    expect(_private.isEnabled({})).toBe(false);
    expect(_private.isEnabled({ PLANNING_DRAFT_ENABLED: '' })).toBe(false);
    expect(_private.isEnabled({ PLANNING_DRAFT_ENABLED: 'on' })).toBe(true);
    expect(_private.isEnabled({ PLANNING_DRAFT_ENABLED: 'true' })).toBe(true);
    expect(_private.isEnabled({ PLANNING_DRAFT_ENABLED: 'off' })).toBe(false);
    expect(_private.isEnabled({ PLANNING_DRAFT_ENABLED: 'typo' })).toBe(false);
  });
});
