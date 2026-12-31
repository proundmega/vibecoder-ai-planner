const fs = require('fs');
const path = require('path');

jest.mock('../utils/crypto', () => ({
  encrypt: (value) => `enc:${value}`,
  decrypt: (value) => String(value).replace(/^enc:/, ''),
  maskToken: (value) => (value ? `***${String(value).slice(-4)}` : '****'),
}));

const { pool } = require('../db');
const ProviderRegistryService = require('../services/ProviderRegistryService');
const { SQL_FILES } = require('../migrations/apply');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
  },
}));

const owner = { userId: 7, role: 'project_admin' };
const credentialRow = (overrides = {}) => ({
  id: 1,
  owner_id: 7,
  project_id: null,
  name: 'Acme',
  provider_type: 'openai',
  api_key_encrypted: 'enc:sk-old',
  base_url: 'https://api.example.com/v1',
  version: 1,
  status: 'active',
  created_by: 7,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

const versionRow = (overrides = {}) => ({
  id: 101,
  credential_id: 1,
  version_number: 1,
  label: 'Initial version',
  provider_type: 'openai',
  base_url: 'https://api.example.com/v1',
  api_key_encrypted: 'enc:sk-old',
  api_key_masked: '***k-old',
  model_info: [],
  metadata: { action: 'created' },
  created_by: 7,
  actor_name: 'Owner',
  actor_email: 'owner@example.test',
  is_active: true,
  created_at: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

describe('Provider credential version history (fg-183)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockResolvedValue({ rows: [] });
    delete pool.connect;
    delete process.env.PROVIDER_CREDENTIAL_VERSION_RETENTION;
  });

  afterEach(() => {
    delete pool.connect;
    delete process.env.PROVIDER_CREDENTIAL_VERSION_RETENTION;
  });

  test('FR1 migration 109 is registered after 098 with bounded schema and rollback', () => {
    const names = SQL_FILES.map((file) => path.basename(file));
    expect(names).toContain('109_provider_credential_versions.sql');
    expect(names.indexOf('109_provider_credential_versions.sql')).toBeGreaterThan(
      names.indexOf('098_work_orchestration.sql')
    );
    const sql = fs.readFileSync(
      path.join(__dirname, '../migrations/109_provider_credential_versions.sql'),
      'utf8'
    );
    const rollback = fs.readFileSync(
      path.join(__dirname, '../migrations/109_provider_credential_versions_rollback.sql'),
      'utf8'
    );
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS provider_credential_versions');
    expect(sql).toContain('api_key_encrypted TEXT NOT NULL');
    expect(sql).not.toMatch(/\bapi_key\s+TEXT/i);
    expect(sql).toContain('uq_provider_credential_versions_active');
    expect(sql).toContain('UNIQUE (credential_id, version_number)');
    expect(sql).toContain('INSERT INTO provider_credential_versions');
    expect(rollback).toContain('DROP TABLE IF EXISTS provider_credential_versions');
  });

  test('FR1 create encrypts the secret and seeds version 1 as active with redacted audit', async () => {
    pool.query.mockImplementation(async (sql) => {
      if (sql.includes('INSERT INTO provider_credentials')) {
        return { rows: [credentialRow({ id: 42 })] };
      }
      if (sql.includes('INSERT INTO provider_credential_versions')) {
        return { rows: [{ id: 101 }] };
      }
      return { rows: [] };
    });

    const result = await ProviderRegistryService.create(owner, {
      projectId: null,
      name: 'Acme',
      providerType: 'openai',
      apiKey: 'sk-secret-value',
      baseUrl: 'https://api.example.com/v1',
    });

    expect(result.api_key_encrypted).toBeUndefined();
    expect(result.api_key).toBeUndefined();
    const credentialInsert = pool.query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO provider_credentials'));
    expect(credentialInsert[1][4]).toBe('enc:sk-secret-value');
    expect(credentialInsert[1][4]).not.toBe('sk-secret-value');
    const versionInsert = pool.query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO provider_credential_versions'));
    expect(versionInsert[0]).toContain("'Initial version'");
    expect(versionInsert[1][1]).toBe('enc:sk-secret-value');
    expect(versionInsert[1][2]).toBe('***alue');
    expect(versionInsert[1][6]).toBe(7);
    const auditInsert = pool.query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO provider_registry_events'));
    expect(auditInsert[1][4]).toBe('provider.credential_created');
    expect(auditInsert[1][5]).not.toContain('sk-secret-value');
  });

  test('FR1 rotation creates a new active version with label/model info and prunes to retention', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [credentialRow()] })
      .mockResolvedValueOnce({ rows: [credentialRow()] }) // FOR UPDATE
      .mockResolvedValueOnce({ rows: [{ id: 100 }] })
      .mockResolvedValueOnce({ rows: [{ max_version: 2 }] })
      .mockResolvedValueOnce({ rows: [] }) // deactivate
      .mockResolvedValueOnce({ rows: [credentialRow({
        api_key_encrypted: 'enc:sk-new',
        version: 3,
      })] })
      .mockResolvedValueOnce({ rows: [{ model: 'gpt-4o', display_name: 'GPT-4o' }] })
      .mockResolvedValueOnce({ rows: [{ id: 103 }] })
      .mockResolvedValue({ rows: [] });

    const result = await ProviderRegistryService.update(owner, 1, {
      apiKey: 'sk-new-secret',
      providerType: 'opencode-go',
      label: '  Quarterly rotation  ',
    });

    expect(result.api_key_encrypted).toBeUndefined();
    expect(result.version).toBe(3);
    const versionInsert = pool.query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO provider_credential_versions') && sql.includes('RETURNING id'));
    expect(versionInsert[1]).toEqual(expect.arrayContaining([
      1, 3, 'enc:sk-new-secret', '***cret', 'Quarterly rotation',
    ]));
    expect(versionInsert[1][7]).toContain('gpt-4o');
    expect(versionInsert[1][2]).toBe('enc:sk-new-secret');
    expect(versionInsert[1][2]).not.toBe('sk-new-secret');
    const prune = pool.query.mock.calls.find(([sql]) =>
      sql.includes('DELETE FROM provider_credential_versions'));
    expect(prune[0]).toContain('is_active = FALSE');
    expect(prune[1]).toEqual([1, 10]);
    const auditCalls = pool.query.mock.calls.filter(([sql]) =>
      sql.includes('INSERT INTO provider_registry_events'));
    const eventTypes = auditCalls.map((call) => call[1][4]);
    expect(eventTypes).toEqual(expect.arrayContaining([
      'provider.credential_rotated',
      'provider.credential_version_created',
    ]));
    for (const call of auditCalls) {
      expect(call[1][5]).not.toContain('sk-new-secret');
      expect(call[1][5]).not.toContain('enc:sk-new');
    }
  });

  test('FR1 retention is configurable, bounded and falls back safely', () => {
    expect(ProviderRegistryService.parseVersionRetention()).toBe(10);
    expect(ProviderRegistryService.parseVersionRetention('3')).toBe(3);
    expect(ProviderRegistryService.parseVersionRetention('0')).toBe(10);
    expect(ProviderRegistryService.parseVersionRetention('-2')).toBe(10);
    expect(ProviderRegistryService.parseVersionRetention('abc')).toBe(10);
    expect(ProviderRegistryService.parseVersionRetention('999')).toBe(50);
    expect(ProviderRegistryService.DEFAULT_VERSION_RETENTION).toBe(10);
    expect(ProviderRegistryService.MAX_VERSION_RETENTION).toBe(50);
  });

  test('FR2 listVersions returns metadata only, strips secrets and enforces owner scope', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [credentialRow()] })
      .mockResolvedValueOnce({
        rows: [versionRow({
          api_key_encrypted: 'enc:sk-old',
          metadata: { action: 'rotated', apiKey: 'leak', nested: { secret: 'leak' } },
        })],
      });

    const versions = await ProviderRegistryService.listVersions(owner, 1);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      id: 101,
      version_number: 1,
      label: 'Initial version',
      is_active: true,
      actor_name: 'Owner',
      api_key_masked: '***k-old',
    });
    expect(versions[0].api_key_encrypted).toBeUndefined();
    expect(versions[0].api_key).toBeUndefined();
    expect(versions[0].metadata).toEqual({ action: 'rotated', nested: {} });
    expect(JSON.stringify(versions)).not.toContain('enc:sk-old');
  });

  test('FR2 listVersions hides credentials owned by another user', async () => {
    pool.query.mockResolvedValueOnce({ rows: [credentialRow({ owner_id: 99 })] });

    await expect(
      ProviderRegistryService.listVersions({ userId: 8, role: 'member' }, 1)
    ).rejects.toMatchObject({ status: 404, code: 'CREDENTIAL_NOT_FOUND' });
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  test('FR3 rollback atomically activates a prior version, preserves history and audits it', async () => {
    const current = credentialRow({ api_key_encrypted: 'enc:sk-new', version: 2 });
    const target = versionRow({
      id: 101,
      version_number: 1,
      api_key_encrypted: 'enc:sk-old',
      api_key_masked: '***k-old',
      is_active: false,
      label: 'Initial version',
    });
    pool.query
      .mockResolvedValueOnce({ rows: [current] }) // FOR UPDATE credential
      .mockResolvedValueOnce({ rows: [target] }) // FOR UPDATE version
      .mockResolvedValueOnce({ rows: [] }) // deactivate
      .mockResolvedValueOnce({ rows: [{ ...target, is_active: true }] })
      .mockResolvedValueOnce({ rows: [credentialRow({
        api_key_encrypted: 'enc:sk-old',
        version: 1,
      })] })
      .mockResolvedValue({ rows: [] });

    const result = await ProviderRegistryService.rollbackVersion(owner, 1, 101);
    expect(result.changed).toBe(true);
    expect(result.credential.api_key_encrypted).toBeUndefined();
    expect(result.version.api_key_encrypted).toBeUndefined();
    expect(result.version.version_number).toBe(1);
    expect(result.version.is_active).toBe(true);
    const credentialUpdate = pool.query.mock.calls.find(([sql]) =>
      sql.includes('UPDATE provider_credentials') && sql.includes('version = $3'));
    expect(credentialUpdate[1]).toEqual([1, 'enc:sk-old', 1]);
    const auditCall = pool.query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO provider_registry_events'));
    expect(auditCall[1][4]).toBe('provider.credential_rolled_back');
    expect(JSON.parse(auditCall[1][5])).toMatchObject({
      version_id: 101,
      from_version: 2,
      to_version: 1,
    });
    expect(auditCall[1][5]).not.toContain('sk-');
    expect(auditCall[1][5]).not.toContain('enc:');
  });

  test('FR3 rollback rejects missing, foreign and malformed version ids', async () => {
    await expect(
      ProviderRegistryService.rollbackVersion(owner, 1, 'not-a-number')
    ).rejects.toMatchObject({ status: 404, code: 'VERSION_NOT_FOUND' });

    pool.query
      .mockResolvedValueOnce({ rows: [credentialRow()] })
      .mockResolvedValueOnce({ rows: [] }); // target version not on this credential
    await expect(
      ProviderRegistryService.rollbackVersion(owner, 1, 999)
    ).rejects.toMatchObject({ status: 404, code: 'VERSION_NOT_FOUND' });
    expect(pool.query.mock.calls.some(([sql]) =>
      sql.includes('UPDATE provider_credentials'))).toBe(false);
  });

  test('FR3 rollback to the already-active version is idempotent without writes or audit', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [credentialRow()] })
      .mockResolvedValueOnce({ rows: [versionRow({ is_active: true })] });

    const result = await ProviderRegistryService.rollbackVersion(owner, 1, 101);
    expect(result.changed).toBe(false);
    expect(pool.query.mock.calls.some(([sql]) => /^(UPDATE|INSERT|DELETE)/.test(sql.trim())))
      .toBe(false);
  });

  test('FR3 transaction rolls back all writes when version creation fails', async () => {
    const clientQuery = jest.fn(async (sql) => {
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('FOR UPDATE') && sql.includes('provider_credentials')) {
        return { rows: [credentialRow()] };
      }
      if (sql.includes('SELECT id FROM provider_credential_versions')) {
        return { rows: [{ id: 1 }] };
      }
      if (sql.includes('MAX(version_number)')) return { rows: [{ max_version: 1 }] };
      if (sql.includes('UPDATE provider_credential_versions')) return { rows: [] };
      if (sql.includes('UPDATE provider_credentials')) {
        return { rows: [credentialRow({ version: 2, api_key_encrypted: 'enc:sk-new' })] };
      }
      if (sql.includes('SELECT model, display_name')) return { rows: [] };
      if (sql.includes('INSERT INTO provider_credential_versions')) {
        throw new Error('insert failed');
      }
      return { rows: [] };
    });
    pool.query.mockResolvedValueOnce({ rows: [credentialRow()] });
    pool.connect = jest.fn(async () => ({ query: clientQuery, release: jest.fn() }));

    await expect(
      ProviderRegistryService.update(owner, 1, { apiKey: 'sk-new-secret' })
    ).rejects.toThrow('insert failed');
    expect(clientQuery).toHaveBeenCalledWith('BEGIN');
    expect(clientQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(clientQuery).not.toHaveBeenCalledWith('COMMIT');
    expect(pool.query.mock.calls.some(([sql]) =>
      sql.includes('INSERT INTO provider_registry_events'))).toBe(false);
  });

  test('FR3 project-scoped rotation and rollback run scope checks on the transaction client (pool max 1)', async () => {
    const projectCredential = credentialRow({ project_id: 5, version: 1 });
    const runWithConstrainedPool = async (clientQuery, work) => {
      let checkedOut = false;
      const release = jest.fn(() => { checkedOut = false; });
      const client = {
        query: jest.fn(async (sql, params) => {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          return clientQuery(sql, params);
        }),
        release,
      };
      pool.connect = jest.fn(async () => {
        if (checkedOut) throw new Error('pool exhausted (max 1)');
        checkedOut = true;
        return client;
      });
      pool.query.mockImplementation(async (sql) => {
        if (checkedOut) throw new Error('pool re-entrancy while transaction client is checked out');
        if (sql.includes('FROM projects p')) return { rows: [{ ok: 1 }] };
        if (sql.includes('SELECT * FROM provider_credentials WHERE id = $1')) {
          return { rows: [projectCredential] };
        }
        return { rows: [] };
      });
      try {
        return await work(client);
      } finally {
        expect(release).toHaveBeenCalled();
      }
    };

    await runWithConstrainedPool(async (sql) => {
      if (sql.includes('FROM projects p')) return { rows: [{ ok: 1 }] };
      if (sql.includes('FOR UPDATE') && sql.includes('provider_credentials')) {
        return { rows: [projectCredential] };
      }
      if (sql.includes('SELECT id FROM provider_credential_versions')) return { rows: [{ id: 1 }] };
      if (sql.includes('MAX(version_number)')) return { rows: [{ max_version: 1 }] };
      if (sql.includes('UPDATE provider_credential_versions')) return { rows: [] };
      if (sql.includes('UPDATE provider_credentials')) {
        return {
          rows: [credentialRow({
            project_id: 5,
            version: 2,
            api_key_encrypted: 'enc:sk-new',
          })],
        };
      }
      if (sql.includes('SELECT model, display_name')) return { rows: [] };
      if (sql.includes('INSERT INTO provider_credential_versions')) return { rows: [{ id: 102 }] };
      return { rows: [] };
    }, async (client) => {
      const rotated = await ProviderRegistryService.update(owner, 1, { apiKey: 'sk-new-secret' });
      expect(rotated.version).toBe(2);
      expect(client.query.mock.calls.some(([sql]) => sql.includes('FROM projects p'))).toBe(true);
    });

    await runWithConstrainedPool(async (sql) => {
      if (sql.includes('FROM projects p')) return { rows: [{ ok: 1 }] };
      if (sql.includes('FOR UPDATE') && sql.includes('provider_credentials')) {
        return {
          rows: [credentialRow({
            project_id: 5,
            version: 2,
            api_key_encrypted: 'enc:sk-new',
          })],
        };
      }
      if (sql.includes('SELECT * FROM provider_credential_versions')) {
        return { rows: [versionRow({ id: 101, is_active: false })] };
      }
      if (sql.includes('UPDATE provider_credential_versions') && sql.includes('SET is_active = TRUE')) {
        return { rows: [versionRow({ id: 101, is_active: true })] };
      }
      if (sql.includes('UPDATE provider_credential_versions')) return { rows: [] };
      if (sql.includes('UPDATE provider_credentials')) {
        return {
          rows: [credentialRow({
            project_id: 5,
            version: 1,
            api_key_encrypted: 'enc:sk-old',
          })],
        };
      }
      return { rows: [] };
    }, async (client) => {
      const rolled = await ProviderRegistryService.rollbackVersion(owner, 1, 101);
      expect(rolled.changed).toBe(true);
      expect(client.query.mock.calls.some(([sql]) => sql.includes('FROM projects p'))).toBe(true);
    });
  });

  test('FR4 audit redaction drops nested secret-like metadata fields', () => {
    const redacted = ProviderRegistryService.redactAuditMetadata({
      version: 2,
      label: 'Rotate',
      apiKey: 'sk-secret',
      nested: {
        encrypted: 'cipher',
        token: 't',
        safe: ['ok', { password: 'p', keep: true }],
      },
    });
    expect(redacted).toEqual({
      version: 2,
      label: 'Rotate',
      nested: { safe: ['ok', { keep: true }] },
    });
  });

  test('NFR1 metadata-only updates remain backward compatible and do not create versions', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [credentialRow()] })
      .mockResolvedValueOnce({ rows: [credentialRow({ status: 'disabled', version: 1 })] });

    const updated = await ProviderRegistryService.update(owner, 1, { status: 'disabled' });
    expect(updated.status).toBe('disabled');
    expect(updated.version).toBe(1);
    expect(pool.query.mock.calls.some(([sql]) =>
      sql.includes('provider_credential_versions'))).toBe(false);
    const updateCall = pool.query.mock.calls.find(([sql]) =>
      sql.includes('UPDATE provider_credentials'));
    expect(updateCall[0]).toContain('version = version + CASE WHEN $6 THEN 1 ELSE 0 END');
    expect(updateCall[1][5]).toBe(false);
  });
});
