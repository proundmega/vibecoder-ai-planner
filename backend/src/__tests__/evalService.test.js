jest.mock('../db', () => ({
  pool: { query: jest.fn() },
  transaction: jest.fn(),
}));

const { pool, transaction } = require('../db');
const EvalService = require('../services/EvalService');
const { NotFoundError, ValidationError } = require('../errors/HttpError');

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID_2 = '22222222-2222-4222-8222-222222222222';
const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

function runRow(overrides = {}) {
  return {
    id: RUN_ID,
    project_id: 5,
    run_key: 'run-1',
    kind: 'coding',
    config_hash: 'cfg-hash-1',
    model: 'model-a',
    provider: 'provider-a',
    prompt_version: 'prompt-v1',
    started_at: '2026-12-16T10:00:00.000Z',
    finished_at: '2026-12-16T10:05:00.000Z',
    pass_rate: '0.5000',
    verify_pass_rate: '0.5000',
    avg_cost_usd: '0.500000',
    avg_tokens: 8,
    avg_duration_ms: 75,
    metadata: { _payloadHash: 'hash-1', note: 'ok' },
    created_at: '2026-12-16T10:05:01.000Z',
    ...overrides,
  };
}

function taskRow(overrides = {}) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    run_id: RUN_ID,
    task_id: 'task-a',
    passed: false,
    guard_blocked: null,
    verify_passed: false,
    cost_usd: '0.000000',
    tokens: 5,
    duration_ms: 50,
    diff: { files: 1, lines: 2 },
    failure_reasons: ['failed'],
    logs_path: 'logs/run-1/task-a.log',
    created_at: '2026-12-16T10:05:01.000Z',
    ...overrides,
  };
}

function payload(overrides = {}) {
  return {
    runKey: 'run-1',
    kind: 'coding',
    configHash: 'cfg-hash-1',
    model: 'model-a',
    provider: 'provider-a',
    promptVersion: 'prompt-v1',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:05:00.000Z',
    metadata: { note: 'ok' },
    tasks: [
      {
        taskId: 'task-b',
        passed: true,
        guardBlocked: false,
        verifyPassed: true,
        costUsd: 1.0,
        tokens: 10,
        durationMs: 100,
        diff: { files: 2, lines: 20 },
        failureReasons: [],
        logsPath: 'logs/run-1/task-b.log',
      },
      {
        taskId: 'task-a',
        passed: false,
        guardBlocked: null,
        verifyPassed: false,
        costUsd: 0,
        tokens: 5,
        durationMs: 50,
        diff: { files: 1, lines: 2 },
        failureReasons: [`failed ${SECRET}`],
        logsPath: 'logs/run-1/task-a.log',
      },
    ],
    ...overrides,
  };
}

function clientForIngest(existingByKey = new Map(), projectRows = [{ id: 5 }]) {
  const insertedRuns = [];
  const taskRows = [];
  const query = jest.fn(async (sql, params = []) => {
    if (sql.includes('SELECT id FROM projects')) return { rows: projectRows };
    if (sql.includes('INSERT INTO eval_runs')) {
      const key = `${params[0]}:${params[1]}`;
      if (existingByKey.has(key)) return { rows: [] };
      const row = runRow({
        id: params[1] === 'run-2' ? RUN_ID_2 : RUN_ID,
        project_id: params[0],
        run_key: params[1],
        kind: params[2],
        config_hash: params[3],
        model: params[4],
        provider: params[5],
        prompt_version: params[6],
        started_at: params[7],
        finished_at: params[8],
        pass_rate: params[9],
        verify_pass_rate: params[10],
        avg_cost_usd: params[11],
        avg_tokens: params[12],
        avg_duration_ms: params[13],
        metadata: JSON.parse(params[14]),
      });
      existingByKey.set(key, row);
      insertedRuns.push(row);
      return { rows: [row] };
    }
    if (sql.includes('SELECT * FROM eval_runs WHERE project_id = $1 AND run_key = $2')) {
      const row = existingByKey.get(`${params[0]}:${params[1]}`);
      return { rows: row ? [row] : [] };
    }
    if (sql.includes('INSERT INTO eval_tasks')) {
      const row = taskRow({
        run_id: params[0],
        task_id: params[1],
        passed: params[2],
        guard_blocked: params[3],
        verify_passed: params[4],
        cost_usd: params[5],
        tokens: params[6],
        duration_ms: params[7],
        diff: JSON.parse(params[8]),
        failure_reasons: JSON.parse(params[9]),
        logs_path: params[10],
      });
      taskRows.push(row);
      return { rows: [row] };
    }
    if (sql.includes('SELECT * FROM eval_tasks WHERE run_id = $1')) {
      return {
        rows: taskRows
          .filter((row) => row.run_id === params[0])
          .sort((a, b) => a.task_id.localeCompare(b.task_id)),
      };
    }
    return { rows: [] };
  });
  return { query, insertedRuns, taskRows };
}

describe('EvalService ingest (FR9)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    transaction.mockImplementation(async (fn) => fn(global.__txClient));
  });

  test('fr9_ingestsAProjectScopedRunAndDerivesMetrics', async () => {
    const client = clientForIngest();
    global.__txClient = client;
    const input = payload();
    input.metadata = { note: 'ok', token: SECRET };

    const result = await EvalService.ingestRun(5, input);

    expect(transaction).toHaveBeenCalled();
    expect(result.replayed).toBe(false);
    expect(result.run).toMatchObject({
      id: RUN_ID,
      projectId: 5,
      runKey: 'run-1',
      kind: 'coding',
      configHash: 'cfg-hash-1',
      model: 'model-a',
      provider: 'provider-a',
      promptVersion: 'prompt-v1',
      passRate: 0.5,
      verifyPassRate: 0.5,
      avgCostUsd: 0.5,
      avgTokens: 8,
      avgDurationMs: 75,
    });
    expect(result.run.metadata.token).toBe('[REDACTED]');
    expect(JSON.stringify(result.run)).not.toContain(SECRET);
    expect(result.tasks.map((task) => task.taskId)).toEqual(['task-a', 'task-b']);
    expect(result.tasks[0].failureReasons[0]).toContain('[REDACTED]');
    expect(JSON.stringify(result.tasks)).not.toContain(SECRET);
    const runInsert = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO eval_runs'));
    expect(runInsert[0]).toContain('ON CONFLICT (project_id, run_key) DO NOTHING');
    expect(runInsert[1][0]).toBe(5);
    expect(runInsert[1][1]).toBe('run-1');
    const taskInserts = client.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO eval_tasks'));
    expect(taskInserts).toHaveLength(2);
    expect(taskInserts[0][1][1]).toBe('task-a');
  });

  test('fr9_replaysIdenticalRunKeyPayloadAndRejectsConflictingPayload', async () => {
    const store = new Map();
    const client = clientForIngest(store);
    global.__txClient = client;

    const first = await EvalService.ingestRun(5, payload());
    expect(first.replayed).toBe(false);

    const replay = await EvalService.ingestRun(5, payload());
    expect(replay.replayed).toBe(true);
    expect(replay.run.id).toBe(first.run.id);
    expect(replay.tasks.map((task) => task.taskId)).toEqual(['task-a', 'task-b']);

    const changed = payload();
    changed.tasks[0].passed = false;
    await expect(EvalService.ingestRun(5, changed)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      statusCode: 409,
    });
  });

  test('fr9_rejectsDuplicateTaskIdsWithConflictBeforeInsert', async () => {
    const client = clientForIngest();
    global.__txClient = client;
    const input = payload();
    input.tasks[1].taskId = 'task-b';

    await expect(EvalService.ingestRun(5, input)).rejects.toMatchObject({
      code: 'DUPLICATE_TASK_ID',
      statusCode: 409,
    });
    expect(transaction).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });

  test('nfr3_rejectsCredentialShapedRunKeyConfigHashAndTaskId', async () => {
    const client = clientForIngest();
    global.__txClient = client;
    const cases = [
      payload({ runKey: SECRET }),
      payload({ configHash: SECRET }),
      payload({ tasks: [{ taskId: SECRET, passed: true }] }),
    ];
    for (const input of cases) {
      await expect(EvalService.ingestRun(5, input)).rejects.toBeInstanceOf(ValidationError);
    }
    expect(transaction).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });

  test('fr9_rejectsMissingProjectWithNotFound', async () => {
    const client = clientForIngest(new Map(), []);
    global.__txClient = client;

    await expect(EvalService.ingestRun(5, payload())).rejects.toBeInstanceOf(NotFoundError);
  });

  test('nfr6_rejectsInvalidIngestPayloadsAndBounds', async () => {
    const cases = [
      () => payload({ kind: 'unknown' }),
      () => payload({ runKey: '../escape' }),
      () => payload({ configHash: '' }),
      () => payload({ startedAt: 'not-a-date' }),
      () => payload({ startedAt: '2026-12-16T10:05:00.000Z', finishedAt: '2026-12-16T10:00:00.000Z' }),
      () => payload({ passRate: 1.1 }),
      () => payload({ verifyPassRate: -0.1 }),
      () => payload({ avgCostUsd: Infinity }),
      () => payload({ avgTokens: -1 }),
      () => payload({ tasks: [] }),
      () => payload({ tasks: Array.from({ length: 501 }, (_, i) => ({ taskId: `t${i}`, passed: true })) }),
      () => payload({ tasks: [{ taskId: '../bad', passed: true }] }),
      () => payload({ tasks: [{ taskId: 'task-a', passed: 'yes' }] }),
      () => payload({ tasks: [{ taskId: 'task-a', passed: true, failureReasons: ['x'.repeat(501)] }] }),
      () => payload({ tasks: [{ taskId: 'task-a', passed: true, failureReasons: [' '] }] }),
      () => payload({ tasks: [{ taskId: 'task-a', passed: true, logsPath: '/abs/path' }] }),
      () => payload({ tasks: [{ taskId: 'task-a', passed: true, logsPath: '../secret' }] }),
      () => payload({ metadata: { _payloadHash: 'mine' } }),
      () => payload({ tasks: [{ taskId: 'task-a', passed: true, costUsd: -1 }] }),
      () => payload({ tasks: [{ taskId: 'task-a', passed: true, tokens: 2147483648 }] }),
      () => payload({ metadata: { blob: 'x'.repeat(40000) } }),
      () => payload({ tasks: [{
        taskId: 'task-a', passed: true,
        diff: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 'x'.repeat(5000)])),
      }] }),
    ];
    for (const make of cases) {
      await expect(EvalService.ingestRun(5, make())).rejects.toBeInstanceOf(ValidationError);
    }
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('EvalService reads and reports (FR10)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('fr10_listsProjectRunsWithKindLimitAndOffsetBounds', async () => {
    pool.query.mockResolvedValueOnce({ rows: [runRow()] });

    const runs = await EvalService.listRuns(5, { kind: 'coding', limit: 10, offset: 20 });

    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: RUN_ID, projectId: 5, runKey: 'run-1' });
    expect(runs[0].metadata).toEqual({ note: 'ok' });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('WHERE project_id = $1 AND kind = $2');
    expect(sql).toContain('ORDER BY COALESCE(finished_at, started_at) DESC');
    expect(sql).toContain('LIMIT $3 OFFSET $4');
    expect(params).toEqual([5, 'coding', 10, 20]);

    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(EvalService.listRuns(5)).resolves.toEqual([]);
  });

  test('fr10_readsRunWithOrderedTasksAndBoundedReport', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [runRow({ metadata: JSON.stringify({ _payloadHash: 'h', note: `token ${SECRET}` }) })] })
      .mockResolvedValueOnce({
        rows: [
          taskRow({ failure_reasons: JSON.stringify([`failed ${SECRET}`]), diff: JSON.stringify({ preview: SECRET }) }),
          taskRow({
            id: '44444444-4444-4444-8444-444444444444',
            task_id: 'task-b',
            passed: true,
            verify_passed: true,
            failure_reasons: [],
          }),
        ],
      });

    const data = await EvalService.getRun(5, RUN_ID);

    expect(data.run.id).toBe(RUN_ID);
    expect(data.tasks.map((task) => task.taskId)).toEqual(['task-a', 'task-b']);
    const all = JSON.stringify(data);
    expect(all).not.toContain(SECRET);
    expect(all).toContain('[REDACTED]');
    expect(data.report.summary).toMatchObject({
      schemaVersion: 1,
      runId: RUN_ID,
      totalTasks: 2,
      passedTasks: 1,
      allPassed: false,
    });
    expect(data.report.json.schema_version).toBe(1);
    expect(data.report.json.all_passed).toBe(false);
    expect(data.report.json.aggregate.total_tasks).toBe(2);
    expect(data.report.json.tasks[0].task_id).toBe('task-a');
    expect(data.report.markdown).toContain('# Evaluation Report');
    expect(data.report.markdown).toContain('task-a');
    expect(data.report.markdown).toContain('pass_rate');
    expect(pool.query.mock.calls[0][1]).toEqual([RUN_ID, 5]);
    expect(pool.query.mock.calls[1][0]).toContain('ORDER BY task_id ASC');
  });

  test('fr9_returnsNotFoundWhenRunBelongsToAnotherProject', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(EvalService.getRun(5, RUN_ID)).rejects.toBeInstanceOf(NotFoundError);
    await expect(EvalService.getRun(5, 'not-a-uuid')).rejects.toBeInstanceOf(ValidationError);
  });

  test('fr10_reportUsesDynamicInlineCodeFenceForBacktickDiffs', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [runRow({ metadata: '{}' })] })
      .mockResolvedValueOnce({
        rows: [taskRow({
          failure_reasons: '[]',
          diff: JSON.stringify({ note: 'value ``` with ` ticks' }),
        })],
      });

    const data = await EvalService.getRun(5, RUN_ID);

    expect(data.report.markdown).toContain(
      '- Diff: ````{"note":"value ``` with ` ticks"}````');
  });

  test('fr10_trendsAreChronologicalLatestNWithEmptyHistory', async () => {
    const older = runRow({ id: RUN_ID, run_key: 'older', finished_at: '2026-12-16T10:00:00.000Z' });
    const newer = runRow({ id: RUN_ID_2, run_key: 'newer', finished_at: '2026-12-16T11:00:00.000Z' });
    pool.query.mockResolvedValueOnce({ rows: [older, newer] });

    const trends = await EvalService.getTrends(5, { kind: 'adversarial', limit: 5 });

    expect(trends.map((point) => point.runKey)).toEqual(['older', 'newer']);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('ORDER BY COALESCE(finished_at, started_at) DESC');
    expect(sql).toContain('ORDER BY COALESCE(finished_at, started_at) ASC');
    expect(sql).toContain('LIMIT $3');
    expect(params).toEqual([5, 'adversarial', 5]);

    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(EvalService.getTrends(5, { limit: 10 })).resolves.toEqual([]);
  });

  test('nfr3_redactsLegacyCredentialShapedIdentifiersOnRead', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [runRow({ run_key: `run-${SECRET}`, config_hash: SECRET })],
      })
      .mockResolvedValueOnce({
        rows: [taskRow({ task_id: `task-${SECRET}`, failure_reasons: '[]' })],
      });

    const data = await EvalService.getRun(5, RUN_ID);

    expect(JSON.stringify(data)).not.toContain(SECRET);
    expect(data.run.runKey).toContain('[REDACTED]');
    expect(data.run.configHash).toContain('[REDACTED]');
    expect(data.tasks[0].taskId).toContain('[REDACTED]');
    expect(data.report.markdown).not.toContain(SECRET);
  });

  test('nfr6_rejectsInvalidQueryBoundsAndPropagatesStorageFailure', async () => {
    await expect(EvalService.listRuns(5, { kind: 'bad' }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(EvalService.listRuns(5, { limit: 0 }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(EvalService.listRuns(5, { limit: 101 }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(EvalService.listRuns(5, { offset: -1 }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(EvalService.getTrends(5, { limit: 101 }))
      .rejects.toBeInstanceOf(ValidationError);

    pool.query.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(EvalService.listRuns(5)).rejects.toThrow('database unavailable');
  });
});
