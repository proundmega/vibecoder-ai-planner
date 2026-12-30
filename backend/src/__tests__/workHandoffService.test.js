jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

const { pool } = require('../db');
const WorkHandoffService = require('../services/WorkHandoffService');

function validPayload(overrides = {}) {
  return {
    schemaVersion: 1,
    taskId: '22222222-2222-4222-8222-222222222222',
    attempt: 1,
    role: 'builder',
    status: 'succeeded',
    planRef: {
      planId: '11111111-1111-4111-8111-111111111111',
      version: 1,
      checksum: 'a'.repeat(64),
    },
    branch: 'vibecode/ticket-42/1/t1',
    headSha: 'abcdef1234567',
    diffSummary: {
      files: [{ path: 'backend/src/a.js', additions: 3, deletions: 1 }],
      filesChanged: 1,
      additions: 3,
      deletions: 1,
    },
    verification: {
      passed: true,
      checks: [{ name: 'unit', status: 'passed', exitCode: 0, durationMs: 20 }],
    },
    findings: [{ severity: 'low', path: 'backend/src/a.js', line: 4, message: 'Nit' }],
    decisions: ['Kept change small'],
    residualRisks: ['No e2e'],
    openQuestions: ['Follow-up?'],
    ...overrides,
  };
}

describe('fg-40 WorkHandoffService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
  });

  test('FR4 records a bounded schema v1 handoff with checksum and redacted summary', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 1, task_id: '22222222-2222-4222-8222-222222222222', created_at: 'now' }],
    });
    const task = {
      id: '22222222-2222-4222-8222-222222222222',
      role: 'builder',
      project_id: 10,
      ticket_id: 42,
      plan_id: '11111111-1111-4111-8111-111111111111',
    };
    const result = await WorkHandoffService.recordHandoff({
      task,
      attempt: 1,
      payload: validPayload(),
    });
    expect(result.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(result.handoff.schemaVersion).toBe(1);
    expect(result.handoff.findings).toHaveLength(1);
    expect(result.handoff.planRef.planId).toBe('11111111-1111-4111-8111-111111111111');
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO work_task_handoffs');
    expect(params[5]).toBe(1);
    expect(params[6]).toBe(result.checksum);
  });

  test('FR4 validates explicit checksum and rejects mismatches', async () => {
    const payload = validPayload();
    const { checksum } = require('../services/WorkHandoffService').validateHandoff(payload);
    expect(() => require('../services/WorkHandoffService').validateHandoff({
      ...payload, checksum: 'b'.repeat(64),
    })).toThrow(/checksum mismatch/);
    expect(require('../services/WorkHandoffService').validateHandoff({
      ...payload, checksum,
    }).checksum).toBe(checksum);
  });

  test('FR4 rejects malformed, oversized and secret-bearing payloads fail closed', async () => {
    await expect(WorkHandoffService.recordHandoff({ task: { id: 't', role: 'builder' }, payload: validPayload() }))
      .rejects.toThrow();
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({ schemaVersion: 2 })))
      .toThrow(/schemaVersion/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({ role: 'merger' })))
      .toThrow(/role/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({ status: 'running' })))
      .toThrow(/status/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({ headSha: 'xyz' })))
      .toThrow(/headSha/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({
      findings: Array.from({ length: 51 }, () => ({ severity: 'low', message: 'x' })),
    }))).toThrow(/findings exceeds/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({
      decisions: ['x'.repeat(2001)],
    }))).toThrow(/exceeds/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({
      findings: [{ severity: 'high', path: '../escape', message: 'bad path' }],
    }))).toThrow(/path/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({
      decisions: ['token is ghp_abcdefghijklmnopqrstuvwxyz123456'],
    }))).toThrow(/secret/i);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({
      residualRisks: ['SECRET_SENTINEL present'],
    }))).toThrow(/secret/i);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({
      prompt: 'raw prompt should not be persisted',
    }))).toThrow(/forbidden field/);
    expect(() => require('../services/WorkHandoffService').validateHandoff(validPayload({
      decisions: ['x'.repeat(70_000)],
    }))).toThrow();
  });

  test('FR4 dependent context is curated and excludes raw payloads', () => {
    const context = require('../services/WorkHandoffService').curateDependentContext([{
      task_id: 'a',
      attempt: 1,
      payload: validPayload({ rawPrompt: 'ignored', prompt: 'ignored' }),
    }]);
    expect(context).toHaveLength(1);
    expect(context[0].taskId).toBe('22222222-2222-4222-8222-222222222222');
    expect(context[0].changedPaths).toEqual(['backend/src/a.js']);
    expect(context[0].findings[0].severity).toBe('low');
    expect(context[0].verification.passed).toBe(true);
    expect(context[0]).not.toHaveProperty('payload');
    expect(context[0]).not.toHaveProperty('rawPrompt');
    expect(context[0]).not.toHaveProperty('prompt');
  });

  test('FR4 lists handoffs bounded by limit', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 1, task_id: 't' }] });
    const rows = await WorkHandoffService.listForTask('22222222-2222-4222-8222-222222222222', { limit: 5000 });
    expect(rows).toHaveLength(1);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('FROM work_task_handoffs');
    expect(params[1]).toBe(200);
  });
});
