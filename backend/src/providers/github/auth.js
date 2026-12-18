const { GitHubAPI } = require('./api');

async function validatePAT(token) {
  const api = new GitHubAPI(token);

  try {
    const { data } = await api.octokit.users.getAuthenticated();
    return {
      valid: true,
      username: data.login,
      name: data.name,
    };
  } catch (error) {
    return {
      valid: false,
      error: error.message || 'Invalid token',
    };
  }
}

async function validateRepoAccess(token, owner, repo) {
  const api = new GitHubAPI(token);

  try {
    const result = await api.validateToken(owner, repo);
    return {
      accessible: result.accessible,
      defaultBranch: result.defaultBranch,
      private: result.private,
      error: null,
    };
  } catch (error) {
    return {
      accessible: false,
      defaultBranch: null,
      private: null,
      error: error.message,
    };
  }
}

function parseRepoUrl(repoUrl) {
  const urlPatterns = [
    /^https:\/\/github\.com\/([^/]+)\/([^/.]+)(?:\.git)?$/,
    /^([^/]+)\/([^/]+)$/,
  ];

  for (const pattern of urlPatterns) {
    const match = repoUrl.match(pattern);
    if (match) {
      return { owner: match[1], repo: match[2] };
    }
  }

  throw new Error(`Invalid GitHub repository URL: ${repoUrl}`);
}

/**
 * Resolve GitHub coordinates from a provider repository object.
 *
 * `GitProjectService.getRepo` returns `repoUrl` (not pre-split owner/repo),
 * while some callers/tests pass explicit `owner`/`repo`. Accept both so branch
 * and pull-request operations work for both shapes instead of sending
 * `undefined` owner/repo to the GitHub API.
 */
function repoCoordinates(projectRepo) {
  if (!projectRepo || typeof projectRepo !== 'object') {
    throw new Error('Invalid GitHub repository URL: undefined');
  }
  const owner = typeof projectRepo.owner === 'string' ? projectRepo.owner.trim() : '';
  const repo = typeof projectRepo.repo === 'string' ? projectRepo.repo.trim() : '';
  if (owner && repo) return { owner, repo };
  const repoUrl = projectRepo.repoUrl ?? projectRepo.repo_url;
  if (typeof repoUrl !== 'string' || !repoUrl.trim()) {
    throw new Error(`Invalid GitHub repository URL: ${repoUrl}`);
  }
  return parseRepoUrl(repoUrl.trim());
}

module.exports = {
  validatePAT,
  validateRepoAccess,
  parseRepoUrl,
  repoCoordinates,
};
