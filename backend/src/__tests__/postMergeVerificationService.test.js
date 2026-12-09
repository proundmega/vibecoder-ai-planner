const {
  PostMergeVerificationService,
  summarize,
} = require('../services/PostMergeVerificationService');
const { NotFoundError, ValidationError } = require('../errors/HttpError');

const PROJECT_ID = 1;
const TICKET_ID = 42;
const QUEUE_ID = '11111111-1111-4111-8111-111111111111';
const MERGE_SHA = 'c'.repeat(40);

function settings(overrides = {}) {
  return {
    post_merge_verify: true,
    post_merge_verify_timeout_seconds: 900,
    post_merge_verify_required_checks: [],
    post_merge_deploy_environment: null,
    post_merge_smoke_command: null,
    post_merge_smoke_timeout_seconds: 600,
    ...overrides,
  };
}

function verificationRow(overrides = {}) {
  return {
    id: 'v1',
    merge_queue_id: QUEUE_ID,
    project_id: PROJECT_ID,
    ticket_id: TICKET_ID,
    provider: 'github',
    merge_commit_sha: MERGE_SHA,
    base_branch: 'main',
    status: 'pending',
    required_checks: [],
    checks: null,
    attempts: 0,
    error_code: null,
    error: null,
    deadline_at: new Date(Date.now() + 900000).toISOString(),
    next_check_at: new Date(Date.now() - 1000).toISOString(),
    verified_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function fakeDb({
  projectSettings = settings(),
  verification = null,
  incident = null,
  mergedEntry = null,
  unreconciled = [],
  unnotified = [],
  notificationExists = false,
  dueIds = null,
  dueBatches = null,
  claimErrorFor = null,
} = {}) {
  const state = {
    settings: projectSettings,
    verification: verification ? { ...verification } : null,
    incident: incident ? { ...incident } : null,
    mergedEntry,
    unreconciled,
    unnotified,
    notificationExists,
    dueIds,
    dueBatches,
    claimErrorFor,
  };
  const clone = row => (row ? { ...row } : row);
  const query = jest.fn(async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT post_merge_verify')) {
      return { rows: state.settings ? [state.settings] : [] };
    }
    if (text.startsWith('INSERT INTO merge_verifications')) {
      if (state.verification) return { rows: [] };
      state.verification = verificationRow({
        merge_queue_id: params[0],
        project_id: params[1],
        ticket_id: params[2],
        provider: params[3],
        merge_commit_sha: params[4],
        base_branch: params[5],
        required_checks: JSON.parse(params[6]),
        deadline_at: new Date(Date.now() + (params[7] * 1000)).toISOString(),
      });
      return { rows: [clone(state.verification)] };
    }
    if (text.startsWith('WITH updated AS')) {
      const row = state.verification;
      if (!row || row.status !== 'pending') return { rows: [] };
      row.status = params[1];
      row.checks = params[2] ? JSON.parse(params[2]) : null;
      row.error_code = params[3];
      row.error = params[4];
      row.verified_at = new Date().toISOString();
      let inserted = false;
      if (['failed', 'timeout'].includes(row.status) && !state.incident) {
        state.incident = {
          id: 'i1',
          project_id: row.project_id,
          ticket_id: row.ticket_id,
          merge_queue_id: row.merge_queue_id,
          verification_id: row.id,
          provider: row.provider,
          merge_commit_sha: row.merge_commit_sha,
          status: 'open',
          reason: params[5],
          severity: params[6],
          checks: params[7] ? JSON.parse(params[7]) : null,
          rollback_url: null,
          opened_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          closed_at: null,
        };
        inserted = true;
      }
      const incident = state.incident;
      return {
        rows: [{
          ...row,
          incident_id: inserted ? incident.id : null,
          incident_status: inserted ? incident.status : null,
          incident_reason: inserted ? incident.reason : null,
          incident_severity: inserted ? incident.severity : null,
          incident_checks: inserted ? incident.checks : null,
          incident_rollback_url: inserted ? incident.rollback_url : null,
          incident_opened_at: inserted ? incident.opened_at : null,
        }],
      };
    }
    if (text.startsWith('UPDATE merge_verifications SET attempts')) {
      if (state.claimErrorFor && params[0] === state.claimErrorFor) {
        throw new Error('claim failed');
      }
      const row = state.verification;
      if (!row || row.status !== 'pending') return { rows: [] };
      row.attempts += 1;
      return { rows: [clone(row)] };
    }
    if (text.startsWith('UPDATE merge_verifications SET checks')) {
      const row = state.verification;
      if (!row || row.status !== 'pending') return { rows: [] };
      row.checks = JSON.parse(params[1]);
      row.error_code = null;
      row.error = null;
      return { rows: [clone(row)] };
    }
    if (text.startsWith('UPDATE merge_verifications SET status')) {
      const row = state.verification;
      if (!row || row.status !== 'pending') return { rows: [] };
      row.status = params[1];
      row.checks = params[2] ? JSON.parse(params[2]) : null;
      row.error_code = params[3];
      row.error = params[4];
      row.verified_at = new Date().toISOString();
      return { rows: [clone(row)] };
    }
    if (text.startsWith('UPDATE merge_verifications SET error_code')) {
      const row = state.verification;
      if (!row || row.status !== 'pending') return { rows: [] };
      row.error_code = params[1];
      row.error = params[2];
      return { rows: [clone(row)] };
    }
    if (text.startsWith('SELECT * FROM merge_verifications WHERE id')) {
      return { rows: state.verification ? [clone(state.verification)] : [] };
    }
    if (text.includes('FROM merge_verifications v LEFT JOIN')) {
      if (!state.verification) return { rows: [] };
      const incidentRow = state.incident;
      return {
        rows: [{
          ...state.verification,
          incident_id: incidentRow ? incidentRow.id : null,
          incident_status: incidentRow ? incidentRow.status : null,
          incident_reason: incidentRow ? incidentRow.reason : null,
          incident_severity: incidentRow ? incidentRow.severity : null,
          incident_checks: incidentRow ? incidentRow.checks : null,
          incident_rollback_url: incidentRow ? incidentRow.rollback_url : null,
          incident_opened_at: incidentRow ? incidentRow.opened_at : null,
        }],
      };
    }
    if (text.startsWith('INSERT INTO merge_incidents')) {
      if (state.incident) return { rows: [] };
      state.incident = {
        id: 'i1',
        project_id: params[0],
        ticket_id: params[1],
        merge_queue_id: params[2],
        verification_id: params[3],
        provider: params[4],
        merge_commit_sha: params[5],
        status: 'open',
        reason: params[6],
        severity: params[7],
        checks: params[8] ? JSON.parse(params[8]) : null,
        rollback_url: null,
        opened_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        closed_at: null,
      };
      return { rows: [clone(state.incident)] };
    }
    if (text.startsWith('SELECT i.*, v.status AS v_status')) {
      return { rows: state.unnotified.filter(row => !row.notified_at) };
    }
    if (text.startsWith('SELECT 1 FROM notifications')) {
      return { rows: state.notificationExists ? [{ exists: 1 }] : [] };
    }
    if (text.startsWith('UPDATE merge_incidents SET notified_at')) {
      if (!state.incident || state.incident.notified_at) return { rows: [] };
      state.incident.notified_at = new Date().toISOString();
      return { rows: [clone(state.incident)] };
    }
    if (text.startsWith('SELECT * FROM merge_incidents WHERE verification_id')) {
      return { rows: state.incident ? [clone(state.incident)] : [] };
    }
    if (text.startsWith('SELECT id FROM merge_verifications')) {
      const row = state.verification;
      if (state.dueBatches) {
        const batch = state.dueBatches.shift() || [];
        return { rows: batch.map(id => ({ id })) };
      }
      if (state.dueIds) return { rows: state.dueIds.map(id => ({ id })) };
      return { rows: row && row.status === 'pending' ? [{ id: row.id }] : [] };
    }
    if (text.includes('FROM merge_queue q')) {
      return { rows: state.unreconciled };
    }
    if (text.startsWith('SELECT * FROM merge_queue')) {
      return { rows: state.mergedEntry ? [state.mergedEntry] : [] };
    }
    throw new Error(`unexpected SQL: ${text.slice(0, 80)}`);
  });
  return { state, db: { pool: { query } } };
}

function fakeService({
  db = fakeDb().db,
  git = {},
  audit = {},
  metrics = {},
  notifications = {},
  smoke = {},
  now = () => Date.now(),
} = {}) {
  return {
    service: new PostMergeVerificationService({
      db,
      git: {
        getCommitChecks: jest.fn(),
        getDeploymentStatus: jest.fn(),
        ...git,
      },
      audit: {
        recordMerge: jest.fn().mockResolvedValue({}),
        ...audit,
      },
      notifications: {
        createForMergeVerification: jest.fn().mockResolvedValue([]),
        ...notifications,
      },
      smoke: {
        findByVerification: jest.fn().mockResolvedValue(null),
        enqueue: jest.fn().mockResolvedValue({ id: 's1', status: 'queued' }),
        expire: jest.fn().mockResolvedValue([]),
        ...smoke,
      },
      metrics: {
        recordVerification: jest.fn(),
        ...metrics,
      },
      now,
      log: { warn: jest.fn() },
    }),
    db,
  };
}

describe('summarize (fg-36d1)', () => {
  it('passes only when every check is green', () => {
    expect(summarize([{ name: 'build', state: 'success' }], [])).toMatchObject({
      outcome: 'passed',
      state: 'success',
      reason: 'checks_green',
    });
  });

  it('fails immediately on a failure or unknown state', () => {
    expect(summarize([{ name: 'build', state: 'failure' }], [])).toMatchObject({
      outcome: 'failed',
      reason: 'check_failed',
      failing: ['build'],
    });
    expect(summarize([{ name: 'build', state: 'unknown' }], [])).toMatchObject({
      outcome: 'failed',
      reason: 'check_failed',
    });
  });

  it('waits on pending, missing and absent checks', () => {
    expect(summarize([{ name: 'build', state: 'pending' }], [])).toMatchObject({
      outcome: 'pending',
      reason: 'check_pending',
      pending: ['build'],
    });
    expect(summarize([{ name: 'build', state: 'success' }], ['lint']))
      .toMatchObject({
        outcome: 'pending',
        reason: 'required_check_missing',
        missing: ['lint'],
      });
    expect(summarize([], [])).toMatchObject({
      outcome: 'pending',
      reason: 'no_checks_reported',
    });
  });
});

describe('PostMergeVerificationService (fg-36d1)', () => {
  it('skips a project that has verification disabled without writing a row', async () => {
    const { db, state } = fakeDb({
      projectSettings: settings({ post_merge_verify: false }),
    });
    const { service } = fakeService({ db });

    await expect(service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    })).resolves.toEqual({ status: 'skipped', reason: 'disabled' });
    expect(state.verification).toBeNull();
  });

  it('skips a merge without a commit SHA', async () => {
    const { service } = fakeService();

    await expect(service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: null,
    })).resolves.toEqual({ status: 'skipped', reason: 'no_merge_commit' });
  });

  it('skips a provider without a commit-check API', async () => {
    const { db, state } = fakeDb();
    const { service } = fakeService({ db });

    await expect(service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      provider: 'forgejo',
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    })).resolves.toEqual({
      status: 'skipped',
      reason: 'unsupported_provider',
    });
    expect(state.verification).toBeNull();
    expect(service.git.getCommitChecks).not.toHaveBeenCalled();
  });

  it('records a green verification and audits it', async () => {
    const { db, state } = fakeDb();
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result).toMatchObject({
      status: 'passed',
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
      attempts: 1,
    });
    expect(state.incident).toBeNull();
    expect(service.git.getCommitChecks).toHaveBeenCalledWith(
      PROJECT_ID, MERGE_SHA, { provider: 'github' });
    expect(service.audit.recordMerge).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        ticketId: TICKET_ID,
        afterSha: MERGE_SHA,
        dedupeKey: `verify:${QUEUE_ID}:passed`,
        payload: expect.objectContaining({ mergeQueueId: QUEUE_ID }),
      }));
    expect(service.notifications.createForMergeVerification)
      .not.toHaveBeenCalled();
    expect(service.metrics.recordVerification).toHaveBeenCalledWith({
      outcome: 'passed',
      provider: 'github',
    });
  });

  it('NFR1 keeps the verification result when the metrics append fails', async () => {
    const { db } = fakeDb();
    const { service } = fakeService({
      db,
      metrics: {
        recordVerification: jest.fn(() => {
          throw new Error('metrics down');
        }),
      },
    });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('passed');
    expect(service.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Verification metric failed'));
  });

  it('opens one incident, notifies and audits a failure', async () => {
    const { db, state } = fakeDb();
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'failure',
      checks: [{ name: 'build', state: 'failure' }],
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
      actorId: '7',
    });

    expect(result.status).toBe('failed');
    expect(result.incident).toMatchObject({
      id: 'i1',
      status: 'open',
      severity: 'high',
    });
    expect(state.incident.reason).toContain('VERIFY_FAILED');
    expect(service.notifications.createForMergeVerification)
      .toHaveBeenCalledTimes(1);
    expect(service.audit.recordMerge).toHaveBeenCalledWith(
      expect.objectContaining({
        actorType: 'user',
        actorId: '7',
        dedupeKey: `verify:${QUEUE_ID}:failed`,
        payload: expect.objectContaining({ mergeQueueId: QUEUE_ID }),
      }));
    expect(service.metrics.recordVerification).toHaveBeenCalledWith({
      outcome: 'failed',
      provider: 'github',
    });
  });

  it('waits while a check is pending and passes once it turns green', async () => {
    const { db, state } = fakeDb();
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'pending',
      checks: [{ name: 'build', state: 'pending' }],
    });

    const pending = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(pending.status).toBe('pending');
    expect(pending.checks).toMatchObject({ reason: 'check_pending' });
    expect(state.incident).toBeNull();

    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    const passed = await service.runOne('v1', { force: true });

    expect(passed.status).toBe('passed');
    expect(service.audit.recordMerge).toHaveBeenCalledTimes(1);
  });

  it('passes checks and the configured deploy preview', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_deploy_environment: 'preview' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.git.getDeploymentStatus.mockResolvedValue({
      state: 'success',
      url: 'https://preview.example.test',
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('passed');
    expect(service.git.getDeploymentStatus).toHaveBeenCalledWith(
      PROJECT_ID, MERGE_SHA, 'preview', { provider: 'github' });
    expect(result.checks).toMatchObject({
      deployment: {
        environment: 'preview',
        state: 'success',
        url: 'https://preview.example.test',
      },
    });
  });

  it('waits for a pending deployment and passes on the next poll', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_deploy_environment: 'preview' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.git.getDeploymentStatus
      .mockResolvedValueOnce({ state: 'missing' })
      .mockResolvedValueOnce({ state: 'success', url: 'https://preview' });

    const pending = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });
    expect(pending.status).toBe('pending');
    expect(pending.checks.deployment).toMatchObject({ state: 'missing' });

    const passed = await service.runOne('v1', { force: true });
    expect(passed.status).toBe('passed');
    expect(service.git.getDeploymentStatus).toHaveBeenCalledTimes(2);
  });

  it('fails a failed deployment with VERIFY_DEPLOY_FAILED', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_deploy_environment: 'preview' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.git.getDeploymentStatus.mockResolvedValue({ state: 'failure' });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('VERIFY_DEPLOY_FAILED');
    expect(result.incident).toMatchObject({ id: 'i1', severity: 'high' });
    expect(result.checks.deployment).toMatchObject({ state: 'failure' });
  });

  it('times out a pending deployment with VERIFY_DEPLOY_TIMEOUT', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_deploy_environment: 'preview' }),
    });
    const { service } = fakeService({
      db,
      now: () => Date.now() + (2 * 60 * 60 * 1000),
    });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.git.getDeploymentStatus.mockResolvedValue({ state: 'missing' });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('timeout');
    expect(result.errorCode).toBe('VERIFY_DEPLOY_TIMEOUT');
    expect(result.incident).toMatchObject({ severity: 'medium' });
    expect(result.incident.reason).toContain('deployment_missing');
    expect(result.incident.reason).not.toContain('checks_green');
  });

  it('fails the deploy gate closed when the provider has no deployments API', async () => {
    const { service } = fakeService();

    const gate = await service.deploymentGate({
      provider: 'forgejo',
      project_id: PROJECT_ID,
      merge_commit_sha: MERGE_SHA,
    }, 'preview');

    expect(gate).toMatchObject({
      outcome: 'failed',
      errorCode: 'VERIFY_DEPLOY_UNSUPPORTED',
    });
    expect(service.git.getDeploymentStatus).not.toHaveBeenCalled();
  });

  it('FG-123 FR3: polls a GitLab deployment now that the provider supports it', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_deploy_environment: 'preview' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.git.getDeploymentStatus.mockResolvedValue({
      state: 'success',
      url: 'https://preview.example.com',
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      provider: 'gitlab',
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('passed');
    expect(service.git.getDeploymentStatus).toHaveBeenCalledWith(
      PROJECT_ID, MERGE_SHA, 'preview', { provider: 'gitlab' });
    expect(result.checks.deployment).toMatchObject({
      state: 'success',
      url: 'https://preview.example.com',
    });
  });

  it('retries a deployment provider error as VERIFY_DEPLOY_ERROR', async () => {
    const { db, state } = fakeDb({
      projectSettings: settings({ post_merge_deploy_environment: 'preview' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.git.getDeploymentStatus.mockRejectedValue(Object.assign(
      new Error('socket hang up'),
      { code: 'PROVIDER_ERROR', details: { retryable: true } }
    ));

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('pending');
    expect(result.errorCode).toBe('VERIFY_DEPLOY_ERROR');
    expect(result.retryable).toBe(true);
    expect(state.incident).toBeNull();
  });

  it('times out a pending check after the project deadline', async () => {
    const { db, state } = fakeDb();
    const { service } = fakeService({
      db,
      now: () => Date.now() + (2 * 60 * 60 * 1000),
    });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'pending',
      checks: [{ name: 'build', state: 'pending' }],
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('timeout');
    expect(result.errorCode).toBe('VERIFY_TIMEOUT');
    expect(result.incident).toMatchObject({ id: 'i1', severity: 'medium' });
    expect(state.incident).not.toBeNull();
    expect(service.metrics.recordVerification).toHaveBeenCalledWith({
      outcome: 'timeout',
      provider: 'github',
    });
  });

  it('times out no evidence with VERIFY_NO_CHECKS and medium severity', async () => {
    const { db, state } = fakeDb();
    const { service } = fakeService({
      db,
      now: () => Date.now() + (2 * 60 * 60 * 1000),
    });
    service.git.getCommitChecks.mockResolvedValue({ state: 'none', checks: [] });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('timeout');
    expect(result.errorCode).toBe('VERIFY_NO_CHECKS');
    expect(state.incident).toMatchObject({ severity: 'medium' });
    expect(state.incident.reason).toContain('VERIFY_NO_CHECKS');
    expect(service.metrics.recordVerification).toHaveBeenCalledWith({
      outcome: 'timeout',
      provider: 'github',
    });
  });

  it('retries a provider error until the deadline', async () => {
    const { db, state } = fakeDb();
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockRejectedValue(Object.assign(
      new Error('socket hang up'),
      { code: 'MERGE_FAILED', details: { retryable: true } }
    ));

    const retry = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(retry.status).toBe('pending');
    expect(retry.errorCode).toBe('MERGE_FAILED');
    expect(retry.retryable).toBe(true);
    expect(state.incident).toBeNull();
  });

  it('redacts credential-shaped provider errors', async () => {
    const { db, state } = fakeDb({
      projectSettings: settings({ post_merge_deploy_environment: 'preview' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.git.getDeploymentStatus.mockRejectedValue(
      new Error('deploy failed with ghp_abcdefghijklmnopqrstuvwxyz0123456789'));

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('pending');
    expect(result.error).not.toContain('ghp_');
    expect(state.verification.error).not.toContain('ghp_');
  });

  it('skips the smoke gate when the verification has no base branch', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_smoke_command: 'npm run smoke' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: null,
    });

    expect(result.status).toBe('passed');
    expect(result.checks.smoke).toMatchObject({
      status: 'skipped',
      reason: 'no_base_branch',
    });
    expect(service.smoke.enqueue).not.toHaveBeenCalled();
    expect(result.incident).toBeNull();
  });

  it('enqueues a smoke job after green checks and waits for the agent', async () => {
    const { db } = fakeDb({
      projectSettings: settings({
        post_merge_smoke_command: 'npm run smoke',
        post_merge_smoke_timeout_seconds: 1200,
      }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });

    const pending = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(pending.status).toBe('pending');
    expect(pending.checks.smoke).toMatchObject({ status: 'queued' });
    expect(service.smoke.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      verificationId: 'v1',
      command: 'npm run smoke',
      timeoutSeconds: 1200,
    }));

    service.smoke.findByVerification.mockResolvedValue({
      id: 's1', status: 'passed', exitCode: 0,
    });
    const passed = await service.runOne('v1', { force: true });
    expect(passed.status).toBe('passed');
    expect(passed.checks.smoke).toMatchObject({ status: 'passed' });
  });

  it('fails a failed smoke job with VERIFY_SMOKE_FAILED', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_smoke_command: 'npm run smoke' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.smoke.findByVerification.mockResolvedValue({
      id: 's1', status: 'failed', exitCode: 1, error: 'smoke exited 1',
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('VERIFY_SMOKE_FAILED');
    expect(result.incident).toMatchObject({ id: 'i1', severity: 'high' });
  });

  it('times out a timed-out smoke job with VERIFY_SMOKE_TIMEOUT', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_smoke_command: 'npm run smoke' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.smoke.findByVerification.mockResolvedValue({
      id: 's1', status: 'timed_out', error: 'smoke timed out',
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('timeout');
    expect(result.errorCode).toBe('VERIFY_SMOKE_TIMEOUT');
    expect(result.incident).toMatchObject({ severity: 'medium' });
  });

  it('expires a queued smoke job when no agent claims before the deadline', async () => {
    const { db } = fakeDb({
      projectSettings: settings({ post_merge_smoke_command: 'npm run smoke' }),
    });
    const { service } = fakeService({
      db,
      now: () => Date.now() + 10_000_000,
    });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.smoke.findByVerification.mockResolvedValue({
      id: 's1', status: 'queued',
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('timeout');
    expect(result.errorCode).toBe('VERIFY_SMOKE_TIMEOUT');
    expect(service.smoke.expire).toHaveBeenCalledWith('v1');
  });

  it('leaves the verification pending while an agent owns the smoke job', async () => {
    const { db, state } = fakeDb({
      projectSettings: settings({ post_merge_smoke_command: 'npm run smoke' }),
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    service.smoke.findByVerification.mockResolvedValue({
      id: 's1', status: 'claimed',
    });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result.status).toBe('pending');
    expect(result.checks.smoke).toMatchObject({ status: 'claimed' });
    expect(state.incident).toBeNull();
  });

  it('returns a terminal verification without a second incident on replay', async () => {
    const verification = verificationRow({
      status: 'failed',
      error_code: 'VERIFY_FAILED',
      error: 'Post-merge verification failed: check_failed',
    });
    const incident = {
      id: 'i1',
      project_id: PROJECT_ID,
      ticket_id: TICKET_ID,
      merge_queue_id: QUEUE_ID,
      verification_id: 'v1',
      provider: 'github',
      merge_commit_sha: MERGE_SHA,
      status: 'open',
      reason: 'VERIFY_FAILED',
      severity: 'high',
      checks: null,
      rollback_url: null,
      opened_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      closed_at: null,
    };
    const { db } = fakeDb({ verification, incident });
    const { service } = fakeService({ db });

    const result = await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    expect(result).toMatchObject({ status: 'failed', incident: { id: 'i1' } });
    expect(service.git.getCommitChecks).not.toHaveBeenCalled();
    expect(service.audit.recordMerge).not.toHaveBeenCalled();
    expect(service.notifications.createForMergeVerification)
      .not.toHaveBeenCalled();
    expect(service.metrics.recordVerification).not.toHaveBeenCalled();
  });

  it('sweeps due rows only', async () => {
    const { db } = fakeDb();
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'pending',
      checks: [{ name: 'build', state: 'pending' }],
    });
    await service.start({
      projectId: PROJECT_ID,
      ticketId: TICKET_ID,
      mergeQueueId: QUEUE_ID,
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });

    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });
    const sweep = await service.sweep({ projectId: PROJECT_ID });

    expect(sweep.processed).toBe(1);
    expect(sweep.errors).toBe(0);
    expect(sweep.verifications[0].status).toBe('passed');
  });

  it('drains bounded full batches per sweep', async () => {
    const ids = prefix => Array.from({ length: 20 }, (_, index) => ({
      id: `${prefix}${index}`,
    })).map(row => row.id);
    const { db } = fakeDb({
      dueBatches: [ids('a'), ids('b'), ['c0', 'c1', 'c2', 'c3', 'c4']],
    });
    const { service } = fakeService({ db });
    service.runOne = jest.fn().mockResolvedValue({ status: 'passed' });

    const sweep = await service.sweep({
      projectId: PROJECT_ID,
      limit: 20,
      maxBatches: 5,
    });

    expect(sweep.processed).toBe(45);
    expect(sweep.batches).toBe(3);
    expect(service.runOne).toHaveBeenCalledTimes(45);
  });

  it('caps the batch count and clamps a non-positive value', async () => {
    const batch = Array.from({ length: 20 }, (_, index) => `v${index}`);
    const { db } = fakeDb({
      dueBatches: Array.from({ length: 25 }, () => batch),
    });
    const { service } = fakeService({ db });
    service.runOne = jest.fn().mockResolvedValue({ status: 'passed' });

    const capped = await service.sweep({
      projectId: PROJECT_ID,
      limit: 20,
      maxBatches: 99,
    });
    expect(capped.batches).toBe(20);
    expect(capped.processed).toBe(400);

    const { db: zeroDb } = fakeDb({ dueBatches: [batch, batch] });
    const zero = fakeService({ db: zeroDb });
    zero.service.runOne = jest.fn().mockResolvedValue({ status: 'passed' });
    const clamped = await zero.service.sweep({
      projectId: PROJECT_ID,
      limit: 20,
      maxBatches: 0,
    });
    expect(clamped.batches).toBe(1);
    expect(clamped.processed).toBe(20);
  });

  it('isolates a per-row sweep failure', async () => {
    const { db } = fakeDb({
      verification: verificationRow(),
      dueIds: ['a', 'b'],
      claimErrorFor: 'a',
    });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });

    const sweep = await service.sweep({ projectId: PROJECT_ID });

    expect(sweep.errors).toBe(1);
    expect(sweep.processed).toBe(1);
    expect(sweep.verifications[0].status).toBe('passed');
  });

  it('recovers an incident whose notification was lost', async () => {
    const incident = {
      id: 'i1',
      project_id: PROJECT_ID,
      ticket_id: TICKET_ID,
      merge_queue_id: QUEUE_ID,
      verification_id: 'v1',
      provider: 'github',
      merge_commit_sha: MERGE_SHA,
      status: 'open',
      reason: 'VERIFY_FAILED: post-merge verification failed',
      severity: 'high',
      checks: null,
      rollback_url: null,
      notified_at: null,
      opened_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      closed_at: null,
    };
    const unnotified = [{
      ...incident,
      v_status: 'failed',
      v_error_code: 'VERIFY_FAILED',
      v_error: 'Post-merge verification failed: check_failed',
      v_attempts: 1,
      v_checks: null,
    }];
    const { db, state } = fakeDb({ incident, unnotified });
    const { service } = fakeService({ db });

    const recovered = await service.reconcileIncidents({ projectId: PROJECT_ID });

    expect(recovered).toEqual({ notified: 1, errors: 0 });
    expect(service.notifications.createForMergeVerification)
      .toHaveBeenCalledTimes(1);
    expect(state.incident.notified_at).toBeTruthy();
  });

  it('keeps retrying when the audit side effect fails', async () => {
    const incident = {
      id: 'i1',
      project_id: PROJECT_ID,
      ticket_id: TICKET_ID,
      merge_queue_id: QUEUE_ID,
      verification_id: 'v1',
      provider: 'github',
      merge_commit_sha: MERGE_SHA,
      status: 'open',
      reason: 'VERIFY_FAILED',
      severity: 'high',
      checks: null,
      rollback_url: null,
      notified_at: null,
      opened_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      closed_at: null,
    };
    const { db, state } = fakeDb({
      incident,
      unnotified: [{
        ...incident,
        v_status: 'failed',
        v_error_code: 'VERIFY_FAILED',
        v_error: 'failed',
        v_attempts: 1,
        v_checks: null,
      }],
    });
    const { service } = fakeService({
      db,
      audit: { recordMerge: jest.fn().mockRejectedValue(new Error('audit down')) },
    });

    const recovered = await service.reconcileIncidents({ projectId: PROJECT_ID });

    expect(recovered).toEqual({ notified: 0, errors: 1 });
    expect(service.notifications.createForMergeVerification)
      .not.toHaveBeenCalled();
    expect(state.incident.notified_at).toBeNull();
  });

  it('does not re-notify an incident that already has a notification', async () => {
    const incident = {
      id: 'i1',
      project_id: PROJECT_ID,
      ticket_id: TICKET_ID,
      merge_queue_id: QUEUE_ID,
      verification_id: 'v1',
      provider: 'github',
      merge_commit_sha: MERGE_SHA,
      status: 'open',
      reason: 'VERIFY_FAILED',
      severity: 'high',
      checks: null,
      rollback_url: null,
      notified_at: null,
      opened_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      closed_at: null,
    };
    const { db, state } = fakeDb({
      incident,
      unnotified: [{
        ...incident,
        v_status: 'failed',
        v_error_code: 'VERIFY_FAILED',
        v_error: 'failed',
        v_attempts: 1,
        v_checks: null,
      }],
      notificationExists: true,
    });
    const { service } = fakeService({ db });

    const recovered = await service.reconcileIncidents({ projectId: PROJECT_ID });

    expect(recovered).toEqual({ notified: 1, errors: 0 });
    expect(service.notifications.createForMergeVerification)
      .not.toHaveBeenCalled();
    expect(state.incident.notified_at).toBeTruthy();
  });

  it('reconciles a merged row that has no verification row', async () => {
    const entry = {
      id: QUEUE_ID,
      project_id: PROJECT_ID,
      ticket_id: TICKET_ID,
      provider: 'github',
      merge_commit_sha: MERGE_SHA,
      base_branch: 'main',
      status: 'merged',
    };
    const { db } = fakeDb({ unreconciled: [entry] });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });

    const sweep = await service.sweep({ projectId: PROJECT_ID });

    expect(sweep.reconciled).toBe(1);
    expect(sweep.verifications[0]).toMatchObject({
      status: 'passed',
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });
  });

  it('verifies the latest merged queue entry for a ticket', async () => {
    const mergedEntry = {
      id: QUEUE_ID,
      project_id: PROJECT_ID,
      ticket_id: TICKET_ID,
      provider: 'github',
      merge_commit_sha: MERGE_SHA,
      base_branch: 'main',
      status: 'merged',
    };
    const { db } = fakeDb({ mergedEntry });
    const { service } = fakeService({ db });
    service.git.getCommitChecks.mockResolvedValue({
      state: 'success',
      checks: [{ name: 'build', state: 'success' }],
    });

    const result = await service.verifyForTicket(PROJECT_ID, TICKET_ID);

    expect(result).toMatchObject({
      status: 'passed',
      mergeCommitSha: MERGE_SHA,
      baseBranch: 'main',
    });
  });

  it('refuses to verify a ticket without a merged queue row', async () => {
    const { service } = fakeService();

    await expect(service.verifyForTicket(PROJECT_ID, TICKET_ID))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it('reports a missing verification for a ticket', async () => {
    const { service } = fakeService();

    await expect(service.latestForTicket(PROJECT_ID, TICKET_ID))
      .rejects.toBeInstanceOf(NotFoundError);
  });
});
