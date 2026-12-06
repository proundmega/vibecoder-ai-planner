const { MergeSmokeService, mapRow } = require('../services/MergeSmokeService');

const JOB_ID = '22222222-2222-4222-8222-222222222222';
const VERIFICATION_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = 1;

function row(overrides = {}) {
  return {
    id: JOB_ID,
    verification_id: VERIFICATION_ID,
    project_id: PROJECT_ID,
    ticket_id: 42,
    provider: 'github',
    merge_commit_sha: 'c'.repeat(40),
    base_branch: 'main',
    command: 'npm run smoke',
    timeout_seconds: 600,
    status: 'queued',
    runtime_id: null,
    lease_until: null,
    exit_code: null,
    output: null,
    error: null,
    created_at: '2026-12-06T10:00:00Z',
    updated_at: '2026-12-06T10:00:00Z',
    started_at: null,
    finished_at: null,
    ...overrides,
  };
}

describe('MergeSmokeService (fg-115)', () => {
  it('enqueues one job per verification and maps the row', async () => {
    const pool = { query: jest.fn().mockResolvedValue({ rows: [row()] }) };
    const service = new MergeSmokeService({ db: { pool }, log: { warn: jest.fn() } });

    const job = await service.enqueue({
      verificationId: VERIFICATION_ID,
      projectId: PROJECT_ID,
      ticketId: 42,
      provider: 'github',
      mergeCommitSha: 'c'.repeat(40),
      baseBranch: 'main',
      command: '  npm run smoke  ',
      timeoutSeconds: 900,
    });

    expect(job).toMatchObject({
      id: JOB_ID,
      verificationId: VERIFICATION_ID,
      command: 'npm run smoke',
      timeoutSeconds: 600,
      status: 'queued',
    });
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO merge_smoke_jobs'),
      [VERIFICATION_ID, PROJECT_ID, 42, 'github', 'c'.repeat(40), 'main',
        'npm run smoke', 900]);
  });

  it('claims only jobs whose verification is still pending', async () => {
    const pool = { query: jest.fn().mockResolvedValue({ rows: [row({ status: 'claimed' })] }) };
    const service = new MergeSmokeService({ db: { pool } });

    const job = await service.claimNext(PROJECT_ID, 'runtime-1', 1);

    expect(job.status).toBe('claimed');
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('JOIN merge_verifications');
    expect(sql).toContain("v.status = 'pending'");
    expect(sql).toContain('FOR UPDATE OF j SKIP LOCKED');
    expect(params).toEqual([PROJECT_ID, 'runtime-1', 30]);
  });

  it('retires a queued job when the verifier times out', async () => {
    const pool = {
      query: jest.fn().mockResolvedValue({
        rows: [row({ status: 'timed_out', error: 'deadline reached' })],
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    const expired = await service.expire(VERIFICATION_ID);

    expect(expired).toHaveLength(1);
    expect(expired[0].status).toBe('timed_out');
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("WHERE verification_id = $1 AND status = 'queued'");
    expect(params).toEqual([VERIFICATION_ID]);
  });

  it('redacts and bounds output when finishing', async () => {
    const pool = {
      query: jest.fn(async (sql, params) => {
        if (sql.includes('UPDATE merge_smoke_jobs')) {
          return { rows: [row({
            status: params[2],
            exit_code: params[3],
            output: params[4],
            error: params[5],
          })] };
        }
        return { rows: [] };
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    const job = await service.finish(JOB_ID, 'runtime-1', {
      projectId: PROJECT_ID,
      status: 'failed',
      exitCode: 1,
      output: 'failed with ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      error: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    });

    expect(job.output).not.toContain('ghp_');
    expect(job.error).not.toContain('ghp_');
    expect(job.status).toBe('failed');
  });

  it('scopes the finish update to the route project', async () => {
    const pool = {
      query: jest.fn(async (sql) => {
        if (sql.includes('UPDATE merge_smoke_jobs')) return { rows: [] };
        return { rows: [] };
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    const job = await service.finish(JOB_ID, 'runtime-1', {
      projectId: 999,
      status: 'passed',
    });

    expect(job).toBeNull();
    const [updateSql, updateParams] = pool.query.mock.calls[0];
    expect(updateSql).toContain('project_id = $7');
    expect(updateParams[6]).toBe(999);
    const [selectSql, selectParams] = pool.query.mock.calls[1];
    expect(selectSql).toContain('id = $1 AND project_id = $2');
    expect(selectParams).toEqual([JOB_ID, 999]);
  });

  it('stores a null exit code as null, not zero', async () => {
    const pool = {
      query: jest.fn(async (sql, params) => {
        if (sql.includes('UPDATE merge_smoke_jobs')) {
          return { rows: [row({ status: params[2], exit_code: params[3] })] };
        }
        return { rows: [] };
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    const job = await service.finish(JOB_ID, 'runtime-1', {
      projectId: PROJECT_ID,
      status: 'passed',
      exitCode: null,
    });

    expect(pool.query.mock.calls[0][1][3]).toBeNull();
    expect(job.exitCode).toBeNull();
  });

  it('returns the terminal row on an idempotent replay', async () => {
    const pool = {
      query: jest.fn(async (sql) => {
        if (sql.includes('UPDATE merge_smoke_jobs')) return { rows: [] };
        return { rows: [row({ status: 'passed', runtime_id: 'runtime-1' })] };
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    await expect(service.finish(JOB_ID, 'runtime-1', {
      projectId: PROJECT_ID,
      status: 'passed',
    })).resolves.toMatchObject({ status: 'passed' });
  });

  it('rejects a terminal status from another runtime', async () => {
    const pool = {
      query: jest.fn(async (sql) => {
        if (sql.includes('UPDATE merge_smoke_jobs')) return { rows: [] };
        return { rows: [row({ status: 'claimed', runtime_id: 'runtime-2' })] };
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    await expect(service.finish(JOB_ID, 'runtime-1', {
      projectId: PROJECT_ID,
      status: 'passed',
    })).rejects.toThrow('not claimed by this runtime');
  });

  it('maps a row to the camelCase agent payload', () => {
    const mapped = mapRow(row());
    expect(mapped).toMatchObject({
      verificationId: VERIFICATION_ID,
      projectId: PROJECT_ID,
      ticketId: 42,
      mergeCommitSha: 'c'.repeat(40),
      baseBranch: 'main',
      timeoutSeconds: 600,
    });
    // Contract with MergeSmokeJob.java: the agent parses camelCase.
    expect(mapped).toHaveProperty('mergeCommitSha');
    expect(mapped).toHaveProperty('baseBranch');
    expect(mapped).toHaveProperty('timeoutSeconds');
    expect(mapped).not.toHaveProperty('merge_commit_sha');
    expect(mapped).not.toHaveProperty('base_branch');
    expect(mapped).not.toHaveProperty('timeout_seconds');
  });
});
