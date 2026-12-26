jest.mock('../db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../services/BaseBranchResolver', () => ({
  resolve: jest.fn().mockResolvedValue({ branch: 'main', source: 'fallback' }),
}));
jest.mock('../models/project');
jest.mock('../models/ticket');
jest.mock('../models/user');
jest.mock('../services/PermissionService', () => ({ hasPermission: jest.fn() }));
jest.mock('../services/GitHubAppAuthService', () => ({
  getAuthMode: jest.fn(),
  isPatAllowed: jest.fn(),
  assertProjectEnabled: jest.fn(),
  mintToken: jest.fn(),
  clearCacheForProject: jest.fn(),
}));
jest.mock('../utils/crypto', () => ({ encrypt: jest.fn(), decrypt: jest.fn() }));
jest.mock('../utils/logger', () => ({ warn: jest.fn(), error: jest.fn() }));

const GitProjectService = require('../services/GitProjectService');
const { pool } = require('../db');
const Project = require('../models/project');
const Ticket = require('../models/ticket');
const User = require('../models/user');
const PermissionService = require('../services/PermissionService');
const GitHubAppAuthService = require('../services/GitHubAppAuthService');
const BaseBranchResolver = require('../services/BaseBranchResolver');
const { encrypt, decrypt } = require('../utils/crypto');
const gitProviders = require('../providers/git');
const { GitHubProvider } = require('../providers/github');
const { GitHubGitProvider } = require('../providers/git/github');
const {
  ConflictError,
  ReviewConflictError,
  ReviewUpdateError,
} = require('../errors/HttpError');

function fakeProvider(overrides = {}) {
  return {
    parseRepoUrl: jest.fn().mockReturnValue({ owner: 'group', repo: 'repo' }),
    validateRepoAccess: jest.fn().mockResolvedValue({
      accessible: true,
      defaultBranch: 'main',
    }),
    ...overrides,
  };
}

describe('GitHubProvider review head', () => {
  it('maps head.ref and head.sha from the GitHub pull request', async () => {
    const provider = new GitHubProvider('token');
    const get = jest.fn().mockResolvedValue({
      data: {
        number: 9,
        html_url: 'https://github.com/owner/repo/pull/9',
        state: 'open',
        head: { ref: 'feat/from-pr', sha: 'b'.repeat(40) },
        base: { ref: 'main', sha: 'c'.repeat(40) },
        mergeable: true,
        mergeable_state: 'clean',
      },
    });
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: { pulls: { get } },
    };

    const review = await provider.getReviewRequest(
      { repoUrl: 'https://github.com/owner/repo' }, 9);

    expect(review).toEqual({
      number: 9,
      url: 'https://github.com/owner/repo/pull/9',
      state: 'open',
      branch: 'feat/from-pr',
      headSha: 'b'.repeat(40),
      baseBranch: 'main',
      baseSha: 'c'.repeat(40),
      mergeable: true,
      mergeableState: 'clean',
      merged: null,
      mergeCommitSha: null,
      nodeId: null,
    });
    expect(get).toHaveBeenCalledWith({
      owner: 'owner',
      repo: 'repo',
      pull_number: 9,
    });
  });

  it('returns null when the pull request has no head SHA', async () => {
    const provider = new GitHubProvider('token');
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: {
        pulls: {
          get: jest.fn().mockResolvedValue({
            data: { number: 9, head: { ref: 'feat' } },
          }),
        },
      },
    };

    await expect(provider.getReviewRequest(
      { repoUrl: 'https://github.com/owner/repo' }, 9))
      .resolves.toBeNull();
  });

  it('updates the review branch with an expected head', async () => {
    const provider = new GitHubProvider('token');
    const updateBranch = jest.fn().mockResolvedValue({
      data: { message: 'Updating pull request branch.' },
    });
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: { pulls: { updateBranch } },
    };

    await expect(provider.updateReviewBranch(
      { repoUrl: 'https://github.com/owner/repo' },
      9,
      { expectedHeadSha: 'a'.repeat(40) }
    )).resolves.toEqual({
      updated: true,
      message: 'Updating pull request branch.',
    });
    expect(updateBranch).toHaveBeenCalledWith({
      owner: 'owner',
      repo: 'repo',
      pull_number: 9,
      expected_head_sha: 'a'.repeat(40),
    });
  });

  it('maps a GitHub update conflict', async () => {
    const provider = new GitHubProvider('token');
    const conflict = Object.assign(new Error('Merge conflict'), { status: 422 });
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: {
        pulls: { updateBranch: jest.fn().mockRejectedValue(conflict) },
      },
    };

    await expect(provider.updateReviewBranch(
      { repoUrl: 'https://github.com/owner/repo' }, 9))
      .rejects.toBeInstanceOf(ReviewConflictError);
  });

  it('does not turn a non-conflict update failure into a conflict', async () => {
    const provider = new GitHubProvider('token');
    const rateLimited = Object.assign(new Error('API rate limit exceeded'), {
      status: 429,
    });
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: {
        pulls: { updateBranch: jest.fn().mockRejectedValue(rateLimited) },
      },
    };

    const failure = await provider.updateReviewBranch(
      { repoUrl: 'https://github.com/owner/repo' }, 9)
      .catch((error) => error);

    expect(failure).toBeInstanceOf(ReviewUpdateError);
    expect(failure).not.toBeInstanceOf(ReviewConflictError);
    expect(failure.retryable).toBe(true);
    expect(failure.statusCode).toBe(502);
    expect(failure.details).toEqual({ retryable: true, providerStatus: 429 });
  });

  it('does not misread a refused update as a conflict', async () => {
    const provider = new GitHubProvider('token');
    const refused = Object.assign(new Error('Update is not allowed for this pull request'), {
      status: 422,
    });
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: {
        pulls: { updateBranch: jest.fn().mockRejectedValue(refused) },
      },
    };

    const failure = await provider.updateReviewBranch(
      { repoUrl: 'https://github.com/owner/repo' }, 9)
      .catch((error) => error);

    expect(failure).toBeInstanceOf(ReviewUpdateError);
    expect(failure.retryable).toBe(false);
  });

  it('keeps a moved head a 409 instead of a 502', async () => {
    const provider = new GitHubProvider('token');
    const moved = Object.assign(
      new Error('Head branch was modified. Review and try the merge again.'),
      { status: 422 }
    );
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: {
        pulls: { updateBranch: jest.fn().mockRejectedValue(moved) },
      },
    };

    const failure = await provider.updateReviewBranch(
      { repoUrl: 'https://github.com/owner/repo' }, 9)
      .catch((error) => error);

    expect(failure).toBeInstanceOf(ConflictError);
    expect(failure).not.toBeInstanceOf(ReviewConflictError);
    expect(failure.statusCode).toBe(409);
  });

  it('does not treat a bare "not mergeable" refusal as a conflict', async () => {
    const provider = new GitHubProvider('token');
    const refused = Object.assign(new Error('Pull request is not mergeable'), {
      status: 422,
    });
    provider.api = {
      retryWithBackoff: (fn) => fn(),
      octokit: {
        pulls: { updateBranch: jest.fn().mockRejectedValue(refused) },
      },
    };

    const failure = await provider.updateReviewBranch(
      { repoUrl: 'https://github.com/owner/repo' }, 9)
      .catch((error) => error);

    expect(failure).toBeInstanceOf(ReviewUpdateError);
    expect(failure.retryable).toBe(false);
  });

  it('forwards a review branch update through the wrapper', async () => {
    const wrapper = new GitHubGitProvider('token');
    wrapper.provider = {
      updateReviewBranch: jest.fn().mockResolvedValue({ updated: true }),
    };

    await expect(wrapper.updateReviewBranch(
      { repoUrl: 'owner/repo' }, 9, { expectedHeadSha: 'a'.repeat(40) }))
      .resolves.toEqual({ updated: true });
    expect(wrapper.provider.updateReviewBranch).toHaveBeenCalledWith(
      { repoUrl: 'owner/repo' }, 9, { expectedHeadSha: 'a'.repeat(40) });

    wrapper.provider = {};
    await expect(wrapper.updateReviewBranch({ repoUrl: 'owner/repo' }, 9))
      .resolves.toBeNull();
  });

  it('forwards the provider-neutral review head and handles a null provider result', async () => {
    const wrapper = new GitHubGitProvider('token');
    wrapper.provider = {
      getReviewRequest: jest.fn().mockResolvedValue({
        branch: 'feat/from-pr',
        headSha: 'c'.repeat(40),
      }),
    };

    await expect(wrapper.getReviewRequest({ repoUrl: 'owner/repo' }, 9))
      .resolves.toEqual({
        branch: 'feat/from-pr',
        headSha: 'c'.repeat(40),
      });

    wrapper.provider = {};
    await expect(wrapper.getReviewRequest({ repoUrl: 'owner/repo' }, 9))
      .resolves.toBeNull();
  });
});

describe('GitProjectService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
    User.find.mockResolvedValue({ role: 'project_admin' });
    PermissionService.hasPermission.mockResolvedValue(true);
    Ticket.findById.mockResolvedValue({
      id: 42,
      projectId: 1,
      title: 'Title',
      description: 'Desc',
      branchName: 'vibecode/ticket-42-title',
      prUrl: 'https://example.test/pull/7',
    });
    GitHubAppAuthService.getAuthMode.mockReturnValue('pat');
    GitHubAppAuthService.isPatAllowed.mockReturnValue(true);
    GitHubAppAuthService.assertProjectEnabled.mockResolvedValue(undefined);
    encrypt.mockImplementation(value => `enc:${value}`);
    decrypt.mockImplementation(value => String(value).replace(/^enc:/, ''));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('connect', () => {
    it('stores provider metadata and encrypts the credential', async () => {
      const provider = fakeProvider();
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      jest.spyOn(gitProviders, 'assertSafeBaseUrl').mockResolvedValue('https://git.example.com');
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'forgejo',
          repo_url: 'https://git.example.com/group/repo',
          access_token_encrypted: 'enc:secret',
          default_branch: 'main',
          is_active: true,
          provider_base_url: 'https://git.example.com',
          auth_mode: 'pat',
        }],
      });

      const result = await GitProjectService.connect(1, {
        provider: 'forgejo',
        repoUrl: 'https://git.example.com/group/repo',
        baseUrl: 'https://git.example.com',
        token: 'secret',
        authMode: 'pat',
      }, 100);

      expect(gitProviders.assertSafeBaseUrl).toHaveBeenCalledWith('https://git.example.com');
      expect(gitProviders.registry.get).toHaveBeenCalledWith('forgejo', {
        credential: 'secret',
        baseUrl: 'https://git.example.com',
        authMode: 'pat',
      });
      expect(encrypt).toHaveBeenCalledWith('secret');
      const [sql, params] = pool.query.mock.calls[0];
      expect(sql).toContain('INSERT INTO project_repos');
      expect(params).toEqual([
        1,
        'forgejo',
        'https://git.example.com/group/repo',
        'enc:secret',
        'main',
        'https://git.example.com',
        null,
        'pat',
        null,
      ]);
      expect(result.provider).toBe('forgejo');
      expect(result.providerBaseUrl).toBe('https://git.example.com');
      expect(result.accessToken).toBeUndefined();
    });

    it('prefers an explicit branch over the provider-detected default branch', async () => {
      const provider = fakeProvider({
        validateRepoAccess: jest.fn().mockResolvedValue({
          accessible: true,
          defaultBranch: 'main',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'https://github.com/group/repo',
          default_branch: 'develop',
          is_active: true,
          auth_mode: 'pat',
        }],
      });

      await GitProjectService.connect(1, {
        provider: 'github',
        repoUrl: 'https://github.com/group/repo',
        token: 'secret',
        defaultBranch: 'develop',
      }, 100);

      expect(pool.query.mock.calls[0][1][4]).toBe('develop');
    });

    it('falls back to the provider-detected branch when none is supplied', async () => {
      const provider = fakeProvider({
        validateRepoAccess: jest.fn().mockResolvedValue({
          accessible: true,
          defaultBranch: 'trunk',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'https://github.com/group/repo',
          default_branch: 'trunk',
          is_active: true,
          auth_mode: 'pat',
        }],
      });

      await GitProjectService.connect(1, {
        provider: 'github',
        repoUrl: 'https://github.com/group/repo',
        token: 'secret',
      }, 100);

      expect(pool.query.mock.calls[0][1][4]).toBe('trunk');
    });

    it('stores the expanded clone URL for a self-hosted shorthand', async () => {
      const provider = fakeProvider({
        parseRepoUrl: jest.fn().mockReturnValue({
          owner: 'group',
          repo: 'repo',
          cloneUrl: 'https://git.example.com/group/repo.git',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      jest.spyOn(gitProviders, 'assertSafeBaseUrl').mockResolvedValue('https://git.example.com');
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'forgejo',
          repo_url: 'https://git.example.com/group/repo.git',
          default_branch: 'main',
          provider_base_url: 'https://git.example.com',
          auth_mode: 'pat',
        }],
      });

      await GitProjectService.connect(1, {
        provider: 'forgejo',
        repoUrl: 'group/repo',
        baseUrl: 'https://git.example.com',
        token: 'secret',
        authMode: 'pat',
      }, 100);

      expect(provider.validateRepoAccess).toHaveBeenCalledWith(
        'https://git.example.com/group/repo.git', 'secret');
      expect(pool.query.mock.calls[0][1][2]).toBe(
        'https://git.example.com/group/repo.git');
    });

    it('passes an explicit provider project id to the provider', async () => {
      const provider = fakeProvider();
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      jest.spyOn(gitProviders, 'assertSafeBaseUrl').mockResolvedValue('https://gitlab.example.com');
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'gitlab',
          repo_url: 'https://gitlab.example.com/group/repo',
          default_branch: 'main',
          provider_base_url: 'https://gitlab.example.com',
          provider_project_id: 456,
          auth_mode: 'project_token',
        }],
      });

      await GitProjectService.connect(1, {
        provider: 'gitlab',
        repoUrl: 'https://gitlab.example.com/group/repo',
        baseUrl: 'https://gitlab.example.com',
        token: 'secret',
        authMode: 'project_token',
        providerProjectId: 456,
      }, 100);

      expect(gitProviders.registry.get).toHaveBeenCalledWith('gitlab', {
        credential: 'secret',
        baseUrl: 'https://gitlab.example.com',
        authMode: 'project_token',
        projectId: 456,
      });
      expect(pool.query.mock.calls[0][1][6]).toBe(456);
    });

    it('connects a shorthand repository on a sub-path base URL', async () => {
      jest.spyOn(gitProviders, 'assertSafeBaseUrl').mockResolvedValue('https://host/forgejo');
      const original = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ default_branch: 'main', private: true }),
      });
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'forgejo',
          repo_url: 'https://host/forgejo/group/repo.git',
          default_branch: 'main',
          provider_base_url: 'https://host/forgejo',
          auth_mode: 'pat',
        }],
      });
      try {
        await GitProjectService.connect(1, {
          provider: 'forgejo',
          repoUrl: 'group/repo',
          baseUrl: 'https://host/forgejo',
          token: 'secret',
          authMode: 'pat',
        }, 100);
        expect(global.fetch.mock.calls[0][0]).toBe(
          'https://host/forgejo/api/v1/repos/group/repo');
        expect(pool.query.mock.calls[0][1][2]).toBe(
          'https://host/forgejo/group/repo.git');
      } finally {
        global.fetch = original;
      }
    });

    it('stores an encrypted SSH key for the registered local provider', async () => {
      jest.spyOn(gitProviders.registry, 'get');
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'local',
          repo_url: 'ssh://git@203.0.113.10/group/repo.git',
          ssh_key_encrypted: 'enc:key',
          default_branch: 'main',
          is_active: true,
          auth_mode: 'ssh',
        }],
      });

      await GitProjectService.connect(1, {
        provider: 'local',
        repoUrl: 'ssh://git@203.0.113.10/group/repo.git',
        sshKey: 'key',
      }, 100);

      expect(gitProviders.registry.get).toHaveBeenCalledWith('local', {
        credential: 'key',
        baseUrl: null,
        authMode: 'ssh',
      });
      expect(encrypt).toHaveBeenCalledWith('key');
      expect(pool.query.mock.calls[0][1][3]).toBeNull();
      expect(pool.query.mock.calls[0][1][8]).toBe('enc:key');
    });

    it('defaults a local filesystem path to auth mode none', async () => {
      const provider = fakeProvider({
        parseRepoUrl: jest.fn().mockReturnValue({
          protocol: 'file',
          path: '/srv/git/repo.git',
          cloneUrl: 'file:///srv/git/repo.git',
        }),
        validateRepoAccess: jest.fn().mockResolvedValue({
          accessible: true,
          defaultBranch: 'main',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'local',
          repo_url: 'file:///srv/git/repo.git',
          default_branch: 'main',
          is_active: true,
          auth_mode: 'none',
        }],
      });

      await GitProjectService.connect(1, {
        provider: 'local',
        repoUrl: 'file:///srv/git/repo.git',
      }, 100);

      expect(gitProviders.registry.get).toHaveBeenCalledWith('local', {
        credential: null,
        baseUrl: null,
        authMode: 'none',
      });
    });

    it('accepts the local none auth mode for a filesystem repository', async () => {
      const provider = fakeProvider({
        parseRepoUrl: jest.fn().mockReturnValue({
          protocol: 'file',
          path: '/srv/git/repo.git',
          cloneUrl: 'file:///srv/git/repo.git',
        }),
        validateRepoAccess: jest.fn().mockResolvedValue({
          accessible: true,
          defaultBranch: 'main',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'local',
          repo_url: 'file:///srv/git/repo.git',
          default_branch: 'main',
          is_active: true,
          auth_mode: 'none',
        }],
      });

      await GitProjectService.connect(1, {
        provider: 'local',
        repoUrl: 'file:///srv/git/repo.git',
        authMode: 'none',
      }, 100);

      expect(gitProviders.registry.get).toHaveBeenCalledWith('local', {
        credential: null,
        baseUrl: null,
        authMode: 'none',
      });
      expect(pool.query.mock.calls[0][1][2]).toBe('file:///srv/git/repo.git');
    });

    it('requires a base URL for self-hosted providers', async () => {
      await expect(GitProjectService.connect(1, {
        provider: 'forgejo',
        repoUrl: 'https://git.example.com/group/repo',
        token: 't',
        authMode: 'pat',
      }, 100)).rejects.toThrow('baseUrl is required for forgejo');
    });

    it('rejects a GitHub auth mode that differs from the deployment mode', async () => {
      GitHubAppAuthService.getAuthMode.mockReturnValue('app');

      await expect(GitProjectService.connect(1, {
        provider: 'github',
        repoUrl: 'owner/repo',
        token: 't',
        authMode: 'pat',
      }, 100)).rejects.toThrow('GitHub auth mode is deployment-wide');

      GitHubAppAuthService.getAuthMode.mockReturnValue('pat');
      await expect(GitProjectService.connect(1, {
        provider: 'github',
        repoUrl: 'owner/repo',
        token: 't',
        authMode: 'app',
      }, 100)).rejects.toThrow('GitHub auth mode is deployment-wide');
    });

    it('rejects unknown providers, auth modes and missing credentials', async () => {
      await expect(GitProjectService.connect(1, {
        provider: 'bitbucket', repoUrl: 'x', token: 't',
      }, 100)).rejects.toThrow('Unsupported Git provider');

      await expect(GitProjectService.connect(1, {
        provider: 'forgejo', repoUrl: 'x', token: 't', authMode: 'app',
      }, 100)).rejects.toThrow('Unsupported auth mode');

      await expect(GitProjectService.connect(1, {
        provider: 'forgejo', repoUrl: 'x', authMode: 'pat',
      }, 100)).rejects.toThrow('A token is required');

      await expect(GitProjectService.connect(1, {
        provider: 'local', repoUrl: 'x', authMode: 'ssh',
      }, 100)).rejects.toThrow('An SSH key is required');
    });

    it('rejects a repository the credential cannot access', async () => {
      const provider = fakeProvider({
        validateRepoAccess: jest.fn().mockResolvedValue({
          accessible: false,
          error: 'Repository not found',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      jest.spyOn(gitProviders, 'assertSafeBaseUrl').mockResolvedValue('https://git.example.com');

      await expect(GitProjectService.connect(1, {
        provider: 'forgejo',
        repoUrl: 'https://git.example.com/group/repo',
        baseUrl: 'https://git.example.com',
        token: 't',
      }, 100)).rejects.toThrow('Cannot access repository: Repository not found');
    });
  });

  describe('getAgentCredential', () => {
    it('returns no PAT in GitHub App mode', async () => {
      GitHubAppAuthService.getAuthMode.mockReturnValue('app');
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'github',
          repo_url: 'https://github.com/o/r',
          access_token_encrypted: 'enc:pat',
        }],
      });

      await expect(GitProjectService.getAgentCredential(1)).resolves.toEqual({
        repoUrl: 'https://github.com/o/r',
        accessToken: null,
        authMode: 'app',
        baseBranch: 'main',
      });
    });

    it('returns the decrypted GitHub PAT in PAT mode', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'github',
          repo_url: 'https://github.com/o/r',
          access_token_encrypted: 'enc:pat',
        }],
      });

      await expect(GitProjectService.getAgentCredential(1)).resolves.toEqual({
        repoUrl: 'https://github.com/o/r',
        accessToken: 'pat',
        authMode: 'pat',
        baseBranch: 'main',
      });
    });

    it('returns the resolver base branch', async () => {
      BaseBranchResolver.resolve.mockResolvedValueOnce({
        branch: 'develop',
        source: 'project',
      });
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'github',
          repo_url: 'https://github.com/o/r',
          access_token_encrypted: 'enc:pat',
        }],
      });

      await expect(GitProjectService.getAgentCredential(1))
        .resolves.toMatchObject({ baseBranch: 'develop' });
    });

    it('returns a self-hosted token and base URL', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'forgejo',
          repo_url: 'https://git.example.com/group/repo',
          provider_base_url: 'https://git.example.com',
          access_token_encrypted: 'enc:token',
          auth_mode: 'pat',
        }],
      });

      await expect(GitProjectService.getAgentCredential(1)).resolves.toMatchObject({
        provider: 'forgejo',
        repoUrl: 'https://git.example.com/group/repo',
        providerBaseUrl: 'https://git.example.com',
        accessToken: 'token',
        sshKey: null,
        authMode: 'pat',
      });
    });

    it('returns the decrypted SSH key for local providers', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'local',
          repo_url: 'ssh://git@git.example.com/group/repo.git',
          ssh_key_encrypted: 'enc:key',
          auth_mode: 'ssh',
        }],
      });

      await expect(GitProjectService.getAgentCredential(1)).resolves.toMatchObject({
        provider: 'local',
        accessToken: null,
        sshKey: 'key',
        authMode: 'ssh',
      });
    });
  });

  describe('provider scoping', () => {
    it('filters repo lookups by provider', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'https://github.com/owner/repo',
          is_active: true,
        }],
      });

      const repo = await GitProjectService.getRepo(1, { provider: 'github' });

      expect(repo.provider).toBe('github');
      const [sql, params] = pool.query.mock.calls[0];
      expect(sql).toContain('provider = $2');
      expect(params).toEqual([1, 'github']);
    });

    it('filters repo lists and disconnect by provider', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      await GitProjectService.getRepos(1, { provider: 'forgejo' });
      expect(pool.query.mock.calls[0][0]).toContain('provider = $2');
      expect(pool.query.mock.calls[0][1]).toEqual([1, 'forgejo']);

      await GitProjectService.disconnect(1, { provider: 'github' });
      expect(pool.query.mock.calls[1][0]).toContain('provider = $2');
      expect(pool.query.mock.calls[1][1]).toEqual([1, 'github']);
    });
  });

  describe('ticket ownership', () => {
    const repo = {
      provider: 'github',
      repoUrl: 'owner/repo',
      accessTokenEncrypted: 'enc:pat',
    };

    it('rejects deleting a branch for another project ticket', async () => {
      Ticket.findById.mockResolvedValue({
        id: 42, projectId: 2, branchName: 'branch',
      });

      await expect(GitProjectService.deleteBranch(1, 42, { repo }))
        .rejects.toThrow('Ticket does not belong to this project');
    });

    it('rejects a review diff for another project ticket', async () => {
      Ticket.findById.mockResolvedValue({
        id: 42, projectId: 2, prUrl: 'https://example.test/pull/7',
      });

      await expect(GitProjectService.getReviewDiff(1, 42, { repo }))
        .rejects.toThrow('Ticket does not belong to this project');
    });
  });

  describe('provider operations', () => {
    it('creates a branch through the registered provider', async () => {
      const provider = fakeProvider({
        createBranch: jest.fn().mockResolvedValue('vibecode/ticket-42-title'),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42, projectId: 1, title: 'Title', branchName: null,
      });
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitProjectService.createBranch(1, 42, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(provider.createBranch).toHaveBeenCalledWith(
        expect.objectContaining({ repoUrl: 'owner/repo' }), 42, 'Title');
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE tickets SET branch_name'),
        ['vibecode/ticket-42-title', 42]
      );
      expect(result.branchName).toBe('vibecode/ticket-42-title');
    });

    it('creates the branch from the resolver base', async () => {
      const provider = fakeProvider({
        createBranch: jest.fn().mockResolvedValue('vibecode/ticket-42-title'),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42, projectId: 1, title: 'Title', branchName: null,
      });
      pool.query.mockResolvedValue({ rows: [] });
      BaseBranchResolver.resolve.mockResolvedValueOnce({
        branch: 'release',
        source: 'project',
      });

      await GitProjectService.createBranch(1, 42, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(provider.createBranch).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultBranch: 'release',
          default_branch: 'release',
        }),
        42,
        'Title'
      );
    });

    it('reloads the encrypted token when the formatted repo omits it', async () => {
      const provider = fakeProvider({
        createBranch: jest.fn().mockResolvedValue('vibecode/ticket-42-title'),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [{ access_token_encrypted: 'enc:pat' }] });
      Ticket.findById.mockResolvedValue({
        id: 42, projectId: 1, title: 'Title',
      });

      await GitProjectService.createBranch(1, 42, {
        repo: { provider: 'github', repoUrl: 'owner/repo' },
      });

      expect(decrypt).toHaveBeenCalledWith('enc:pat');
      expect(provider.createBranch).toHaveBeenCalled();
    });

    it('creates a review request and records the PR URL', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue({
          url: 'https://example.test/pull/1',
          state: 'open',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitProjectService.createReviewRequest(1, 42, null, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(provider.createReviewRequest).toHaveBeenCalledWith(
        expect.objectContaining({ repoUrl: 'owner/repo' }),
        42,
        'Title',
        'vibecode/ticket-42-title',
        'Desc'
      );
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('SET pr_url = $1'),
        ['https://example.test/pull/1', 'open', 42]
      );
      expect(result.url).toBe('https://example.test/pull/1');
    });

    it('creates the review from the resolver base when none is supplied', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue({
          url: 'https://example.test/pull/1',
          state: 'open',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [] });
      BaseBranchResolver.resolve.mockResolvedValueOnce({
        branch: 'release',
        source: 'project',
      });

      await GitProjectService.createReviewRequest(1, 42, null, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(provider.createReviewRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultBranch: 'release',
          default_branch: 'release',
        }),
        42,
        'Title',
        'vibecode/ticket-42-title',
        'Desc'
      );
    });

    it('lets an explicit review base override the resolver', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue({ url: null, state: 'open' }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [] });

      await GitProjectService.createReviewRequest(1, 42, null, {
        baseBranch: 'hotfix',
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(BaseBranchResolver.resolve).not.toHaveBeenCalled();
      expect(provider.createReviewRequest).toHaveBeenCalledWith(
        expect.objectContaining({ defaultBranch: 'hotfix' }),
        42,
        'Title',
        'vibecode/ticket-42-title',
        'Desc'
      );
    });

    it('returns branch-only evidence when the provider has no review request', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue(null),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitProjectService.createReviewRequest(1, 42, null, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(result).toEqual({ ticketId: 42, branchName: 'vibecode/ticket-42-title' });
      expect(pool.query).not.toHaveBeenCalled();
    });

    it('drops a javascript review URL instead of storing it', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue({
          url: 'javascript:alert(document.cookie)',
          state: 'open',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitProjectService.createReviewRequest(1, 42, null, {
        repo: {
          provider: 'github',
          repoUrl: 'https://git.example.com/group/repo',
          providerBaseUrl: 'https://git.example.com',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(result.url).toBeNull();
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('SET pr_url = $1'),
        [null, 'open', 42]
      );
    });

    it('updates the review branch through the provider', async () => {
      const provider = fakeProvider({
        updateReviewBranch: jest.fn().mockResolvedValue({
          updated: true,
          message: 'Updating',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      const repo = {
        provider: 'github',
        repoUrl: 'owner/repo',
        accessTokenEncrypted: 'enc:pat',
      };

      await expect(GitProjectService.updateReviewBranch(1, 42, {
        repo,
        expectedHeadSha: 'a'.repeat(40),
      })).resolves.toEqual({ updated: true, message: 'Updating' });
      expect(provider.updateReviewBranch).toHaveBeenCalledWith(
        repo, 7, { expectedHeadSha: 'a'.repeat(40) });
    });

    it('returns null when the provider has no branch update', async () => {
      const provider = fakeProvider();
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);

      await expect(GitProjectService.updateReviewBranch(1, 42, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
      })).resolves.toBeNull();
    });

    it('drops a cross-origin review URL for a self-hosted provider', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue({
          url: 'https://evil.example.com/phish',
          state: 'open',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitProjectService.createReviewRequest(1, 42, null, {
        repo: {
          provider: 'github',
          repoUrl: 'https://git.example.com/group/repo',
          providerBaseUrl: 'https://git.example.com',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(result.url).toBeNull();
    });

    it('keeps a same-origin self-hosted review URL', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue({
          url: 'https://git.example.com/group/repo/pulls/4',
          state: 'open',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitProjectService.createReviewRequest(1, 42, null, {
        repo: {
          provider: 'github',
          repoUrl: 'https://git.example.com/group/repo',
          providerBaseUrl: 'https://git.example.com',
          accessTokenEncrypted: 'enc:pat',
        },
      });

      expect(result.url).toBe('https://git.example.com/group/repo/pulls/4');
    });

    it('uses and records the agent-pushed head branch with its base', async () => {
      const provider = fakeProvider({
        createReviewRequest: jest.fn().mockResolvedValue({
          url: 'https://example.test/pull/2',
          state: 'open',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42, projectId: 1, title: 'Title', description: 'Desc',
      });
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitProjectService.createReviewRequest(1, 42, 'Agent body', {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
        },
        headBranch: 'vibecode/ticket-42-agent',
        baseBranch: 'release',
      });

      expect(provider.createReviewRequest).toHaveBeenCalledWith(
        expect.objectContaining({ defaultBranch: 'release' }),
        42,
        'Title',
        'vibecode/ticket-42-agent',
        'Agent body'
      );
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('SET branch_name = $1'),
        ['vibecode/ticket-42-agent', 42]
      );
      expect(result.url).toBe('https://example.test/pull/2');
    });

    it('rejects a head that matches the repository default base', async () => {
      await expect(GitProjectService.createReviewRequest(1, 42, null, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
          defaultBranch: 'main',
        },
        // No baseBranch: the provider would fall back to the repo default.
        headBranch: 'main',
      })).rejects.toThrow('head and base branch must differ');
    });

    it('sanitizes the URL when reading one review request', async () => {
      const provider = fakeProvider({
        getReviewRequest: jest.fn().mockResolvedValue({
          branch: 'feat/from-pr',
          headSha: 'c'.repeat(40),
          url: 'javascript:alert(1)',
          state: 'open',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        prUrl: 'https://git.example.com/group/repo/pulls/7',
      });

      const review = await GitProjectService.getReviewRequest(1, 42, {
        repo: {
          provider: 'github',
          repoUrl: 'owner/repo',
          accessTokenEncrypted: 'enc:pat',
          providerBaseUrl: 'https://git.example.com',
        },
      });

      expect(review.url).toBeNull();
      expect(review.headSha).toBe('c'.repeat(40));
    });

    it('forwards read, list, diff and delete operations', async () => {
      const provider = fakeProvider({
        getFileContent: jest.fn().mockResolvedValue('contents'),
        listBranches: jest.fn().mockResolvedValue(['branch']),
        listReviewRequests: jest.fn().mockResolvedValue([
          { url: 'https://example.test/pull/8' },
          { url: 'javascript:alert(1)' },
        ]),
        getReviewDiff: jest.fn().mockResolvedValue({ files: [] }),
        deleteBranch: jest.fn().mockResolvedValue(undefined),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        branchName: 'vibecode/ticket-42-title',
        prUrl: 'https://example.test/pull/7',
      });
      pool.query.mockResolvedValue({ rows: [] });
      const repo = {
        provider: 'github',
        repoUrl: 'owner/repo',
        accessTokenEncrypted: 'enc:pat',
      };

      await expect(GitProjectService.readFile(1, 'a.md', 'main', { repo }))
        .resolves.toBe('contents');
      expect(provider.getFileContent).toHaveBeenCalledWith(repo, 'a.md', 'main');

      await expect(GitProjectService.listBranches(1, { repo })).resolves.toEqual(['branch']);
      expect(provider.listBranches).toHaveBeenCalledWith(repo);

      await expect(GitProjectService.listReviewRequests(1, { repo }))
        .resolves.toEqual([
          { url: 'https://example.test/pull/8' },
          { url: null },
        ]);
      expect(provider.listReviewRequests).toHaveBeenCalledWith(repo);

      await expect(GitProjectService.getReviewDiff(1, 42, { repo }))
        .resolves.toEqual({ files: [] });
      expect(provider.getReviewDiff).toHaveBeenCalledWith(repo, 7);

      await expect(GitProjectService.deleteBranch(1, 42, { repo }))
        .resolves.toEqual({ success: true });
      expect(provider.deleteBranch).toHaveBeenCalledWith(repo, 'vibecode/ticket-42-title');
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('SET branch_name = NULL'),
        [42]
      );
    });

    it('resolves the review head branch and SHA', async () => {
      const provider = fakeProvider({
        getReviewRequest: jest.fn().mockResolvedValue({
          number: 7,
          url: 'https://example.test/pull/7',
          state: 'open',
          branch: 'feat/from-pr',
          headSha: 'a'.repeat(40),
          baseBranch: 'main',
        }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        prUrl: 'https://example.test/pull/7',
      });
      const repo = {
        provider: 'github',
        repoUrl: 'owner/repo',
        accessTokenEncrypted: 'enc:pat',
      };

      await expect(GitProjectService.getReviewRequest(1, 42, { repo }))
        .resolves.toEqual({
          number: 7,
          url: 'https://example.test/pull/7',
          state: 'open',
          branch: 'feat/from-pr',
          headSha: 'a'.repeat(40),
          baseBranch: 'main',
          provider: 'github',
          ticketId: 42,
        });
      expect(provider.getReviewRequest).toHaveBeenCalledWith(repo, 7);
    });

    it('returns null when the provider has no review-head data', async () => {
      const provider = fakeProvider({
        getReviewRequest: jest.fn().mockResolvedValue(null),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        prUrl: 'https://example.test/pull/7',
      });
      const repo = {
        provider: 'github',
        repoUrl: 'owner/repo',
        accessTokenEncrypted: 'enc:pat',
      };

      await expect(GitProjectService.getReviewRequest(1, 42, { repo }))
        .resolves.toBeNull();
    });

    it('extracts the review number from a Forgejo pull URL', async () => {
      const provider = fakeProvider({
        getReviewDiff: jest.fn().mockResolvedValue({ files: [] }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        prUrl: 'http://127.0.0.1:3300/test/widgets/pulls/1',
      });
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'forgejo',
          repo_url: 'test/widgets',
          access_token_encrypted: 'enc:token',
          provider_base_url: 'https://git.example.com',
          auth_mode: 'pat',
        }],
      });
      const repo = {
        provider: 'forgejo',
        repoUrl: 'test/widgets',
        accessTokenEncrypted: 'enc:token',
      };

      await expect(GitProjectService.getReviewDiff(1, 42, { repo }))
        .resolves.toEqual({ files: [] });
      expect(provider.getReviewDiff).toHaveBeenCalledWith(repo, 1);
    });

    it('extracts the review number from a GitLab merge-request URL', async () => {
      const provider = fakeProvider({
        getReviewDiff: jest.fn().mockResolvedValue({ files: [] }),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        prUrl: 'https://gitlab.example.com/group/sub/repo/-/merge_requests/7',
      });
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'gitlab',
          repo_url: 'group/sub/repo',
          access_token_encrypted: 'enc:token',
          provider_base_url: 'https://gitlab.example.com',
          auth_mode: 'pat',
        }],
      });
      const repo = {
        provider: 'gitlab',
        repoUrl: 'group/sub/repo',
        accessTokenEncrypted: 'enc:token',
      };

      await expect(GitProjectService.getReviewDiff(1, 42, { repo }))
        .resolves.toEqual({ files: [] });
      expect(provider.getReviewDiff).toHaveBeenCalledWith(repo, 7);
    });

    it('does not clear ticket state when the local provider refuses branch deletion', async () => {
      jest.spyOn(gitProviders.registry, 'get');
      pool.query.mockResolvedValue({
        rows: [{
          provider: 'local',
          repo_url: 'ssh://git@203.0.113.10/group/repo.git',
          auth_mode: 'ssh',
          ssh_key_encrypted: 'enc:key',
        }],
      });

      await expect(GitProjectService.deleteBranch(1, 42, {
        repo: {
          provider: 'local',
          repoUrl: 'ssh://git@203.0.113.10/group/repo.git',
          authMode: 'ssh',
        },
      })).rejects.toThrow('not available for local repositories');

      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining('SET branch_name = NULL'),
        [42]
      );
    });

    it('passes base URL and auth mode to a self-hosted provider factory', async () => {
      const provider = fakeProvider({
        createBranch: jest.fn().mockResolvedValue('vibecode/ticket-42-title'),
      });
      jest.spyOn(gitProviders.registry, 'get').mockReturnValue(provider);
      const row = {
        provider: 'forgejo',
        repo_url: 'https://git.example.com/group/repo',
        provider_base_url: 'https://git.example.com',
        access_token_encrypted: 'enc:token',
        auth_mode: 'pat',
        is_active: true,
      };
      pool.query
        .mockResolvedValueOnce({ rows: [row] })
        .mockResolvedValueOnce({ rows: [row] })
        .mockResolvedValueOnce({ rows: [] });
      Ticket.findById.mockResolvedValue({
        id: 42, projectId: 1, title: 'Title',
      });

      await GitProjectService.createBranch(1, 42, { provider: 'forgejo' });

      expect(gitProviders.registry.get).toHaveBeenCalledWith('forgejo', {
        credential: 'token',
        baseUrl: 'https://git.example.com',
        authMode: 'pat',
      });
    });
  });

  describe('migration 062', () => {
    it('registers 062 after 061 and ships a rollback', () => {
      const fs = require('fs');
      const path = require('path');
      const { SQL_FILES } = require('../migrations/apply');
      const names = SQL_FILES.map(file => path.basename(file));

      expect(names.indexOf('063_git_provider.sql'))
        .toBeGreaterThan(names.indexOf('062_ticket_review_attempts.sql'));

      const rollback = fs.readFileSync(
        path.join(__dirname, '../migrations/063_git_provider_rollback.sql'),
        'utf8'
      );
      expect(rollback).toContain("ADD CONSTRAINT valid_provider CHECK (provider = 'github')");
      expect(rollback).toContain('DROP COLUMN IF EXISTS ssh_key_encrypted');
      expect(rollback).toContain('DROP COLUMN IF EXISTS auth_mode');
      expect(rollback).toContain('DROP COLUMN IF EXISTS provider_base_url');
    });
  });
});

describe('GitProjectService.getReviewRequestByNumber (fg-67)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reads any project review by number', async () => {
    const provider = {
      getReviewRequest: jest.fn().mockResolvedValue({
        number: 9,
        state: 'merged',
        merged: true,
        branch: 'revert-9-feat-ticket',
        headSha: 'e'.repeat(40),
        url: 'https://github.com/acme/gtd/pull/9',
      }),
    };
    jest.spyOn(GitProjectService, 'getRepo').mockResolvedValue({
      provider: 'github',
      repoUrl: 'https://github.com/acme/gtd',
      providerBaseUrl: null,
    });
    jest.spyOn(GitProjectService, '_createProvider').mockResolvedValue(provider);

    const review = await GitProjectService.getReviewRequestByNumber(
      1, 9, { provider: 'github' });

    expect(review).toMatchObject({
      number: 9,
      state: 'merged',
      merged: true,
      provider: 'github',
      url: 'https://github.com/acme/gtd/pull/9',
    });
    expect(provider.getReviewRequest).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'github' }), 9);
  });

  it('rejects an invalid review number', async () => {
    await expect(GitProjectService.getReviewRequestByNumber(1, 'nope'))
      .rejects.toThrow('Invalid review number');
  });
});
