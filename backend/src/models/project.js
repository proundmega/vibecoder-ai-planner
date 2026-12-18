const { pool, transaction } = require('../db');

function normalizeChecksRequired(value) {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

class Project {
  constructor(data) {
    this.id = data.id;
    this.name = data.name;
    this.description = data.description;
    this.ownerId = data.ownerId;
    this.ownerName = data.ownerName ?? null;
    this.baseBranch = data.baseBranch ?? null;
    this.mergeMethod = data.mergeMethod ?? 'squash';
    this.mergeRequireChecks = data.mergeRequireChecks ?? true;
    this.mergeChecksRequired = normalizeChecksRequired(data.mergeChecksRequired);
    this.postMergeVerify = data.postMergeVerify ?? false;
    this.postMergeVerifyTimeoutSeconds = data.postMergeVerifyTimeoutSeconds ?? 900;
    this.postMergeVerifyRequiredChecks = normalizeChecksRequired(
      data.postMergeVerifyRequiredChecks);
    this.postMergeDeployEnvironment = data.postMergeDeployEnvironment ?? null;
    this.postMergeSmokeCommand = data.postMergeSmokeCommand ?? null;
    this.postMergeSmokeTimeoutSeconds = data.postMergeSmokeTimeoutSeconds ?? 600;
    this.reviewGateMode = data.reviewGateMode ?? 'enforce';
    this.reviewRequireDistinctSession = data.reviewRequireDistinctSession ?? true;
    this.reviewRequireDistinctModel = data.reviewRequireDistinctModel ?? false;
    this.reviewRequireAgentReviewer = data.reviewRequireAgentReviewer ?? true;
    this.createdAt = data.createdAt;
  }

  static async create(name, description, ownerId) {
    const result = await pool.query(
      `INSERT INTO projects (name, description, owner_id) VALUES ($1, $2, $3)
       RETURNING *`,
      [name, description, ownerId]
    );
    return new Project(result.rows[0]);
  }

  static async findAll(uid) {
    const result = await pool.query(
      'SELECT p.*, u.name as owner_name FROM projects p ' +
      'LEFT JOIN users u ON p.owner_id = u.id WHERE p.owner_id = $1 AND p.deleted_at IS NULL ORDER BY p.created_at DESC',
      [uid]
    );
    return result.rows.map(r => this.fromRow(r));
  }

  static async findById(id, db = pool) {
    const result = await db.query(
      'SELECT p.*, u.name as owner_name FROM projects p ' +
      'LEFT JOIN users u ON p.owner_id = u.id WHERE p.id = $1 AND p.deleted_at IS NULL',
      [id]
    );
    return result.rows.length > 0 ? this.fromRow(result.rows[0]) : null;
  }

  static fromRow(row) {
    return new Project({
      id: row.id,
      name: row.name,
      description: row.description,
      ownerId: row.owner_id,
      ownerName: row.owner_name,
      baseBranch: row.base_branch,
      mergeMethod: row.merge_method ?? 'squash',
      mergeRequireChecks: row.merge_require_checks !== false,
      mergeChecksRequired: normalizeChecksRequired(row.merge_checks_required),
      postMergeVerify: row.post_merge_verify === true,
      postMergeVerifyTimeoutSeconds: row.post_merge_verify_timeout_seconds ?? 900,
      postMergeVerifyRequiredChecks: normalizeChecksRequired(
        row.post_merge_verify_required_checks),
      postMergeDeployEnvironment: row.post_merge_deploy_environment ?? null,
      postMergeSmokeCommand: row.post_merge_smoke_command ?? null,
      postMergeSmokeTimeoutSeconds: row.post_merge_smoke_timeout_seconds ?? 600,
      reviewGateMode: row.review_gate_mode ?? 'enforce',
      reviewRequireDistinctSession: row.review_require_distinct_session !== false,
      reviewRequireDistinctModel: row.review_require_distinct_model === true,
      reviewRequireAgentReviewer: row.review_require_agent_reviewer !== false,
      createdAt: row.created_at,
    });
  }

  /**
   * fg-36c: `mergeSettings` is optional so existing callers keep the exact
   * four-argument update. The service always supplies a complete settings
   * object (current values merged with the request) when one field changes.
   */
  static async update(id, name, description, baseBranch = null, mergeSettings = null) {
    if (!mergeSettings) {
      const result = await pool.query(
        'UPDATE projects SET name = $1, description = $2, base_branch = $3, updated_at = NOW() WHERE id = $4 RETURNING *',
        [name, description, baseBranch, id]
      );
      return this.fromRow(result.rows[0]);
    }
    const result = await pool.query(
      `UPDATE projects
          SET name = $1, description = $2, base_branch = $3,
              merge_method = $4, merge_require_checks = $5,
              merge_checks_required = $6::jsonb, updated_at = NOW(),
              post_merge_verify = $7,
              post_merge_verify_timeout_seconds = $8,
              post_merge_verify_required_checks = $9::jsonb,
              post_merge_deploy_environment = $10,
              post_merge_smoke_command = $11,
              post_merge_smoke_timeout_seconds = $12,
              review_gate_mode = $13,
              review_require_distinct_session = $14,
              review_require_distinct_model = $15,
              review_require_agent_reviewer = $16
        WHERE id = $17 RETURNING *`,
      [
        name,
        description,
        baseBranch,
        mergeSettings.mergeMethod,
        mergeSettings.mergeRequireChecks,
        JSON.stringify(mergeSettings.mergeChecksRequired),
        mergeSettings.postMergeVerify === true,
        mergeSettings.postMergeVerifyTimeoutSeconds ?? 900,
        JSON.stringify(mergeSettings.postMergeVerifyRequiredChecks || []),
        mergeSettings.postMergeDeployEnvironment ?? null,
        mergeSettings.postMergeSmokeCommand ?? null,
        mergeSettings.postMergeSmokeTimeoutSeconds ?? 600,
        mergeSettings.reviewGateMode ?? 'enforce',
        mergeSettings.reviewRequireDistinctSession !== false,
        mergeSettings.reviewRequireDistinctModel === true,
        mergeSettings.reviewRequireAgentReviewer !== false,
        id,
      ]
    );
    return this.fromRow(result.rows[0]);
  }

  static async delete(id) {
    await pool.query(
      'UPDATE projects SET deleted_at = NOW() WHERE id = $1',
      [id]
    );
  }

  static async share(id, userId) {
    return transaction(async (client) => {
      const existing = await client.query(
        'SELECT 1 FROM project_memberships WHERE project_id = $1 AND user_id = $2',
        [id, userId]
      );

      if (existing.rows.length === 0) {
        await client.query(
          'INSERT INTO project_memberships (project_id, user_id, role) VALUES ($1, $2, \'member\')',
          [id, userId]
        );
      }
    });
  }
}

module.exports = Project;
