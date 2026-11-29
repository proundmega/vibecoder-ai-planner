jest.mock('../utils/logger', () => ({ warn: jest.fn() }));

const logger = require('../utils/logger');
const {
  BaseBranchResolver,
  FALLBACK_BRANCH,
} = require('../services/BaseBranchResolver');

const PROJECT_ID = 7;

function fakeDb({ profile = null, project = null, repoRow = null } = {}) {
  return {
    query: jest.fn(async (sql) => {
      if (sql.includes('FROM repo_profiles')) {
        return { rows: profile ? [{ profile }] : [] };
      }
      if (sql.includes('FROM projects')) {
        return { rows: project ? [project] : [] };
      }
      if (sql.includes('FROM project_repos')) {
        return { rows: repoRow ? [repoRow] : [] };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }),
  };
}

describe('BaseBranchResolver (fg-36a)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('prefers the active repo profile', async () => {
    const db = fakeDb({
      profile: { base_branch: 'develop' },
      project: { base_branch: 'release' },
      repoRow: { default_branch: 'main' },
    });

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, { db }))
      .resolves.toEqual({ branch: 'develop', source: 'repo_profile' });
  });

  it('falls back to the project override', async () => {
    const db = fakeDb({
      project: { base_branch: 'release' },
      repoRow: { default_branch: 'main' },
    });

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, { db }))
      .resolves.toEqual({ branch: 'release', source: 'project' });
  });

  it('falls back to the connected repository default', async () => {
    const db = fakeDb({ repoRow: { default_branch: 'trunk' } });

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, { db }))
      .resolves.toEqual({ branch: 'trunk', source: 'repository' });
  });

  it('uses the main fallback when nothing is configured', async () => {
    const db = fakeDb();

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, { db }))
      .resolves.toEqual({ branch: FALLBACK_BRANCH, source: 'fallback' });
  });

  it('uses an explicitly supplied repo without a repository query', async () => {
    const db = fakeDb();

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, {
      db,
      repo: { defaultBranch: 'release' },
    })).resolves.toEqual({ branch: 'release', source: 'repository' });
    expect(db.query.mock.calls.some(([sql]) =>
      sql.includes('FROM project_repos'))).toBe(false);
  });

  it('accepts the snake_case default branch from a repo row', async () => {
    const db = fakeDb();

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, {
      db,
      repo: { default_branch: 'stable' },
    })).resolves.toEqual({ branch: 'stable', source: 'repository' });
  });

  it('inherits the project when the profile base is blank', async () => {
    const db = fakeDb({
      profile: { base_branch: '' },
      project: { base_branch: 'develop' },
      repoRow: { default_branch: 'main' },
    });

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, { db }))
      .resolves.toEqual({ branch: 'develop', source: 'project' });
  });

  it('falls back to main for an explicit repo without a default', async () => {
    const db = fakeDb();

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, {
      db,
      repo: { repoUrl: 'https://github.com/o/r' },
    })).resolves.toEqual({ branch: FALLBACK_BRANCH, source: 'fallback' });
    expect(db.query.mock.calls.some(([sql]) =>
      sql.includes('FROM project_repos'))).toBe(false);
  });

  it('skips invalid or empty values', async () => {
    const db = fakeDb({
      profile: { base_branch: 'bad branch' },
      project: { base_branch: ' release ' },
      repoRow: { default_branch: '' },
    });

    await expect(new BaseBranchResolver().resolve(PROJECT_ID, { db }))
      .resolves.toEqual({ branch: 'release', source: 'project' });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('repo_profile base branch is not a valid git ref'));
  });

  it('rejects a non-positive project id', async () => {
    await expect(new BaseBranchResolver().resolve(0, { db: fakeDb() }))
      .rejects.toThrow('projectId must be a positive integer');
  });
});
