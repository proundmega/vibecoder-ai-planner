const GitHubService = require('../services/GitHubService');
const GitProjectService = require('../services/GitProjectService');
const { GitHubProvider } = require('../providers/github');
const { encrypt, decrypt } = require('../utils/crypto');

jest.mock('../services/PermissionService', () => ({
  hasPermission: jest.fn(),
}));
jest.mock('../models/project');
jest.mock('../models/user');
jest.mock('../models/ticket');
jest.mock('../providers/github', () => {
  const GitHubProvider = jest.fn().mockImplementation(() => ({}));
  GitHubProvider.validateRepoAccess = jest.fn();
  GitHubProvider.parseRepoUrl = jest.fn((url) => {
    const parts = url.split('/');
    return { owner: parts[0], repo: parts[1] };
  });
  return { GitHubProvider };
});
jest.mock('../utils/crypto');
jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
  },
}));

const Project = require('../models/project');
const User = require('../models/user');
const Ticket = require('../models/ticket');
const PermissionService = require('../services/PermissionService');
const { pool } = require('../db');
const GitHubAppAuthService = require('../services/GitHubAppAuthService');

const savedEnv = {};

beforeAll(() => {
  for (const key of ['GITHUB_AUTH_MODE', 'ALLOW_PAT']) savedEnv[key] = process.env[key];
  process.env.GITHUB_AUTH_MODE = 'pat';
  process.env.ALLOW_PAT = 'true';
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  jest.restoreAllMocks();
});

describe('GitHubService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    encrypt.mockReturnValue('encrypted-token-xyz');
    decrypt.mockReturnValue('real-token');
  });

  describe('connectProject', () => {
    it('forwards an explicit default branch to GitProjectService', async () => {
      const connect = jest.spyOn(GitProjectService, 'connect')
        .mockResolvedValueOnce({ id: 1, defaultBranch: 'develop' });

      const result = await GitHubService.connectProject(1, 'owner/repo', 'test-token', 100, 'develop');

      expect(connect).toHaveBeenCalledWith(1, {
        provider: 'github',
        repoUrl: 'owner/repo',
        token: 'test-token',
        defaultBranch: 'develop',
      }, 100);
      expect(result.defaultBranch).toBe('develop');
    });

    it('should connect a repository with valid PAT', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      User.find.mockResolvedValue({ role: 'project_admin' });
      PermissionService.hasPermission.mockResolvedValue(true);
      GitHubProvider.validateRepoAccess = jest.fn().mockResolvedValue({
        accessible: true,
        defaultBranch: 'main',
        private: false,
        error: null,
      });
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'owner/repo',
          access_token_encrypted: 'encrypted-token-xyz',
          default_branch: 'main',
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        }],
      });

      const result = await GitHubService.connectProject(1, 'owner/repo', 'test-token', 100);

      expect(encrypt).toHaveBeenCalledWith('test-token');
      expect(GitHubProvider.validateRepoAccess).toHaveBeenCalledWith('test-token', 'owner', 'repo');
      expect(pool.query).toHaveBeenCalled();
      expect(result.repoUrl).toBe('owner/repo');
    });

    it('should accept string-typed project and user ids from pg BIGINT', async () => {
      Project.findById.mockResolvedValue({ id: '1', ownerId: '100' });
      User.find.mockResolvedValue({ role: 'user' });
      PermissionService.hasPermission.mockResolvedValue(false);
      GitHubProvider.validateRepoAccess = jest.fn().mockResolvedValue({
        accessible: true,
        defaultBranch: 'main',
        private: false,
        error: null,
      });
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: '1',
          provider: 'github',
          repo_url: 'owner/repo',
          access_token_encrypted: 'encrypted-token-xyz',
          default_branch: 'main',
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        }],
      });

      const result = await GitHubService.connectProject('1', 'owner/repo', 'test-token', '100');

      expect(result.repoUrl).toBe('owner/repo');
    });

    it('should throw ValidationError if PAT validation fails', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      User.find.mockResolvedValue({ role: 'project_admin' });
      PermissionService.hasPermission.mockResolvedValue(true);
      GitHubProvider.validateRepoAccess = jest.fn().mockResolvedValue({
        accessible: false,
        defaultBranch: null,
        private: null,
        error: 'Repository not found',
      });

      await expect(
        GitHubService.connectProject(1, 'owner/repo', 'bad-token', 100)
      ).rejects.toThrow('Cannot access repository: Repository not found');
    });

    it('should throw ForbiddenError if user is not project admin', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      User.find.mockResolvedValue({ role: 'user' });
      PermissionService.hasPermission.mockResolvedValue(false);

      await expect(
        GitHubService.connectProject(1, 'owner/repo', 'test-token', 200)
      ).rejects.toThrow('Only project owner or admin can connect a repository');
    });

    it('should throw NotFoundError if project does not exist', async () => {
      Project.findById.mockResolvedValue(null);

      await expect(
        GitHubService.connectProject(999, 'owner/repo', 'test-token', 100)
      ).rejects.toThrow('Project not found');
    });
  });

  describe('disconnectProject', () => {
    it('should deactivate the repository connection', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitHubService.disconnectProject(1);

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('WHERE project_id = $1 AND provider = $2'),
        [1, 'github']
      );
      expect(result.success).toBe(true);
    });

    it('should throw NotFoundError if project does not exist', async () => {
      Project.findById.mockResolvedValue(null);

      await expect(GitHubService.disconnectProject(999)).rejects.toThrow('Project not found');
    });
  });

  describe('getProjectRepo', () => {
    it('should return repo if connected', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'owner/repo',
          access_token_encrypted: 'encrypted',
          default_branch: 'main',
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        }],
      });

      const result = await GitHubService.getProjectRepo(1);

      expect(result).not.toBeNull();
      expect(result.repoUrl).toBe('owner/repo');
    });

    it('should return null if no repo connected', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitHubService.getProjectRepo(1);

      expect(result).toBeNull();
    });

    it('scopes repo and agent lookups to GitHub when another provider is active', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      const rows = [
        {
          id: 2,
          project_id: 1,
          provider: 'forgejo',
          repo_url: 'https://git.example.com/group/repo',
          access_token_encrypted: 'enc:forgejo',
          auth_mode: 'pat',
        },
        {
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'https://github.com/owner/repo',
          access_token_encrypted: 'enc:github',
          auth_mode: 'app',
        },
      ];
      pool.query.mockImplementation(async (sql, params) => {
        if (!sql.includes('project_repos')) return { rows: [] };
        const provider = params?.[1];
        return {
          rows: rows.filter(row => !provider || row.provider === provider).slice(0, 1),
        };
      });
      jest.spyOn(GitHubAppAuthService, 'getAuthMode').mockReturnValue('app');

      const repo = await GitHubService.getProjectRepo(1);
      expect(repo.provider).toBe('github');
      expect(repo.repoUrl).toBe('https://github.com/owner/repo');

      const agentRepo = await GitHubService.getProjectRepoForAgent(1);
      expect(agentRepo).toEqual({
        repoUrl: 'https://github.com/owner/repo',
        accessToken: null,
        authMode: 'app',
        baseBranch: 'main',
      });
    });
  });

  describe('agent repo config and App mode (fg-35 FR4/FR5)', () => {
    const originalProviderImpl = GitHubProvider.getMockImplementation();
    afterEach(() => {
      GitHubProvider.mockImplementation(originalProviderImpl);
    });

    it('does not return the stored PAT in App mode', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          repo_url: 'https://github.com/owner/repo',
          access_token_encrypted: 'encrypted-token',
        }],
      });
      jest.spyOn(GitHubAppAuthService, 'getAuthMode').mockReturnValue('app');

      const result = await GitHubService.getProjectRepoForAgent(1);

      expect(result).toEqual({
        repoUrl: 'https://github.com/owner/repo',
        accessToken: null,
        authMode: 'app',
        baseBranch: 'main',
      });
    });

    it('refuses to return a stored PAT for a disabled project', async () => {
      pool.query.mockImplementation(async (sql) => {
        if (sql.includes('FROM project_github_installations')) {
          return { rows: [{ disabled_at: new Date() }] };
        }
        return {
          rows: [{
            repo_url: 'https://github.com/owner/repo',
            access_token_encrypted: 'encrypted-token',
          }],
        };
      });

      await expect(GitHubService.getProjectRepoForAgent(1))
        .rejects.toMatchObject({ code: 'GITHUB_ACCESS_DISABLED' });
    });

    it('retries a backend GitHub 401 once with a fresh installation token', async () => {
      GitHubProvider.parseRepoUrl = jest.fn(() => ({ owner: 'owner', repo: 'repo' }));
      const firstProvider = {
        createPR: jest.fn().mockRejectedValue(
          new Error('GitHub authentication failed: invalid or expired token')
        ),
      };
      const secondProvider = {
        createPR: jest.fn().mockResolvedValue({
          url: 'https://github.com/owner/repo/pull/2',
          state: 'open',
        }),
      };
      GitHubProvider
        .mockImplementationOnce(() => firstProvider)
        .mockImplementationOnce(() => secondProvider);
      jest.spyOn(GitHubAppAuthService, 'getAuthMode').mockReturnValue('app');
      const mint = jest.spyOn(GitHubAppAuthService, 'mintToken')
        .mockResolvedValueOnce({ token: 'ghs_first' })
        .mockResolvedValueOnce({ token: 'ghs_second' });
      const clearCache = jest.spyOn(GitHubAppAuthService, 'clearCacheForProject');
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'https://github.com/owner/repo',
          access_token_encrypted: 'encrypted-token',
          default_branch: 'main',
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        }],
      });
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: '1',
        title: 'Ticket',
        branchName: 'vibecode/ticket-42',
      });

      const result = await GitHubService.createTicketPR('1', 42, null);

      expect(result.url).toBe('https://github.com/owner/repo/pull/2');
      expect(mint).toHaveBeenCalledTimes(2);
      expect(clearCache).toHaveBeenCalledWith('1');
      expect(GitHubProvider).toHaveBeenNthCalledWith(1, 'ghs_first');
      expect(GitHubProvider).toHaveBeenNthCalledWith(2, 'ghs_second');
      expect(firstProvider.createPR).toHaveBeenCalled();
      expect(secondProvider.createPR).toHaveBeenCalled();
    });

    it('uses a minted installation token for backend PR operations', async () => {
      GitHubProvider.parseRepoUrl = jest.fn(() => ({ owner: 'owner', repo: 'repo' }));
      const provider = { createPR: jest.fn().mockResolvedValue({ url: 'https://github.com/owner/repo/pull/1', state: 'open' }) };
      GitHubProvider.mockImplementation(() => provider);
      jest.spyOn(GitHubAppAuthService, 'getAuthMode').mockReturnValue('app');
      const mint = jest.spyOn(GitHubAppAuthService, 'mintToken').mockResolvedValue({ token: 'ghs_scoped' });
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          project_id: 1,
          provider: 'github',
          repo_url: 'https://github.com/owner/repo',
          access_token_encrypted: 'encrypted-token',
          default_branch: 'main',
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        }],
      });
      Ticket.findById.mockResolvedValue({
        id: 5,
        projectId: 1,
        title: 'Ticket',
        branchName: 'vibecode/ticket-5',
        prUrl: null,
      });

      await GitHubService.createTicketPR(1, 5, 'body');

      expect(mint).toHaveBeenCalledWith(1, { operation: 'backend' });
      expect(GitHubProvider).toHaveBeenCalledWith('ghs_scoped');
      expect(provider.createPR).toHaveBeenCalled();
    });
  });

  describe('createTicketBranch', () => {
    it('should create a branch and update ticket', async () => {
      Project.findById.mockResolvedValue({ id: 1 });
      const repo = {
        id: 1,
        projectId: 1,
        provider: 'github',
        repoUrl: 'owner/repo',
        defaultBranch: 'main',
        isActive: true,
        accessTokenEncrypted: 'encrypted-token',
      };
      jest.spyOn(GitHubService, 'getProjectRepo').mockResolvedValue(repo);

      const Ticket = require('../models/ticket');
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        title: 'Fix authentication bug',
        branchName: null,
      });

      const mockProvider = { createBranch: jest.fn().mockResolvedValue('vibecode/ticket-42-fix-authentication-bug') };
      GitHubProvider.mockReturnValue(mockProvider);
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitHubService.createTicketBranch(1, 42);

      expect(mockProvider.createBranch).toHaveBeenCalled();
      expect(result.branchName).toBe('vibecode/ticket-42-fix-authentication-bug');
    });

    it('should throw ValidationError if no repo connected', async () => {
      jest.spyOn(GitHubService, 'getProjectRepo').mockResolvedValue(null);

      await expect(GitHubService.createTicketBranch(1, 42)).rejects.toThrow(
        'No repository connected to this project'
      );
    });
  });

  describe('createTicketPR', () => {
    it('should create a PR and update ticket', async () => {
      const repo = {
        id: 1,
        projectId: 1,
        provider: 'github',
        repoUrl: 'owner/repo',
        defaultBranch: 'main',
        isActive: true,
        accessTokenEncrypted: 'encrypted-token',
      };
      jest.spyOn(GitHubService, 'getProjectRepo').mockResolvedValue(repo);

      const Ticket = require('../models/ticket');
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: '1',
        title: 'Fix authentication bug',
        branchName: 'vibecode/ticket-42-fix-authentication-bug',
        description: 'Fix the auth bug',
      });

      const mockProvider = {
        createPR: jest.fn().mockResolvedValue({
          id: 100,
          url: 'https://github.com/owner/repo/pull/1',
          number: 1,
          state: 'open',
          head: 'vibecode/ticket-42-fix-authentication-bug',
          base: 'main',
        }),
      };
      GitHubProvider.mockReturnValue(mockProvider);
      pool.query.mockResolvedValue({ rows: [] });

      const result = await GitHubService.createTicketPR('1', 42, null);

      expect(result.url).toBe('https://github.com/owner/repo/pull/1');
      expect(result.state).toBe('open');
    });

    it('refuses backend PAT operations for a disabled project', async () => {
      const repo = {
        id: 1,
        projectId: 1,
        provider: 'github',
        repoUrl: 'owner/repo',
        defaultBranch: 'main',
        isActive: true,
        accessTokenEncrypted: 'encrypted-token',
      };
      jest.spyOn(GitHubService, 'getProjectRepo').mockResolvedValue(repo);
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: '1',
        title: 'Fix',
        branchName: 'vibecode/ticket-42',
      });
      pool.query.mockImplementation(async (sql) => (
        sql.includes('FROM project_github_installations')
          ? { rows: [{ disabled_at: new Date() }] }
          : { rows: [] }
      ));

      await expect(GitHubService.createTicketPR('1', 42, null))
        .rejects.toMatchObject({ code: 'GITHUB_ACCESS_DISABLED' });
    });

    it('should throw ValidationError if no branch exists', async () => {
      const repo = {
        id: 1,
        projectId: 1,
        provider: 'github',
        repoUrl: 'owner/repo',
        defaultBranch: 'main',
        isActive: true,
        accessTokenEncrypted: 'encrypted-token',
      };
      jest.spyOn(GitHubService, 'getProjectRepo').mockResolvedValue(repo);

      const Ticket = require('../models/ticket');
      Ticket.findById.mockResolvedValue({
        id: 42,
        projectId: 1,
        title: 'Fix auth bug',
        branchName: null,
      });

      await expect(GitHubService.createTicketPR(1, 42, null)).rejects.toThrow(
        'No branch created for this ticket yet'
      );
    });
  });
});
