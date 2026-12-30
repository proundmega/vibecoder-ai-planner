jest.mock('../providers/github/api', () => ({
  GitHubAPI: jest.fn(),
}));

const { GitHubAPI } = require('../providers/github/api');
const { GitHubProvider } = require('../providers/github');
const git = require('../providers/git');
const { ConflictError, ValidationError } = require('../errors/HttpError');
const { GitProjectService } = require('../services/GitProjectService');

const HEAD = 'a'.repeat(40);
const MARKER = '<!-- vibecode-qa:33333333-3333-4333-8333-333333333333 -->';
const OLD_BODY = `${MARKER}\n\nold PASS report`;
const NEW_BODY = `${MARKER}\n\nnew FAIL report`;

const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

function withFetch(mock, fn) {
  return async () => {
    const original = global.fetch;
    global.fetch = mock;
    try {
      await fn(mock);
    } finally {
      global.fetch = original;
    }
  };
}

describe('provider-neutral review report publishing (fg-159)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('GitHub provider', () => {
    function githubProvider() {
      const api = {
        retryWithBackoff: jest.fn((fn) => fn()),
        octokit: {
          pulls: {
            listReviews: jest.fn(),
            updateReview: jest.fn(),
            get: jest.fn(),
            createReview: jest.fn(),
          },
        },
      };
      GitHubAPI.mockImplementation(() => api);
      return { provider: new GitHubProvider('token'), api };
    }

    it('updates an existing marker review in place', async () => {
      const { provider, api } = githubProvider();
      api.octokit.pulls.listReviews.mockResolvedValue({
        data: [{ id: 55, commit_id: HEAD, body: OLD_BODY, state: 'COMMENTED' }],
      });
      api.octokit.pulls.updateReview.mockResolvedValue({ data: { id: 55 } });

      await expect(provider.publishReviewReport(
        { repoUrl: 'https://github.com/acme/app' }, 9,
        { marker: MARKER, headSha: HEAD, body: NEW_BODY }
      )).resolves.toEqual({ reviewId: 55, updated: true });

      expect(api.octokit.pulls.updateReview).toHaveBeenCalledWith(
        expect.objectContaining({ pull_number: 9, review_id: 55, body: NEW_BODY }));
      expect(api.octokit.pulls.createReview).not.toHaveBeenCalled();
    });

    it('creates a COMMENT review only when the PR head matches', async () => {
      const { provider, api } = githubProvider();
      api.octokit.pulls.listReviews.mockResolvedValue({ data: [] });
      api.octokit.pulls.get.mockResolvedValue({ data: { head: { sha: HEAD } } });
      api.octokit.pulls.createReview.mockResolvedValue({ data: { id: 77 } });

      await expect(provider.publishReviewReport(
        { repoUrl: 'https://github.com/acme/app' }, 9,
        { marker: MARKER, headSha: HEAD, body: NEW_BODY }
      )).resolves.toEqual({ reviewId: 77, updated: false });

      expect(api.octokit.pulls.createReview).toHaveBeenCalledWith(
        expect.objectContaining({
          pull_number: 9, commit_id: HEAD, body: NEW_BODY, event: 'COMMENT',
        }));
    });

    it('fails closed when the PR head moved before create', async () => {
      const { provider, api } = githubProvider();
      api.octokit.pulls.listReviews.mockResolvedValue({ data: [] });
      api.octokit.pulls.get.mockResolvedValue({ data: { head: { sha: 'b'.repeat(40) } } });

      await expect(provider.publishReviewReport(
        { repoUrl: 'https://github.com/acme/app' }, 9,
        { marker: MARKER, headSha: HEAD, body: NEW_BODY }
      )).rejects.toBeInstanceOf(ConflictError);
      expect(api.octokit.pulls.createReview).not.toHaveBeenCalled();
    });
  });

  describe('GitLab provider', () => {
    const gitlab = () => git.gitlab.createProvider({
      baseUrl: 'https://gitlab.example.com', credential: 'token',
    });

    it('updates an existing marker note in place', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(response(200, [{ id: 11, body: OLD_BODY }]))
        .mockResolvedValueOnce(response(200, { id: 11, body: NEW_BODY }));
      await withFetch(fetchMock, async () => {
        const result = await gitlab().publishReviewReport(
          { repoUrl: 'group/app' }, 7,
          { marker: MARKER, headSha: HEAD, body: NEW_BODY });
        expect(result).toEqual({ reviewId: 11, updated: true });
        expect(fetchMock.mock.calls[1][0])
          .toContain('/merge_requests/7/notes/11');
        expect(fetchMock.mock.calls[1][1].method).toBe('PUT');
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ body: NEW_BODY });
      })();
    });

    it('creates a note after checking the merge request head', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(response(200, []))
        .mockResolvedValueOnce(response(200, {
          iid: 7, sha: HEAD, source_branch: 'feature/x', state: 'opened',
        }))
        .mockResolvedValueOnce(response(201, { id: 12, body: NEW_BODY }));
      await withFetch(fetchMock, async () => {
        const result = await gitlab().publishReviewReport(
          { repoUrl: 'group/app' }, 7,
          { marker: MARKER, headSha: HEAD, body: NEW_BODY });
        expect(result).toEqual({ reviewId: 12, updated: false });
        expect(fetchMock.mock.calls[2][0]).toContain('/merge_requests/7/notes');
        expect(fetchMock.mock.calls[2][1].method).toBe('POST');
      })();
    });

    it('rejects a moved head before creating a note', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(response(200, []))
        .mockResolvedValueOnce(response(200, {
          iid: 7, sha: 'b'.repeat(40), source_branch: 'feature/x', state: 'opened',
        }));
      await withFetch(fetchMock, async () => {
        await expect(gitlab().publishReviewReport(
          { repoUrl: 'group/app' }, 7,
          { marker: MARKER, headSha: HEAD, body: NEW_BODY }))
          .rejects.toBeInstanceOf(ConflictError);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      })();
    });
  });

  describe('Forgejo/Gitea provider', () => {
    const forgejo = () => git.forgejo.createProvider({
      baseUrl: 'https://git.example.com', credential: 'token',
    }, 'forgejo');

    it('updates an existing marker issue comment in place', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(response(200, [{ id: 21, body: OLD_BODY }]))
        .mockResolvedValueOnce(response(200, { id: 21, body: NEW_BODY }));
      await withFetch(fetchMock, async () => {
        const result = await forgejo().publishReviewReport(
          { repoUrl: 'acme/widgets' }, 8,
          { marker: MARKER, headSha: HEAD, body: NEW_BODY });
        expect(result).toEqual({ reviewId: 21, updated: true });
        expect(fetchMock.mock.calls[1][0])
          .toBe('https://git.example.com/api/v1/repos/acme/widgets/issues/comments/21');
        expect(fetchMock.mock.calls[1][1].method).toBe('PATCH');
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ body: NEW_BODY });
      })();
    });

    it('creates a comment after checking the pull request head', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(response(200, []))
        .mockResolvedValueOnce(response(200, {
          number: 8, head: { ref: 'feature/x', sha: HEAD }, state: 'open',
        }))
        .mockResolvedValueOnce(response(201, { id: 22, body: NEW_BODY }));
      await withFetch(fetchMock, async () => {
        const result = await forgejo().publishReviewReport(
          { repoUrl: 'acme/widgets' }, 8,
          { marker: MARKER, headSha: HEAD, body: NEW_BODY });
        expect(result).toEqual({ reviewId: 22, updated: false });
        expect(fetchMock.mock.calls[2][0])
          .toBe('https://git.example.com/api/v1/repos/acme/widgets/issues/8/comments');
        expect(fetchMock.mock.calls[2][1].method).toBe('POST');
      })();
    });

    it('rejects a moved head before creating a comment', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(response(200, []))
        .mockResolvedValueOnce(response(200, {
          number: 8, head: { ref: 'feature/x', sha: 'b'.repeat(40) }, state: 'open',
        }));
      await withFetch(fetchMock, async () => {
        await expect(forgejo().publishReviewReport(
          { repoUrl: 'acme/widgets' }, 8,
          { marker: MARKER, headSha: HEAD, body: NEW_BODY }))
          .rejects.toBeInstanceOf(ConflictError);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      })();
    });
  });

  describe('GitProjectService delegation', () => {
    it('publishes through the connected provider and rejects unsupported ones', async () => {
      const service = new GitProjectService();
      service._requireRepo = jest.fn().mockResolvedValue({
        provider: 'forgejo', repoUrl: 'acme/widgets',
      });
      service._ticketForProject = jest.fn().mockResolvedValue({
        prUrl: 'https://git.example.com/acme/widgets/pulls/8',
      });
      const provider = {
        publishReviewReport: jest.fn().mockResolvedValue({
          reviewId: 22, updated: true,
        }),
      };
      service._withProvider = jest.fn(async (_projectId, operation) => operation(provider));

      const result = await service.publishReviewReport(1, 42, {
        marker: MARKER, headSha: HEAD, body: NEW_BODY,
      });

      expect(provider.publishReviewReport).toHaveBeenCalledWith(
        expect.objectContaining({ repoUrl: 'acme/widgets' }), 8, {
          marker: MARKER, headSha: HEAD, body: NEW_BODY,
        });
      expect(result).toMatchObject({
        reviewId: 22, updated: true, ticketId: 42, provider: 'forgejo',
      });

      service._withProvider = jest.fn(async (_projectId, operation) => operation({}));
      await expect(service.publishReviewReport(1, 42, {
        marker: MARKER, headSha: HEAD, body: NEW_BODY,
      })).rejects.toBeInstanceOf(ValidationError);
    });
  });
});
