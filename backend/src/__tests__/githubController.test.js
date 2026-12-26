const githubController = require('../controllers/githubController');
const GitHubService = require('../services/GitHubService');
const Ticket = require('../models/ticket');
const Project = require('../models/project');

jest.mock('../services/GitHubService');
jest.mock('../models/ticket');
jest.mock('../models/project');

describe('GitHub Controller', () => {
  let mockReq, mockRes, nextFn;

  beforeEach(() => {
    jest.clearAllMocks();
    nextFn = jest.fn();
    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    mockReq = {
      params: {},
      body: {},
      user: { userId: 'user-1', role: 'project_admin' },
    };
    Project.findById.mockResolvedValue({ id: '1', ownerId: 'user-1' });
  });

  describe('connectRepo', () => {
    it('should connect a repository with 201 status', async () => {
      const repo = { id: 1, repoUrl: 'owner/repo', defaultBranch: 'main' };
      GitHubService.connectProject.mockResolvedValue(repo);

      mockReq.params.projectId = '1';
      mockReq.body = { repoUrl: 'owner/repo', accessToken: 'ghp_token123' };

      await githubController.connectRepo(mockReq, mockRes, nextFn);

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: repo });
      expect(GitHubService.connectProject).toHaveBeenCalledWith(
        '1', 'owner/repo', 'ghp_token123', 'user-1'
      );
    });

    it('forwards an explicit branch to the service', async () => {
      const repo = { id: 1, repoUrl: 'owner/repo', defaultBranch: 'develop' };
      GitHubService.connectProject.mockResolvedValue(repo);

      mockReq.params.projectId = '1';
      mockReq.body = {
        repoUrl: 'owner/repo',
        accessToken: 'ghp_token123',
        branch: 'develop',
      };

      await githubController.connectRepo(mockReq, mockRes, nextFn);

      expect(GitHubService.connectProject).toHaveBeenCalledWith(
        '1', 'owner/repo', 'ghp_token123', 'user-1', 'develop'
      );
      expect(mockRes.status).toHaveBeenCalledWith(201);
    });
  });

  describe('disconnectRepo', () => {
    it('should disconnect a repository', async () => {
      GitHubService.disconnectProject.mockResolvedValue({ success: true });

      mockReq.params.projectId = '1';

      await githubController.disconnectRepo(mockReq, mockRes, nextFn);

      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: { message: 'Repository disconnected' },
      });
      expect(GitHubService.disconnectProject).toHaveBeenCalledWith('1');
    });
  });

  describe('getRepoStatus', () => {
    it('should return repo status', async () => {
      const repo = { id: 1, repoUrl: 'owner/repo', isActive: true };
      GitHubService.getProjectRepo.mockResolvedValue(repo);

      mockReq.params.projectId = '1';

      await githubController.getRepoStatus(mockReq, mockRes, nextFn);

      expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: repo });
    });

    it('should return null if no repo connected', async () => {
      GitHubService.getProjectRepo.mockResolvedValue(null);

      mockReq.params.projectId = '1';

      await githubController.getRepoStatus(mockReq, mockRes, nextFn);

      expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: null });
    });
  });

  describe('createBranch', () => {
    it('should create a branch with 201 status', async () => {
      const result = { branchName: 'vibecode/ticket-42-fix-bug', ticketId: '42' };
      GitHubService.createTicketBranch.mockResolvedValue(result);

      mockReq.params.ticketId = '42';
      mockReq.body = { projectId: '1' };

      await githubController.createBranch(mockReq, mockRes, nextFn);

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: result });
    });

    it('should use projectId from body when provided', async () => {
      const result = { branchName: 'vibecode/ticket-42-fix-bug', ticketId: '42' };
      GitHubService.createTicketBranch.mockResolvedValue(result);

      mockReq.params.ticketId = '42';
      mockReq.body = { projectId: '5' };

      await githubController.createBranch(mockReq, mockRes, nextFn);

      expect(GitHubService.createTicketBranch).toHaveBeenCalledWith('5', '42');
    });
  });

  describe('createPR', () => {
    it('should create a PR with 201 status', async () => {
      const result = { url: 'https://github.com/owner/repo/pull/1', state: 'open' };
      GitHubService.createTicketPR.mockResolvedValue(result);

      mockReq.params.ticketId = '42';
      mockReq.body = { projectId: '1', description: 'Testing the PR' };

      await githubController.createPR(mockReq, mockRes, nextFn);

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: result });
    });

    it('resolves the project from the ticket when the body omits projectId', async () => {
      GitHubService.createTicketPR.mockResolvedValue({ url: 'https://github.com/o/r/pull/1' });
      Ticket.findById.mockResolvedValue({ id: '42', projectId: '1' });

      mockReq.params.ticketId = '42';
      mockReq.body = {};

      await githubController.createPR(mockReq, mockRes, nextFn);

      expect(Ticket.findById).toHaveBeenCalledWith('42');
      expect(GitHubService.createTicketPR).toHaveBeenCalledWith('1', '42', undefined);
      expect(nextFn).not.toHaveBeenCalled();
    });
  });

  describe('deleteBranch', () => {
    it('should delete a branch', async () => {
      GitHubService.deleteTicketBranch.mockResolvedValue({ success: true });

      mockReq.params.ticketId = '42';
      mockReq.body = { projectId: '1' };

      await githubController.deleteBranch(mockReq, mockRes, nextFn);

      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: { success: true },
      });
    });

    it('resolves the project from the ticket when the body omits projectId', async () => {
      GitHubService.deleteTicketBranch.mockResolvedValue({ success: true });
      Ticket.findById.mockResolvedValue({ id: '42', projectId: '1' });

      mockReq.params.ticketId = '42';
      mockReq.body = {};

      await githubController.deleteBranch(mockReq, mockRes, nextFn);

      expect(GitHubService.deleteTicketBranch).toHaveBeenCalledWith('1', '42');
      expect(nextFn).not.toHaveBeenCalled();
    });

    it('rejects a project the caller does not own', async () => {
      Project.findById.mockResolvedValue({ id: '1', ownerId: 'other-user' });

      mockReq.params.ticketId = '42';
      mockReq.body = { projectId: '1' };

      await githubController.deleteBranch(mockReq, mockRes, nextFn);

      expect(GitHubService.deleteTicketBranch).not.toHaveBeenCalled();
      expect(nextFn).toHaveBeenCalledWith(expect.objectContaining({
        code: 'FORBIDDEN',
      }));
    });
  });

  describe('listBranches', () => {
    it('should list all ticket branches', async () => {
      const branches = ['vibecode/ticket-42-fix-bug', 'vibecode/ticket-43-add-feature'];
      GitHubService.listTicketBranches.mockResolvedValue(branches);

      mockReq.params.projectId = '1';

      await githubController.listBranches(mockReq, mockRes, nextFn);

      expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: branches });
    });
  });

  describe('listPRs', () => {
    it('should list all ticket PRs', async () => {
      const prs = [
        { id: 1, url: 'https://github.com/owner/repo/pull/1', state: 'open' },
      ];
      GitHubService.listTicketPRs.mockResolvedValue(prs);

      mockReq.params.projectId = '1';

      await githubController.listPRs(mockReq, mockRes, nextFn);

      expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: prs });
    });
  });
});
