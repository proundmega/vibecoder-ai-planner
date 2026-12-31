const fs = require('fs');
const path = require('path');
const { pool } = require('../../db');
const { decrypt, maskToken } = require('../../utils/crypto');
const ProviderRegistryService = require('../../services/ProviderRegistryService');

const MIGRATION = path.join(__dirname, '../../migrations/109_provider_credential_versions.sql');
const ROLLBACK = path.join(__dirname, '../../migrations/109_provider_credential_versions_rollback.sql');
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('fg-183 credential version history on real PostgreSQL', () => {
  let owner;
  let foreignUser;
  let project;
  const credentialIds = [];

  beforeAll(async () => {
    const ownerRow = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Version Owner', 'x', 'project_admin') RETURNING *`,
      [`fg183-owner-${suffix}@example.test`]
    );
    owner = ownerRow.rows[0];
    const foreignRow = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, 'Version Foreign', 'x', 'project_admin') RETURNING *`,
      [`fg183-foreign-${suffix}@example.test`]
    );
    foreignUser = foreignRow.rows[0];
    const projectRow = await pool.query(
      `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING *`,
      [`fg183-project-${suffix}`, owner.id]
    );
    project = projectRow.rows[0];
  });

  afterAll(async () => {
    try {
      const actorIds = [owner?.id, foreignUser?.id].filter((id) => id != null);
      // Audit FKs use ON DELETE SET NULL, so scope by project and actors too.
      await pool.query(
        `DELETE FROM provider_registry_events
          WHERE credential_id = ANY($1::bigint[])
             OR project_id = $2
             OR actor_id = ANY($3::bigint[])`,
        [credentialIds, project?.id ?? null, actorIds]
      );
      if (credentialIds.length > 0) {
        await pool.query(
          'DELETE FROM provider_models WHERE credential_id = ANY($1::bigint[])',
          [credentialIds]
        );
        await pool.query(
          'DELETE FROM provider_credentials WHERE id = ANY($1::bigint[])',
          [credentialIds]
        );
      }
      if (project) await pool.query('DELETE FROM projects WHERE id = $1', [project.id]);
      if (owner) await pool.query('DELETE FROM users WHERE id = $1', [owner.id]);
      if (foreignUser) await pool.query('DELETE FROM users WHERE id = $1', [foreignUser.id]);
    } finally {
      await pool.end();
    }
  });

  test('FR1 migration 109 applies, backfills an active version, rolls back and re-applies', async () => {
    const migration = fs.readFileSync(MIGRATION, 'utf8');
    const rollback = fs.readFileSync(ROLLBACK, 'utf8');
    const client = await pool.connect();
    const tempUserEmail = `fg183-mig-${suffix}@example.test`;
    try {
      await client.query('BEGIN');
      await client.query(rollback);
      const dropped = await client.query(
        `SELECT to_regclass('public.provider_credential_versions') AS table_name`
      );
      expect(dropped.rows[0].table_name).toBeNull();

      const tempUser = await client.query(
        `INSERT INTO users (email, name, password_hash) VALUES ($1, 'mig', 'x') RETURNING id`,
        [tempUserEmail]
      );
      const tempCredential = await client.query(
        `INSERT INTO provider_credentials
           (owner_id, name, provider_type, api_key_encrypted, version)
         VALUES ($1, $2, 'openai', 'ciphertext-backfill', 4) RETURNING id`,
        [tempUser.rows[0].id, `fg183-mig-cred-${suffix}`]
      );
      await client.query(migration);

      const table = await client.query(
        `SELECT to_regclass('public.provider_credential_versions') AS table_name`
      );
      expect(table.rows[0].table_name).toBe('provider_credential_versions');
      const index = await client.query(
        `SELECT indexname FROM pg_indexes
          WHERE tablename = 'provider_credential_versions'
            AND indexname = 'uq_provider_credential_versions_active'`
      );
      expect(index.rows).toHaveLength(1);
      const backfill = await client.query(
        `SELECT version_number, api_key_encrypted, is_active, label
           FROM provider_credential_versions WHERE credential_id = $1`,
        [tempCredential.rows[0].id]
      );
      expect(backfill.rows).toEqual([{
        version_number: 4,
        api_key_encrypted: 'ciphertext-backfill',
        is_active: true,
        label: 'Initial version',
      }]);

      await client.query(rollback);
      const droppedAgain = await client.query(
        `SELECT to_regclass('public.provider_credential_versions') AS table_name`
      );
      expect(droppedAgain.rows[0].table_name).toBeNull();
      await client.query(migration);
      const reapplied = await client.query(
        `SELECT to_regclass('public.provider_credential_versions') AS table_name`
      );
      expect(reapplied.rows[0].table_name).toBe('provider_credential_versions');
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });

  test('FR1-FR4 lifecycle: encrypted versions, metadata list, rollback, isolation, concurrency and retention', async () => {
    const firstSecret = 'sk-live-secret-one';
    const secondSecret = 'sk-live-secret-two';
    const credential = await ProviderRegistryService.create(
      { userId: owner.id, role: owner.role },
      {
        projectId: project.id,
        name: `fg183-lifecycle-${suffix}`,
        providerType: 'openai',
        apiKey: firstSecret,
        baseUrl: 'https://api.example.com/v1',
      }
    );
    credentialIds.push(credential.id);
    expect(credential.api_key_encrypted).toBeUndefined();
    expect(JSON.stringify(credential)).not.toContain(firstSecret);

    await ProviderRegistryService.addModel(
      { userId: owner.id, role: owner.role },
      credential.id,
      { model: 'gpt-4o', displayName: 'GPT-4o', roles: ['worker'] }
    );

    let versions = await ProviderRegistryService.listVersions(
      { userId: owner.id, role: owner.role }, credential.id
    );
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      version_number: 1,
      label: 'Initial version',
      is_active: true,
      api_key_masked: maskToken(firstSecret),
      model_info: [],
    });
    expect(versions[0].api_key_encrypted).toBeUndefined();
    expect(versions[0].actor_email).toBe(owner.email);

    const storedV1 = await pool.query(
      `SELECT api_key_encrypted FROM provider_credential_versions
        WHERE credential_id = $1 AND version_number = 1`,
      [credential.id]
    );
    expect(storedV1.rows[0].api_key_encrypted).not.toBe(firstSecret);
    expect(storedV1.rows[0].api_key_encrypted).not.toContain(firstSecret);
    expect(decrypt(storedV1.rows[0].api_key_encrypted)).toBe(firstSecret);

    const rotated = await ProviderRegistryService.update(
      { userId: owner.id, role: owner.role },
      credential.id,
      { apiKey: secondSecret, label: 'Q4 rotation' }
    );
    expect(rotated.version).toBe(2);
    expect(rotated.api_key_encrypted).toBeUndefined();

    versions = await ProviderRegistryService.listVersions(
      { userId: owner.id, role: owner.role }, credential.id
    );
    expect(versions.map((row) => row.version_number)).toEqual([2, 1]);
    expect(versions[0]).toMatchObject({
      label: 'Q4 rotation',
      is_active: true,
      metadata: expect.objectContaining({ action: 'rotated', previous_version: 1 }),
    });
    expect(versions[0].model_info).toEqual([{ model: 'gpt-4o', display_name: 'GPT-4o' }]);
    expect(versions[1].is_active).toBe(false);
    expect(JSON.stringify(versions)).not.toContain(firstSecret);
    expect(JSON.stringify(versions)).not.toContain(secondSecret);
    expect(JSON.stringify(versions)).not.toContain('api_key_encrypted');

    const ciphertexts = await pool.query(
      `SELECT version_number, api_key_encrypted FROM provider_credential_versions
        WHERE credential_id = $1 ORDER BY version_number`,
      [credential.id]
    );
    expect(ciphertexts.rows).toHaveLength(2);
    expect(decrypt(ciphertexts.rows[0].api_key_encrypted)).toBe(firstSecret);
    expect(decrypt(ciphertexts.rows[1].api_key_encrypted)).toBe(secondSecret);
    expect(ciphertexts.rows[0].api_key_encrypted).not.toBe(ciphertexts.rows[1].api_key_encrypted);

    const auditAfterRotate = await pool.query(
      `SELECT event_type, metadata FROM provider_registry_events
        WHERE credential_id = $1 ORDER BY id`,
      [credential.id]
    );
    const eventTypes = auditAfterRotate.rows.map((row) => row.event_type);
    expect(eventTypes).toEqual(expect.arrayContaining([
      'provider.credential_created',
      'provider.credential_rotated',
      'provider.credential_version_created',
    ]));
    const auditText = JSON.stringify(auditAfterRotate.rows);
    expect(auditText).not.toContain(firstSecret);
    expect(auditText).not.toContain(secondSecret);
    expect(auditText).not.toContain('api_key_encrypted');
    expect(auditText).not.toContain('ciphertext');

    // Owner/project isolation: a foreign user gets 404 for list and rollback.
    await expect(
      ProviderRegistryService.listVersions(
        { userId: foreignUser.id, role: foreignUser.role }, credential.id
      )
    ).rejects.toMatchObject({ status: 404, code: 'CREDENTIAL_NOT_FOUND' });
    await expect(
      ProviderRegistryService.rollbackVersion(
        { userId: foreignUser.id, role: foreignUser.role }, credential.id, versions[1].id
      )
    ).rejects.toMatchObject({ status: 404, code: 'CREDENTIAL_NOT_FOUND' });

    // A version from another credential can never be rolled back into this one.
    const foreignCredential = await ProviderRegistryService.create(
      { userId: owner.id, role: owner.role },
      {
        projectId: project.id,
        name: `fg183-other-${suffix}`,
        providerType: 'openai',
        apiKey: 'sk-other-secret',
      }
    );
    credentialIds.push(foreignCredential.id);
    const foreignVersions = await ProviderRegistryService.listVersions(
      { userId: owner.id, role: owner.role }, foreignCredential.id
    );
    await expect(
      ProviderRegistryService.rollbackVersion(
        { userId: owner.id, role: owner.role }, credential.id, foreignVersions[0].id
      )
    ).rejects.toMatchObject({ status: 404, code: 'VERSION_NOT_FOUND' });
    const unchanged = await pool.query(
      'SELECT version FROM provider_credentials WHERE id = $1', [credential.id]
    );
    expect(unchanged.rows[0].version).toBe(2);

    // Rollback activates v1, restores the old ciphertext and preserves both rows.
    const rolledBack = await ProviderRegistryService.rollbackVersion(
      { userId: owner.id, role: owner.role }, credential.id, versions[1].id
    );
    expect(rolledBack.changed).toBe(true);
    expect(rolledBack.credential.api_key_encrypted).toBeUndefined();
    expect(rolledBack.version.api_key_encrypted).toBeUndefined();
    expect(rolledBack.credential.version).toBe(1);
    expect(rolledBack.version).toMatchObject({ version_number: 1, is_active: true });

    const current = await pool.query(
      'SELECT api_key_encrypted, version FROM provider_credentials WHERE id = $1',
      [credential.id]
    );
    expect(current.rows[0].version).toBe(1);
    expect(decrypt(current.rows[0].api_key_encrypted)).toBe(firstSecret);

    const afterRollback = await ProviderRegistryService.listVersions(
      { userId: owner.id, role: owner.role }, credential.id
    );
    expect(afterRollback).toHaveLength(2);
    expect(afterRollback.find((row) => row.version_number === 1).is_active).toBe(true);
    expect(afterRollback.find((row) => row.version_number === 2).is_active).toBe(false);

    const rollbackAudit = await pool.query(
      `SELECT metadata FROM provider_registry_events
        WHERE credential_id = $1 AND event_type = 'provider.credential_rolled_back'
        ORDER BY id`,
      [credential.id]
    );
    expect(rollbackAudit.rows).toHaveLength(1);
    expect(rollbackAudit.rows[0].metadata).toMatchObject({
      version_id: String(versions[1].id),
      from_version: 2,
      to_version: 1,
    });
    expect(JSON.stringify(rollbackAudit.rows[0].metadata)).not.toContain(firstSecret);
    expect(JSON.stringify(rollbackAudit.rows[0].metadata)).not.toContain('ciphertext');

    // Repeating the same rollback is idempotent: no new event or version.
    const idempotent = await ProviderRegistryService.rollbackVersion(
      { userId: owner.id, role: owner.role }, credential.id, versions[1].id
    );
    expect(idempotent.changed).toBe(false);
    const rollbackAuditAgain = await pool.query(
      `SELECT COUNT(*)::int AS count FROM provider_registry_events
        WHERE credential_id = $1 AND event_type = 'provider.credential_rolled_back'`,
      [credential.id]
    );
    expect(rollbackAuditAgain.rows[0].count).toBe(1);

    // Next rotation is monotonic (v3), so rollback never causes a unique collision.
    const nextRotation = await ProviderRegistryService.update(
      { userId: owner.id, role: owner.role },
      credential.id,
      { apiKey: 'sk-third-secret' }
    );
    expect(nextRotation.version).toBe(3);

    // Concurrent rotations serialize and leave exactly one active version matching the key.
    const [rotationA, rotationB] = await Promise.all([
      ProviderRegistryService.update(
        { userId: owner.id, role: owner.role },
        credential.id,
        { apiKey: 'sk-concurrent-a', label: 'concurrent-a' }
      ),
      ProviderRegistryService.update(
        { userId: owner.id, role: owner.role },
        credential.id,
        { apiKey: 'sk-concurrent-b', label: 'concurrent-b' }
      ),
    ]);
    expect([rotationA.version, rotationB.version].sort()).toEqual([4, 5]);
    const concurrentRows = await pool.query(
      `SELECT version_number, api_key_encrypted, is_active
         FROM provider_credential_versions
        WHERE credential_id = $1 ORDER BY version_number`,
      [credential.id]
    );
    const activeRows = concurrentRows.rows.filter((row) => row.is_active);
    expect(activeRows).toHaveLength(1);
    expect(activeRows[0].version_number).toBe(5);
    const credentialAfterConcurrent = await pool.query(
      'SELECT api_key_encrypted, version FROM provider_credentials WHERE id = $1',
      [credential.id]
    );
    expect(credentialAfterConcurrent.rows[0].version).toBe(5);
    expect(credentialAfterConcurrent.rows[0].api_key_encrypted)
      .toBe(activeRows[0].api_key_encrypted);
    const decryptedActive = decrypt(activeRows[0].api_key_encrypted);
    expect(['sk-concurrent-a', 'sk-concurrent-b']).toContain(decryptedActive);

    // Metadata-only update does not create a version.
    await ProviderRegistryService.update(
      { userId: owner.id, role: owner.role },
      credential.id,
      { status: 'disabled' }
    );
    const afterMetadataUpdate = await ProviderRegistryService.listVersions(
      { userId: owner.id, role: owner.role }, credential.id
    );
    expect(afterMetadataUpdate).toHaveLength(5);

    // Bounded retention keeps the newest configured versions and prunes old ones.
    process.env.PROVIDER_CREDENTIAL_VERSION_RETENTION = '3';
    try {
      await ProviderRegistryService.update(
        { userId: owner.id, role: owner.role },
        credential.id,
        { apiKey: 'sk-after-retention', label: 'retention-6' }
      );
      const retained = await ProviderRegistryService.listVersions(
        { userId: owner.id, role: owner.role }, credential.id
      );
      expect(retained.map((row) => row.version_number)).toEqual([6, 5, 4]);
      await expect(
        ProviderRegistryService.rollbackVersion(
          { userId: owner.id, role: owner.role }, credential.id, versions[1].id
        )
      ).rejects.toMatchObject({ status: 404, code: 'VERSION_NOT_FOUND' });
    } finally {
      delete process.env.PROVIDER_CREDENTIAL_VERSION_RETENTION;
    }

    // Deleting the credential cascades its history.
    await pool.query('DELETE FROM provider_models WHERE credential_id = $1', [credential.id]);
    await ProviderRegistryService.remove(
      { userId: owner.id, role: owner.role }, credential.id
    );
    const remaining = await pool.query(
      'SELECT COUNT(*)::int AS count FROM provider_credential_versions WHERE credential_id = $1',
      [credential.id]
    );
    expect(remaining.rows[0].count).toBe(0);
    credentialIds.splice(credentialIds.indexOf(credential.id), 1);
  });
});
