jest.mock('../utils/crypto', () => ({
  encrypt: jest.fn((value) => `enc:${Buffer.from(String(value)).toString('base64')}`),
  decrypt: jest.fn((value) => Buffer.from(String(value || '').replace(/^enc:/, ''), 'base64').toString('utf8')),
  maskToken: jest.fn(() => '****'),
}));

const { encrypt } = require('../utils/crypto');
const PermissionService = require('../services/PermissionService');
jest.mock('../services/PermissionService', () => ({
  hasPermission: jest.fn(async (role, code) => (
    role === 'super_admin' || (role === 'project_admin' && code === 'PROJECT_MANAGE_MEMBERS')
  )),
}));
const { CiIntegrationService } = require('../services/CiIntegrationService');

function setup({ existing = null, role = 'project_admin', member = true, ownerId = 1 } = {}) {
  const queries = [];
  const db = {
    query: jest.fn(async (sql, params = []) => {
      queries.push({ sql, params });
      if (sql.includes('SELECT id, owner_id, name, base_branch')) {
        return { rows: [{ id: 7, owner_id: ownerId, name: 'Project', base_branch: 'main', merge_checks_required: '[]' }] };
      }
      if (sql.includes('FROM project_memberships')) {
        return { rows: member ? [{ 1: 1 }] : [] };
      }
      if (sql.includes('SELECT * FROM project_ci_configs')) {
        return { rows: existing ? [{ ...existing }] : [] };
      }
      if (sql.includes('INSERT INTO project_ci_configs')) {
        return {
          rows: [{
            project_id: params[0],
            provider: 'jenkins',
            base_url: params[1],
            username: params[2],
            api_token_encrypted: params[3],
            webhook_secret_encrypted: null,
            allowed_jobs: params[4],
            default_job: params[5],
            check_name: params[6],
            required_check: params[7],
            enabled: params[8],
          }],
        };
      }
      return { rows: [] };
    }),
  };
  const client = {
    validateBaseUrl: jest.fn(async value => String(value).replace(/\/+$/, '')),
    testConnection: jest.fn().mockResolvedValue({ ok: true, message: 'ok' }),
  };
  const service = new CiIntegrationService({ db, client });
  return { service, db, client, queries };
}

describe('CiIntegrationService config API (fg-140 FR1/NFR1/NFR3)', () => {
  test('creates config with encrypted token and no secret in masked response', async () => {
    const { service, client, queries } = setup();
    const result = await service.upsertConfig(
      { userId: 1, role: 'project_admin' },
      7,
      {
        baseUrl: 'https://jenkins.example/',
        username: 'ci-user',
        apiToken: 'top-secret',
        allowedJobs: ['build'],
        defaultJob: 'build',
        checkName: 'jenkins-ci',
        requiredCheck: true,
        enabled: true,
      }
    );
    expect(result).toMatchObject({
      configured: true,
      baseUrl: 'https://jenkins.example',
      checkName: 'jenkins-ci',
      requiredCheck: true,
      tokenConfigured: true,
      webhookConfigured: false,
    });
    expect(JSON.stringify(result)).not.toContain('top-secret');
    const insert = queries.find(q => q.sql.includes('INSERT INTO project_ci_configs'));
    expect(insert.params[3]).toBe(encrypt('top-secret'));
    expect(queries.some(q => q.params.includes('ci.config_created'))).toBe(true);
    expect(client.validateBaseUrl).toHaveBeenCalledWith('https://jenkins.example/');
  });

  test('rejects defaultJob outside allowedJobs and duplicate jobs', async () => {
    const { service } = setup();
    await expect(service.upsertConfig({ userId: 1, role: 'project_admin' }, 7, {
      baseUrl: 'https://jenkins.example',
      username: 'ci-user',
      apiToken: 'token',
      allowedJobs: ['build'],
      defaultJob: 'other',
    })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.upsertConfig({ userId: 1, role: 'project_admin' }, 7, {
      baseUrl: 'https://jenkins.example',
      username: 'ci-user',
      apiToken: 'token',
      allowedJobs: ['build', 'build'],
      defaultJob: 'build',
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  test('enforces manager vs member access on config routes', async () => {
    const member = setup({ role: 'member' });
    await expect(member.service.upsertConfig({ userId: 2, role: 'member' }, 7, {
      baseUrl: 'https://jenkins.example',
      username: 'ci-user',
      apiToken: 'token',
      allowedJobs: ['build'],
      defaultJob: 'build',
    })).rejects.toMatchObject({ statusCode: 403 });
    const notMember = setup({ member: false });
    await expect(notMember.service.getConfig({ userId: 99, role: 'member' }, 7))
      .rejects.toMatchObject({ statusCode: 403 });
  });

  test('rejects non-owner non-members and non-member project_admins on config management', async () => {
    const notMember = setup({ member: false, ownerId: 1 });
    await expect(notMember.service.upsertConfig(
      { userId: 99, role: 'project_admin' },
      7,
      {
        baseUrl: 'https://jenkins.example',
        username: 'ci-user',
        apiToken: 'token',
        allowedJobs: ['build'],
        defaultJob: 'build',
      }
    )).rejects.toMatchObject({ statusCode: 403 });
    await expect(notMember.service.testConfig(
      { userId: 99, role: 'project_admin' }, 7, {}
    )).rejects.toMatchObject({ statusCode: 403 });
    await expect(notMember.service.deleteConfig(
      { userId: 99, role: 'project_admin' }, 7
    )).rejects.toMatchObject({ statusCode: 403 });
    await expect(notMember.service.generateWebhookSecret(
      { userId: 99, role: 'project_admin' }, 7
    )).rejects.toMatchObject({ statusCode: 403 });
    expect(notMember.queries.some(q => q.sql.includes('INSERT INTO project_ci_configs'))).toBe(false);
    expect(notMember.queries.some(q => q.sql.includes('UPDATE project_ci_configs'))).toBe(false);
    expect(notMember.client.testConnection).not.toHaveBeenCalled();

    const memberAdmin = setup({ member: true, ownerId: 1 });
    const saved = await memberAdmin.service.upsertConfig(
      { userId: 99, role: 'project_admin' },
      7,
      {
        baseUrl: 'https://jenkins.example',
        username: 'ci-user',
        apiToken: 'token',
        allowedJobs: ['build'],
        defaultJob: 'build',
      }
    );
    expect(saved.configured).toBe(true);
    expect(PermissionService.hasPermission).toHaveBeenCalledWith(
      'project_admin', 'PROJECT_MANAGE_MEMBERS'
    );

    const memberWithoutManage = setup({ member: true, ownerId: 1, role: 'member' });
    await expect(memberWithoutManage.service.upsertConfig(
      { userId: 98, role: 'member' },
      7,
      {
        baseUrl: 'https://jenkins.example',
        username: 'ci-user',
        apiToken: 'token',
        allowedJobs: ['build'],
        defaultJob: 'build',
      }
    )).rejects.toMatchObject({ statusCode: 403 });
  });

  test('testConfig uses stored token when candidate omits it and audits failures', async () => {
    const existing = {
      project_id: 7,
      provider: 'jenkins',
      base_url: 'https://jenkins.example',
      username: 'ci-user',
      api_token_encrypted: encrypt('stored-token'),
      webhook_secret_encrypted: null,
      allowed_jobs: ['build'],
      default_job: 'build',
      check_name: 'jenkins',
      required_check: true,
      enabled: true,
    };
    const { service, client, queries } = setup({ existing });
    const result = await service.testConfig({ userId: 1, role: 'project_admin' }, 7, {});
    expect(result.ok).toBe(true);
    expect(client.testConnection).toHaveBeenCalledWith(
      { baseUrl: 'https://jenkins.example', username: 'ci-user', apiToken: 'stored-token' },
      { jobPath: 'build' }
    );
    expect(queries.some(q => q.params.includes('ci.config_tested'))).toBe(true);

    const nonMember = setup({ existing, member: false, ownerId: 1 });
    await expect(nonMember.service.testConfig(
      { userId: 99, role: 'project_admin' }, 7, { baseUrl: 'https://attacker.example' }
    )).rejects.toMatchObject({ statusCode: 403 });
    expect(nonMember.client.testConnection).not.toHaveBeenCalled();

    client.testConnection.mockRejectedValueOnce(Object.assign(new Error('bad auth'), {
      code: 'CI_AUTH_FAILED',
    }));
    await expect(service.testConfig({ userId: 1, role: 'project_admin' }, 7, {}))
      .rejects.toMatchObject({ code: 'CI_AUTH_FAILED' });
    expect(queries.some(q => q.params.includes('ci.config_test_failed'))).toBe(true);
  });

  test('delete clears config and audit; webhook secret requires existing config', async () => {
    const existing = {
      project_id: 7,
      default_job: 'build',
      check_name: 'jenkins',
      base_url: 'https://jenkins.example',
      username: 'ci-user',
      api_token_encrypted: encrypt('token'),
      allowed_jobs: ['build'],
      required_check: true,
      enabled: true,
    };
    const { service, queries } = setup({ existing });
    const deleted = await service.deleteConfig({ userId: 1, role: 'project_admin' }, 7);
    expect(deleted.configured).toBe(false);
    expect(queries.some(q => q.params.includes('ci.config_deleted'))).toBe(true);

    const none = setup({ existing: null });
    await expect(none.service.generateWebhookSecret(
      { userId: 1, role: 'project_admin' }, 7
    )).rejects.toMatchObject({ statusCode: 404 });
  });
});
