jest.mock('../services/ProjectAccessService', () => ({
  assertProjectMember: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../db', () => {
  const pool = {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
  };
  return {
    pool,
    transaction: jest.fn(async (fn) => fn({
      query: (...args) => pool.query(...args),
    })),
  };
});

const { pool, transaction } = require('../db');
const ProjectAccessService = require('../services/ProjectAccessService');
const RequirementTraceService = require('../services/RequirementTraceService');

const REQUIREMENTS = `
| ID | Requirement | Acceptance |
|---|---|---|
| FR1 | Reset password | A token resets the password |
| FR2 | Audit reset | An audit row is written |
| NFR1 | No secrets | Redaction test passes |
`;

beforeEach(() => {
  jest.clearAllMocks();
  pool.query.mockResolvedValue({ rows: [] });
});

describe('FR1 requirement registry', () => {
  test('parses one row per requirement', () => {
    const { requirements, errors } = RequirementTraceService.parseRequirements(REQUIREMENTS);

    expect(errors).toEqual([]);
    expect(requirements.map(row => row.id)).toEqual(['FR1', 'FR2', 'NFR1']);
    expect(requirements[0].acceptance).toContain('resets the password');
  });

  test('rejects duplicate ids and missing acceptance', () => {
    const { errors } = RequirementTraceService.parseRequirements(`
| ID | Requirement | Acceptance |
|---|---|---|
| FR1 | One | A |
| FR1 | Duplicate | B |
| FR2 | No acceptance | |
`);

    expect(errors).toEqual([
      { code: 'DUPLICATE_REQUIREMENT_ID', requirementId: 'FR1' },
      { code: 'MISSING_ACCEPTANCE', requirementId: 'FR2' },
    ]);
  });
});

describe('FR2 mapping declarations', () => {
  test('manifest and annotations resolve code and test refs', () => {
    const registry = RequirementTraceService.parseRequirements(REQUIREMENTS);
    const known = new Set(registry.requirements.map(row => row.id));
    const manifest = RequirementTraceService.parseManifest(JSON.stringify({
      requirements: {
        FR1: { code: ['backend/src/services/PasswordService.js'], tests: ['backend/src/__tests__/password.test.js::resets'] },
      },
    }), known);
    const annotations = RequirementTraceService.collectAnnotations([
      { file: 'backend/src/services/AuditService.js', text: '// @req FR2' },
      { file: 'backend/src/__tests__/audit.test.js', text: "it('FR2 writes an audit row', () => {})" },
    ], known);

    expect(manifest.errors).toEqual([]);
    expect(manifest.mappings.FR1.code).toEqual(['backend/src/services/PasswordService.js']);
    expect(annotations.mappings.FR2.code).toEqual(['backend/src/services/AuditService.js']);
    expect(annotations.mappings.FR2.tests).toEqual(['backend/src/__tests__/audit.test.js']);
  });

  test('an unknown manifest id fails instead of attaching evidence', () => {
    const { errors } = RequirementTraceService.parseManifest(
      { requirements: { FR99: { code: ['x.js'], tests: [] } } },
      new Set(['FR1'])
    );

    expect(errors).toEqual([{ code: 'UNKNOWN_REQUIREMENT_ID', requirementId: 'FR99' }]);
  });

  test('an unmapped requirement is missing', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      evidenceSha: 'abc123',
    });

    expect(snapshot.counts).toEqual({ verified: 0, partial: 0, missing: 3, waived: 0 });
    expect(snapshot.requirements.every(row => row.status === 'missing')).toBe(true);
  });
});

describe('FR3 test evidence adapters', () => {
  test('Jest and Vitest JSON map passing and failing tests', () => {
    const passing = RequirementTraceService.parseReport({
      format: 'jest',
      content: {
        testResults: [{
          name: 'backend/src/__tests__/password.test.js',
          assertionResults: [
            { fullName: 'FR1 resets the password', status: 'passed' },
            { fullName: 'FR2 writes an audit row', status: 'failed' },
            { fullName: 'unrelated', status: 'passed' },
          ],
        }],
      },
    });
    const vitest = RequirementTraceService.parseReport({
      format: 'vitest',
      content: {
        testResults: [{
          name: 'frontend/src/__tests__/panel.test.js',
          assertionResults: [{ fullName: 'FR2 shows the panel [FR2]', status: 'passed' }],
        }],
      },
    });

    expect(passing.errors).toEqual([]);
    expect(passing.cases.map(test => test.status)).toEqual(['passed', 'failed', 'passed']);
    expect(vitest.cases[0].name).toContain('[FR2]');
  });

  test('JUnit XML and pytest JSON map cases', () => {
    const junit = RequirementTraceService.parseReport({
      format: 'junit',
      content: `
        <testsuite>
          <testcase classname="PasswordTest" name="FR1 resets"/>
          <testcase classname="AuditTest" name="FR2 audits"><failure/></testcase>
          <testcase classname="SkipTest" name="NFR1 skips"><skipped/></testcase>
        </testsuite>`,
    });
    const pytest = RequirementTraceService.parseReport({
      format: 'pytest',
      content: { tests: [{ nodeid: 'tests/test_reset.py::test_FR1', outcome: 'passed' }] },
    });

    expect(junit.cases.map(test => test.status)).toEqual(['passed', 'failed', 'skipped']);
    expect(pytest.cases[0]).toMatchObject({ file: 'tests/test_reset.py', status: 'passed' });
  });

  test('a failing test does not mark a requirement verified', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR2: { code: ['service.js'], tests: [] } } },
      reports: [{
        format: 'jest',
        content: {
          testResults: [{
            name: 'backend/src/__tests__/audit.test.js',
            assertionResults: [{ fullName: 'FR2 writes an audit row', status: 'failed' }],
          }],
        },
      }],
      evidenceSha: 'abc',
    });

    expect(snapshot.requirements.find(row => row.id === 'FR2').status).toBe('partial');
  });
});

describe('FR4 verification evidence', () => {
  test('a passing verification marks a fully mapped requirement verified', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR1: { code: ['PasswordService.js'], tests: ['password.test.js'] } } },
      verification: [{ command: 'npm test -- password', exitCode: 0, sha: 'abc1234' }],
      evidenceSha: 'abc1234',
    });

    expect(snapshot.requirements.find(row => row.id === 'FR1').status).toBe('verified');
  });

  test('a failed verification leaves a mapped requirement partial', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR1: { code: ['PasswordService.js'], tests: ['password.test.js'] } } },
      verification: [{ command: 'npm test -- password', exitCode: 1, sha: 'abc1234' }],
      evidenceSha: 'abc1234',
    });

    expect(snapshot.requirements.find(row => row.id === 'FR1').status).toBe('partial');
  });
});

describe('FR5/FR6 snapshot persistence and report', () => {
  test('recompute writes trace rows idempotently and an event row', async () => {
    const input = {
      sha: 'abc1234',
      manifest: { requirements: { FR1: { code: ['PasswordService.js'], tests: ['password.test.js'] } } },
      verification: [{ command: 'npm test', exitCode: 0, sha: 'abc1234' }],
    };
    const requirementsRow = { rows: [{ file_key: '01_ARCHITECT_REQUIREMENT.md', content: REQUIREMENTS }] };

    pool.query.mockResolvedValueOnce(requirementsRow);
    const first = await RequirementTraceService.recompute('42', input, { type: 'agent', agentId: 3 }, 'run-1');
    expect(first.counts.verified).toBe(1);
    expect(pool.query.mock.calls.filter(call => /ON CONFLICT/.test(call[0])).length).toBe(3);
    expect(pool.query.mock.calls.some(call => /ticket_requirement_trace_events/.test(call[0]) && call[1][1] === 'computed')).toBe(true);

    pool.query.mockClear();
    pool.query.mockResolvedValueOnce(requirementsRow);
    await RequirementTraceService.recompute('42', input, { type: 'agent', agentId: 3 }, 'run-1');
    expect(pool.query.mock.calls.filter(call => /ON CONFLICT/.test(call[0])).length).toBe(3);
  });

  test('counts equal rows and there is no composite score', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      manifest: {
        requirements: {
          FR1: { code: ['a.js'], tests: ['a.test.js'] },
          FR2: { code: ['b.js'], tests: [] },
        },
      },
      verification: [{ command: 'npm test', exitCode: 0 }],
      evidenceSha: 'abc',
    });

    const total = Object.values(snapshot.counts).reduce((sum, value) => sum + value, 0);
    expect(total).toBe(snapshot.requirements.length);
    expect(snapshot).not.toHaveProperty('score');
    expect(snapshot).not.toHaveProperty('readiness');
  });

  test('getLatest exposes capped and parse-failure evidence', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{
        requirement_id: 'FR1',
        status: 'verified',
        code_refs: ['a.js'],
        test_refs: ['a.test.js'],
        verification_refs: ['npm test (exit 0)'],
        evidence_sha: 'abc',
        computed_at: '2026-12-10T00:00:00.000Z',
        computed_detail: { capped: true },
        flag_events: [
          { action: 'report_capped', detail: { limitBytes: 1000 } },
          { action: 'report_parse_failed', detail: { errors: ['REPORT_PARSE_FAILED'] } },
        ],
      }],
    });

    const report = await RequirementTraceService.getLatest('42');
    expect(report.capped).toBe(true);
    expect(report.parseFailed).toBe(true);
    expect(report.errors).toEqual(['REPORT_PARSE_FAILED']);
  });

  test('getLatest returns the latest snapshot and empty report when absent', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{
        requirement_id: 'FR1',
        status: 'verified',
        code_refs: ['a.js'],
        test_refs: ['a.test.js'],
        verification_refs: ['npm test (exit 0)'],
        evidence_sha: 'abc',
        computed_at: '2026-12-10T00:00:00.000Z',
      }],
    });

    const report = await RequirementTraceService.getLatest('42');
    expect(report.counts.verified).toBe(1);
    expect(report.requirements[0].id).toBe('FR1');

    pool.query.mockResolvedValueOnce({ rows: [] });
    const empty = await RequirementTraceService.getLatest('43');
    expect(empty).toMatchObject({ ticketId: '43', evidenceSha: null, requirements: [] });
  });
});

describe('FR10 events', () => {
  test('an event carries run_id and listEvents filters by it', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{
        id: 'e1',
        action: 'computed',
        run_id: 'run-9',
        evidence_sha: 'abc',
        actor_type: 'user',
        actor_user_id: 7,
        actor_agent_id: null,
        detail: { counts: { verified: 1 } },
        created_at: '2026-12-10T00:00:00.000Z',
      }],
    });

    const events = await RequirementTraceService.listEvents('42', { runId: 'run-9' });

    expect(events[0]).toMatchObject({ runId: 'run-9', action: 'computed' });
    expect(pool.query.mock.calls[0][1]).toEqual(['42', 'run-9']);
  });
});

describe('NFRs', () => {
  test('NFR1 repeated computations are deterministic and offline', () => {
    const input = {
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR1: { code: ['a.js'], tests: ['a.test.js'] } } },
      reports: [{
        format: 'jest',
        content: { testResults: [{ name: 'a.test.js', assertionResults: [{ fullName: 'FR1 passes', status: 'passed' }] }] },
      }],
      evidenceSha: 'abc',
      now: '2026-12-10T00:00:00.000Z',
    };

    expect(RequirementTraceService.computeSnapshot(input)).toEqual(RequirementTraceService.computeSnapshot(input));
  });

  test('NFR2 secrets are redacted from stored verification refs', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR1: { code: ['a.js'], tests: ['a.test.js'] } } },
      verification: [{ command: 'npm test --token=super-secret', exitCode: 0 }],
      evidenceSha: 'abc',
    });

    const refs = snapshot.requirements.find(row => row.id === 'FR1').verificationRefs;
    const joined = JSON.stringify(refs);
    expect(joined).not.toContain('super-secret');
    expect(joined).toContain('--token=***');
    expect(RequirementTraceService.redact('Bearer abc123secret')).toBe('Bearer ***');
    expect(RequirementTraceService.redact('sk-abcdefghijklmnop')).toBe('sk-***');
  });

  test('NFR3 recompute writes only trace and event rows', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ file_key: '01_ARCHITECT_REQUIREMENT.md', content: REQUIREMENTS }] });
    await RequirementTraceService.recompute('42', {
      sha: 'abc',
    }, { type: 'agent', agentId: 3 });

    const sql = pool.query.mock.calls.map(call => String(call[0])).join('\n');
    expect(sql).toContain('ticket_requirement_trace');
    expect(sql).not.toMatch(/UPDATE\s+tickets/i);
    expect(sql).not.toMatch(/INSERT\s+INTO\s+ticket_phases/i);
  });

  test('NFR4 an oversized report is capped and recorded', async () => {
    const huge = 'x'.repeat(RequirementTraceService.computeSnapshot({}).requirements.length + 1);
    const original = process.env.TRACE_MAX_REPORT_BYTES;
    process.env.TRACE_MAX_REPORT_BYTES = '10';
    try {
      const snapshot = RequirementTraceService.computeSnapshot({
        requirementText: REQUIREMENTS,
        reports: [{ format: 'junit', content: `<testcase name="${huge}"/>` }],
        evidenceSha: 'abc',
      });
      expect(snapshot.capped).toBe(true);
      expect(snapshot.errors.some(error => error.code === 'REPORT_CAPPED')).toBe(true);

      pool.query.mockClear();
      pool.query.mockResolvedValueOnce({ rows: [{ file_key: '01_ARCHITECT_REQUIREMENT.md', content: REQUIREMENTS }] });
      await RequirementTraceService.recompute('42', {
        sha: 'abc',
        reports: [{ format: 'junit', content: `<testcase name="${huge}"/>` }],
      }, { type: 'agent', agentId: 3 });
      expect(pool.query.mock.calls.some(call => call[1] && call[1][1] === 'report_capped')).toBe(true);
    } finally {
      if (original === undefined) delete process.env.TRACE_MAX_REPORT_BYTES;
      else process.env.TRACE_MAX_REPORT_BYTES = original;
    }
  });

  test('legacy string verification refs are normalized to the object shape', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{
        requirement_id: 'FR1',
        status: 'verified',
        code_refs: ['a.js'],
        test_refs: ['a.test.js'],
        verification_refs: ['npm test (exit 0)'],
        evidence_sha: 'abc123',
        computed_at: '2026-12-10T00:00:00.000Z',
        waiver_reason: null,
        waiver_expires_at: null,
      }],
    });

    const report = await RequirementTraceService.getLatest('42');
    expect(report.requirements[0].verificationRefs).toEqual([
      { ref: 'npm test (exit 0)', sha: null, passed: false },
    ]);
  });

  test('NFR5 a ticket without a snapshot returns an empty report instead of blocking', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    const report = await RequirementTraceService.getLatest('99');
    expect(report.counts).toEqual({ verified: 0, partial: 0, missing: 0, waived: 0 });
  });
});

describe('review hardening', () => {
  test('stale or SHA-less verification does not verify a new head', () => {
    const base = {
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR1: { code: ['a.js'], tests: ['a.test.js'] } } },
      evidenceSha: 'newhead1',
    };
    const stale = RequirementTraceService.computeSnapshot({
      ...base,
      verification: [{ command: 'npm test', exitCode: 0, sha: 'oldhead1' }],
    });
    const missing = RequirementTraceService.computeSnapshot({
      ...base,
      verification: [{ command: 'npm test', exitCode: 0 }],
    });

    expect(stale.requirements.find(row => row.id === 'FR1').status).toBe('partial');
    expect(missing.requirements.find(row => row.id === 'FR1').status).toBe('partial');
  });

  test('malformed JUnit, Jest and pytest reports are reported as unusable', () => {
    for (const report of [
      { format: 'junit', content: '<testsuite><testcase' },
      // No <testcase> marker at all: a truncated suite must still fail closed.
      { format: 'junit', content: '<testsuite name="api">' },
      { format: 'junit', content: 'not xml at all' },
      { format: 'jest', content: '{not json' },
      { format: 'pytest', content: '{not json' },
    ]) {
      const snapshot = RequirementTraceService.computeSnapshot({
        requirementText: REQUIREMENTS,
        reports: [report],
        evidenceSha: 'abc1234',
      });
      expect(snapshot.errors.some(error => error.code === 'REPORT_PARSE_FAILED')).toBe(true);
      expect(snapshot.requirements.every(row => row.status !== 'verified')).toBe(true);
    }
  });

  test('a well-formed empty JUnit suite is zero cases, not a parse failure', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      reports: [{ format: 'junit', content: '<testsuite name="api"></testsuite>' }],
      evidenceSha: 'abc1234',
    });

    expect(snapshot.errors.some(error => error.code === 'REPORT_PARSE_FAILED')).toBe(false);
  });

  test('recompute records a parse failure event and returns the errors', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ file_key: '01_ARCHITECT_REQUIREMENT.md', content: REQUIREMENTS }],
    });

    const report = await RequirementTraceService.recompute('42', {
      sha: 'abc1234',
      reports: [{ format: 'jest', content: '{not json' }],
    }, { type: 'agent', agentId: 3 }, 'run-1');

    expect(report.errors.some(error => error.code === 'REPORT_PARSE_FAILED')).toBe(true);
    expect(pool.query.mock.calls.some(call => call[1] && call[1][1] === 'report_parse_failed')).toBe(true);
  });

  test('a human recompute is rejected unless explicitly allowed', async () => {
    const original = process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE;
    delete process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE;
    try {
      await expect(RequirementTraceService.recompute('42', { sha: 'abc1234' }, { type: 'user', userId: 7 }))
        .rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      if (original !== undefined) process.env.TRACEABILITY_ALLOW_HUMAN_RECOMPUTE = original;
    }
  });

  test('an empty registry is rejected instead of writing an empty snapshot', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });

    await expect(RequirementTraceService.recompute('42', { sha: 'abc1234' }, { type: 'agent', agentId: 3 }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(pool.query.mock.calls.some(call => /ON CONFLICT/.test(String(call[0])))).toBe(false);
  });

  test('too many requirements is rejected', () => {
    const original = process.env.TRACE_MAX_REQUIREMENTS;
    process.env.TRACE_MAX_REQUIREMENTS = '1';
    try {
      const { errors } = RequirementTraceService.parseRequirements(REQUIREMENTS);
      expect(errors.some(error => error.code === 'TOO_MANY_REQUIREMENTS')).toBe(true);
    } finally {
      if (original === undefined) delete process.env.TRACE_MAX_REQUIREMENTS;
      else process.env.TRACE_MAX_REQUIREMENTS = original;
    }
  });

  test('recompute rejects an oversized registry before writing', async () => {
    const original = process.env.TRACE_MAX_REQUIREMENTS;
    process.env.TRACE_MAX_REQUIREMENTS = '1';
    pool.query.mockResolvedValueOnce({
      rows: [{ file_key: '01_ARCHITECT_REQUIREMENT.md', content: REQUIREMENTS }],
    });
    try {
      await expect(RequirementTraceService.recompute('42', { sha: 'abc1234' }, { type: 'agent', agentId: 3 }))
        .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(pool.query.mock.calls.some(call => /ON CONFLICT/.test(String(call[0])))).toBe(false);
      expect(pool.query.mock.calls.some(call => call[1] && call[1][1] === 'computed')).toBe(false);
    } finally {
      if (original === undefined) delete process.env.TRACE_MAX_REQUIREMENTS;
      else process.env.TRACE_MAX_REQUIREMENTS = original;
    }
  });
});

function latestRows(overrides = {}) {
  return [{
    requirement_id: 'FR1',
    status: 'partial',
    code_refs: ['a.js'],
    test_refs: [],
    verification_refs: [],
    evidence_sha: 'abc123',
    computed_at: '2026-12-10T00:00:00.000Z',
    waiver_reason: null,
    waiver_expires_at: null,
    waiver_by: null,
    ...overrides,
  }];
}

describe('FR8 waivers', () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();

  test('a scoped waiver becomes waived and other rows keep their status', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ project_id: '7' }] })
      .mockResolvedValueOnce({ rows: latestRows() })
      .mockResolvedValueOnce({ rows: [{ requirement_id: 'FR1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: latestRows({ waiver_reason: 'tracked elsewhere', waiver_expires_at: future, waiver_by: 7 }),
      });

    const report = await RequirementTraceService.waive(
      '42',
      ['FR1'],
      { reason: 'tracked elsewhere', expiresAt: future },
      { type: 'user', userId: 7 }
    );

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(ProjectAccessService.assertProjectMember).toHaveBeenCalledWith(7, '7', {}, expect.anything());
    expect(report.requirements[0].status).toBe('waived');
    expect(report.counts.waived).toBe(1);
  });

  test('a waiver audit failure rejects instead of returning an unaudited result', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ project_id: '7' }] })
      .mockResolvedValueOnce({ rows: latestRows() })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('event insert failed'));

    await expect(RequirementTraceService.waive(
      '42',
      ['FR1'],
      { reason: 'tracked elsewhere' },
      { type: 'user', userId: 7 }
    )).rejects.toThrow('event insert failed');
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  test('an expired waiver is not effective', async () => {
    pool.query.mockResolvedValueOnce({
      rows: latestRows({ waiver_reason: 'old', waiver_expires_at: '2020-01-01T00:00:00.000Z' }),
    });

    const report = await RequirementTraceService.getLatest('42');
    expect(report.requirements[0].status).toBe('partial');
    expect(report.counts.waived).toBe(0);
  });

  test('agents cannot waive and unknown ids are rejected', async () => {
    await expect(RequirementTraceService.waive('42', ['FR1'], { reason: 'x' }, { type: 'agent', agentId: 3 }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });

    pool.query
      .mockResolvedValueOnce({ rows: [{ project_id: '7' }] })
      .mockResolvedValueOnce({ rows: latestRows() });

    await expect(RequirementTraceService.waive('42', ['FR99'], { reason: 'x' }, { type: 'user', userId: 7 }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  test('revoke clears the waiver and records the event', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ project_id: '7' }] })
      .mockResolvedValueOnce({ rows: latestRows({ waiver_reason: 'x', waiver_by: 7 }) })
      .mockResolvedValueOnce({ rows: [{ requirement_id: 'FR1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: latestRows() });

    const report = await RequirementTraceService.revokeWaiver('42', 'FR1', { type: 'user', userId: 7 });
    expect(report.requirements[0].status).toBe('partial');
    expect(pool.query.mock.calls.some(call => call[1] && call[1][1] === 'waiver_revoked')).toBe(true);
  });
});

describe('FR7 gate', () => {
  const original = process.env.TRACEABILITY_GATE_MODE;
  afterEach(() => {
    if (original === undefined) delete process.env.TRACEABILITY_GATE_MODE;
    else process.env.TRACEABILITY_GATE_MODE = original;
  });

  test('warn records a gap and allows', async () => {
    process.env.TRACEABILITY_GATE_MODE = 'warn';
    pool.query
      .mockResolvedValueOnce({ rows: latestRows() })
      .mockResolvedValueOnce({ rows: [] });

    const result = await RequirementTraceService.assertGate('42', { sha: 'abc123' });

    expect(result).toMatchObject({ mode: 'warn', allowed: true, blocked: true, gaps: 1 });
    expect(pool.query.mock.calls.some(call => call[1] && call[1][1] === 'gate_blocked')).toBe(true);
  });

  test('enforce blocks missing/partial and stale SHAs', async () => {
    process.env.TRACEABILITY_GATE_MODE = 'enforce';
    pool.query
      .mockResolvedValueOnce({ rows: latestRows() })
      .mockResolvedValueOnce({ rows: [] });

    await expect(RequirementTraceService.assertGate('42', { sha: 'abc123' }))
      .rejects.toMatchObject({ code: 'TRACEABILITY_GATE_BLOCKED', details: { gaps: 1, stale: false } });

    pool.query
      .mockResolvedValueOnce({ rows: latestRows({ status: 'verified', test_refs: ['a.test.js'] }) })
      .mockResolvedValueOnce({ rows: [] });

    await expect(RequirementTraceService.assertGate('42', { sha: 'deadbeef' }))
      .rejects.toMatchObject({ code: 'TRACEABILITY_GATE_BLOCKED', details: { gaps: 0, stale: true } });
  });

  test('off skips the check and a missing snapshot is grandfathered', async () => {
    process.env.TRACEABILITY_GATE_MODE = 'off';
    expect(await RequirementTraceService.assertGate('42', {})).toMatchObject({ mode: 'off', allowed: true });

    process.env.TRACEABILITY_GATE_MODE = 'enforce';
    pool.query.mockResolvedValueOnce({ rows: [] });
    expect(await RequirementTraceService.assertGate('42', {})).toMatchObject({ allowed: true, reason: 'no_snapshot' });
  });

  test('an enforced block writes the event on the pool so a rollback keeps the audit row', async () => {
    process.env.TRACEABILITY_GATE_MODE = 'enforce';
    const transactionClient = {
      query: jest.fn().mockResolvedValue({ rows: latestRows() }),
    };

    await expect(RequirementTraceService.assertGate('42', {
      sha: 'abc123',
      db: transactionClient,
    })).rejects.toMatchObject({ code: 'TRACEABILITY_GATE_BLOCKED' });

    // The snapshot read uses the caller's transaction, but the audit row must
    // not be rolled back with the transition.
    expect(transactionClient.query).toHaveBeenCalledTimes(1);
    const event = pool.query.mock.calls.find(call =>
      call[1] && call[1][1] === 'gate_blocked');
    expect(event).toBeTruthy();
    expect(event[0]).toContain('INSERT INTO ticket_requirement_trace_events');
  });

  test('enforce fails closed when the trace store is unavailable; warn stays advisory', async () => {
    process.env.TRACEABILITY_GATE_MODE = 'warn';
    pool.query.mockRejectedValueOnce(new Error('db down'));
    expect(await RequirementTraceService.assertGate('42', {})).toMatchObject({
      allowed: true,
      blocked: false,
      reason: 'trace_unavailable',
    });

    process.env.TRACEABILITY_GATE_MODE = 'enforce';
    pool.query.mockRejectedValueOnce(new Error('db down'));
    await expect(RequirementTraceService.assertGate('42', {}))
      .rejects.toMatchObject({ code: 'TRACEABILITY_GATE_BLOCKED', details: { reason: 'trace_unavailable' } });
  });
});
