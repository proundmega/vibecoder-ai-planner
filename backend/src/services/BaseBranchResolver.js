const { pool } = require('../db');
const { isValidGitRef } = require('../validators/git');
const { ValidationError } = require('../errors/HttpError');
const logger = require('../utils/logger');

/**
 * fg-36a (FR1): one base-branch resolver for PR creation, branch updates and
 * post-merge checks.
 *
 * Order:
 *   1. active repo profile `base_branch` (fg-39);
 *   2. `projects.base_branch` override;
 *   3. connected repository default branch;
 *   4. `main`.
 *
 * Empty or invalid candidates are skipped (legacy rows may predate the
 * validators) so a bad value cannot make every PR target a non-existent
 * branch; the resolver reports which source won.
 */

const FALLBACK_BRANCH = 'main';

function positiveId(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError('projectId must be a positive integer');
  }
  return parsed;
}

function candidate(value, source, warnings) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const branch = value.trim();
  if (!isValidGitRef(branch)) {
    warnings.push(`${source} base branch is not a valid git ref: ${branch}`);
    return null;
  }
  return { branch, source };
}

class BaseBranchResolver {
  async resolve(projectId, { repo = null, db = pool } = {}) {
    const id = positiveId(projectId);
    const warnings = [];

    const [profileResult, projectResult] = await Promise.all([
      db.query(
        `SELECT profile
           FROM repo_profiles
          WHERE project_id = $1 AND status = 'active'
          LIMIT 1`,
        [id]
      ),
      db.query(
        `SELECT base_branch
           FROM projects
          WHERE id = $1 AND deleted_at IS NULL`,
        [id]
      ),
    ]);

    const profileBranch = profileResult.rows[0]?.profile?.base_branch;
    const projectBranch = projectResult.rows[0]?.base_branch;
    let repoBranch = repo?.defaultBranch ?? repo?.default_branch ?? null;
    if (repoBranch == null && !repo) {
      const repoResult = await db.query(
        `SELECT default_branch
           FROM project_repos
          WHERE project_id = $1 AND is_active = TRUE
          ORDER BY created_at DESC
          LIMIT 1`,
        [id]
      );
      repoBranch = repoResult.rows[0]?.default_branch ?? null;
    }

    const chosen = candidate(profileBranch, 'repo_profile', warnings)
      || candidate(projectBranch, 'project', warnings)
      || candidate(repoBranch, 'repository', warnings)
      || { branch: FALLBACK_BRANCH, source: 'fallback' };

    for (const warning of warnings) logger.warn(warning);
    return chosen;
  }
}

const service = new BaseBranchResolver();
module.exports = service;
module.exports.BaseBranchResolver = BaseBranchResolver;
module.exports.FALLBACK_BRANCH = FALLBACK_BRANCH;
