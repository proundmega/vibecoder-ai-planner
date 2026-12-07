const request = require('supertest');
const app = require('../index');
const { pool } = require('../db');
const AgentNodeService = require('../services/AgentNodeService');
const MergeSmokeService = require('../services/MergeSmokeService');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
    stats: jest.fn(() => ({ idleCount: 1 })),
  },
  transaction: jest.fn(),
}));

jest.mock('../services/MergeSmokeService', () => ({
  claimNext: jest.fn(),
  finish: jest.fn(),
  expire: jest.fn(),
  findByVerification: jest.fn(),
  enqueue: jest.fn(),
}));

const JOB_ID = '22222222-2222-4222-8222-222222222222';

function mockRuntime({ projectId = 5, role = 'worker' } = {}) {
  jest.spyOn(AgentNodeService, 'authenticateAccessToken').mockResolvedValue({
    status: 'ok',
    node: { id: 12, owner_id: 7 },
  });
  jest.spyOn(AgentNodeService, 'getRuntimeForNode').mockResolvedValue({
    id: 3,
    role,
    status: 'running',
    current_project_id: projectId,
  });
  pool.query.mockImplementation((sql) => {
    if (sql.includes('FROM agent_node_grants')) {
      return Promise.resolve({ rows: [{ id: 1 }] });
    }
    return Promise.resolve({ rows: [] });
  });
}

describe('post-merge smoke agent routes (fg-115)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('claims a job for the authenticated runtime and project', async () => {
    mockRuntime();
    const job = {
      id: JOB_ID,
      mergeCommitSha: 'c'.repeat(40),
      baseBranch: 'main',
      command: 'npm run smoke',
      timeoutSeconds: 600,
      status: 'claimed',
    };
    MergeSmokeService.claimNext.mockResolvedValue(job);

    const response = await request(app)
      .post('/api/v1/projects/5/merge-smoke/claim')
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3')
      .send({ leaseSeconds: 300 });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toEqual(job);
    expect(MergeSmokeService.claimNext).toHaveBeenCalledWith('5', 3, 300);
  });

  it('requires an API key', async () => {
    const response = await request(app)
      .post('/api/v1/projects/5/merge-smoke/claim');

    expect(response.statusCode).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHORIZED');
    expect(MergeSmokeService.claimNext).not.toHaveBeenCalled();
  });

  it('requires a runtime for claim', async () => {
    jest.spyOn(AgentNodeService, 'authenticateAccessToken').mockResolvedValue({
      status: 'ok',
      node: { id: 12, owner_id: 7 },
    });

    const response = await request(app)
      .post('/api/v1/projects/5/merge-smoke/claim')
      .set('X-API-Key', 'at_valid');

    expect(response.statusCode).toBe(400);
    expect(response.body.error.code).toBe('RUNTIME_REQUIRED');
    expect(MergeSmokeService.claimNext).not.toHaveBeenCalled();
  });

  it('denies a claim for another project', async () => {
    mockRuntime({ projectId: 5 });

    const response = await request(app)
      .post('/api/v1/projects/999/merge-smoke/claim')
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
    expect(MergeSmokeService.claimNext).not.toHaveBeenCalled();
  });

  it('finishes a job with the route project and runtime', async () => {
    mockRuntime();
    MergeSmokeService.finish.mockResolvedValue({ id: JOB_ID, status: 'failed' });

    const response = await request(app)
      .post(`/api/v1/projects/5/merge-smoke/${JOB_ID}/finish`)
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3')
      .send({ status: 'failed', exitCode: 1, output: 'boom', error: 'exited 1' });

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toEqual({ id: JOB_ID, status: 'failed' });
    expect(MergeSmokeService.finish).toHaveBeenCalledWith(JOB_ID, 3, {
      projectId: '5',
      status: 'failed',
      exitCode: 1,
      output: 'boom',
      error: 'exited 1',
    });
  });

  it('rejects an invalid finish status', async () => {
    mockRuntime();

    const response = await request(app)
      .post(`/api/v1/projects/5/merge-smoke/${JOB_ID}/finish`)
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3')
      .send({ status: 'done' });

    expect(response.statusCode).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(MergeSmokeService.finish).not.toHaveBeenCalled();
  });

  it('denies a finish for another project', async () => {
    mockRuntime({ projectId: 5 });

    const response = await request(app)
      .post(`/api/v1/projects/999/merge-smoke/${JOB_ID}/finish`)
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3')
      .send({ status: 'passed' });

    expect(response.statusCode).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
    expect(MergeSmokeService.finish).not.toHaveBeenCalled();
  });

  it('denies a worker without a project grant', async () => {
    mockRuntime();
    pool.query.mockImplementation(() => Promise.resolve({ rows: [] }));

    const response = await request(app)
      .post('/api/v1/projects/5/merge-smoke/claim')
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(403);
    expect(response.body.error.code).toBe('GRANT_REQUIRED');
    expect(MergeSmokeService.claimNext).not.toHaveBeenCalled();
  });

  it('denies a non-worker runtime', async () => {
    mockRuntime({ role: 'reviewer' });

    const response = await request(app)
      .post('/api/v1/projects/5/merge-smoke/claim')
      .set('X-API-Key', 'at_valid')
      .set('X-Agent-Runtime', '3');

    expect(response.statusCode).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
    expect(MergeSmokeService.claimNext).not.toHaveBeenCalled();
  });
});
