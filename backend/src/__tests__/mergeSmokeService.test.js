const { MergeSmokeService, mapRow } = require('../services/MergeSmokeService');

const JOB_ID = '22222222-2222-4222-8222-222222222222';
const VERIFICATION_ID = '11111111-1111-4111-8111-111111111111';

function row(overrides = {}) {
  return {
    id: JOB_ID,
    verification_id: VERIFICATION_ID,
    project_id: 1,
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
      projectId: 1,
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
      [VERIFICATION_ID, 1, 42, 'github', 'c'.repeat(40), 'main', 'npm run smoke', 900]);
  });

  it('claims the oldest eligible job with a bounded lease', async () => {
    const pool = { query: jest.fn().mockResolvedValue({ rows: [row({ status: 'claimed' })] }) };
    const service = new MergeSmokeService({ db: { pool } });

    const job = await service.claimNext(1, 'runtime-1', 1);

    expect(job.status).toBe('claimed');
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE SKIP LOCKED'),
      [1, 'runtime-1', 30]);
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
      status: 'failed',
      exitCode: 1,
      output: 'failed with ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      error: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    });

    expect(job.output).not.toContain('ghp_');
    expect(job.error).not.toContain('ghp_');
    expect(job.status).toBe('failed');
  });

  it('returns the terminal row on an idempotent replay', async () => {
    const pool = {
      query: jest.fn(async (sql) => {
        if (sql.includes('UPDATE merge_smoke_jobs')) return { rows: [] };
        return { rows: [row({ status: 'passed', runtime_id: 'runtime-1' })] };
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    await expect(service.finish(JOB_ID, 'runtime-1', { status: 'passed' }))
      .resolves.toMatchObject({ status: 'passed' });
  });

  it('rejects a terminal status from another runtime', async () => {
    const pool = {
      query: jest.fn(async (sql) => {
        if (sql.includes('UPDATE merge_smoke_jobs')) return { rows: [] };
        return { rows: [row({ status: 'claimed', runtime_id: 'runtime-2' })] };
      }),
    };
    const service = new MergeSmokeService({ db: { pool } });

    await expect(service.finish(JOB_ID, 'runtime-1', { status: 'passed' }))
      .rejects.toThrow('not claimed by this runtime');
  });

  it('maps a row for the verifier', () => {
    expect(mapRow(row())).toMatchObject({
      verificationId: VERIFICATION_ID,
      projectId: 1,
      ticketId: 42,
      timeoutSeconds: 600,
    });
  });
});
