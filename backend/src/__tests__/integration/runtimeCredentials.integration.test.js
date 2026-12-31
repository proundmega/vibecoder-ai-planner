'use strict';

const path = require('path');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../../index');
const AgentNodeService = require('../../services/AgentNodeService');
const AgentTokenService = require('../../services/AgentTokenService');
const { encrypt } = require('../../utils/crypto');
const { getSecret } = require('../../utils/jwt');
const { runMigrationFile } = require('./migrationSupport');

const pool = global.db;
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

let userId;
let projectId;
let otherProjectId;
let nodeId;
let runtimeId;
let otherRuntimeId;
let nodeToken;

async function issueViaHttp(runtime = runtimeId) {
  return request(app)
    .post(`/api/v1/agent-nodes/${nodeId}/runtimes/${runtime}/credential`)
    .set('X-API-Key', nodeToken)
    .send({});
}

async function heartbeat(token, runtime = runtimeId, extra = {}) {
  const req = request(app)
    .post(`/api/v1/agent-runtimes/${runtime}/heartbeat`)
    .set('X-API-Key', token);
  if (extra.header) req.set('X-Agent-Runtime', String(extra.header));
  return req.send({ status: 'running', currentProjectId: projectId });
}

beforeAll(async () => {
  const user = await pool.query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, 'Runtime Credential Owner', 'x', 'project_admin') RETURNING id`,
    [`runtime_cred_${suffix}@test.local`]
  );
  userId = user.rows[0].id;
  const project = await pool.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Runtime Cred Project ${suffix}`, userId]
  );
  projectId = project.rows[0].id;
  const otherProject = await pool.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Runtime Cred Other ${suffix}`, userId]
  );
  otherProjectId = otherProject.rows[0].id;
  const ticket = await pool.query(
    `INSERT INTO tickets (project_id, title, owner_id, status, phase)
     VALUES ($1, 'Runtime credential ticket', $2, 'backlog', 'draft') RETURNING id`,
    [projectId, userId]
  );
  const otherTicket = await pool.query(
    `INSERT INTO tickets (project_id, title, owner_id, status, phase)
     VALUES ($1, 'Other project ticket', $2, 'backlog', 'draft') RETURNING id`,
    [otherProjectId, userId]
  );
  const credential = await pool.query(
    `INSERT INTO provider_credentials
       (owner_id, name, provider_type, api_key_encrypted)
     VALUES ($1, $2, 'claude', $3) RETURNING id`,
    [userId, `runtime-cred-${suffix}`, encrypt('sk-runtime-integration')]
  );
  const model = await pool.query(
    `INSERT INTO provider_models (credential_id, model, source, roles, status)
     VALUES ($1, 'claude-runtime-test', 'manual', ARRAY['worker'], 'verified') RETURNING id`,
    [credential.rows[0].id]
  );
  const node = await pool.query(
    `INSERT INTO agent_nodes (owner_id, name, status)
     VALUES ($1, $2, 'active') RETURNING id`,
    [userId, `runtime-cred-node-${suffix}`]
  );
  nodeId = node.rows[0].id;
  const runtime = await pool.query(
    `INSERT INTO agent_runtimes
       (node_id, name, role, model_id, status, current_project_id)
     VALUES ($1, 'workers-1', 'worker', $2, 'running', $3) RETURNING id`,
    [nodeId, model.rows[0].id, projectId]
  );
  runtimeId = runtime.rows[0].id;
  const otherRuntime = await pool.query(
    `INSERT INTO agent_runtimes
       (node_id, name, role, model_id, status, current_project_id)
     VALUES ($1, 'workers-2', 'worker', $2, 'running', $3) RETURNING id`,
    [nodeId, model.rows[0].id, projectId]
  );
  otherRuntimeId = otherRuntime.rows[0].id;
  await pool.query(
    `INSERT INTO agent_node_grants (node_id, project_id, role)
     VALUES ($1, $2, 'worker')`,
    [nodeId, projectId]
  );

  nodeToken = AgentTokenService.generate('access');
  await pool.query(
    `INSERT INTO agent_node_access_tokens (node_id, token_prefix, token_hash, expires_at)
     VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
    [nodeId, AgentTokenService.lookupPrefix(nodeToken), AgentTokenService.hash(nodeToken)]
  );
  global.__runtimeCredTestTicket = ticket.rows[0].id;
  global.__runtimeCredOtherTicket = otherTicket.rows[0].id;
}, 60000);

afterAll(async () => {
  if (!userId) return;
  await pool.query('DELETE FROM agent_node_auth_events WHERE node_id = $1', [nodeId]).catch(() => {});
  await pool.query(
    'DELETE FROM agent_runtimes WHERE node_id = $1', [nodeId]
  ).catch(() => {});
  await pool.query('DELETE FROM agent_nodes WHERE id = $1', [nodeId]).catch(() => {});
  await pool.query(
    `DELETE FROM provider_models
      WHERE credential_id IN (SELECT id FROM provider_credentials WHERE owner_id = $1)`,
    [userId]
  ).catch(() => {});
  await pool.query('DELETE FROM provider_credentials WHERE owner_id = $1', [userId]).catch(() => {});
  await pool.query('DELETE FROM projects WHERE id IN ($1, $2)', [projectId, otherProjectId]).catch(() => {});
  await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
});

// Covers fg-177 FR1, FR2, FR3, FR4, FR5, FR6, FR7, NFR1, NFR2, NFR3, NFR4.
describe('runtime credentials — real PostgreSQL (fg-177 FR1-FR7, NFR1-NFR4)', () => {
  afterEach(() => {
    delete process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE;
    delete process.env.AGENT_RUNTIME_CREDENTIAL_TTL_SECONDS;
  });

  test('issues once, stores only a hash/prefix, authenticates and rotates', async () => {
    const issued = await issueViaHttp();
    expect(issued.statusCode).toBe(201);
    expect(issued.headers['cache-control']).toBe('no-store');
    const token = issued.body.data.token;
    expect(token).toMatch(/^rt_/);
    expect(issued.body.data.rotated).toBe(false);

    const stored = await pool.query(
      `SELECT id, token_prefix, token_hash, expires_at, revoked_at, replaced_by_id
         FROM agent_runtime_credentials WHERE id = $1`,
      [issued.body.data.id]
    );
    const row = stored.rows[0];
    expect(row.token_prefix).toBe(AgentTokenService.lookupPrefix(token));
    expect(row.token_hash).toBe(AgentTokenService.hash(token));
    expect(row.token_hash).not.toBe(token);
    const ttlMs = new Date(row.expires_at).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(20 * 60 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000 + 5000);
    expect(row.revoked_at).toBeNull();

    const beat = await heartbeat(token);
    expect(beat.statusCode).toBe(200);
    const used = await pool.query(
      'SELECT last_used_at FROM agent_runtime_credentials WHERE id = $1',
      [issued.body.data.id]
    );
    expect(used.rows[0].last_used_at).not.toBeNull();

    const rotated = await issueViaHttp();
    expect(rotated.statusCode).toBe(201);
    expect(rotated.body.data.rotated).toBe(true);
    expect(rotated.body.data.token).not.toBe(token);

    const oldCheck = await pool.query(
      `SELECT revoked_at, rotated_at, replaced_by_id
         FROM agent_runtime_credentials WHERE id = $1`,
      [issued.body.data.id]
    );
    expect(oldCheck.rows[0].revoked_at).not.toBeNull();
    expect(oldCheck.rows[0].rotated_at).not.toBeNull();
    expect(String(oldCheck.rows[0].replaced_by_id)).toBe(String(rotated.body.data.id));

    const oldDenied = await heartbeat(token);
    expect(oldDenied.statusCode).toBe(401);
    expect(oldDenied.body.error.code).toBe('RUNTIME_CREDENTIAL_REVOKED');

    const newOk = await heartbeat(rotated.body.data.token);
    expect(newOk.statusCode).toBe(200);
    global.__runtimeCredActiveToken = rotated.body.data.token;
    global.__runtimeCredActiveId = rotated.body.data.id;
  }, 60000);

  test('binds runtime, node and project scope and rejects another runtime credential', async () => {
    const token = global.__runtimeCredActiveToken;
    const ownTicket = await request(app)
      .get(`/api/v1/tickets/${global.__runtimeCredTestTicket}`)
      .set('X-API-Key', token);
    expect(ownTicket.statusCode).toBe(200);

    const crossProject = await request(app)
      .get(`/api/v1/tickets/${global.__runtimeCredOtherTicket}`)
      .set('X-API-Key', token);
    expect(crossProject.statusCode).toBe(403);

    const mismatchedHeader = await heartbeat(token, runtimeId, { header: otherRuntimeId });
    expect(mismatchedHeader.statusCode).toBe(403);
    expect(mismatchedHeader.body.error.code).toBe('RUNTIME_MISMATCH');

    const providerOk = await request(app)
      .get(`/api/v1/agent-nodes/${nodeId}/runtimes/${runtimeId}/provider-config`)
      .set('X-API-Key', token);
    expect(providerOk.statusCode).toBe(200);
    expect(providerOk.body.data.api_key).toBe('sk-runtime-integration');

    const providerOther = await request(app)
      .get(`/api/v1/agent-nodes/${nodeId}/runtimes/${otherRuntimeId}/provider-config`)
      .set('X-API-Key', token);
    expect(providerOther.statusCode).toBe(403);
    expect(providerOther.body.error.code).toBe('RUNTIME_MISMATCH');

    // A runtime credential is not a supervisor control-plane credential.
    const config = await request(app)
      .get(`/api/v1/agent-nodes/${nodeId}/config`)
      .set('X-API-Key', token);
    expect(config.statusCode).toBe(401);
  }, 60000);

  test('enforcement rejects node credentials while runtime credentials keep working', async () => {
    const token = global.__runtimeCredActiveToken;
    process.env.AGENT_RUNTIME_CREDENTIALS_ENFORCE = 'true';

    const nodeHeartbeat = await heartbeat(nodeToken, runtimeId, { header: runtimeId });
    expect(nodeHeartbeat.statusCode).toBe(403);
    expect(nodeHeartbeat.body.error.code).toBe('RUNTIME_CREDENTIAL_REQUIRED');

    const runtimeHeartbeat = await heartbeat(token);
    expect(runtimeHeartbeat.statusCode).toBe(200);

    const nodeConfig = await request(app)
      .get(`/api/v1/agent-nodes/${nodeId}/config`)
      .set('X-API-Key', nodeToken);
    expect(nodeConfig.statusCode).toBe(200);
  }, 60000);

  test('revokes on expiry, explicit revoke and node revoke; rejects every path', async () => {
    let token = global.__runtimeCredActiveToken;
    const credentialId = global.__runtimeCredActiveId;
    await pool.query(
      `UPDATE agent_runtime_credentials SET expires_at = NOW() - INTERVAL '1 second'
        WHERE id = $1`,
      [credentialId]
    );
    const expired = await heartbeat(token);
    expect(expired.statusCode).toBe(401);
    expect(expired.body.error.code).toBe('RUNTIME_CREDENTIAL_EXPIRED');

    const reissued = await issueViaHttp();
    expect(reissued.statusCode).toBe(201);
    token = reissued.body.data.token;
    expect((await heartbeat(token)).statusCode).toBe(200);

    const revoked = await request(app)
      .delete(`/api/v1/agent-nodes/${nodeId}/runtimes/${runtimeId}/credential`)
      .set('X-API-Key', nodeToken);
    expect(revoked.statusCode).toBe(200);
    expect(revoked.body.data.revoked).toBeGreaterThanOrEqual(1);
    const afterRevoke = await heartbeat(token);
    expect(afterRevoke.statusCode).toBe(401);
    expect(afterRevoke.body.error.code).toBe('RUNTIME_CREDENTIAL_REVOKED');

    const again = await issueViaHttp();
    expect(again.statusCode).toBe(201);
    token = again.body.data.token;
    expect((await heartbeat(token)).statusCode).toBe(200);
    await AgentNodeService.revoke(nodeId);
    const afterNodeRevoke = await heartbeat(token);
    expect(afterNodeRevoke.statusCode).toBe(401);
    expect(afterNodeRevoke.body.error.code).toBe('RUNTIME_CREDENTIAL_REVOKED');
  }, 60000);

  test('stops issuing for a revoked node and rejects a stopped runtime', async () => {
    const fresh = AgentTokenService.generate('access');
    await pool.query(
      `INSERT INTO agent_node_access_tokens (node_id, token_prefix, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [nodeId, AgentTokenService.lookupPrefix(fresh), AgentTokenService.hash(fresh)]
    );
    nodeToken = fresh;
    const denied = await issueViaHttp(otherRuntimeId);
    expect(denied.statusCode).toBe(409);
    expect(denied.body.error.code).toBe('NODE_REVOKED');

    await pool.query(`UPDATE agent_nodes SET status = 'active' WHERE id = $1`, [nodeId]);
    await pool.query(`UPDATE agent_runtimes SET status = 'stopped' WHERE id = $1`, [otherRuntimeId]);
    const stopped = await issueViaHttp(otherRuntimeId);
    expect(stopped.statusCode).toBe(409);
    expect(stopped.body.error.code).toBe('RUNTIME_STOPPED');
  }, 60000);

  test('admin stop revokes the runtime credential and resume issues a fresh one', async () => {
    await pool.query(
      `UPDATE agent_runtimes SET status = 'running' WHERE id = $1`,
      [runtimeId]
    );
    const adminToken = jwt.sign(
      { userId, email: `runtime_cred_${suffix}@test.local`, role: 'project_admin' },
      getSecret(),
      { expiresIn: '15m' }
    );
    const issued = await issueViaHttp(runtimeId);
    expect(issued.statusCode).toBe(201);

    const stopped = await request(app)
      .patch(`/api/v1/agent-runtimes/${runtimeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'stopped' });
    expect(stopped.statusCode).toBe(200);

    const afterStop = await heartbeat(issued.body.data.token, runtimeId);
    expect(afterStop.statusCode).toBe(401);
    expect(afterStop.body.error.code).toBe('RUNTIME_CREDENTIAL_REVOKED');

    const issueWhileStopped = await issueViaHttp(runtimeId);
    expect(issueWhileStopped.statusCode).toBe(409);
    expect(issueWhileStopped.body.error.code).toBe('RUNTIME_STOPPED');

    const resumed = await request(app)
      .patch(`/api/v1/agent-runtimes/${runtimeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'pending' });
    expect(resumed.statusCode).toBe(200);

    const fresh = await issueViaHttp(runtimeId);
    expect(fresh.statusCode).toBe(201);
    expect(fresh.body.data.token).not.toBe(issued.body.data.token);
    expect((await heartbeat(fresh.body.data.token, runtimeId)).statusCode).toBe(200);
  }, 60000);

  test('migration 104 apply/rollback is reversible on a real schema', async () => {
    const migration = path.join(__dirname, '../../migrations/104_runtime_credentials.sql');
    const rollback = path.join(__dirname, '../../migrations/104_runtime_credentials_rollback.sql');
    await global.withTransaction(async (client) => {
      await runMigrationFile(rollback, client);
      const gone = await client.query(
        `SELECT to_regclass('public.agent_runtime_credentials') AS name`
      );
      expect(gone.rows[0].name).toBeNull();
      await runMigrationFile(migration, client);
      const restored = await client.query(
        `SELECT to_regclass('public.agent_runtime_credentials') AS name`
      );
      expect(restored.rows[0].name).toBe('agent_runtime_credentials');
      const index = await client.query(
        `SELECT indexname FROM pg_indexes
          WHERE tablename = 'agent_runtime_credentials'
            AND indexname = 'uq_agent_runtime_credentials_active'`
      );
      expect(index.rows).toHaveLength(1);
    });
  }, 60000);
});
