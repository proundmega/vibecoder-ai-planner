jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
  },
}));

const { pool } = require('../db');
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
      verification: [{ command: 'npm test -- password', exitCode: 0, sha: 'abc' }],
      evidenceSha: 'abc',
    });

    expect(snapshot.requirements.find(row => row.id === 'FR1').status).toBe('verified');
  });

  test('a failed verification leaves a mapped requirement partial', () => {
    const snapshot = RequirementTraceService.computeSnapshot({
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR1: { code: ['PasswordService.js'], tests: ['password.test.js'] } } },
      verification: [{ command: 'npm test -- password', exitCode: 1 }],
      evidenceSha: 'abc',
    });

    expect(snapshot.requirements.find(row => row.id === 'FR1').status).toBe('partial');
  });
});

describe('FR5/FR6 snapshot persistence and report', () => {
  test('recompute writes trace rows idempotently and an event row', async () => {
    const input = {
      sha: 'abc123',
      requirementText: REQUIREMENTS,
      manifest: { requirements: { FR1: { code: ['PasswordService.js'], tests: ['password.test.js'] } } },
      verification: [{ command: 'npm test', exitCode: 0 }],
    };

    const first = await RequirementTraceService.recompute('42', input, { type: 'user', userId: 7 }, 'run-1');
    expect(first.counts.verified).toBe(1);
    expect(pool.query.mock.calls.filter(call => /ON CONFLICT/.test(call[0])).length).toBe(3);
    expect(pool.query.mock.calls.some(call => /ticket_requirement_trace_events/.test(call[0]) && call[1][1] === 'computed')).toBe(true);

    pool.query.mockClear();
    await RequirementTraceService.recompute('42', input, { type: 'user', userId: 7 }, 'run-1');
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
    expect(refs.join(' ')).not.toContain('super-secret');
    expect(refs.join(' ')).toContain('--token=***');
  });

  test('NFR3 recompute writes only trace and event rows', async () => {
    await RequirementTraceService.recompute('42', {
      sha: 'abc',
      requirementText: REQUIREMENTS,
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
      await RequirementTraceService.recompute('42', {
        sha: 'abc',
        requirementText: REQUIREMENTS,
        reports: [{ format: 'junit', content: `<testcase name="${huge}"/>` }],
      }, { type: 'user', userId: 7 });
      expect(pool.query.mock.calls.some(call => call[1] && call[1][1] === 'report_capped')).toBe(true);
    } finally {
      if (original === undefined) delete process.env.TRACE_MAX_REPORT_BYTES;
      else process.env.TRACE_MAX_REPORT_BYTES = original;
    }
  });

  test('NFR5 a ticket without a snapshot returns an empty report instead of blocking', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    const report = await RequirementTraceService.getLatest('99');
    expect(report.counts).toEqual({ verified: 0, partial: 0, missing: 0, waived: 0 });
  });
});
