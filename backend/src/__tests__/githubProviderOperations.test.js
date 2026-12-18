jest.mock('../providers/github/api', () => ({
  GitHubAPI: jest.fn(),
}));

const { GitHubAPI } = require('../providers/github/api');
const { GitHubProvider } = require('../providers/github');
const { repoCoordinates } = require('../providers/github/auth');

describe('GitHubProvider repository operations', () => {
  let api;

  beforeEach(() => {
    jest.clearAllMocks();
    api = {
      createBranch: jest.fn().mockResolvedValue('vibecode/ticket-7-fix-bug'),
      deleteBranch: jest.fn().mockResolvedValue(true),
      listBranches: jest.fn().mockResolvedValue([
        'main',
        'vibecode/ticket-7-fix-bug',
        'feature/other',
      ]),
      createPR: jest.fn().mockResolvedValue({
        number: 12,
        url: 'https://github.com/acme/widgets/pull/12',
        state: 'open',
      }),
      listPRs: jest.fn().mockResolvedValue([
        { number: 12, head: 'vibecode/ticket-7-fix-bug', url: 'pr-12' },
        { number: 13, head: 'feature/other', url: 'pr-13' },
      ]),
    };
    GitHubAPI.mockImplementation(() => api);
  });

  it('resolves owner/repo from repoUrl when listing pull requests', async () => {
    const provider = new GitHubProvider('token');

    await expect(provider.listPRs({
      repoUrl: 'https://github.com/acme/widgets',
      defaultBranch: 'main',
    })).resolves.toEqual([
      { number: 12, head: 'vibecode/ticket-7-fix-bug', url: 'pr-12' },
    ]);
    expect(api.listPRs).toHaveBeenCalledWith('acme', 'widgets');
  });

  it('resolves owner/repo from repoUrl when listing branches', async () => {
    const provider = new GitHubProvider('token');

    await expect(provider.listBranches({
      repoUrl: 'https://github.com/acme/widgets.git',
      defaultBranch: 'main',
    })).resolves.toEqual(['vibecode/ticket-7-fix-bug']);
    expect(api.listBranches).toHaveBeenCalledWith('acme', 'widgets');
  });

  it('creates and deletes ticket branches with coordinates parsed from repoUrl', async () => {
    const provider = new GitHubProvider('token');
    const repo = { repoUrl: 'acme/widgets', defaultBranch: 'main' };

    await expect(provider.createBranch(repo, 7, 'Fix bug'))
      .resolves.toBe('vibecode/ticket-7-fix-bug');
    expect(api.createBranch).toHaveBeenCalledWith(
      'acme', 'widgets', 'vibecode/ticket-7-fix-bug', 'main');

    await expect(provider.deleteBranch(repo, 'vibecode/ticket-7-fix-bug'))
      .resolves.toBe(true);
    expect(api.deleteBranch).toHaveBeenCalledWith(
      'acme', 'widgets', 'vibecode/ticket-7-fix-bug');
  });

  it('creates pull requests with coordinates parsed from repoUrl', async () => {
    const provider = new GitHubProvider('token');

    await expect(provider.createPR(
      { repoUrl: 'https://github.com/acme/widgets', defaultBranch: 'main' },
      7,
      'Fix bug',
      'vibecode/ticket-7-fix-bug',
      'Fix the widget'
    )).resolves.toMatchObject({ number: 12, state: 'open' });

    expect(api.createPR).toHaveBeenCalledWith(
      'acme',
      'widgets',
      '[Ticket #7] Fix bug',
      expect.stringContaining('vibecode/ticket-7-fix-bug'),
      'vibecode/ticket-7-fix-bug',
      'main'
    );
  });

  it('keeps accepting explicit owner/repo coordinates', async () => {
    const provider = new GitHubProvider('token');

    await expect(provider.listPRs({
      owner: 'acme',
      repo: 'widgets',
      repoUrl: 'https://github.com/acme/widgets',
    })).resolves.toHaveLength(1);
    expect(api.listPRs).toHaveBeenCalledWith('acme', 'widgets');
  });

  it('rejects repository objects with no usable coordinates', () => {
    expect(() => repoCoordinates({})).toThrow('Invalid GitHub repository URL');
    expect(repoCoordinates({ repoUrl: 'acme/widgets' }))
      .toEqual({ owner: 'acme', repo: 'widgets' });
  });
});
