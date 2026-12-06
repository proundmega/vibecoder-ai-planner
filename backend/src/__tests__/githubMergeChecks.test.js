const { GitHubProvider } = require('../providers/github');
const { ReviewUpdateError } = require('../errors/HttpError');

const HEAD = 'a'.repeat(40);
const MERGED = 'c'.repeat(40);
const REPO = { repoUrl: 'https://github.com/acme/gtd' };

function providerWith(octokit) {
  const provider = new GitHubProvider('test-token');
  provider.api.retryWithBackoff = fn => fn();
  provider.api.octokit = octokit;
  return provider;
}

function octokitFor({
  pull = {},
  checkRuns = [],
  statuses = [],
  merge = null,
} = {}) {
  return {
    pulls: {
      get: jest.fn().mockResolvedValue({
        data: {
          number: 7,
          html_url: 'https://github.com/acme/gtd/pull/7',
          state: 'open',
          head: { ref: 'vibecode/ticket-1', sha: HEAD },
          base: { ref: 'main', sha: 'b'.repeat(40) },
          mergeable: true,
          mergeable_state: 'clean',
          ...pull,
        },
      }),
      merge: jest.fn().mockResolvedValue({
        data: { merged: true, sha: MERGED, message: 'Pull Request successfully merged' },
      }),
    },
    checks: {
      listForRef: jest.fn().mockResolvedValue({ data: { check_runs: checkRuns } }),
    },
    repos: {
      getCombinedStatusForRef: jest.fn().mockResolvedValue({
        data: { statuses },
      }),
    },
    ...(merge ? { merge } : {}),
  };
}

describe('GitHub review checks (fg-36c1)', () => {
  it('normalizes check runs and commit statuses', async () => {
    const octokit = octokitFor({
      checkRuns: [
        { name: 'unit', status: 'completed', conclusion: 'success', details_url: 'u' },
        { name: 'neutral', status: 'completed', conclusion: 'neutral' },
        { name: 'build', status: 'in_progress', conclusion: null },
        { name: 'lint', status: 'completed', conclusion: 'failure' },
      ],
      statuses: [
        { context: 'legacy', state: 'success', target_url: 's' },
        { context: 'style', state: 'pending' },
        { context: 'deploy', state: 'error' },
      ],
    });
    const provider = providerWith(octokit);

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result.headSha).toBe(HEAD);
    expect(result.state).toBe('failure');
    expect(result.total).toBe(7);
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'unit', source: 'check_run', state: 'success' }),
      expect.objectContaining({ name: 'neutral', source: 'check_run', state: 'success' }),
      expect.objectContaining({ name: 'build', source: 'check_run', state: 'pending' }),
      expect.objectContaining({ name: 'lint', source: 'check_run', state: 'failure' }),
      expect.objectContaining({ name: 'legacy', source: 'status', state: 'success' }),
      expect.objectContaining({ name: 'style', source: 'status', state: 'pending' }),
      expect.objectContaining({ name: 'deploy', source: 'status', state: 'failure' }),
    ]));
    expect(octokit.checks.listForRef).toHaveBeenCalledWith(expect.objectContaining({
      owner: 'acme', repo: 'gtd', ref: HEAD, per_page: 100, page: 1,
    }));
  });

  it('keeps the newest duplicate check run and status (review repro)', async () => {
    const provider = providerWith(octokitFor({
      checkRuns: [
        {
          name: 'build',
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-12-01T12:00:00Z',
        },
        {
          name: 'build',
          status: 'completed',
          conclusion: 'success',
          completed_at: '2026-12-01T11:00:00Z',
        },
      ],
      statuses: [
        { context: 'build', state: 'failure', updated_at: '2026-12-01T12:00:00Z' },
        { context: 'build', state: 'success', updated_at: '2026-12-01T11:00:00Z' },
      ],
    }));

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result.total).toBe(1);
    expect(result.state).toBe('failure');
    expect(result.checks).toEqual([expect.objectContaining({
      name: 'build',
      source: 'check_run',
      state: 'failure',
    })]);
  });

  it('keeps the newest check run when the list is oldest-first', async () => {
    const provider = providerWith(octokitFor({
      checkRuns: [
        {
          name: 'build',
          status: 'completed',
          conclusion: 'success',
          completed_at: '2026-12-01T11:00:00Z',
        },
        {
          name: 'build',
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-12-01T12:00:00Z',
        },
      ],
    }));

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result.checks[0].state).toBe('failure');
  });

  it('keeps the newest status when the list is oldest-first', async () => {
    const provider = providerWith(octokitFor({
      statuses: [
        { context: 'build', state: 'success', updated_at: '2026-12-01T11:00:00Z' },
        { context: 'build', state: 'failure', updated_at: '2026-12-01T12:00:00Z' },
      ],
    }));

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result.checks[0].state).toBe('failure');
  });

  it('lets a check run win over a newer status with the same name', async () => {
    const provider = providerWith(octokitFor({
      checkRuns: [{
        name: 'build',
        status: 'completed',
        conclusion: 'success',
        completed_at: '2026-12-01T11:00:00Z',
      }],
      statuses: [{
        context: 'build',
        state: 'failure',
        updated_at: '2026-12-01T12:00:00Z',
      }],
    }));

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result.checks[0]).toMatchObject({
      state: 'success',
      source: 'check_run',
    });
  });

  it.each([
    ['completed first', [
      {
        name: 'build',
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-01T11:00:00Z',
        completed_at: '2026-12-01T12:05:00Z',
      },
      {
        name: 'build',
        status: 'in_progress',
        conclusion: null,
        started_at: '2026-12-01T12:03:00Z',
        completed_at: null,
      },
    ]],
    ['pending first', [
      {
        name: 'build',
        status: 'in_progress',
        conclusion: null,
        started_at: '2026-12-01T12:03:00Z',
        completed_at: null,
      },
      {
        name: 'build',
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-01T11:00:00Z',
        completed_at: '2026-12-01T12:05:00Z',
      },
    ]],
  ])('keeps a newer in-progress run over an older completed one (%s)', async (_, checkRuns) => {
    const provider = providerWith(octokitFor({ checkRuns }));

    const result = await provider.getReviewChecks(REPO, 7);

    // The newest attempt started at 12:03 and is still running; the older run
    // completed at 12:05. Keying on completed_at would hide the pending re-run
    // behind the older success and let the gate pass.
    expect(result.total).toBe(1);
    expect(result.state).toBe('pending');
    expect(result.checks[0]).toMatchObject({
      name: 'build',
      state: 'pending',
      source: 'check_run',
    });
  });

  it('keeps the first duplicate when timestamps are missing', async () => {
    const provider = providerWith(octokitFor({
      checkRuns: [
        { name: 'build', status: 'completed', conclusion: 'success' },
        { name: 'build', status: 'completed', conclusion: 'failure' },
      ],
    }));

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result.checks[0].state).toBe('success');
  });

  it('fails closed on an unknown check conclusion', async () => {
    const provider = providerWith(octokitFor({
      checkRuns: [{ name: 'odd', status: 'completed', conclusion: 'mystery' }],
    }));

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result.state).toBe('failure');
  });

  it('returns none when the head has no checks', async () => {
    const provider = providerWith(octokitFor());

    const result = await provider.getReviewChecks(REPO, 7);

    expect(result).toMatchObject({ state: 'none', total: 0, checks: [] });
  });

  it('refuses a review without a head SHA', async () => {
    const octokit = octokitFor({ pull: { head: {}, base: {} } });
    const provider = providerWith(octokit);

    await expect(provider.getReviewChecks(REPO, 7)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('keeps a checks API 5xx retryable', async () => {
    const octokit = octokitFor();
    octokit.checks.listForRef.mockRejectedValueOnce(Object.assign(
      new Error('Server Error'),
      { status: 503 }
    ));
    const provider = providerWith(octokit);

    await expect(provider.getReviewChecks(REPO, 7)).rejects.toMatchObject({
      statusCode: 502,
      details: { retryable: true, providerStatus: 503 },
    });
  });

  it('FG-111 FR2: preserves retryable details on an already-classified checks error', async () => {
    const octokit = octokitFor();
    octokit.checks.listForRef.mockRejectedValueOnce(
      new ReviewUpdateError('Checks already classified', {
        retryable: true,
        providerStatus: 503,
      })
    );
    const provider = providerWith(octokit);

    await expect(provider.getReviewChecks(REPO, 7)).rejects.toMatchObject({
      statusCode: 502,
      details: { retryable: true, providerStatus: 503 },
    });
  });
});

describe('GitHub review merge (fg-36c1)', () => {
  it('reads and dedupes the checks attached to a commit', async () => {
    const octokit = octokitFor({
      checkRuns: [
        {
          name: 'build',
          status: 'completed',
          conclusion: 'success',
          started_at: '2026-12-01T12:00:00Z',
          completed_at: '2026-12-01T12:05:00Z',
        },
        {
          name: 'build',
          status: 'completed',
          conclusion: 'failure',
          started_at: '2026-12-01T11:00:00Z',
          completed_at: '2026-12-01T11:05:00Z',
        },
      ],
      statuses: [{ context: 'legacy', state: 'success' }],
    });
    const provider = providerWith(octokit);

    const result = await provider.getCommitChecks(REPO, MERGED);

    expect(result).toMatchObject({
      commitSha: MERGED,
      state: 'success',
      total: 2,
    });
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'build', state: 'success' }),
      expect.objectContaining({ name: 'legacy', state: 'success' }),
    ]));
    expect(octokit.checks.listForRef).toHaveBeenCalledWith(
      expect.objectContaining({ ref: MERGED, per_page: 100, page: 1 }));
  });

  it('rejects an invalid commit SHA before calling the provider', async () => {
    const octokit = octokitFor();
    const provider = providerWith(octokit);

    await expect(provider.getCommitChecks(REPO, 'not-a-sha'))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(octokit.checks.listForRef).not.toHaveBeenCalled();
  });

  it('merges with the selected method and pins the head', async () => {
    const octokit = octokitFor();
    const provider = providerWith(octokit);

    const result = await provider.mergeReview(REPO, 7, {
      method: 'rebase',
      expectedHeadSha: HEAD,
    });

    expect(result).toEqual({
      merged: true,
      sha: MERGED,
      message: 'Pull Request successfully merged',
      method: 'rebase',
    });
    expect(octokit.pulls.merge).toHaveBeenCalledWith({
      owner: 'acme',
      repo: 'gtd',
      pull_number: 7,
      merge_method: 'rebase',
      sha: HEAD,
    });
  });

  it('maps a 405 not-mergeable response to a conflict', async () => {
    const octokit = octokitFor();
    octokit.pulls.merge.mockRejectedValueOnce(Object.assign(
      new Error('Pull Request is not mergeable'),
      { status: 405 }
    ));
    const provider = providerWith(octokit);

    await expect(provider.mergeReview(REPO, 7)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('maps a moved head 409 to a conflict', async () => {
    const octokit = octokitFor();
    octokit.pulls.merge.mockRejectedValueOnce(Object.assign(
      new Error('Head branch was modified. Review and retry the merge.'),
      { status: 409 }
    ));
    const provider = providerWith(octokit);

    await expect(provider.mergeReview(REPO, 7)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('keeps a provider 5xx retryable', async () => {
    const octokit = octokitFor();
    octokit.pulls.merge.mockRejectedValueOnce(Object.assign(
      new Error('Server Error'),
      { status: 502 }
    ));
    const provider = providerWith(octokit);

    await expect(provider.mergeReview(REPO, 7)).rejects.toMatchObject({
      statusCode: 502,
      details: { retryable: true, providerStatus: 502 },
    });
  });

  it('FG-111 FR2: keeps a 408 timeout retryable', async () => {
    const octokit = octokitFor();
    octokit.pulls.merge.mockRejectedValueOnce(Object.assign(
      new Error('Request Timeout'),
      { status: 408 }
    ));
    const provider = providerWith(octokit);

    await expect(provider.mergeReview(REPO, 7)).rejects.toMatchObject({
      statusCode: 502,
      details: { retryable: true, providerStatus: 408 },
    });
  });

  it('FG-111 FR2: keeps a 403 rate limit retryable', async () => {
    const octokit = octokitFor();
    octokit.pulls.merge.mockRejectedValueOnce(Object.assign(
      new Error('API rate limit exceeded for installation'),
      { status: 403 }
    ));
    const provider = providerWith(octokit);

    await expect(provider.mergeReview(REPO, 7)).rejects.toMatchObject({
      statusCode: 502,
      details: { retryable: true, providerStatus: 403 },
    });
  });

  it('FG-111 FR2: keeps a non-rate-limit 403 terminal', async () => {
    const octokit = octokitFor();
    octokit.pulls.merge.mockRejectedValueOnce(Object.assign(
      new Error('Resource not accessible by integration'),
      { status: 403 }
    ));
    const provider = providerWith(octokit);

    await expect(provider.mergeReview(REPO, 7)).rejects.toMatchObject({
      statusCode: 502,
      details: { retryable: false, providerStatus: 403 },
    });
  });

  it('opens a revert PR for a merged review and pins the merge commit', async () => {
    const octokit = octokitFor({
      pull: {
        merged: true,
        merge_commit_sha: MERGED,
        node_id: 'PR_node_7',
      },
    });
    octokit.graphql = jest.fn().mockResolvedValue({
      revertPullRequest: {
        revertPullRequest: {
          number: 9,
          url: 'https://github.com/acme/gtd/pull/9',
          state: 'OPEN',
          headRefOid: 'd'.repeat(40),
        },
      },
    });
    const provider = providerWith(octokit);

    const result = await provider.revertReview(REPO, 7, {
      expectedMergeCommitSha: MERGED,
    });

    expect(result).toMatchObject({
      reverted: true,
      url: 'https://github.com/acme/gtd/pull/9',
      number: 9,
      mergeCommitSha: MERGED,
      revertCommitSha: 'd'.repeat(40),
      state: 'OPEN',
    });
    expect(octokit.graphql).toHaveBeenCalledWith(
      expect.stringContaining('revertPullRequest'),
      { pullRequestId: 'PR_node_7' });
  });

  it('refuses to revert an unmerged review', async () => {
    const octokit = octokitFor({ pull: { merged: false } });
    const provider = providerWith(octokit);

    await expect(provider.revertReview(REPO, 7))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(octokit.graphql || jest.fn()).not.toHaveBeenCalled();
  });

  it('refuses a moved merge commit before the revert mutation', async () => {
    const octokit = octokitFor({
      pull: { merged: true, merge_commit_sha: MERGED, node_id: 'PR_node_7' },
    });
    octokit.graphql = jest.fn();
    const provider = providerWith(octokit);

    await expect(provider.revertReview(REPO, 7, {
      expectedMergeCommitSha: 'd'.repeat(40),
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(octokit.graphql).not.toHaveBeenCalled();
  });

  it('maps a refused revert to a conflict', async () => {
    const octokit = octokitFor({
      pull: { merged: true, merge_commit_sha: MERGED, node_id: 'PR_node_7' },
    });
    octokit.graphql = jest.fn().mockRejectedValue(
      Object.assign(new Error('could not revert'), { status: 422 }));
    const provider = providerWith(octokit);

    await expect(provider.revertReview(REPO, 7))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  it('keeps a revert 5xx retryable', async () => {
    const octokit = octokitFor({
      pull: { merged: true, merge_commit_sha: MERGED, node_id: 'PR_node_7' },
    });
    octokit.graphql = jest.fn().mockRejectedValue(
      Object.assign(new Error('server error'), { status: 503 }));
    const provider = providerWith(octokit);

    await expect(provider.revertReview(REPO, 7))
      .rejects.toMatchObject({ statusCode: 502, details: { retryable: true } });
  });

  it('reports the merge evidence on the review request', async () => {
    const provider = providerWith(octokitFor({
      pull: { merged: true, merge_commit_sha: MERGED, state: 'closed' },
    }));

    const review = await provider.getReviewRequest(REPO, 7);

    expect(review).toMatchObject({
      merged: true,
      mergeCommitSha: MERGED,
      headSha: HEAD,
    });
  });
});

describe('GitHub deployment status (fg-114)', () => {
  function deploymentOctokit({ deployments = [], statuses = [] } = {}) {
    return {
      repos: {
        listDeployments: jest.fn().mockResolvedValue({
          data: { deployments },
        }),
        listDeploymentStatuses: jest.fn().mockResolvedValue({
          data: { statuses },
        }),
      },
    };
  }

  it('reads the newest deployment status for the commit and environment', async () => {
    const octokit = deploymentOctokit({
      deployments: [
        {
          id: 1,
          environment: 'preview',
          created_at: '2026-12-01T10:00:00Z',
        },
        {
          id: 2,
          environment: 'preview',
          created_at: '2026-12-01T12:00:00Z',
        },
      ],
      statuses: [
        {
          id: 20,
          state: 'success',
          created_at: '2026-12-01T12:01:00Z',
          environment_url: 'https://preview.example.test/',
        },
        {
          id: 19,
          state: 'pending',
          created_at: '2026-12-01T12:00:30Z',
        },
      ],
    });
    const provider = providerWith(octokit);

    const result = await provider.getDeploymentStatus(REPO, MERGED, 'preview');

    expect(result).toMatchObject({
      commitSha: MERGED,
      environment: 'preview',
      state: 'success',
      deploymentId: 2,
      statusId: 20,
      url: 'https://preview.example.test/',
    });
    expect(octokit.repos.listDeployments).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'acme', repo: 'gtd', ref: MERGED, environment: 'preview',
        per_page: 100, page: 1,
      }));
    expect(octokit.repos.listDeploymentStatuses).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'acme', repo: 'gtd', deployment_id: 2,
        per_page: 100, page: 1,
      }));
  });

  it('normalizes failed and pending states', async () => {
    for (const state of ['failure', 'error', 'inactive']) {
      const provider = providerWith(deploymentOctokit({
        deployments: [{ id: 1, environment: 'preview' }],
        statuses: [{ id: 2, state }],
      }));
      await expect(provider.getDeploymentStatus(REPO, MERGED, 'preview'))
        .resolves.toMatchObject({ state: 'failure' });
    }
    for (const state of ['queued', 'in_progress', 'pending']) {
      const provider = providerWith(deploymentOctokit({
        deployments: [{ id: 1, environment: 'preview' }],
        statuses: [{ id: 2, state }],
      }));
      await expect(provider.getDeploymentStatus(REPO, MERGED, 'preview'))
        .resolves.toMatchObject({ state: 'pending' });
    }
  });

  it('filters deployments by environment and sanitizes the URL', async () => {
    const octokit = deploymentOctokit({
      deployments: [
        { id: 1, environment: 'other', created_at: '2026-12-01T12:00:00Z' },
        { id: 2, environment: 'preview', created_at: '2026-12-01T11:00:00Z' },
      ],
      statuses: [{
        id: 3,
        state: 'success',
        environment_url: 'javascript:alert(1)',
      }],
    });
    const provider = providerWith(octokit);

    const result = await provider.getDeploymentStatus(REPO, MERGED, 'preview');

    expect(result).toMatchObject({ state: 'success', deploymentId: 2, url: null });
  });

  it('pages through deployments beyond the first 100', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      environment: 'preview',
    }));
    const octokit = deploymentOctokit({
      deployments: firstPage,
      statuses: [{ id: 9, state: 'success' }],
    });
    octokit.repos.listDeployments.mockResolvedValueOnce({
      data: { deployments: firstPage },
    }).mockResolvedValueOnce({
      data: { deployments: [{ id: 101, environment: 'preview' }] },
    });
    const provider = providerWith(octokit);

    const result = await provider.getDeploymentStatus(REPO, MERGED, 'preview');

    expect(result.deploymentId).toBe(1);
    expect(octokit.repos.listDeployments).toHaveBeenCalledTimes(2);
    expect(octokit.repos.listDeployments).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }));
  });

  it('returns missing when the environment has no deployment', async () => {
    const octokit = deploymentOctokit();
    const provider = providerWith(octokit);

    const result = await provider.getDeploymentStatus(REPO, MERGED, 'preview');

    expect(result).toMatchObject({ state: 'missing', deploymentId: null });
    expect(octokit.repos.listDeploymentStatuses).not.toHaveBeenCalled();
  });

  it('validates the SHA and environment before calling GitHub', async () => {
    const octokit = deploymentOctokit();
    const provider = providerWith(octokit);

    await expect(provider.getDeploymentStatus(REPO, 'not-a-sha', 'preview'))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(provider.getDeploymentStatus(REPO, MERGED, '   '))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(octokit.repos.listDeployments).not.toHaveBeenCalled();
  });

  it('keeps a deployment read failure retryable', async () => {
    const octokit = deploymentOctokit();
    octokit.repos.listDeployments.mockRejectedValue(
      Object.assign(new Error('server error'), { status: 503 }));
    const provider = providerWith(octokit);

    const error = await provider.getDeploymentStatus(REPO, MERGED, 'preview')
      .catch(failure => failure);
    expect(error).toMatchObject({
      statusCode: 502,
      details: { retryable: true },
    });
    expect(error.message).toContain('deployment status');
  });
});
