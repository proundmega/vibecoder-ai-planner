process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY
  || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { encrypt } = require('../../utils/crypto');
const SecondReviewProviderService = require('../../services/SecondReviewProviderService');

const SECRET = 'second-provider-live-secret';

async function createTicketFixture() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Second Provider Test', 'project_admin') RETURNING id`,
    [`second-provider-${stamp}@example.test`]
  );
  const project = await global.db.query(
    'INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`Second Provider ${stamp}`, user.rows[0].id]
  );
  const ticket = await global.db.query(
    `INSERT INTO tickets (project_id, title, description, status, phase, owner_id)
     VALUES ($1, 'Second provider', 'review it', 'review', 'review', $2)
     RETURNING id`,
    [project.rows[0].id, user.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
    ticketId: ticket.rows[0].id,
  };
}

async function cleanup(fixture, credentialId = null) {
  if (credentialId != null) {
    await global.db.query(
      'DELETE FROM provider_registry_events WHERE credential_id = $1',
      [credentialId]
    );
    await global.db.query('DELETE FROM provider_models WHERE credential_id = $1', [credentialId]);
    await global.db.query('DELETE FROM provider_credentials WHERE id = $1', [credentialId]);
  }
  await global.db.query('DELETE FROM tickets WHERE id = $1', [fixture.ticketId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [fixture.projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [fixture.userId]);
}

describe('fg-162 FR1 second-pass provider resolution (real DB)', () => {
  test('resolves and decrypts a verified reviewer credential scoped to the ticket project', async () => {
    const fixture = await createTicketFixture();
    const other = await createTicketFixture();
    let credentialId = null;
    try {
      const credential = await global.db.query(
        `INSERT INTO provider_credentials
           (owner_id, project_id, name, provider_type, api_key_encrypted, base_url, created_by)
         VALUES ($1, $2, $3, 'openai', $4, 'https://api.openai.com', $1)
         RETURNING id`,
        [
          fixture.userId,
          fixture.projectId,
          `second-${Date.now()}`,
          encrypt(SECRET),
        ]
      );
      credentialId = credential.rows[0].id;
      await global.db.query(
        `INSERT INTO provider_models
           (credential_id, model, source, status, roles, effort, max_tokens)
         VALUES ($1, 'gpt-second', 'manual', 'verified', ARRAY['reviewer'], 'high', 8192)`,
        [credentialId]
      );

      const metadata = await SecondReviewProviderService.resolve(fixture.ticketId, {
        provider: 'openai',
        model: 'gpt-second',
      });
      expect(metadata).toMatchObject({
        provider: 'openai',
        model: 'gpt-second',
        maxTokens: 8192,
        effort: 'high',
      });

      const config = await SecondReviewProviderService.decryptConfig(fixture.ticketId, {
        provider: 'openai',
        model: 'gpt-second',
      });
      expect(config.apiKey).toBe(SECRET);

      // The credential is project-scoped: another project's ticket cannot use it.
      await expect(SecondReviewProviderService.resolve(other.ticketId, {
        provider: 'openai',
        model: 'gpt-second',
      })).resolves.toBeNull();

      await SecondReviewProviderService.auditRead({
        ticketId: fixture.ticketId,
        attemptId: null,
        runtimeId: 3,
        config: { ...config, credentialId, modelId: metadata.modelId },
      });
      const audit = await global.db.query(
        `SELECT event_type, metadata::text AS metadata
           FROM provider_registry_events
          WHERE credential_id = $1
          ORDER BY id DESC LIMIT 1`,
        [credentialId]
      );
      expect(audit.rows[0].event_type).toBe('provider.second_review_config_read');
      expect(audit.rows[0].metadata).not.toContain(SECRET);
    } finally {
      await cleanup(fixture, credentialId);
      await cleanup(other);
    }
  });
});
